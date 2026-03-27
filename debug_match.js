require('dotenv').config();
const { Pool } = require('pg');
const p = new Pool({ connectionString: process.env.DATABASE_URL });

p.query(
  "SELECT m.match_date::date AS md, m.match_date, ht.name AS home FROM matches m JOIN teams ht ON ht.id=m.home_team_id WHERE m.status='FT' ORDER BY m.match_date DESC LIMIT 3"
).then((r) => {
  r.rows.forEach((row) => {
    console.log('md:', row.md, '| type:', typeof row.md, '| as string:', String(row.md));
  });
  process.exit(0);
}).catch((e) => { console.error(e.message); process.exit(1); });
