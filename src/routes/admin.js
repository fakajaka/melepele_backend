const express = require('express');
const router = express.Router();
const path = require('path');
const { execFile } = require('child_process');
const axios = require('axios');
const db = require('../config/db');

const FETCHERS_DIR = path.join(__dirname, '../fetchers');

// Run a script and resolve with { ok, stdout, stderr }
function runScript(name) {
  return new Promise((resolve) => {
    const scriptPath = path.join(FETCHERS_DIR, `${name}.js`);
    execFile('node', [scriptPath], { timeout: 120_000 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        script: name,
        stdout: stdout?.trim() || '',
        stderr: stderr?.trim() || '',
        error: err?.message || null,
      });
    });
  });
}

// POST /api/admin/sync/odds
router.post('/sync/odds', async (req, res, next) => {
  try {
    const result = await runScript('syncOdds');
    res.json(result);
  } catch (err) { next(err); }
});

// POST /api/admin/sync/matches  (mecze + wyniki)
router.post('/sync/matches', async (req, res, next) => {
  try {
    const [r1, r2] = await Promise.all([
      runScript('syncMatches'),
      runScript('syncMatchesFallback'),
    ]);
    res.json({ ok: r1.ok && r2.ok, results: [r1, r2] });
  } catch (err) { next(err); }
});

// POST /api/admin/sync/leagues  (ligi + tabele)
router.post('/sync/leagues', async (req, res, next) => {
  try {
    const [r1, r2] = await Promise.all([
      runScript('syncLeagues'),
      runScript('syncLeaguesFallback'),
    ]);
    res.json({ ok: r1.ok && r2.ok, results: [r1, r2] });
  } catch (err) { next(err); }
});

// POST /api/admin/sync/all  (pełna synchronizacja)
router.post('/sync/all', async (req, res, next) => {
  try {
    // Run in sequence: leagues → matches → odds
    const r1 = await runScript('syncLeagues');
    const r2 = await runScript('syncLeaguesFallback');
    const r3 = await runScript('syncMatches');
    const r4 = await runScript('syncMatchesFallback');
    const r5 = await runScript('syncOdds');
    const results = [r1, r2, r3, r4, r5];
    res.json({ ok: results.every(r => r.ok), results });
  } catch (err) { next(err); }
});

const TEAM_ID_OFFSET = 10_000_000;

// ── Helpers do parsowania kursów (tożsame z syncOdds.js) ──────────────────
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
  return { over: over ? parseFloat(over.odd) : null, under: under ? parseFloat(under.odd) : null };
}
function getAsianHandicap(bets) {
  const bet = bets.find(b => b.name === 'Asian Handicap');
  if (!bet) return { line: null, home: null, away: null };
  const homeVals = bet.values
    .filter(v => v.value.startsWith('Home '))
    .map(v => { const m = v.value.match(/Home (.+)/); return m ? { point: parseFloat(m[1]), odd: parseFloat(v.odd) } : null; })
    .filter(x => x && !isNaN(x.point));
  if (!homeVals.length) return { line: null, home: null, away: null };
  const best = homeVals.reduce((a, b) => Math.abs(a.point) < Math.abs(b.point) ? a : b);
  const awayVals = bet.values
    .filter(v => v.value.startsWith('Away '))
    .map(v => { const m = v.value.match(/Away (.+)/); return m ? { point: parseFloat(m[1]), odd: parseFloat(v.odd) } : null; })
    .filter(x => x && !isNaN(x.point));
  const awayVal = awayVals.find(v => Math.abs(v.point - best.point) < 0.01);
  return { line: best.point, home: best.odd, away: awayVal?.odd ?? null };
}
function getLineMarket(bets, betName, preferredLine) {
  const bet = bets.find(b => b.name === betName);
  if (!bet) return { line: null, over: null, under: null };
  const lines = [...new Set(
    bet.values.map(v => { const m = v.value.match(/(\d+\.?\d*)/); return m ? parseFloat(m[1]) : null; }).filter(Boolean)
  )];
  if (!lines.length) return { line: null, over: null, under: null };
  const line = lines.includes(preferredLine) ? preferredLine : lines.sort((a, b) => Math.abs(a - preferredLine) - Math.abs(b - preferredLine))[0];
  const overV  = bet.values.find(v => v.value === `Over ${line}`);
  const underV = bet.values.find(v => v.value === `Under ${line}`);
  return { line, over: overV ? parseFloat(overV.odd) : null, under: underV ? parseFloat(underV.odd) : null };
}
const KNOWN_BOOKMAKERS = [
  { apiId: 8,  dbId: 1, title: 'Bet365'      },
  { apiId: 4,  dbId: 2, title: 'Pinnacle'     },
  { apiId: 7,  dbId: 3, title: 'William Hill' },
  { apiId: 2,  dbId: 4, title: 'Marathonbet'  },
  { apiId: 16, dbId: 5, title: 'Unibet'       },
];

