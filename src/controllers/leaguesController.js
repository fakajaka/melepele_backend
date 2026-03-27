const db = require('../config/db');

// GET /api/leagues
const getLeagues = async (req, res, next) => {
  try {
    const { rows } = await db.query(
      'SELECT * FROM leagues WHERE is_active = true ORDER BY id ASC'
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
};

// GET /api/leagues/:id/standings?season=2024
const getStandings = async (req, res, next) => {
  try {
    const leagueId = parseInt(req.params.id);
    if (isNaN(leagueId)) return res.status(400).json({ error: 'Invalid league id' });

    const season = parseInt(req.query.season) || parseInt(process.env.CURRENT_SEASON) || 2024;

    const { rows } = await db.query(
      `SELECT
         s.*,
         t.name     AS team_name,
         t.logo_url AS team_logo,
         t.api_id   AS team_api_id
       FROM standings s
       JOIN teams t ON s.team_id = t.id
       WHERE s.league_id = $1 AND s.season = $2
       ORDER BY s.rank ASC`,
      [leagueId, season]
    );

    res.json(rows);
  } catch (err) {
    next(err);
  }
};

// GET /api/leagues/:id/matches?season=2024&from=&to=&status=&round=&withStats=true
const getMatches = async (req, res, next) => {
  try {
    const leagueId = parseInt(req.params.id);
    if (isNaN(leagueId)) return res.status(400).json({ error: 'Invalid league id' });

    const season = parseInt(req.query.season) || parseInt(process.env.CURRENT_SEASON) || 2024;
    const { from, to, status, round } = req.query;
    const withStats = req.query.withStats === 'true';

    const statsSelect = withStats ? `,
        o.best_home, o.best_draw, o.best_away,
        o.best_over15, o.best_over25, o.best_btts,
        hs.h_avg_scored, hs.h_avg_conceded, hs.h_btts_pct, hs.h_form,
        ats.a_avg_scored, ats.a_avg_conceded, ats.a_btts_pct, ats.a_form` : '';

    const statsJoins = withStats ? `
      LEFT JOIN LATERAL (
        SELECT
          MAX(home_win)  AS best_home,
          MAX(draw)      AS best_draw,
          MAX(away_win)  AS best_away,
          MAX(over_15)   AS best_over15,
          MAX(over_25)   AS best_over25,
          MAX(btts_yes)  AS best_btts
        FROM odds WHERE match_id = m.id
      ) o ON true
      LEFT JOIN LATERAL (
        SELECT
          ROUND(AVG(CASE WHEN sub.home_team_id = m.home_team_id
            THEN sub.home_score::numeric ELSE sub.away_score::numeric END), 2) AS h_avg_scored,
          ROUND(AVG(CASE WHEN sub.home_team_id = m.home_team_id
            THEN sub.away_score::numeric ELSE sub.home_score::numeric END), 2) AS h_avg_conceded,
          ROUND(100.0 * SUM(CASE WHEN sub.home_score > 0 AND sub.away_score > 0
            THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 0)::int AS h_btts_pct,
          STRING_AGG(sub.res, '' ORDER BY sub.match_date DESC) AS h_form
        FROM (
          SELECT mx.match_date, mx.home_team_id, mx.away_team_id,
            mx.home_score, mx.away_score,
            CASE
              WHEN mx.home_team_id = m.home_team_id AND mx.home_score > mx.away_score THEN 'W'
              WHEN mx.home_team_id = m.home_team_id AND mx.home_score < mx.away_score THEN 'L'
              WHEN mx.away_team_id = m.home_team_id AND mx.away_score > mx.home_score THEN 'W'
              WHEN mx.away_team_id = m.home_team_id AND mx.away_score < mx.home_score THEN 'L'
              ELSE 'D'
            END AS res
          FROM matches mx
          WHERE (mx.home_team_id = m.home_team_id OR mx.away_team_id = m.home_team_id)
            AND mx.status = 'FT' AND mx.id != m.id
          ORDER BY mx.match_date DESC LIMIT 5
        ) sub
      ) hs ON true
      LEFT JOIN LATERAL (
        SELECT
          ROUND(AVG(CASE WHEN sub.home_team_id = m.away_team_id
            THEN sub.home_score::numeric ELSE sub.away_score::numeric END), 2) AS a_avg_scored,
          ROUND(AVG(CASE WHEN sub.home_team_id = m.away_team_id
            THEN sub.away_score::numeric ELSE sub.home_score::numeric END), 2) AS a_avg_conceded,
          ROUND(100.0 * SUM(CASE WHEN sub.home_score > 0 AND sub.away_score > 0
            THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 0)::int AS a_btts_pct,
          STRING_AGG(sub.res, '' ORDER BY sub.match_date DESC) AS a_form
        FROM (
          SELECT mx.match_date, mx.home_team_id, mx.away_team_id,
            mx.home_score, mx.away_score,
            CASE
              WHEN mx.home_team_id = m.away_team_id AND mx.home_score > mx.away_score THEN 'W'
              WHEN mx.home_team_id = m.away_team_id AND mx.home_score < mx.away_score THEN 'L'
              WHEN mx.away_team_id = m.away_team_id AND mx.away_score > mx.home_score THEN 'W'
              WHEN mx.away_team_id = m.away_team_id AND mx.away_score < mx.home_score THEN 'L'
              ELSE 'D'
            END AS res
          FROM matches mx
          WHERE (mx.home_team_id = m.away_team_id OR mx.away_team_id = m.away_team_id)
            AND mx.status = 'FT' AND mx.id != m.id
          ORDER BY mx.match_date DESC LIMIT 5
        ) sub
      ) ats ON true` : '';

    let query = `
      SELECT
        m.id, m.api_id, m.match_date, m.status, m.home_score, m.away_score,
        m.home_score_ht, m.away_score_ht, m.round, m.venue,
        ht.name     AS home_team_name,
        ht.logo_url AS home_team_logo,
        ht.api_id   AS home_team_api_id,
        at.name     AS away_team_name,
        at.logo_url AS away_team_logo,
        at.api_id   AS away_team_api_id
        ${statsSelect}
      FROM matches m
      JOIN teams ht ON m.home_team_id = ht.id
      JOIN teams at ON m.away_team_id = at.id
      ${statsJoins}
      WHERE m.league_id = $1
    `;
    // Only filter by season when no date range is given (date range already scopes results)
    const params = [leagueId];
    let idx = 2;

    if (!from && !to) {
      query += ` AND m.season = $${idx++}`;
      params.push(season);
    }

    if (from) { query += ` AND m.match_date >= $${idx++}`; params.push(from); }
    if (to)   { query += ` AND m.match_date <= $${idx++}`; params.push(to); }
    if (status) { query += ` AND m.status = $${idx++}`; params.push(status); }
    if (round)  { query += ` AND m.round ILIKE $${idx++}`; params.push(`%${round}%`); }

    query += ' ORDER BY m.match_date ASC';

    const { rows } = await db.query(query, params);
    res.json(rows);
  } catch (err) {
    next(err);
  }
};

module.exports = { getLeagues, getStandings, getMatches };
