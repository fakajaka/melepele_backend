require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const axios = require('axios');

const API_KEY  = process.env.APISPORTS_KEY;
const BASE_URL = 'https://v3.football.api-sports.io';
const SEASON   = 2025;

async function apiGet(path) {
  const { data } = await axios.get(`${BASE_URL}${path}`, {
    headers: { 'x-apisports-key': API_KEY },
    timeout: 15000,
  });
  return data;
}

(async () => {
  // Step 1: Get unique league IDs from /odds/mapping (fixtures with odds)
  let allFixtures = [];
  const first = await apiGet(`/odds/mapping?page=1`);
  allFixtures = [...(first.response || [])];
  const totalPages = first.paging?.total || 1;
  console.log(`Łącznie stron: ${totalPages}, fixtures na stronie 1: ${first.response?.length}`);

  // Only fetch a few more pages to get a broader picture (API costs)
  for (let p = 2; p <= Math.min(totalPages, 5); p++) {
    const page = await apiGet(`/odds/mapping?page=${p}`);
    allFixtures.push(...(page.response || []));
    await new Promise(r => setTimeout(r, 300));
  }

  // Unique league IDs
  const leagueIds = [...new Set(allFixtures.map(f => f.league?.id).filter(Boolean))];
  console.log(`\nUnikalne ID lig z kursami (z ${allFixtures.length} fixtures, stron 1-${Math.min(totalPages,5)} z ${totalPages}):`);

  // Step 2: Look up names
  const { data: leaguesData } = await axios.get(`${BASE_URL}/leagues?season=${SEASON}`, {
    headers: { 'x-apisports-key': API_KEY },
    timeout: 15000,
  });
  const leagueMap = new Map();
  for (const entry of (leaguesData.response || [])) {
    leagueMap.set(entry.league?.id, { name: entry.league?.name, country: entry.country?.name });
  }

  const OUR_LEAGUES = new Set([39, 140, 78, 135, 61, 40, 141, 79, 136, 62, 88, 94, 144, 106, 107]);

  leagueIds.sort((a, b) => a - b).forEach(id => {
    const info = leagueMap.get(id) || {};
    const marker = OUR_LEAGUES.has(id) ? ' ✓ (nasza)' : '';
    console.log(`  [${String(id).padStart(4)}] ${info.name || '?'}  (${info.country || '?'})${marker}`);
  });

  // Step 3: Show which of OUR leagues are missing
  console.log('\n--- Brakujące ligi (nasze ligi bez kursów w mapping) ---');
  for (const id of OUR_LEAGUES) {
    if (!leagueIds.includes(id)) {
      const info = leagueMap.get(id) || {};
      console.log(`  BRAK  [${id}] ${info.name || '?'}  (${info.country || '?'})`);
    }
  }

})().catch(err => {
  console.error('Błąd:', err.response?.data || err.message);
  process.exit(1);
});