const parseStat = (stats, type) => {
  const s = stats.find((x) => x.type === type);
  if (!s || s.value === null || s.value === undefined || s.value === '') return null;
  return parseInt(String(s.value).replace('%', ''), 10) || null;
};

// POST /api/admin/sync/match/:id  (statystyki + wynik konkretnego meczu z API-Football)
router.post('/sync/match/:id', async (req, res, next) => {
  try {
    const matchDbId = parseInt(req.params.id);
    if (isNaN(matchDbId)) return res.status(400).json({ error: 'Invalid match id' });

    // Pobierz mecz z DB
    const { rows: matchRows } = await db.query(
      `SELECT m.id, m.api_id, m.league_id, m.home_team_id, m.away_team_id,
              l.api_id AS league_api_id
       FROM matches m
       JOIN leagues l ON l.id = m.league_id
       WHERE m.id = $1`,
      [matchDbId]
    );

    if (!matchRows.length) return res.status(404).json({ error: 'Match not found' });

    const match = matchRows[0];

    // Obsługujemy tylko ligi API-Football (api_id < 0 w tabeli leagues)
    if (match.league_api_id >= 0) {
      return res.status(422).json({
        error: 'Synchronizacja pojedynczego meczu dostępna tylko dla lig API-Football',
      });
    }

    const API_KEY = process.env.APISPORTS_KEY;
    const BASE_URL = 'https://v3.football.api-sports.io';

    // Pobierz statystyki z API-Football
    const { data: statsData } = await axios.get(`${BASE_URL}/fixtures/statistics`, {
      params: { fixture: match.api_id },
      headers: { 'x-apisports-key': API_KEY },
      timeout: 15000,
    });

    const statsResponse = statsData.response || [];

    // Pobierz aktualne dane meczu (wynik, status)
    const { data: fixtureData } = await axios.get(`${BASE_URL}/fixtures`, {
      params: { id: match.api_id },
      headers: { 'x-apisports-key': API_KEY },
      timeout: 15000,
    });
    const fixture = fixtureData.response?.[0];

    // Zaktualizuj wynik / status w DB
    if (fixture) {
      const STATUS_MAP = { FT: 'FT', AET: 'AET', PEN: 'PEN', '1H': '1H', HT: 'HT', '2H': '2H', NS: 'NS', CANC: 'CANC', PST: 'PST' };
      const status = STATUS_MAP[fixture.fixture?.status?.short] || fixture.fixture?.status?.short || 'NS';
      await db.query(
        `UPDATE matches SET
           status        = $1,
           home_score    = $2,
           away_score    = $3,
           home_score_ht = $4,
           away_score_ht = $5,
           updated_at    = NOW()
         WHERE id = $6`,
        [
          status,
          fixture.goals?.home ?? null,
          fixture.goals?.away ?? null,
          fixture.score?.halftime?.home ?? null,
          fixture.score?.halftime?.away ?? null,
          matchDbId,
        ]
      );
    }

    if (!statsResponse.length) {
      return res.json({ ok: true, message: 'Brak statystyk w API (mecz może jeszcze nie być zakończony)', statsInserted: 0 });
    }

    let inserted = 0;
    for (const entry of statsResponse) {
      const apiTeamId = entry.team?.id;
      if (!apiTeamId) continue;

      const { rows: teamRows } = await db.query(
        'SELECT id FROM teams WHERE api_id = $1',
        [apiTeamId + TEAM_ID_OFFSET]
      );
      if (!teamRows.length) continue;

      const teamId = teamRows[0].id;
      const s = entry.statistics || [];

      await db.query(
        `INSERT INTO match_statistics
           (match_id, team_id,
            shots_on_target, shots_total, shots_blocked,
            fouls, corner_kicks, offsides, ball_possession,
            yellow_cards, red_cards, goalkeeper_saves,
            passes_total, passes_accurate, pass_accuracy)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (match_id, team_id) DO UPDATE SET
           shots_on_target  = EXCLUDED.shots_on_target,
           shots_total      = EXCLUDED.shots_total,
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
           pass_accuracy    = EXCLUDED.pass_accuracy`,
        [
          matchDbId, teamId,
          parseStat(s, 'Shots on Goal'),
          parseStat(s, 'Total Shots'),
          parseStat(s, 'Blocked Shots'),
          parseStat(s, 'Fouls'),
          parseStat(s, 'Corner Kicks'),
          parseStat(s, 'Offsides'),
          parseStat(s, 'Ball Possession'),
          parseStat(s, 'Yellow Cards'),
          parseStat(s, 'Red Cards'),
          parseStat(s, 'Goalkeeper Saves'),
          parseStat(s, 'Total passes'),
          parseStat(s, 'Passes accurate'),
          parseStat(s, 'Passes %'),
        ]
      );
      inserted++;
    }

    res.json({ ok: true, message: `Zsynchronizowano statystyki dla ${inserted} drużyn`, statsInserted: inserted });
  } catch (err) { next(err); }
});

