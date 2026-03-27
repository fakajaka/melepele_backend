const db = require('../config/db');

// ── Obliczone statystyki drużyny z wyników historycznych ─────────────────────
// Liczymy z ostatnich `limit` meczów (domyślnie 10)
// Opcjonalnie filtruj tylko mecze u siebie (venue='home') lub na wyjeździe (venue='away')
const computeTeamStats = async (teamId, excludeMatchId, limit = 10, venue = null) => {
  let venueFilter = '';
  if (venue === 'home') venueFilter = 'AND home_team_id = $1';
  if (venue === 'away') venueFilter = 'AND away_team_id = $1';

  const { rows } = await db.query(
    `SELECT
       COUNT(*)::int                                                          AS played,
       SUM(CASE
         WHEN m.home_team_id = $1 AND m.home_score > m.away_score THEN 1
         WHEN m.away_team_id = $1 AND m.away_score > m.home_score THEN 1
         ELSE 0 END)::int                                                     AS wins,
       SUM(CASE
         WHEN m.home_score = m.away_score THEN 1 ELSE 0 END)::int            AS draws,
       SUM(CASE
         WHEN m.home_team_id = $1 AND m.home_score < m.away_score THEN 1
         WHEN m.away_team_id = $1 AND m.away_score < m.home_score THEN 1
         ELSE 0 END)::int                                                     AS losses,
       ROUND(AVG(CASE WHEN m.home_team_id = $1 THEN m.home_score
                      ELSE m.away_score END)::numeric, 2)                    AS avg_scored,
       ROUND(AVG(CASE WHEN m.home_team_id = $1 THEN m.away_score
                      ELSE m.home_score END)::numeric, 2)                    AS avg_conceded,
       SUM(CASE WHEN m.home_team_id = $1 THEN m.away_score
                ELSE m.home_score END)::int = 0                              AS clean_sheets,
       ROUND(100.0 * SUM(CASE
         WHEN m.home_score > 0 AND m.away_score > 0 THEN 1 ELSE 0 END)
         / NULLIF(COUNT(*), 0), 0)::int                                      AS btts_pct,
       ROUND(100.0 * SUM(CASE
         WHEN (m.home_score + m.away_score) > 2 THEN 1 ELSE 0 END)
         / NULLIF(COUNT(*), 0), 0)::int                                      AS over25_pct,
       ROUND(100.0 * SUM(CASE
         WHEN (m.home_score + m.away_score) < 3 THEN 1 ELSE 0 END)
         / NULLIF(COUNT(*), 0), 0)::int                                      AS under25_pct,
       SUM(m.home_score + m.away_score)::int                                 AS total_goals,
       SUM(CASE WHEN m.home_team_id = $1 THEN m.home_score
                ELSE m.away_score END)::int                                  AS total_scored,
       SUM(CASE WHEN m.home_team_id = $1 THEN m.away_score
                ELSE m.home_score END)::int                                  AS total_conceded,
       SUM(CASE WHEN m.home_team_id = $1 THEN m.away_score
                ELSE m.home_score END)::int = 0                              AS clean_sheet_count
     FROM (
       SELECT * FROM matches
       WHERE (home_team_id = $1 OR away_team_id = $1)
         AND status = 'FT'
         AND id != $2
         ${venueFilter}
       ORDER BY match_date DESC
       LIMIT $3
     ) m`,
    [teamId, excludeMatchId, limit]
  );

  // Liczba meczów bez straty gola
  const { rows: csRows } = await db.query(
    `SELECT COUNT(*)::int AS clean_sheets
     FROM (
       SELECT * FROM matches
       WHERE (home_team_id = $1 OR away_team_id = $1)
         AND status = 'FT' AND id != $2
         ${venueFilter}
       ORDER BY match_date DESC LIMIT $3
     ) m
     WHERE (m.home_team_id = $1 AND m.away_score = 0)
        OR (m.away_team_id = $1 AND m.home_score = 0)`,
    [teamId, excludeMatchId, limit]
  );

  const s = rows[0] || {};

  // Średnie ze statystyk meczowych (z match_statistics) — dla ostatnich `limit` meczów
  const { rows: msRows } = await db.query(
    `SELECT
       ROUND(AVG(ms.fouls)::numeric, 1)           AS avg_fouls,
       ROUND(AVG(ms.yellow_cards)::numeric, 2)    AS avg_yellow_cards,
       ROUND(AVG(ms.red_cards)::numeric, 2)       AS avg_red_cards,
       ROUND(AVG(ms.shots_total)::numeric, 1)     AS avg_shots,
       ROUND(AVG(ms.shots_on_target)::numeric, 1) AS avg_shots_on_target,
       ROUND(AVG(ms.corner_kicks)::numeric, 1)    AS avg_corners,
       ROUND(AVG(ms.ball_possession)::numeric, 0) AS avg_possession
     FROM (
       SELECT id FROM matches
       WHERE (home_team_id = $1 OR away_team_id = $1)
         AND status = 'FT' AND id != $2
         ${venueFilter}
       ORDER BY match_date DESC LIMIT $3
     ) recent
     JOIN match_statistics ms ON ms.match_id = recent.id AND ms.team_id = $1`,
    [teamId, excludeMatchId, limit]
  );
  const ms = msRows[0] || {};

  return {
    played:             s.played       ?? 0,
    wins:               s.wins         ?? 0,
    draws:              s.draws        ?? 0,
    losses:             s.losses       ?? 0,
    avg_scored:         parseFloat(s.avg_scored)   || 0,
    avg_conceded:       parseFloat(s.avg_conceded) || 0,
    clean_sheets:       csRows[0]?.clean_sheets    ?? 0,
    btts_pct:           s.btts_pct     ?? 0,
    over25_pct:         s.over25_pct   ?? 0,
    under25_pct:        s.under25_pct  ?? 0,
    total_scored:       s.total_scored   ?? 0,
    total_conceded:     s.total_conceded ?? 0,
    // Statystyki z allsports (avg z ostatnich meczów)
    avg_fouls:          parseFloat(ms.avg_fouls)           || null,
    avg_yellow_cards:   parseFloat(ms.avg_yellow_cards)    || null,
    avg_red_cards:      parseFloat(ms.avg_red_cards)       || null,
    avg_shots:          parseFloat(ms.avg_shots)           || null,
    avg_shots_on_target:parseFloat(ms.avg_shots_on_target) || null,
    avg_corners:        parseFloat(ms.avg_corners)         || null,
    avg_possession:     parseFloat(ms.avg_possession)      || null,
  };
};

