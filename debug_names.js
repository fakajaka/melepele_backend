require('dotenv').config();
const axios  = require('axios');
const { Pool } = require('pg');
const p = new Pool({ connectionString: process.env.DATABASE_URL });

const NICKNAME_MAP = {
  'wolves': 'wolverhampton', 'manchester utd': 'manchester united',
};
const normalize = (name) => {
  let n = name.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\butd\b/g, 'united')
    .replace(/\b(fc|afc|cf|sc|cd|ac|as|ss|ssc|vfb|vfl|bv|sv|tsv|fsv|rb|rbl|1\.)\b/g, '')
    .replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  return NICKNAME_MAP[n] || n;
};
const namesMatch = (a, b) => {
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 5 && longer.startsWith(shorter);
};

const LEAGUES = [
  { key: 302, name: 'La Liga', from: '2025-07-01', to: '2026-06-30' },
  { key: 175, name: 'Bundesliga', from: '2025-07-01', to: '2026-06-30' },
  { key: 207, name: 'Serie A', from: '2025-07-01', to: '2026-06-30' },
  { key: 168, name: 'Ligue 1', from: '2025-07-01', to: '2026-06-30' },
];

(async () => {
  const { rows: dbMatches } = await p.query(
    "SELECT m.match_date, ht.name AS home_name, at.name AS away_name FROM matches m JOIN teams ht ON ht.id=m.home_team_id JOIN teams at ON at.id=m.away_team_id WHERE m.status='FT'"
  );
  const matchesByDate = new Map();
  for (const row of dbMatches) {
    const dateKey = row.match_date instanceof Date
      ? row.match_date.toISOString().slice(0, 10)
      : String(row.match_date).slice(0, 10);
    if (!matchesByDate.has(dateKey)) matchesByDate.set(dateKey, []);
    matchesByDate.get(dateKey).push({ homeNorm: normalize(row.home_name), awayNorm: normalize(row.away_name) });
  }

  for (const league of LEAGUES) {
    const { data } = await axios.get(
      `https://apiv2.allsportsapi.com/football/?met=Fixtures&leagueId=${league.key}&from=${league.from}&to=${league.to}&APIkey=${process.env.ALLSPORTS_API_KEY}`
    );
    const finished = (data.result || []).filter(f => f.event_status === 'Finished' && f.statistics?.length > 0);
    const noMatch = new Set();
    for (const f of finished) {
      const hn = normalize(f.event_home_team);
      const an = normalize(f.event_away_team);
      const candidates = [...(matchesByDate.get(f.event_date) || []),
                          ...(matchesByDate.get(f.event_date.replace(/(\d+)$/, d => String(+d-1).padStart(2,'0'))) || [])];
      const found = candidates.find(m => namesMatch(hn, m.homeNorm) && namesMatch(an, m.awayNorm));
      if (!found) {
        noMatch.add(`${f.event_home_team} (${hn}) vs ${f.event_away_team} (${an})`);
      }
    }
    console.log(`\n=== ${league.name} — niedopasowane (${noMatch.size}) ===`);
    [...noMatch].slice(0, 20).forEach(s => console.log(' ', s));
    await new Promise(r => setTimeout(r, 1100));
  }
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
