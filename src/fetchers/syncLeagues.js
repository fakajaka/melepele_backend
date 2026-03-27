require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const db = require('../config/db');
const fd = require('../services/footballData');

const SEASON = parseInt(process.env.CURRENT_SEASON || 2025);

// ── Upsert drużyny, zwróć jej DB id ──────────────────────────────────────────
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

// ── Synchronizacja standings dla jednej ligi ──────────────────────────────────
const syncStandings = async (leagueDbId, leagueCode) => {
  const data    = await fd.getStandings(leagueCode);
  const entries = data?.standings?.[0]?.table || [];

  for (const entry of entries) {
    const { team, position, points, playedGames, won, draw, lost,
            goalsFor, goalsAgainst, goalDifference, form } = entry;

    const teamDbId = await upsertTeam(team);

    await db.query(
      `INSERT INTO standings
         (league_id, team_id, season, rank, points, played, won, drawn, lost,
          goals_for, goals_against, goal_difference, form)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (league_id, team_id, season) DO UPDATE SET
         rank             = EXCLUDED.rank,
         points           = EXCLUDED.points,
         played           = EXCLUDED.played,
         won              = EXCLUDED.won,
         drawn            = EXCLUDED.drawn,
         lost             = EXCLUDED.lost,
         goals_for        = EXCLUDED.goals_for,
         goals_against    = EXCLUDED.goals_against,
         goal_difference  = EXCLUDED.goal_difference,
         form             = EXCLUDED.form,
         updated_at       = NOW()`,
      [leagueDbId, teamDbId, SEASON, position, points, playedGames,
       won, draw, lost, goalsFor, goalsAgainst, goalDifference, form || null]
    );
  }
  console.log(`  ✓ Standings: ${entries.length} drużyn`);
};

// ── Główna funkcja ────────────────────────────────────────────────────────────
const syncLeagues = async () => {
  console.log('Synchronizacja lig z football-data.org...\n');

  for (const comp of fd.COMPETITIONS) {
    try {
      // Pobierz szczegóły ligi (logo, sezon)
      const data = await fd.getStandings(comp.code);
      const compData    = data?.competition  || {};
      const seasonData  = data?.season       || {};
      const seasonYear  = seasonData.startDate
        ? parseInt(seasonData.startDate.split('-')[0])
        : SEASON;

      const { rows } = await db.query(
        `INSERT INTO leagues (api_id, name, country, logo_url, current_season)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (api_id) DO UPDATE SET
           name           = EXCLUDED.name,
           logo_url       = EXCLUDED.logo_url,
           current_season = EXCLUDED.current_season
         RETURNING id`,
        [comp.afId || compData.id || 0, comp.name, comp.country, compData.emblem || null, seasonYear]
      );
      const leagueDbId = rows[0].id;
      console.log(`Liga: ${comp.name} (${comp.code}), sezon ${seasonYear}`);

      await syncStandings(leagueDbId, comp.code);
      await fd.delay(700); // respektuj rate limit (10 req/min)
    } catch (err) {
      console.error(`  ✗ Błąd ligi ${comp.name} (${comp.code}): ${err.message}`);
    }
  }

  console.log('\nSynchronizacja lig zakończona!');
  process.exit(0);
};

syncLeagues().catch((err) => {
  console.error('syncLeagues failed:', err.message);
  process.exit(1);
});