// GET /api/matches/:id
// Zwraca: dane meczu + statystyki + forma obu drużyn (ost. 5) + H2H + kursy
const getMatch = async (req, res, next) => {
  try {
    const matchId = parseInt(req.params.id);
    if (isNaN(matchId)) return res.status(400).json({ error: 'Invalid match id' });

    // ── Podstawowe dane meczu ──────────────────────────────────────────────
    const { rows: matchRows } = await db.query(
      `SELECT
         m.*,
         l.name     AS league_name,
         l.logo_url AS league_logo,
         l.country  AS league_country,
         ht.id      AS home_team_id,
         ht.name    AS home_team_name,
         ht.logo_url AS home_team_logo,
         ht.api_id  AS home_team_api_id,
         at.id      AS away_team_id,
         at.name    AS away_team_name,
         at.logo_url AS away_team_logo,
         at.api_id  AS away_team_api_id
       FROM matches m
       JOIN leagues l  ON m.league_id    = l.id
       JOIN teams   ht ON m.home_team_id = ht.id
       JOIN teams   at ON m.away_team_id = at.id
       WHERE m.id = $1`,
      [matchId]
    );

    if (!matchRows.length) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const match = matchRows[0];

    // ── Statystyki meczu ──────────────────────────────────────────────────
    const { rows: statistics } = await db.query(
      `SELECT ms.*, t.name AS team_name, t.id AS team_db_id
       FROM match_statistics ms
       JOIN teams t ON ms.team_id = t.id
       WHERE ms.match_id = $1`,
      [matchId]
    );

    // ── Kursy bukmacherskie ───────────────────────────────────────────────
    const { rows: odds } = await db.query(
      'SELECT * FROM odds WHERE match_id = $1 ORDER BY bookmaker_name ASC',
      [matchId]
    );

    // ── Pomocnicze zapytanie na formę drużyny ─────────────────────────────
    const formQuery = `
      SELECT
        m.id, m.match_date, m.status, m.home_score, m.away_score, m.round,
        ht.name     AS home_team_name, ht.logo_url AS home_team_logo,
        at.name     AS away_team_name, at.logo_url AS away_team_logo,
        CASE
          WHEN m.home_team_id = $1 AND m.home_score > m.away_score THEN 'W'
          WHEN m.home_team_id = $1 AND m.home_score < m.away_score THEN 'L'
          WHEN m.away_team_id = $1 AND m.away_score > m.home_score THEN 'W'
          WHEN m.away_team_id = $1 AND m.away_score < m.home_score THEN 'L'
          ELSE 'D'
        END AS result
      FROM matches m
      JOIN teams ht ON m.home_team_id = ht.id
      JOIN teams at ON m.away_team_id = at.id
      WHERE (m.home_team_id = $1 OR m.away_team_id = $1)
        AND m.status = 'FT'
        AND m.id != $2
      ORDER BY m.match_date DESC
      LIMIT 10
    `;

    const [{ rows: homeForm }, { rows: awayForm }] = await Promise.all([
      db.query(formQuery, [match.home_team_id, matchId]),
      db.query(formQuery, [match.away_team_id, matchId]),
    ]);

    // ── Obliczone statystyki z historii wyników ───────────────────────────
    const [
      homeStats,      // ostatnie 10 meczów łącznie
      awayStats,
      homeStatsHome,  // ostatnie 10 meczów u siebie
      awayStatsAway,  // ostatnie 10 meczów na wyjeździe
    ] = await Promise.all([
      computeTeamStats(match.home_team_id, matchId, 10),
      computeTeamStats(match.away_team_id, matchId, 10),
      computeTeamStats(match.home_team_id, matchId, 10, 'home'),
      computeTeamStats(match.away_team_id, matchId, 10, 'away'),
    ]);

    // ── Historia bezpośrednich spotkań (H2H) ──────────────────────────────
    const { rows: h2h } = await db.query(
      `SELECT
         m.id, m.match_date, m.status, m.home_score, m.away_score,
         ht.name     AS home_team_name, ht.logo_url AS home_team_logo,
         at.name     AS away_team_name, at.logo_url AS away_team_logo,
         ms_h.shots_on_target  AS h_shots,
         ms_h.corner_kicks     AS h_corners,
         ms_h.ball_possession  AS h_possession,
         ms_h.yellow_cards     AS h_yellow,
         ms_h.red_cards        AS h_red,
         ms_a.shots_on_target  AS a_shots,
         ms_a.corner_kicks     AS a_corners,
         ms_a.ball_possession  AS a_possession,
         ms_a.yellow_cards     AS a_yellow,
         ms_a.red_cards        AS a_red
       FROM matches m
       JOIN teams ht ON m.home_team_id = ht.id
       JOIN teams at ON m.away_team_id = at.id
       LEFT JOIN match_statistics ms_h ON ms_h.match_id = m.id AND ms_h.team_id = m.home_team_id
       LEFT JOIN match_statistics ms_a ON ms_a.match_id = m.id AND ms_a.team_id = m.away_team_id
       WHERE (
           (m.home_team_id = $1 AND m.away_team_id = $2)
        OR (m.home_team_id = $2 AND m.away_team_id = $1)
       )
       AND m.status = 'FT'
       AND m.id != $3
       ORDER BY m.match_date DESC
       LIMIT 20`,
      [match.home_team_id, match.away_team_id, matchId]
    );

    res.json({
      match,
      statistics,
      odds,
      homeForm,
      awayForm,
      h2h,
      homeStats,
      awayStats,
      homeStatsHome,
      awayStatsAway,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = { getMatch };
