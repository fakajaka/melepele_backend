require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const db   = require('../config/db');
const axios = require('axios');

const API_KEY = process.env.APISPORTS_KEY;
const BASE_URL = 'https://v3.football.api-sports.io';
const SEASON   = 2025;

const LEAGUES = [
  // Top 5 – pierwsze ligi
  { apiId: 39,  name: 'Premier League'             },
  { apiId: 140, name: 'La Liga'                    },
  { apiId: 78,  name: 'Bundesliga'                 },
  { apiId: 135, name: 'Serie A'                    },
  { apiId: 61,  name: 'Ligue 1'                    },
  // Top 5 – drugie ligi
  { apiId: 40,  name: 'Championship'               },
  { apiId: 141, name: 'Segunda División'           },
  { apiId: 79,  name: '2. Bundesliga'              },
  { apiId: 136, name: 'Serie B'                    },
  { apiId: 62,  name: 'Ligue 2'                    },
  // Pozostałe ligi europejskie
  { apiId: 88,  name: 'Eredivisie'                 },
  { apiId: 94,  name: 'Primeira Liga'              },
  { apiId: 144, name: 'Belgian Pro League'         },
  // Polska
  { apiId: 106, name: 'Ekstraklasa'                },
  { apiId: 107, name: '1. Liga'                    },
  // Reprezentacje – turnieje międzynarodowe (season 2025)
  { apiId: 5,   name: 'UEFA Nations League'        },
  { apiId: 1,   name: 'FIFA World Cup'             },
  { apiId: 4,   name: 'UEFA European Championship' },
  { apiId: 8,   name: 'UEFA Euro U21'              },
  // Kwalifikacje do MŚ (season 2025)
  { apiId: 30,  name: 'World Cup – Kwalifikacje CONCACAF'    },
  { apiId: 31,  name: 'World Cup – Kwalifikacje Azja'        },
  { apiId: 6,   name: 'World Cup – Kwalifikacje Afryka'      },
  { apiId: 29,  name: 'World Cup – Kwalifikacje S. Ameryka'  },
  // Kwalifikacje Europa (mecze w sezonie 2024)
  { apiId: 32,  name: 'World Cup – Kwalifikacje Europa', season: 2024 },
];

const BOOKMAKERS = [
  { apiId: 8,  dbId: 1, title: 'Bet365'      },
  { apiId: 4,  dbId: 2, title: 'Pinnacle'     },
  { apiId: 7,  dbId: 3, title: 'William Hill' },
  { apiId: 2,  dbId: 4, title: 'Marathonbet'  },
  { apiId: 16, dbId: 5, title: 'Unibet'       },
];

let requestCount = 0;

async function apiGet(path) {
  const { data } = await axios.get(`${BASE_URL}${path}`, {
    headers: { 'x-apisports-key': API_KEY },
    timeout: 15000,
  });
  requestCount++;
  await new Promise(r => setTimeout(r, 400));
  return data;
}

async function apiGetAllPages(basePath) {
  const first = await apiGet(`${basePath}&page=1`);
  const results = [...(first.response || [])];
  const totalPages = first.paging?.total || 1;
  for (let p = 2; p <= totalPages; p++) {
    const page = await apiGet(`${basePath}&page=${p}`);
    results.push(...(page.response || []));
  }
  return results;
}

