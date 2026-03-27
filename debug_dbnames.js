require('dotenv').config();
const { Pool } = require('pg');
const p = new Pool({ connectionString: process.env.DATABASE_URL });

// Same normalize as syncStats.js (without NICKNAME_MAP for now)
const normalize = (name) =>
  name.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\butd\b/g, 'united')
    .replace(/\b(fc|afc|cf|sc|cd|ac|as|ss|ssc|vfb|vfl|bv|sv|tsv|fsv|rb|rbl|1\.)\b/g, '')
    .replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

p.query(`
  SELECT DISTINCT l.name AS league, t.name AS team_name, normalize_check.norm
  FROM teams t
  JOIN matches m ON (m.home_team_id = t.id OR m.away_team_id = t.id)
  JOIN leagues l ON l.id = m.league_id
  CROSS JOIN LATERAL (SELECT
    regexp_replace(
      regexp_replace(
        lower(unaccent(t.name)),
        '\\m(fc|afc|cf|sc|cd|ac|as|ss|ssc|vfb|vfl|bv|sv|tsv|fsv|rb|rbl)\\M', '', 'g'),
      '[^a-z0-9 ]', '', 'g')
    AS norm
  ) normalize_check
  WHERE l.name IN ('La Liga', 'Bundesliga', 'Serie A', 'Ligue 1')
  ORDER BY l.name, t.name
`).then(r => {
  // Just use JS normalize since unaccent might not be installed
  p.query(`
    SELECT DISTINCT l.name AS league, t.name AS team_name
    FROM teams t
    JOIN matches m ON (m.home_team_id = t.id OR m.away_team_id = t.id)
    JOIN leagues l ON l.id = m.league_id
    WHERE l.name IN ('La Liga', 'Bundesliga', 'Serie A', 'Ligue 1')
    ORDER BY l.name, t.name
  `).then(r2 => {
    let currentLeague = '';
    for (const row of r2.rows) {
      if (row.league !== currentLeague) {
        currentLeague = row.league;
        console.log(`\n=== ${currentLeague} ===`);
      }
      console.log(`  ${row.team_name} -> [${normalize(row.team_name)}]`);
    }
    process.exit(0);
  });
}).catch(() => {
  p.query(`
    SELECT DISTINCT l.name AS league, t.name AS team_name
    FROM teams t
    JOIN matches m ON (m.home_team_id = t.id OR m.away_team_id = t.id)
    JOIN leagues l ON l.id = m.league_id
    WHERE l.name IN ('La Liga', 'Bundesliga', 'Serie A', 'Ligue 1')
    ORDER BY l.name, t.name
  `).then(r2 => {
    let currentLeague = '';
    for (const row of r2.rows) {
      if (row.league !== currentLeague) {
        currentLeague = row.league;
        console.log(`\n=== ${currentLeague} ===`);
      }
      console.log(`  ${row.team_name} -> [${normalize(row.team_name)}]`);
    }
    process.exit(0);
  }).catch(e => { console.error(e.message); process.exit(1); });
});
