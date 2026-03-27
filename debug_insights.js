const db = require('./src/config/db');

const MIN_PROB = 0.65;
const MAX_EVENTS = 60;
const MAX_PER_MATCH = 10;

(async () => {
  const days = 14;

  const { rows } = await db.query(`
    WITH upcoming AS (
      SELECT
        m.id, m.home_team_id, m.away_team_id, m.match_date,
        l.id AS league_id, l.name AS league_name, l.logo_url AS league_logo,
        ht.name AS home_team, ht.logo_url AS home_logo,
        awt.name AS away_team, awt.logo_url AS away_logo,
        MAX(NULLIF(o.over_15::float,  0)) AS best_o15,
        MAX(NULLIF(o.btts_yes::float, 0)) AS best_by
      FROM matches m
      JOIN teams ht ON m.home_team_id = ht.id
      JOIN teams awt ON m.away_team_id = awt.id
      JOIN leagues l ON m.league_id = l.id
      LEFT JOIN odds o ON o.match_id = m.id
      WHERE m.status IN ('NS','TBD','PST')
        AND m.match_date >= NOW()
        AND m.match_date <= NOW() + make_interval(days => $1)
      GROUP BY m.id, m.home_team_id, m.away_team_id,
               l.id, l.name, l.logo_url,
               ht.name, ht.logo_url, awt.name, awt.logo_url
    ),
    all_team_ids AS (
      SELECT DISTINCT home_team_id AS tid FROM upcoming
      UNION
      SELECT DISTINCT away_team_id FROM upcoming
    ),
    team_stats AS (
      SELECT
        tl.tid,
        ROUND(100.0 * SUM(CASE WHEN m.home_score > 0 AND m.away_score > 0 THEN 1 ELSE 0 END)
              / NULLIF(COUNT(*), 0), 0)::int  AS btts_pct,
        ROUND(100.0 * SUM(CASE WHEN (m.home_score + m.away_score) > 1 THEN 1 ELSE 0 END)
              / NULLIF(COUNT(*), 0), 0)::int  AS over15_pct,
        COUNT(*)::int AS played
      FROM all_team_ids tl
      CROSS JOIN LATERAL (
        SELECT * FROM matches
        WHERE (home_team_id = tl.tid OR away_team_id = tl.tid)
          AND status = 'FT'
        ORDER BY match_date DESC
        LIMIT 10
      ) m
      GROUP BY tl.tid
    )
    SELECT
      u.id, u.home_team, u.away_team,
      hs.btts_pct AS home_btts_pct, aws.btts_pct AS away_btts_pct,
      hs.over15_pct AS home_over15_pct, aws.over15_pct AS away_over15_pct,
      hs.played AS home_played, aws.played AS away_played,
      u.best_o15, u.best_by
    FROM upcoming u
    LEFT JOIN team_stats hs  ON hs.tid = u.home_team_id
    LEFT JOIN team_stats aws ON aws.tid = u.away_team_id
    WHERE (u.home_team ILIKE '%rayo%' OR u.home_team ILIKE '%vallecano%')
    ORDER BY u.match_date LIMIT 3
  `, [days]);

  console.log('Rayo match stats:');
  for (const r of rows) {
    const combined = (a, b) => (((a ?? 0) + (b ?? 0)) / 2) / 100;
    const pBtts = combined(r.home_btts_pct, r.away_btts_pct);
    const pO15 = combined(r.home_over15_pct, r.away_over15_pct);
    console.log(`  ${r.home_team} vs ${r.away_team}`);
    console.log(`    home_btts=${r.home_btts_pct} away_btts=${r.away_btts_pct} pBtts=${pBtts} (>= ${MIN_PROB}? ${pBtts >= MIN_PROB})`);
    console.log(`    home_o15=${r.home_over15_pct} away_o15=${r.away_over15_pct} pO15=${pO15} (>= ${MIN_PROB}? ${pO15 >= MIN_PROB})`);
    console.log(`    home_played=${r.home_played} away_played=${r.away_played}`);
    console.log(`    best_by=${r.best_by} best_o15=${r.best_o15}`);
  }

  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