const NICKNAME_MAP = {
  'wolverhampton wanderers': 'wolverhampton',
  'wolves':                  'wolverhampton',
  'nottingham forest':       'nottingham',
  'tottenham hotspur':       'tottenham',
  'brighton hove albion':    'brighton',
  'west ham united':         'west ham',
  'newcastle united':        'newcastle',
  'atletico madrid':                'atletico madrid',
  'atletico de madrid':             'atletico madrid',
  'club atletico de madrid':        'atletico madrid',
  'athletic bilbao':                'athletic',
  'athletic club':                  'athletic',
  'celta de vigo':                  'celta vigo',
  'rc celta vigo':                  'celta vigo',
  'rayo vallecano de madrid':       'rayo vallecano',
  'real sociedad de futbol':        'real sociedad',
  'real betis balompie':            'real betis',
  'rcd espanyol de barcelona':      'espanyol',
  'rcd espanyol':                   'espanyol',
  'rcd mallorca':                   'mallorca',
  'ud las palmas':                  'las palmas',
  'deportivo alaves':               'alaves',
  'borussia monchengladbach':  'monchengladbach',
  'bayer leverkusen':          'leverkusen',
  'bayer 04 leverkusen':       'leverkusen',
  'fc bayern munich':          'bayern munchen',
  'fc bayern munchen':         'bayern munchen',
  'tsg hoffenheim':            'hoffenheim',
  'tsg 1899 hoffenheim':       'hoffenheim',
  'vfb stuttgart':             'stuttgart',
  'sv werder bremen':          'werder bremen',
  '1 fc heidenheim':           'heidenheim',
  '1 fc heidenheim 1846':      'heidenheim',
  '1 fsv mainz 05':            'mainz',
  'hamburger sv':              'hamburger',
  'vfl wolfsburg':             'wolfsburg',
  'borussia dortmund':         'dortmund',
  'inter milan':               'internazionale',
  'ac milan':                  'milan',
  'us sassuolo':               'sassuolo',
  'us sassuolo calcio':        'sassuolo',
  'hellas verona fc':          'hellas verona',
  'acf fiorentina':            'fiorentina',
  'cagliari calcio':           'cagliari',
  'paris saint germain':       'paris saintgermain',
  'paris saint-germain':       'paris saintgermain',
  'paris saint-germain fc':    'paris saintgermain',
  'paris saintgermain fc':     'paris saintgermain',
  'rc strasbourg alsace':      'strasbourg',
  'ogc nice':                  'nice',
  // Ligue 1 extra
  'stade rennais':             'rennes',
  'stade brestois':            'brest',
  'stade brestois 29':         'brest',
  'aj auxerre':                'auxerre',
  'le havre':                  'le havre',
  'as saint etienne':          'saint etienne',
  'as monaco':                 'monaco',
};

const normalize = (name) => {
  if (!name) return '';
  let n = name
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/-/g, ' ')
    .replace(/\butd\b/g, 'united')
    .replace(/\b(fc|afc|cf|sc|cd|ac|as|ss|ssc|vfb|vfl|bv|sv|tsv|fsv|rb|rbl|rc|ud|1\.)\b/g, '')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return NICKNAME_MAP[n] || n;
};

const namesMatch = (a, b) => {
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 4 && longer.includes(shorter);
};