// POST /api/admin/sync/match/:id/odds  (kursy dla konkretnego meczu)
router.post('/sync/match/:id/odds', async (req, res, next) => {
  try {
    const matchDbId = parseInt(req.params.id);
    if (isNaN(matchDbId)) return res.status(400).json({ error: 'Invalid match id' });

    const { rows: matchRows } = await db.query(
      'SELECT id, api_id FROM matches WHERE id = $1',
      [matchDbId]
    );
    if (!matchRows.length) return res.status(404).json({ error: 'Match not found' });

    const fixtureApiId = matchRows[0].api_id;
    if (!fixtureApiId) return res.status(422).json({ error: 'Brak api_id dla tego meczu' });

    const API_KEY = process.env.APISPORTS_KEY;
    const BASE_URL = 'https://v3.football.api-sports.io';

    const { data } = await axios.get(`${BASE_URL}/odds`, {
      params: { fixture: fixtureApiId },
      headers: { 'x-apisports-key': API_KEY },
      timeout: 15000,
    });

    const oddsFixtures = data.response || [];
    if (!oddsFixtures.length) {
      return res.json({ ok: true, message: 'Brak kursów w API dla tego meczu', inserted: 0 });
    }

    let inserted = 0;
    for (const fixture of oddsFixtures) {
      for (const bk of (fixture.bookmakers || [])) {
        const bets = bk.bets || [];
        const homeWin = getBetVal(bets, 'Match Winner', 'Home');
        if (!homeWin) continue;

        const knownBk   = KNOWN_BOOKMAKERS.find(b => b.apiId === bk.id);
        const bkDbId    = knownBk ? knownBk.dbId : bk.id;
        const bkTitle   = knownBk ? knownBk.title : (bk.name || `Bookmaker ${bk.id}`);

        const draw      = getBetVal(bets, 'Match Winner', 'Draw');
        const awayWin   = getBetVal(bets, 'Match Winner', 'Away');
        const ou15      = getOverUnder(bets, 'Goals Over/Under', '1.5');
        const ou25      = getOverUnder(bets, 'Goals Over/Under', '2.5');
        const ou35      = getOverUnder(bets, 'Goals Over/Under', '3.5');
        const bttsYes   = getBetVal(bets, 'Both Teams Score', 'Yes');
        const bttsNo    = getBetVal(bets, 'Both Teams Score', 'No');
        const dc1x      = getBetVal(bets, 'Double Chance', 'Home/Draw');
        const dcX2      = getBetVal(bets, 'Double Chance', 'Draw/Away');
        const dc12      = getBetVal(bets, 'Double Chance', 'Home/Away');
        const dnbHome   = getBetVal(bets, 'Home/Away', 'Home');
        const dnbAway   = getBetVal(bets, 'Home/Away', 'Away');
        const ah        = getAsianHandicap(bets);
        const corners   = getLineMarket(bets, 'Corners Over Under', 9.5);
        const cards     = getLineMarket(bets, 'Cards Over/Under', 4.5);

        await db.query(
          `INSERT INTO odds
             (match_id, bookmaker_id, bookmaker_name,
              home_win, draw, away_win,
              over_15, under_15, over_25, under_25, over_35, under_35,
              btts_yes, btts_no, dc_1x, dc_x2, dc_12,
              dnb_home, dnb_away,
              handicap_line, handicap_home, handicap_away,
              corners_line, corners_over, corners_under,
              cards_line, cards_over, cards_under,
              updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,NOW())
           ON CONFLICT (match_id, bookmaker_id) DO UPDATE SET
             home_win=EXCLUDED.home_win, draw=EXCLUDED.draw, away_win=EXCLUDED.away_win,
             over_15=EXCLUDED.over_15, under_15=EXCLUDED.under_15,
             over_25=EXCLUDED.over_25, under_25=EXCLUDED.under_25,
             over_35=EXCLUDED.over_35, under_35=EXCLUDED.under_35,
             btts_yes=EXCLUDED.btts_yes, btts_no=EXCLUDED.btts_no,
             dc_1x=EXCLUDED.dc_1x, dc_x2=EXCLUDED.dc_x2, dc_12=EXCLUDED.dc_12,
             dnb_home=EXCLUDED.dnb_home, dnb_away=EXCLUDED.dnb_away,
             handicap_line=EXCLUDED.handicap_line, handicap_home=EXCLUDED.handicap_home, handicap_away=EXCLUDED.handicap_away,
             corners_line=EXCLUDED.corners_line, corners_over=EXCLUDED.corners_over, corners_under=EXCLUDED.corners_under,
             cards_line=EXCLUDED.cards_line, cards_over=EXCLUDED.cards_over, cards_under=EXCLUDED.cards_under,
             updated_at=NOW()`,
          [matchDbId, bkDbId, bkTitle,
           homeWin, draw, awayWin,
           ou15.over, ou15.under, ou25.over, ou25.under, ou35.over, ou35.under,
           bttsYes, bttsNo, dc1x, dcX2, dc12,
           dnbHome, dnbAway,
           ah.line, ah.home, ah.away,
           corners.line, corners.over, corners.under,
           cards.line, cards.over, cards.under]
        );
        inserted++;
      }
    }

    res.json({ ok: true, message: `Zsynchronizowano kursy: ${inserted} bukmacherów`, inserted });
  } catch (err) { next(err); }
});

