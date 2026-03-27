const { execSync } = require('child_process');
const path = require('path');

// Kolejność ma znaczenie: najpierw ligi/tabele, potem mecze, potem kursy
const scripts = [
  'syncLeagues',          // football-data.org: top 5 + drugie ligi + Eredivisie + Primeira Liga
  'syncLeaguesFallback',  // API-Football: Ekstraklasa, 1. Liga, Belgian Pro League
  'syncMatches',          // football-data.org: mecze dla lig z footballData.js
  'syncMatchesFallback',  // API-Football: mecze dla lig fallback
  'syncOdds',             // API-Football: kursy bukmacherskie
];

console.log('=== Meczyki – pełna synchronizacja danych ===\n');

for (const name of scripts) {
  console.log(`\n--- ${name} ---`);
  execSync(`node ${path.join(__dirname, name + '.js')}`, { stdio: 'inherit' });
}

console.log('\n=== Synchronizacja zakończona ===');
