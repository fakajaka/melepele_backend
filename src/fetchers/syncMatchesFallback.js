/**
 * syncMatchesFallback.js
 *
 * Synchronizuje mecze dla lig niedostępnych w football-data.org,
 * korzystając z API-Football (api-sports.io).
 *
 * Obsługiwane ligi (muszą już istnieć w tabeli leagues, wcześniej dodane przez syncLeaguesFallback.js):
 *   - Ekstraklasa       (apiId: 106)
 *   - 1. Liga           (apiId: 108)
 *   - Belgian Pro League(apiId: 144)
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

const SEASON = parseInt(process.argv[2] || process.env.CURRENT_SEASON || 2025);

// Ten sam offset co w syncLeaguesFallback.js – musi być spójny!
const TEAM_ID_OFFSET = 10_000_000;

const FALLBACK_LEAGUES = [
  // Drugie ligi Top 5 (403 w football-data.org free)
  { apiId: 141, name: 'Segunda División'             },
  { apiId: 79,  name: '2. Bundesliga'                },
  { apiId: 136, name: 'Serie B'                      },
  { apiId: 62,  name: 'Ligue 2'                      },
  // Inne pierwsze ligi europejskie
  { apiId: 88,  name: 'Eredivisie'                   },
  { apiId: 94,  name: 'Primeira Liga'                },
  // Polska i Belgia
  { apiId: 106, name: 'Ekstraklasa'                  },
  { apiId: 107, name: '1. Liga'                      },
  { apiId: 144, name: 'Belgian Pro League'           },
  // Reprezentacje – turnieje międzynarodowe
  { apiId: 5,   name: 'UEFA Nations League'                  },
  { apiId: 1,   name: 'FIFA World Cup'                       },
  { apiId: 4,   name: 'UEFA European Championship'           },
  { apiId: 38,  name: 'UEFA Euro U21'                        },
  { apiId: 850, name: 'UEFA Euro U21 – Kwalifikacje'          },
  // Kwalifikacje do MŚ
  { apiId: 32,  name: 'World Cup – Kwalifikacje Europa'      },
  { apiId: 29,  name: 'World Cup – Kwalifikacje Afryka'      },
  { apiId: 30,  name: 'World Cup – Kwalifikacje Azja'        },
  { apiId: 31,  name: 'World Cup – Kwalifikacje CONCACAF'    },
  { apiId: 34,  name: 'World Cup – Kwalifikacje S. Ameryka'  },
  // Turnieje reprezentacji
  { apiId: 6,   name: 'Puchar Narodów Afryki (AFCON)'        },
];

// Mapowanie statusów API-Football → nasze wewnętrzne statusy
const STATUS_MAP = {
  NS:   'NS',   TBD:  'NS',
  '1H': '1H',   HT:   'HT',  '2H': '2H',
  ET:   'ET',   BT:   'BT',  P:    'PEN',
  SUSP: 'SUSP', INT:  'INT',
  FT:   'FT',   AET:  'FT',  PEN:  'FT',
  ABD:  'ABD',  AWD:  'FT',  WO:   'FT',
  CANC: 'CANC', PST:  'PST', LIVE: '1H',
};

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

const syncMatchesFallback = async () => {
  console.log(`Synchronizacja meczów fallback (API-Football), sezon ${SEASON}...\n`);

  // Pobierz db id lig z tabeli leagues (api_id to ujemna wartość apiId)
  for (const comp of FALLBACK_LEAGUES) {
    const leagueApiId = -(comp.apiId);
    const { rows: leagueRows } = await db.query(
      'SELECT id FROM leagues WHERE api_id = $1',
      [leagueApiId]
    );

    if (!leagueRows.length) {
      console.log(`Pomijam ${comp.name} – brak w bazie (uruchom najpierw syncLeaguesFallback.js)`);
      continue;
    }
    const leagueDbId = leagueRows[0].id;
    console.log(`Liga: ${comp.name} (db id: ${leagueDbId})`);

    try {
      // Pobierz wszystkie mecze sezonu (brak from/to = cały sezon)
      // Pobierz wszystkie mecze sezonu
      const fixtures = await apiGet('/fixtures', { league: comp.apiId, season: SEASON });
      if (!fixtures || !fixtures.length) {
        console.log('  Brak meczów.');
        continue;
      }

      let saved = 0;
      for (const f of fixtures) {
        try {
          const homeDbId = await upsertTeam(f.teams?.home);
          const awayDbId = await upsertTeam(f.teams?.away);

          const status   = STATUS_MAP[f.fixture?.status?.short] || 'NS';
          const matchDate = f.fixture?.date || null;
          const apiId    = f.fixture?.id;
          const round    = f.league?.round || null;

          await db.query(
            `INSERT INTO matches
               (api_id, league_id, season, home_team_id, away_team_id,
                match_date, status, home_score, away_score,
                home_score_ht, away_score_ht, round)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             ON CONFLICT (api_id) DO UPDATE SET
               status        = EXCLUDED.status,
               home_score    = EXCLUDED.home_score,
               away_score    = EXCLUDED.away_score,
               home_score_ht = EXCLUDED.home_score_ht,
               away_score_ht = EXCLUDED.away_score_ht,
               match_date    = EXCLUDED.match_date,
               updated_at    = NOW()`,
            [
              apiId, leagueDbId, SEASON,
              homeDbId, awayDbId,
              matchDate, status,
              f.goals?.home ?? null, f.goals?.away ?? null,
              f.score?.halftime?.home ?? null, f.score?.halftime?.away ?? null,
              round,
            ]
          );
          saved++;
        } catch (err) {
          console.error(`  Błąd meczu ${f.fixture?.id}: ${err.message}`);
        }
      }
      console.log(`  ✓ ${saved}/${fixtures.length} meczów zapisanych`);
    } catch (err) {
      console.error(`  ✗ Błąd dla ${comp.name}: ${err.message}`);
    }

    await delay(1500);
  }

  console.log('\nSynchronizacja meczów fallback zakończona!');
  process.exit(0);
};

syncMatchesFallback().catch((err) => {
  console.error('syncMatchesFallback failed:', err.message);
  process.exit(1);
});
