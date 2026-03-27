const db = require('./src/config/db');

(async () => {
  const { rows: match } = await db.query(
    `SELECT m.id, m.home_team_id, m.away_team_id, ht.name AS home, awt.name AS away
     FROM matches m
     JOIN teams ht  ON m.home_team_id = ht.id
     JOIN teams awt ON m.away_team_id = awt.id
     WHERE m.status IN ('NS','TBD','PST') AND (ht.name ILIKE '%rayo%' OR ht.name ILIKE '%vallecano%')
     ORDER BY m.match_date LIMIT 3`
  );
  console.log('Match:', JSON.stringify(match, null, 2));

  if (!match.length) { process.exit(0); }
  const homeId = match[0].home_team_id;
  const awayId = match[0].away_team_id;

  for (const [label, tid] of [['HOME (Rayo)', homeId], ['AWAY (Elche)', awayId]]) {
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS played,
        ROUND(100.0 * SUM(CASE WHEN home_score > 0 AND away_score > 0 THEN 1 ELSE 0 END)
          / NULLIF(COUNT(*), 0), 0)::int AS btts_pct,
        ROUND(100.0 * SUM(CASE WHEN (home_score + away_score) > 1 THEN 1 ELSE 0 END)
          / NULLIF(COUNT(*), 0), 0)::int AS over15_pct
       FROM (
         SELECT * FROM matches
         WHERE (home_team_id = $1 OR away_team_id = $1) AND status = 'FT'
         ORDER BY match_date DESC LIMIT 10
       ) m`,
      [tid]
    );
    console.log(label, 'team_id=' + tid, JSON.stringify(rows[0]));
  }

  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