// POST /api/admin/sync/league/:id/matches  (pobierz/odśwież mecze całej ligi)
router.post('/sync/league/:id/matches', async (req, res, next) => {
  try {
    const leagueDbId = parseInt(req.params.id);
    if (isNaN(leagueDbId)) return res.status(400).json({ error: 'Invalid league id' });

    const { rows: lRows } = await db.query(
      'SELECT id, api_id, current_season FROM leagues WHERE id = $1', [leagueDbId]
    );
    if (!lRows.length) return res.status(404).json({ error: 'League not found' });
    // football-data.org leagues have IDs >= 1000 (e.g. 2014, 2021); API-Football IDs are < 1000 or negative
    if (lRows[0].api_id >= 1000) return res.status(422).json({ error: 'Sync dostępny tylko dla lig API-Football' });

    // Handle both old positive IDs (e.g. 140) and new negative convention (e.g. -140)
    const leagueApiId = lRows[0].api_id < 0 ? -(lRows[0].api_id) : lRows[0].api_id;
    const season = req.body?.season
      ? parseInt(req.body.season)
      : (lRows[0].current_season || parseInt(process.env.CURRENT_SEASON) || 2025);

    const API_KEY  = process.env.APISPORTS_KEY;
    const BASE_URL = 'https://v3.football.api-sports.io';

    const { data } = await axios.get(`${BASE_URL}/fixtures`, {
      params:  { league: leagueApiId, season },
      headers: { 'x-apisports-key': API_KEY },
      timeout: 30000,
    });

    const fixtures = data.response || [];
    if (!fixtures.length) {
      return res.json({ ok: true, message: 'Brak meczów w API dla tej ligi/sezonu', saved: 0 });
    }

    const STATUS_MAP = {
      NS:'NS', TBD:'NS', '1H':'1H', HT:'HT', '2H':'2H',
      ET:'ET', BT:'BT', P:'PEN', SUSP:'SUSP', INT:'INT',
      FT:'FT', AET:'FT', PEN:'FT', ABD:'ABD', AWD:'FT',
      WO:'FT', CANC:'CANC', PST:'PST', LIVE:'1H',
    };

    let saved = 0;
    for (const f of fixtures) {
      try {
        const upsertTeam = async (team) => {
          if (!team?.id) return null;
          const { rows } = await db.query(
            `INSERT INTO teams (api_id, name, short_name, logo_url)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (api_id) DO UPDATE SET name=EXCLUDED.name, logo_url=EXCLUDED.logo_url
             RETURNING id`,
            [team.id + TEAM_ID_OFFSET, team.name, null, team.logo || null]
          );
          return rows[0].id;
        };

        const homeDbId  = await upsertTeam(f.teams?.home);
        const awayDbId  = await upsertTeam(f.teams?.away);
        if (!homeDbId || !awayDbId) continue;

        const status    = STATUS_MAP[f.fixture?.status?.short] || 'NS';
        const matchDate = f.fixture?.date || null;
        const apiId     = f.fixture?.id;
        const round     = f.league?.round || null;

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
             round         = EXCLUDED.round,
             updated_at    = NOW()`,
          [apiId, leagueDbId, season, homeDbId, awayDbId,
           matchDate, status,
           f.goals?.home ?? null, f.goals?.away ?? null,
           f.score?.halftime?.home ?? null, f.score?.halftime?.away ?? null,
           round]
        );
        saved++;
      } catch (e) {
        console.error(`Match insert error fixture ${f.fixture?.id}:`, e.message);
      }
    }

    res.json({ ok: true, message: `Zsynchronizowano mecze: ${saved} z ${fixtures.length}`, saved, total: fixtures.length });
  } catch (err) { next(err); }
});

// POST /api/admin/sync/league/:id/stats  (statystyki dla całej ligi – brakujące lub niepełne)
router.post('/sync/league/:id/stats', async (req, res, next) => {
  try {
    const leagueDbId = parseInt(req.params.id);
    if (isNaN(leagueDbId)) return res.status(400).json({ error: 'Invalid league id' });

    const { rows: lRows } = await db.query(
      'SELECT id, api_id, current_season FROM leagues WHERE id = $1', [leagueDbId]
    );
    if (!lRows.length) return res.status(404).json({ error: 'League not found' });
    if (lRows[0].api_id >= 1000) return res.status(422).json({ error: 'Sync dostępny tylko dla lig API-Football' });

    // Mecze od początku sezonu:
    //   a) zakończone (FT/AET/PEN) ale z brakującymi/niepełnymi statystykami (<2 rekordy)
    //   b) LUB: data już minęła a status nie jest jeszcze finalny (mogły się właśnie skończyć)
    const season = lRows[0].current_season || parseInt(process.env.CURRENT_SEASON) || 2025;
    const seasonStart = `${season}-07-01`;
    const now = new Date().toISOString();
    const { rows: matchRows } = await db.query(
      `SELECT m.id, m.api_id, m.status
       FROM matches m
       LEFT JOIN match_statistics ms ON ms.match_id = m.id
       WHERE m.league_id = $1
         AND m.api_id IS NOT NULL
         AND m.match_date >= $2
         AND (
           -- zakończone z brakującymi/niepełnymi statystykami
           (m.status IN ('FT','AET','PEN'))
           OR
           -- data minęła ale status nie jest finalny (właśnie się skończyły)
           (m.match_date < $3 AND m.status NOT IN ('FT','AET','PEN','CANC'))
         )
       GROUP BY m.id, m.api_id, m.status
       HAVING
         m.status NOT IN ('FT','AET','PEN')   -- niefinalne → zawsze pobierz status
         OR COUNT(ms.id) < 2                  -- finalne ale brak statystyk
       ORDER BY m.match_date DESC`,
      [leagueDbId, seasonStart, now]
    );

    if (!matchRows.length) {
      return res.json({ ok: true, message: 'Wszystkie mecze mają już kompletne statystyki', inserted: 0 });
    }

    const API_KEY  = process.env.APISPORTS_KEY;
    const BASE_URL = 'https://v3.football.api-sports.io';
    const delay    = ms => new Promise(r => setTimeout(r, ms));
    const FINAL_STATUSES = new Set(['FT', 'AET', 'PEN']);
    const STATUS_MAP = { FT:'FT', AET:'AET', PEN:'PEN', '1H':'1H', HT:'HT', '2H':'2H', NS:'NS', CANC:'CANC', PST:'PST' };

    let totalInserted = 0;
    for (let i = 0; i < matchRows.length; i++) {
      const match = matchRows[i];
      try {
        let currentStatus = match.status;

        // Dla meczów bez finalnego statusu — aktualizuj wynik/status najpierw
        if (!FINAL_STATUSES.has(currentStatus)) {
          const { data: fixtureData } = await axios.get(`${BASE_URL}/fixtures`, {
            params:  { id: match.api_id },
            headers: { 'x-apisports-key': API_KEY },
            timeout: 10000,
          });
          const fixture = fixtureData.response?.[0];
          if (fixture) {
            currentStatus = STATUS_MAP[fixture.fixture?.status?.short] || fixture.fixture?.status?.short || currentStatus;
            await db.query(
              `UPDATE matches SET status=$1, home_score=$2, away_score=$3,
                 home_score_ht=$4, away_score_ht=$5, updated_at=NOW() WHERE id=$6`,
              [currentStatus,
               fixture.goals?.home ?? null, fixture.goals?.away ?? null,
               fixture.score?.halftime?.home ?? null, fixture.score?.halftime?.away ?? null,
               match.id]
            );
          }
        }

        // Statystyki tylko dla zakończonych meczów
        if (!FINAL_STATUSES.has(currentStatus)) continue;

        const { data: statsData } = await axios.get(`${BASE_URL}/fixtures/statistics`, {
          params:  { fixture: match.api_id },
          headers: { 'x-apisports-key': API_KEY },
          timeout: 10000,
        });
        for (const entry of (statsData.response || [])) {
          const apiTeamId = entry.team?.id;
          if (!apiTeamId) continue;
          const { rows: teamRows } = await db.query(
            'SELECT id FROM teams WHERE api_id = $1', [apiTeamId + TEAM_ID_OFFSET]
          );
          if (!teamRows.length) continue;
          const s = entry.statistics || [];
          await db.query(
            `INSERT INTO match_statistics
               (match_id, team_id, shots_on_target, shots_total, shots_blocked,
                fouls, corner_kicks, offsides, ball_possession,
                yellow_cards, red_cards, goalkeeper_saves,
                passes_total, passes_accurate, pass_accuracy)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
             ON CONFLICT (match_id, team_id) DO UPDATE SET
               shots_on_target=EXCLUDED.shots_on_target, shots_total=EXCLUDED.shots_total,
               shots_blocked=EXCLUDED.shots_blocked, fouls=EXCLUDED.fouls,
               corner_kicks=EXCLUDED.corner_kicks, offsides=EXCLUDED.offsides,
               ball_possession=EXCLUDED.ball_possession, yellow_cards=EXCLUDED.yellow_cards,
               red_cards=EXCLUDED.red_cards, goalkeeper_saves=EXCLUDED.goalkeeper_saves,
               passes_total=EXCLUDED.passes_total, passes_accurate=EXCLUDED.passes_accurate,
               pass_accuracy=EXCLUDED.pass_accuracy`,
            [match.id, teamRows[0].id,
             parseStat(s, 'Shots on Goal'), parseStat(s, 'Total Shots'), parseStat(s, 'Blocked Shots'),
             parseStat(s, 'Fouls'), parseStat(s, 'Corner Kicks'), parseStat(s, 'Offsides'),
             parseStat(s, 'Ball Possession'), parseStat(s, 'Yellow Cards'), parseStat(s, 'Red Cards'),
             parseStat(s, 'Goalkeeper Saves'), parseStat(s, 'Total passes'),
             parseStat(s, 'Passes accurate'), parseStat(s, 'Passes %')]
          );
          totalInserted++;
        }
      } catch (e) {
        console.error(`Stats error match ${match.id}:`, e.message);
      }
      if ((i + 1) % 5 === 0) await delay(500);
    }

    res.json({
      ok: true,
      message: `Zsynchronizowano statystyki: ${matchRows.length} meczów, ${totalInserted} rekordów`,
      matches: matchRows.length,
      inserted: totalInserted,
    });
  } catch (err) { next(err); }
});

// POST /api/admin/sync/league/:id/odds  (kursy dla nadchodzących meczów ligi)
router.post('/sync/league/:id/odds', async (req, res, next) => {
  try {
    const leagueDbId = parseInt(req.params.id);
    if (isNaN(leagueDbId)) return res.status(400).json({ error: 'Invalid league id' });

    const { rows: lRows } = await db.query('SELECT id, api_id FROM leagues WHERE id = $1', [leagueDbId]);
    if (!lRows.length) return res.status(404).json({ error: 'League not found' });
    if (lRows[0].api_id >= 1000) return res.status(422).json({ error: 'Sync dostępny tylko dla lig API-Football' });

    // Nadchodzące mecze (max 30 dni do przodu)
    const fromDate = new Date().toISOString();
    const toDate   = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const { rows: matchRows } = await db.query(
      `SELECT id, api_id FROM matches
       WHERE league_id = $1
         AND status IN ('NS','PST','TBD')
         AND api_id IS NOT NULL
         AND match_date >= $2
         AND match_date <= $3
       ORDER BY match_date ASC`,
      [leagueDbId, fromDate, toDate]
    );

    if (!matchRows.length) {
      return res.json({ ok: true, message: 'Brak nadchodzących meczów w ciągu 30 dni', inserted: 0 });
    }

    const API_KEY  = process.env.APISPORTS_KEY;
    const BASE_URL = 'https://v3.football.api-sports.io';
    const delay    = ms => new Promise(r => setTimeout(r, ms));

    let totalInserted = 0;
    for (let i = 0; i < matchRows.length; i++) {
      const match = matchRows[i];
      try {
        const { data } = await axios.get(`${BASE_URL}/odds`, {
          params:  { fixture: match.api_id },
          headers: { 'x-apisports-key': API_KEY },
          timeout: 10000,
        });
        for (const fixture of (data.response || [])) {
          for (const bk of (fixture.bookmakers || [])) {
            const bets    = bk.bets || [];
            const homeWin = getBetVal(bets, 'Match Winner', 'Home');
            if (!homeWin) continue;

            const knownBk = KNOWN_BOOKMAKERS.find(b => b.apiId === bk.id);
            const bkDbId  = knownBk ? knownBk.dbId : bk.id;
            const bkTitle = knownBk ? knownBk.title : (bk.name || `Bookmaker ${bk.id}`);

            const draw    = getBetVal(bets, 'Match Winner', 'Draw');
            const awayWin = getBetVal(bets, 'Match Winner', 'Away');
            const ou15    = getOverUnder(bets, 'Goals Over/Under', '1.5');
            const ou25    = getOverUnder(bets, 'Goals Over/Under', '2.5');
            const ou35    = getOverUnder(bets, 'Goals Over/Under', '3.5');
            const bttsYes = getBetVal(bets, 'Both Teams Score', 'Yes');
            const bttsNo  = getBetVal(bets, 'Both Teams Score', 'No');
            const dc1x    = getBetVal(bets, 'Double Chance', 'Home/Draw');
            const dcX2    = getBetVal(bets, 'Double Chance', 'Draw/Away');
            const dc12    = getBetVal(bets, 'Double Chance', 'Home/Away');
            const dnbHome = getBetVal(bets, 'Home/Away', 'Home');
            const dnbAway = getBetVal(bets, 'Home/Away', 'Away');
            const ah      = getAsianHandicap(bets);
            const corners = getLineMarket(bets, 'Corners Over Under', 9.5);
            const cards   = getLineMarket(bets, 'Cards Over/Under', 4.5);

            await db.query(
              `INSERT INTO odds
                 (match_id, bookmaker_id, bookmaker_name,
                  home_win, draw, away_win,
                  over_15, under_15, over_25, under_25, over_35, under_35,
                  btts_yes, btts_no, dc_1x, dc_x2, dc_12,
                  dnb_home, dnb_away,
                  handicap_line, handicap_home, handicap_away,
                  corners_line, corners_over, corners_under,
                  cards_line, cards_over, cards_under,
                  updated_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,NOW())
               ON CONFLICT (match_id, bookmaker_id) DO UPDATE SET
                 home_win=EXCLUDED.home_win, draw=EXCLUDED.draw, away_win=EXCLUDED.away_win,
                 over_15=EXCLUDED.over_15, under_15=EXCLUDED.under_15,
                 over_25=EXCLUDED.over_25, under_25=EXCLUDED.under_25,
                 over_35=EXCLUDED.over_35, under_35=EXCLUDED.under_35,
                 btts_yes=EXCLUDED.btts_yes, btts_no=EXCLUDED.btts_no,
                 dc_1x=EXCLUDED.dc_1x, dc_x2=EXCLUDED.dc_x2, dc_12=EXCLUDED.dc_12,
                 dnb_home=EXCLUDED.dnb_home, dnb_away=EXCLUDED.dnb_away,
                 handicap_line=EXCLUDED.handicap_line, handicap_home=EXCLUDED.handicap_home,
                 handicap_away=EXCLUDED.handicap_away,
                 corners_line=EXCLUDED.corners_line, corners_over=EXCLUDED.corners_over,
                 corners_under=EXCLUDED.corners_under,
                 cards_line=EXCLUDED.cards_line, cards_over=EXCLUDED.cards_over,
                 cards_under=EXCLUDED.cards_under, updated_at=NOW()`,
              [match.id, bkDbId, bkTitle,
               homeWin, draw, awayWin,
               ou15.over, ou15.under, ou25.over, ou25.under, ou35.over, ou35.under,
               bttsYes, bttsNo, dc1x, dcX2, dc12, dnbHome, dnbAway,
               ah.line, ah.home, ah.away,
               corners.line, corners.over, corners.under,
               cards.line, cards.over, cards.under]
            );
            totalInserted++;
          }
        }
      } catch (e) {
        console.error(`Odds error match ${match.id}:`, e.message);
      }
      if ((i + 1) % 5 === 0) await delay(500);
    }

    res.json({
      ok: true,
      message: `Zsynchronizowano kursy: ${matchRows.length} meczów, ${totalInserted} rekordów`,
      matches: matchRows.length,
      inserted: totalInserted,
    });
  } catch (err) { next(err); }
});

module.exports = router;
