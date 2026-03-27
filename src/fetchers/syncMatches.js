require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const db = require('../config/db');
const fd = require('../services/footballData');

const SEASON = parseInt(process.argv[2] || process.env.CURRENT_SEASON || 2025);

// ── Upsert drużyny ────────────────────────────────────────────────────────────
const upsertTeam = async (team) => {
  const { rows } = await db.query(
    `INSERT INTO teams (api_id, name, short_name, logo_url)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (api_id) DO UPDATE
       SET name = EXCLUDED.name, short_name = EXCLUDED.short_name,
           logo_url = EXCLUDED.logo_url
     RETURNING id`,
    [team.id, team.name, team.shortName || team.tla || null, team.crest || null]
  );
  return rows[0].id;
};

// ── Zliczanie kartek z tablicy bookings ──────────────────────────────────────
const countCards = (bookings, teamApiId, ...types) =>
  (bookings || []).filter((b) => b.team?.id === teamApiId && types.includes(b.type)).length;

// ── Upsert meczu ─────────────────────────────────────────────────────────────
const upsertMatch = async (match, homeDbId, awayDbId, leagueDbId) => {
  const status = fd.STATUS_MAP[match.status] || 'NS';

  const homeId  = match.homeTeam.id;
  const awayId  = match.awayTeam.id;
  const bookings = match.bookings || [];

  const homeYellow = countCards(bookings, homeId, 'YELLOW_CARD');
  const awayYellow = countCards(bookings, awayId, 'YELLOW_CARD');
  const homeRed    = countCards(bookings, homeId, 'RED_CARD', 'YELLOW_RED_CARD');
  const awayRed    = countCards(bookings, awayId, 'RED_CARD', 'YELLOW_RED_CARD');

  const { rows } = await db.query(
    `INSERT INTO matches
       (api_id, league_id, season, home_team_id, away_team_id,
        match_date, status, home_score, away_score,
        home_score_ht, away_score_ht, round,
        home_yellow_cards, away_yellow_cards, home_red_cards, away_red_cards)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     ON CONFLICT (api_id) DO UPDATE SET
       status             = EXCLUDED.status,
       home_score         = EXCLUDED.home_score,
       away_score         = EXCLUDED.away_score,
       home_score_ht      = EXCLUDED.home_score_ht,
       away_score_ht      = EXCLUDED.away_score_ht,
       match_date         = EXCLUDED.match_date,
       home_yellow_cards  = EXCLUDED.home_yellow_cards,
       away_yellow_cards  = EXCLUDED.away_yellow_cards,
       home_red_cards     = EXCLUDED.home_red_cards,
       away_red_cards     = EXCLUDED.away_red_cards,
       updated_at         = NOW()
     RETURNING id, status`,
    [
      match.id, leagueDbId, SEASON, homeDbId, awayDbId,
      match.utcDate, status,
      match.score?.fullTime?.home ?? null,
      match.score?.fullTime?.away ?? null,
      match.score?.halfTime?.home ?? null,
      match.score?.halfTime?.away ?? null,
      match.matchday ? `Regular Season - ${match.matchday}` : null,
      homeYellow, awayYellow, homeRed, awayRed,
    ]
  );
  return rows[0];
};

// ── Sync meczów jednej ligi ───────────────────────────────────────────────────
const syncLeagueMatches = async (leagueDbId, leagueCode) => {
  console.log(`Syncing matches: ${leagueCode}...`);

  const data = await fd.getMatches(leagueCode, { season: SEASON });
  const matches = data?.matches || [];

  if (!matches.length) {
    console.log('  Brak meczów.');
    return;
  }

  let saved = 0;
  for (const match of matches) {
    try {
      const homeDbId = await upsertTeam(match.homeTeam);
      const awayDbId = await upsertTeam(match.awayTeam);
      await upsertMatch(match, homeDbId, awayDbId, leagueDbId);
      saved++;
    } catch (err) {
      console.error(`  Błąd meczu ${match.id}: ${err.message}`);
    }
  }
  console.log(`  ✓ ${saved}/${matches.length} meczów zapisanych`);
};

// Mapowanie nazwy ligi → kodu football-data.org
const NAME_TO_CODE = Object.fromEntries(fd.COMPETITIONS.map((c) => [c.name, c.code]));

// ── Main ──────────────────────────────────────────────────────────────────────
const syncMatches = async () => {
  const { rows: leagues } = await db.query(
    'SELECT id, name, api_id FROM leagues WHERE is_active = true ORDER BY id'
  );

  for (const league of leagues) {
    const code = NAME_TO_CODE[league.name];
    if (!code) {
      // Ligi z ujemnym api_id są obsługiwane przez syncMatchesFallback.js
      if (league.api_id < 0) continue;
      // Ligi z api_id 1–999 to ID API-Football (np. 39, 140, 78) – obsługiwane przez ręczny sync
      if (league.api_id < 1000) continue;
      console.log(`Pomijam: ${league.name} (niedostępna w football-data.org free)`);
      continue;
    }
    await syncLeagueMatches(league.id, code);
    await fd.delay(7000); // 10 req/min → 7s między ligami
  }

  console.log('\nSynchronizacja meczów zakończona!');
  process.exit(0);
};

syncMatches().catch((err) => {
  console.error('syncMatches failed:', err.message);
  process.exit(1);
});
