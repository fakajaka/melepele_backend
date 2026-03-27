/**
 * syncLeaguesFallback.js
 *
 * Synchronizuje ligi i tabele (standings) dla lig niedostępnych w football-data.org,
 * korzystając z api-sports.io (APISPORTS_KEY).
 *
 * Obsługiwane ligi:
 *   - Ekstraklasa       (apiId: 106)
 *   - 1. Liga           (apiId: 108)
 *   - Belgian Pro League(apiId: 144)
 *
 * Uwaga dotycząca ID drużyn:
 *   Aby uniknąć kolizji z ID drużyn z football-data.org, do api_id każdej drużyny
 *   dodawany jest offset TEAM_ID_OFFSET = 10_000_000.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const db    = require('../config/db');
const axios = require('axios');

const API_KEY  = process.env.APISPORTS_KEY;
const BASE_URL = 'https://v3.football.api-sports.io';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function apiGet(path, params = {}) {
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE_URL}${path}${qs ? '?' + qs : ''}`;
  const { data } = await axios.get(url, {
    headers: { 'x-apisports-key': API_KEY },
    timeout: 15000,
  });
  return data.response || [];
}

const SEASON = parseInt(process.env.CURRENT_SEASON || 2025);

// Offset zapobiega kolizjom z ID drużyn z football-data.org (używają ID ~1-10000)
const TEAM_ID_OFFSET = 10_000_000;

// Ligi zarządzane przez ten skrypt (odpowiadają API-Football league IDs)
// Wszystkie ligi niedostępne w football-data.org free plan
const FALLBACK_LEAGUES = [
  // Drugie ligi Top 5 (403 w football-data.org free)
  { apiId: 141, name: 'Segunda División',              country: 'Spain'       },
  { apiId: 79,  name: '2. Bundesliga',                 country: 'Germany'     },
  { apiId: 136, name: 'Serie B',                       country: 'Italy'       },
  { apiId: 62,  name: 'Ligue 2',                       country: 'France'      },
  // Inne pierwsze ligi europejskie (403 w football-data.org free)
  { apiId: 88,  name: 'Eredivisie',                    country: 'Netherlands' },
  { apiId: 94,  name: 'Primeira Liga',                 country: 'Portugal'    },
  // Polska i Belgia
  { apiId: 106, name: 'Ekstraklasa',                   country: 'Poland'      },
  { apiId: 107, name: '1. Liga',                       country: 'Poland'      },
  { apiId: 144, name: 'Belgian Pro League',            country: 'Belgium'     },
  // Reprezentacje – turnieje międzynarodowe
  { apiId: 5,   name: 'UEFA Nations League',                  country: 'World' },
  { apiId: 1,   name: 'FIFA World Cup',                      country: 'World' },
  { apiId: 4,   name: 'UEFA European Championship',          country: 'World' },
  { apiId: 38,  name: 'UEFA Euro U21',                       country: 'World' },
  { apiId: 850, name: 'UEFA Euro U21 – Kwalifikacje',         country: 'World' },
  // Kwalifikacje do MŚ
  { apiId: 32,  name: 'World Cup – Kwalifikacje Europa',     country: 'World' },
  { apiId: 29,  name: 'World Cup – Kwalifikacje Afryka',     country: 'World' },
  { apiId: 30,  name: 'World Cup – Kwalifikacje Azja',       country: 'World' },
  { apiId: 31,  name: 'World Cup – Kwalifikacje CONCACAF',   country: 'World' },
  { apiId: 34,  name: 'World Cup – Kwalifikacje S. Ameryka', country: 'World' },
  // Turnieje reprezentacji
  { apiId: 6,   name: 'Puchar Narodów Afryki (AFCON)',        country: 'World' },
];

const upsertTeam = async (team) => {
  const { rows } = await db.query(
    `INSERT INTO teams (api_id, name, short_name, logo_url)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (api_id) DO UPDATE
       SET name     = EXCLUDED.name,
           logo_url = EXCLUDED.logo_url
     RETURNING id`,
    [team.id + TEAM_ID_OFFSET, team.name, null, team.logo || null]
  );
  return rows[0].id;
};

const syncLeagueFallback = async () => {
  console.log('Synchronizacja lig (fallback via API-Football)...\n');

  for (const comp of FALLBACK_LEAGUES) {
    console.log(`Liga: ${comp.name} (apiId: ${comp.apiId})`);

    try {
      // ── 1. Pobierz metadane ligi (logo) z /leagues ──────────────────────
      let logoUrl = null;
      try {
        const leagueMeta = await apiGet('/leagues', { id: comp.apiId });
        logoUrl = leagueMeta?.[0]?.league?.logo || null;
      } catch (e) {
        console.warn(`  ⚠ Nie pobrano logo: ${e.message}`);
      }

      // ── 2. Upsert ligi – ZAWSZE, niezależnie od standings ───────────────
      const leagueApiId = -(comp.apiId);
      const { rows } = await db.query(
        `INSERT INTO leagues (api_id, name, country, logo_url, current_season)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (api_id) DO UPDATE SET
           name           = EXCLUDED.name,
           logo_url       = COALESCE(EXCLUDED.logo_url, leagues.logo_url),
           current_season = COALESCE(leagues.current_season, EXCLUDED.current_season)
         RETURNING id`,
        [leagueApiId, comp.name, comp.country, logoUrl, SEASON]
      );
      const leagueDbId = rows[0].id;
      console.log(`  ✓ Liga zapisana (db id: ${leagueDbId})`);

      // ── 3. Standings – opcjonalne (turnieje mogą nie mieć tabeli) ───────
      let standingsData = [];
      try {
        const results = await apiGet('/standings', { league: comp.apiId, season: SEASON });
        standingsData = results?.[0]?.league?.standings?.[0] || [];
      } catch (e) {
        console.log(`  ℹ Brak standings (${e.message})`);
      }

      if (!standingsData.length) {
        console.log('  ℹ Brak danych tabeli – pominięto standings.');
        await delay(1500);
        continue;
      }

      let count = 0;
      for (const entry of standingsData) {
        const { rank, team, points, goalsDiff, form, all: stats } = entry;
        const teamDbId = await upsertTeam(team);

        await db.query(
          `INSERT INTO standings
             (league_id, team_id, season, rank, points, played, won, drawn, lost,
              goals_for, goals_against, goal_difference, form)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (league_id, team_id, season) DO UPDATE SET
             rank            = EXCLUDED.rank,
             points          = EXCLUDED.points,
             played          = EXCLUDED.played,
             won             = EXCLUDED.won,
             drawn           = EXCLUDED.drawn,
             lost            = EXCLUDED.lost,
             goals_for       = EXCLUDED.goals_for,
             goals_against   = EXCLUDED.goals_against,
             goal_difference = EXCLUDED.goal_difference,
             form            = EXCLUDED.form,
             updated_at      = NOW()`,
          [
            leagueDbId, teamDbId, SEASON,
            rank, points,
            stats?.played ?? 0,
            stats?.win    ?? 0,
            stats?.draw   ?? 0,
            stats?.lose   ?? 0,
            stats?.goals?.for     ?? 0,
            stats?.goals?.against ?? 0,
            goalsDiff ?? 0,
            form || null,
          ]
        );
        count++;
      }
      console.log(`  ✓ Standings: ${count} drużyn`);
    } catch (err) {
      console.error(`  ✗ Błąd dla ${comp.name}: ${err.message}`);
    }

    await delay(1500);
  }

  console.log('\nSynchronizacja fallback zakończona!');
  process.exit(0);
};

syncLeagueFallback().catch((err) => {
  console.error('syncLeaguesFallback failed:', err.message);
  process.exit(1);
});
