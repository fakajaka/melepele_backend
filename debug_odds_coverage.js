require('dotenv').config();
const db = require('./src/config/db');

(async () => {
  const { rows } = await db.query(`
    SELECT 
      l.name AS league,
      COUNT(m.id)::int AS fixtures,
      COUNT(o.id)::int AS with_odds,
      (COUNT(m.id) - COUNT(o.id))::int AS missing_odds
    FROM matches m
    JOIN leagues l ON l.id = m.league_id
    LEFT JOIN odds o ON o.match_id = m.id
    WHERE m.status IN ('NS','TBD','PST')
      AND m.match_date >= NOW()
      AND m.match_date <= NOW() + INTERVAL '21 days'
    GROUP BY l.name
    ORDER BY missing_odds DESC, fixtures DESC
  `);

  console.log('\nLigi — pokrycie kursami (następne 21 dni)\n');
  console.log('Brak kursów | Z kursami | Łącznie | Liga');
  console.log('----------- | --------- | ------- | ----');
  rows.forEach(r => {
    const pct = r.fixtures > 0 ? Math.round((r.with_odds / r.fixtures) * 100) : 0;
    console.log(`${String(r.missing_odds).padStart(11)} | ${String(r.with_odds).padStart(9)} | ${String(r.fixtures).padStart(7)} | ${r.league}  (${pct}%)`);
  });

  await db.end();
})();
