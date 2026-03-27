require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const db    = require('../config/db');
const axios = require('axios');

const API_KEY  = process.env.ALLSPORTS_API_KEY;
const BASE_URL = 'https://apiv2.allsportsapi.com/football/';

// allsports league_key → liga
const LEAGUES = [
  { key: 152, name: 'Premier League' },
  { key: 302, name: 'La Liga'        },
  { key: 175, name: 'Bundesliga'     },
  { key: 207, name: 'Serie A'        },
  { key: 168, name: 'Ligue 1'        },
];

// Które sezony synchronizować (argument CLI: node syncStats.js 2023 / 2024 / 2025 / all)
const ARG     = process.argv[2] || 'all';
const SEASONS = [
  { from: '2023-07-01', to: '2024-06-30', label: '2023' },
  { from: '2024-07-01', to: '2025-06-30', label: '2024' },
  { from: '2025-07-01', to: '2026-06-30', label: '2025' },
].filter(s => ARG === 'all' || s.label === ARG);

// ── Normalizacja + mapa pseudonimów ──────────────────────────────────────────
const NICKNAME_MAP = {
  // Premier League
  'wolves':              'wolverhampton',
  'spurs':               'tottenham',
  'manchester utd':      'manchester united',
  // La Liga
  'atl madrid':          'atletico de madrid',
  'atletico madrid':     'atletico de madrid',
  'ath bilbao':          'athletic',
  'athletic bilbao':     'athletic',
  'celta vigo':          'celta de vigo',
  'celta':               'celta de vigo',
  // Bundesliga
  'dortmund':            'borussia dortmund',
  'b monchengladbach':   'monchengladbach',
  'bayer leverkusen':    'leverkusen',
  'bayern munich':       'bayern munchen',
  'fc heidenheim':       'heidenheim',
  // Ligue 1
  'rennes':              'rennais',
  'psg':                 'paris saint germain',
  'paris sg':            'paris saint germain',
  'paris saint germain': 'paris saint germain',
  // Serie A
  'inter':               'internazionale',
  'inter milan':         'internazionale',
};

const normalize = (name) => {
  let n = name
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')   // usuń diakrytyki
    .replace(/-/g, ' ')                                   // myślniki → spacje
    .replace(/\butd\b/g, 'united')
    .replace(/\b(fc|afc|cf|sc|cd|ac|as|ss|ssc|vfb|vfl|bv|sv|tsv|fsv|rb|rbl|1\.)\b/g, '')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return NICKNAME_MAP[n] || n;
};

// Dopasowanie: równe LUB krótszy jest zawarty w dłuższym (min 4 znaki)
const namesMatch = (a, b) => {
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 4 && longer.includes(shorter);
};

// ── Parsuj wartość ze statystyk (np. "52%" → 52) ─────────────────────────────
const parseStat = (val) => {
  if (val === null || val === undefined || val === '') return null;
  return parseInt(String(val).replace('%', ''), 10) || null;
};

const getStat = (stats, type) => {
  const s = stats.find((x) => x.type === type);
  return s ? { home: parseStat(s.home), away: parseStat(s.away) } : { home: null, away: null };
};

// Zlicz kartki z tablicy cards (dla "red card" i "yellow red card")
const countCards = (cards, isHome, ...types) =>
  cards.filter((c) => {
    const fault = isHome ? c.home_fault : c.away_fault;
    return fault && types.some((t) => c.card.toLowerCase().includes(t));
  }).length;

// ── Pobierz mecze z allsports dla jednej ligi i zakresu dat ──────────────────
const fetchFixtures = async (leagueKey, from, to) => {
  const { data } = await axios.get(BASE_URL, {
    params: { met: 'Fixtures', leagueId: leagueKey, from, to, APIkey: API_KEY },
    timeout: 15000,
  });
  return data.result || [];
};