function shiftDate(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function getBetVal(bets, betName, valueName) {
  const bet = bets.find(b => b.name === betName);
  if (!bet) return null;
  const v = bet.values.find(v => v.value === valueName);
  return v ? parseFloat(v.odd) : null;
}

function getOverUnder(bets, betName, line) {
  const bet = bets.find(b => b.name === betName);
  if (!bet) return { over: null, under: null };
  const over  = bet.values.find(v => v.value === `Over ${line}`);
  const under = bet.values.find(v => v.value === `Under ${line}`);
  return {
    over:  over  ? parseFloat(over.odd)  : null,
    under: under ? parseFloat(under.odd) : null,
  };
}

function getAsianHandicap(bets) {
  const bet = bets.find(b => b.name === 'Asian Handicap');
  if (!bet) return { line: null, home: null, away: null };

  const homeVals = bet.values
    .filter(v => v.value.startsWith('Home '))
    .map(v => {
      const m = v.value.match(/Home (.+)/);
      return m ? { point: parseFloat(m[1]), odd: parseFloat(v.odd) } : null;
    })
    .filter(x => x && !isNaN(x.point));

  if (!homeVals.length) return { line: null, home: null, away: null };

  const best = homeVals.reduce((a, b) => Math.abs(a.point) < Math.abs(b.point) ? a : b);

  const awayVals = bet.values
    .filter(v => v.value.startsWith('Away '))
    .map(v => {
      const m = v.value.match(/Away (.+)/);
      return m ? { point: parseFloat(m[1]), odd: parseFloat(v.odd) } : null;
    })
    .filter(x => x && !isNaN(x.point));

  const awayVal = awayVals.find(v => Math.abs(v.point - best.point) < 0.01);
  return { line: best.point, home: best.odd, away: awayVal?.odd ?? null };
}

function getLineMarket(bets, betName, preferredLine) {
  const bet = bets.find(b => b.name === betName);
  if (!bet) return { line: null, over: null, under: null };

  const lines = [...new Set(
    bet.values
      .map(v => { const m = v.value.match(/(\d+\.?\d*)/); return m ? parseFloat(m[1]) : null; })
      .filter(Boolean)
  )];
  if (!lines.length) return { line: null, over: null, under: null };

  const line = lines.includes(preferredLine)
    ? preferredLine
    : lines.sort((a, b) => Math.abs(a - preferredLine) - Math.abs(b - preferredLine))[0];

  const overV  = bet.values.find(v => v.value === `Over ${line}`);
  const underV = bet.values.find(v => v.value === `Under ${line}`);
  return {
    line,
    over:  overV  ? parseFloat(overV.odd)  : null,
    under: underV ? parseFloat(underV.odd) : null,
  };
}

const syncOdds = async () => {
  const { rows: dbMatches } = await db.query(`
    SELECT m.id, m.match_date,
           ht.name AS home_name,
           at.name AS away_name,
           l.name  AS league_name
    FROM matches m
    JOIN teams   ht ON ht.id = m.home_team_id
    JOIN teams   at ON at.id = m.away_team_id
    JOIN leagues l  ON l.id  = m.league_id
    WHERE m.status IN ('NS', 'TBD', 'PST')
      AND m.match_date >= NOW() - INTERVAL '3 hours'
      AND m.match_date <= NOW() + INTERVAL '21 days'
    ORDER BY m.match_date
  `);

  if (!dbMatches.length) {
    console.log('Brak nadchodzacych meczow.');
    return;
  }
  console.log(`${dbMatches.length} nadchodzacych meczow w DB\n`);

  const dbNorm = dbMatches.map(m => ({
    ...m,
    homeNorm: normalize(m.home_name),
    awayNorm: normalize(m.away_name),
    dateStr:  new Date(m.match_date).toISOString().slice(0, 10),
  }));

  function findDbMatch(apiHomeNorm, apiAwayNorm, apiDateStr) {
    for (const off of [0, -1, 1]) {
      const d = shiftDate(apiDateStr, off);
      const match = dbNorm.find(m =>
        m.dateStr === d &&
        namesMatch(apiHomeNorm, m.homeNorm) &&
        namesMatch(apiAwayNorm, m.awayNorm)
      );
      if (match) return match;
    }
    return null;
  }

  const today    = new Date().toISOString().slice(0, 10);
  const inFuture = shiftDate(today, 21);

  let totalOdds = 0, totalMatches = 0;

  for (const league of LEAGUES) {
    console.log(`\n── ${league.name} ──`);
    const leagueSeason = league.season ?? SEASON;

    let apiFixtures = [];
    try {
      const resp = await apiGet(
        `/fixtures?league=${league.apiId}&season=${leagueSeason}&status=NS-TBD-PST&from=${today}&to=${inFuture}`
      );
      apiFixtures = resp.response || [];
    } catch (err) {
      console.error(`  /fixtures error: ${err.message}`);
    }
    console.log(`  ${apiFixtures.length} fixtures via /fixtures`);

    const fixtureToDb = new Map();
    const unmatched = [];
    for (const f of apiFixtures) {
      const hn = normalize(f.teams?.home?.name || '');
      const an = normalize(f.teams?.away?.name || '');
      const dt = f.fixture?.date?.slice(0, 10) || '';
      const dbM = findDbMatch(hn, an, dt);
      if (dbM) {
        fixtureToDb.set(f.fixture.id, dbM.id);
      } else {
        unmatched.push(`${f.teams?.home?.name} vs ${f.teams?.away?.name} (${dt})`);
      }
    }
    if (unmatched.length) {
      console.log(`  Nie dopasowano ${unmatched.length}: ${unmatched.slice(0,3).join(', ')}`);
    }
    console.log(`  ${fixtureToDb.size} dopasowano do DB`);
    if (fixtureToDb.size === 0) continue;

    let oddsFixtures = [];
    try {
      oddsFixtures = await apiGetAllPages(`/odds?league=${league.apiId}&season=${leagueSeason}`);
    } catch (err) {
      console.error(`  /odds error: ${err.message}`);
      continue;
    }
    console.log(`  ${oddsFixtures.length} fixtures z kursami`);

    let leagueOdds = 0;
    const leagueMatchIds = new Set();

    for (const fixture of oddsFixtures) {
      const dbMatchId = fixtureToDb.get(fixture.fixture?.id);
      if (!dbMatchId) continue;

      for (const bk of (fixture.bookmakers || [])) {
        const bets = bk.bets || [];
        const homeWin = getBetVal(bets, 'Match Winner', 'Home');
        if (!homeWin) continue; // skip bookmakers without 1x2

        const knownBkMap = BOOKMAKERS.find(b => b.apiId === bk.id);
        const bkDbId   = knownBkMap ? knownBkMap.dbId : bk.id;
        const bkTitle  = knownBkMap ? knownBkMap.title : (bk.name || `Bookmaker ${bk.id}`);

        const draw    = getBetVal(bets, 'Match Winner', 'Draw');
        const awayWin = getBetVal(bets, 'Match Winner', 'Away');

        const ou15  = getOverUnder(bets, 'Goals Over/Under', '1.5');
        const ou25  = getOverUnder(bets, 'Goals Over/Under', '2.5');
        const ou35  = getOverUnder(bets, 'Goals Over/Under', '3.5');

        const bttsYes = getBetVal(bets, 'Both Teams Score', 'Yes');
        const bttsNo  = getBetVal(bets, 'Both Teams Score', 'No');

        const dc1x = getBetVal(bets, 'Double Chance', 'Home/Draw');
        const dcX2 = getBetVal(bets, 'Double Chance', 'Draw/Away');
        const dc12 = getBetVal(bets, 'Double Chance', 'Home/Away');

        const dnbHome = getBetVal(bets, 'Home/Away', 'Home');
        const dnbAway = getBetVal(bets, 'Home/Away', 'Away');

        const ah      = getAsianHandicap(bets);
        const corners = getLineMarket(bets, 'Corners Over Under', 9.5);
        const cards   = getLineMarket(bets, 'Cards Over/Under',   4.5);

        await db.query(
          `INSERT INTO odds
             (match_id, bookmaker_id, bookmaker_name,
              home_win, draw, away_win,
              over_15, under_15, over_25, under_25, over_35, under_35,
              btts_yes, btts_no,
              dc_1x, dc_x2, dc_12,
              dnb_home, dnb_away,
              handicap_line, handicap_home, handicap_away,
              corners_line, corners_over, corners_under,
              cards_line, cards_over, cards_under,
              updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,NOW())
           ON CONFLICT (match_id, bookmaker_id) DO UPDATE SET
             bookmaker_name  = EXCLUDED.bookmaker_name,
             home_win        = EXCLUDED.home_win,
             draw            = EXCLUDED.draw,
             away_win        = EXCLUDED.away_win,
             over_15         = EXCLUDED.over_15,
             under_15        = EXCLUDED.under_15,
             over_25         = EXCLUDED.over_25,
             under_25        = EXCLUDED.under_25,
             over_35         = EXCLUDED.over_35,
             under_35        = EXCLUDED.under_35,
             btts_yes        = EXCLUDED.btts_yes,
             btts_no         = EXCLUDED.btts_no,
             dc_1x           = EXCLUDED.dc_1x,
             dc_x2           = EXCLUDED.dc_x2,
             dc_12           = EXCLUDED.dc_12,
             dnb_home        = EXCLUDED.dnb_home,
             dnb_away        = EXCLUDED.dnb_away,
             handicap_line   = EXCLUDED.handicap_line,
             handicap_home   = EXCLUDED.handicap_home,
             handicap_away   = EXCLUDED.handicap_away,
             corners_line    = EXCLUDED.corners_line,
             corners_over    = EXCLUDED.corners_over,
             corners_under   = EXCLUDED.corners_under,
             cards_line      = EXCLUDED.cards_line,
             cards_over      = EXCLUDED.cards_over,
             cards_under     = EXCLUDED.cards_under,
             updated_at      = NOW()`,
          [dbMatchId, bkDbId, bkTitle,
           homeWin, draw, awayWin,
           ou15.over, ou15.under, ou25.over, ou25.under, ou35.over, ou35.under,
           bttsYes, bttsNo,
           dc1x, dcX2, dc12,
           dnbHome, dnbAway,
           ah.line, ah.home, ah.away,
           corners.line, corners.over, corners.under,
           cards.line, cards.over, cards.under]
        );
        leagueOdds++;
        leagueMatchIds.add(dbMatchId);
      }
    }

    totalOdds    += leagueOdds;
    totalMatches += leagueMatchIds.size;
    console.log(`  Zapisano ${leagueOdds} kursow dla ${leagueMatchIds.size} meczow`);
  }

  console.log(`\nGotowe! ${totalOdds} kursow dla ${totalMatches} meczow. Zapytan API: ${requestCount}`);
};

syncOdds()
  .then(() => process.exit(0))
  .catch(err => { console.error('syncOdds failed:', err.message); process.exit(1); });