// ── Główna funkcja ────────────────────────────────────────────────────────────
const syncStats = async () => {
  // Pobierz wszystkie zakończone mecze z DB (raz, do in-memory mapy)
  console.log('Ładowanie meczów z bazy danych...');
  const { rows: dbMatches } = await db.query(`
    SELECT m.id, m.home_team_id, m.away_team_id,
           m.match_date::date AS match_date,
           ht.name AS home_name,
           at.name AS away_name
    FROM matches m
    JOIN teams ht ON ht.id = m.home_team_id
    JOIN teams at ON at.id = m.away_team_id
    WHERE m.status = 'FT'
  `);

  // Grupuj mecze DB po dacie dla szybkiego wyszukiwania
  const matchesByDate = new Map();
  for (const row of dbMatches) {
    // match_date::date zwraca obiekt Date — formatujemy do YYYY-MM-DD (UTC)
    const dateKey = row.match_date instanceof Date
      ? row.match_date.toISOString().slice(0, 10)
      : String(row.match_date).slice(0, 10);
    if (!matchesByDate.has(dateKey)) matchesByDate.set(dateKey, []);
    matchesByDate.get(dateKey).push({
      ...row,
      homeNorm: normalize(row.home_name),
      awayNorm: normalize(row.away_name),
    });
  }
  console.log(`  ${dbMatches.length} zakończonych meczów w DB\n`);

  // Szukaj meczu w DB po dacie (±1 dzień) i znormalizowanych nazwach
  const findDbMatch = (homeNorm, awayNorm, date) => {
    for (const d of [date, shiftDate(date, -1), shiftDate(date, 1)]) {
      const candidates = matchesByDate.get(d) || [];
      const found = candidates.find(
        (m) => namesMatch(homeNorm, m.homeNorm) && namesMatch(awayNorm, m.awayNorm)
      );
      if (found) return found;
    }
    return null;
  };

  let totalSaved = 0;

  for (const season of SEASONS) {
    for (const league of LEAGUES) {
      console.log(`Pobieranie ${league.name} ${season.label} (${season.from} → ${season.to})...`);

      const fixtures = await fetchFixtures(league.key, season.from, season.to);
      const finished = fixtures.filter(
        (f) => f.event_status === 'Finished' && f.statistics?.length > 0
      );
      console.log(`  ${finished.length}/${fixtures.length} meczów ze statystykami`);

      let saved = 0, skipped = 0;

      for (const fixture of finished) {
        const homeNorm = normalize(fixture.event_home_team);
        const awayNorm = normalize(fixture.event_away_team);
        const date     = fixture.event_date; // YYYY-MM-DD

        const dbMatch = findDbMatch(homeNorm, awayNorm, date);

        if (!dbMatch) {
          skipped++;
          continue;
        }

        const stats   = fixture.statistics;
        const cards   = fixture.cards || [];

        const shotsTotal  = getStat(stats, 'Shots Total');
        const shotsOn     = getStat(stats, 'Shots On Goal');
        const shotsBlk    = getStat(stats, 'Shots Blocked');
        const fouls       = getStat(stats, 'Fouls');
        const corners     = getStat(stats, 'Corners');
        const offsides    = getStat(stats, 'Offsides');
        const possession  = getStat(stats, 'Ball Possession');
        const yellowCards = getStat(stats, 'Yellow Cards');
        const saves       = getStat(stats, 'Saves');
        const passTotal   = getStat(stats, 'Passes Total');
        const passAcc     = getStat(stats, 'Passes Accurate');

        const homeRed = countCards(cards, true,  'red card', 'yellow red card');
        const awayRed = countCards(cards, false, 'red card', 'yellow red card');

        const passAccPctHome =
          passTotal.home && passAcc.home
            ? Math.round((100 * passAcc.home) / passTotal.home)
            : null;
        const passAccPctAway =
          passTotal.away && passAcc.away
            ? Math.round((100 * passAcc.away) / passTotal.away)
            : null;

        const UPSERT = `
          INSERT INTO match_statistics
            (match_id, team_id, shots_total, shots_on_target, shots_blocked, fouls,
             corner_kicks, offsides, ball_possession, yellow_cards, red_cards,
             goalkeeper_saves, passes_total, passes_accurate, pass_accuracy)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
          ON CONFLICT (match_id, team_id) DO UPDATE SET
            shots_total      = EXCLUDED.shots_total,
            shots_on_target  = EXCLUDED.shots_on_target,
            shots_blocked    = EXCLUDED.shots_blocked,
            fouls            = EXCLUDED.fouls,
            corner_kicks     = EXCLUDED.corner_kicks,
            offsides         = EXCLUDED.offsides,
            ball_possession  = EXCLUDED.ball_possession,
            yellow_cards     = EXCLUDED.yellow_cards,
            red_cards        = EXCLUDED.red_cards,
            goalkeeper_saves = EXCLUDED.goalkeeper_saves,
            passes_total     = EXCLUDED.passes_total,
            passes_accurate  = EXCLUDED.passes_accurate,
            pass_accuracy    = EXCLUDED.pass_accuracy`;

        await db.query(UPSERT, [
          dbMatch.id, dbMatch.home_team_id,
          shotsTotal.home, shotsOn.home, shotsBlk.home, fouls.home,
          corners.home, offsides.home, possession.home, yellowCards.home, homeRed,
          saves.home, passTotal.home, passAcc.home, passAccPctHome,
        ]);

        await db.query(UPSERT, [
          dbMatch.id, dbMatch.away_team_id,
          shotsTotal.away, shotsOn.away, shotsBlk.away, fouls.away,
          corners.away, offsides.away, possession.away, yellowCards.away, awayRed,
          saves.away, passTotal.away, passAcc.away, passAccPctAway,
        ]);

        saved++;
      }

      totalSaved += saved;
      console.log(`  ✓ ${saved} zapisanych, ${skipped} nie dopasowanych\n`);

      // Rate limit: 100 req/dzień → ~1.1 sek między żądaniami
      await new Promise((r) => setTimeout(r, 1100));
    }
  }

  console.log(`Synchronizacja zakończona! Łącznie: ${totalSaved} meczów ze statystykami.`);
  process.exit(0);
};

// Pomocnik: przesuń datę YYYY-MM-DD o +/- n dni
function shiftDate(dateStr, days) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

syncStats().catch((err) => {
  console.error('syncStats failed:', err.message);
  process.exit(1);
});
