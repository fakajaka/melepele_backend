const cron = require('node-cron');
const path = require('path');
const { execFile } = require('child_process');

const run = (scriptName) => {
  const scriptPath = path.join(__dirname, '../fetchers', `${scriptName}.js`);
  execFile('node', [scriptPath], (err, stdout, stderr) => {
    if (err) console.error(`[CRON][${scriptName}] ERROR:`, err.message);
    if (stdout) console.log(`[CRON][${scriptName}]`, stdout.trim());
    if (stderr) console.error(`[CRON][${scriptName}] STDERR:`, stderr.trim());
  });
};

// Codziennie o 02:00 – synchronizacja meczów i wyników
cron.schedule('0 2 * * *', () => {
  console.log('[CRON] Nightly match sync...');
  run('syncMatches');
});

// Codziennie o 03:00 – aktualizacja tabel ligowych
cron.schedule('0 3 * * *', () => {
  console.log('[CRON] Nightly league sync...');
  run('syncLeagues');
});

// Co 20 minut – kursy bukmacherskie dla nadchodzących meczów
cron.schedule('*/20 * * * *', () => {
  console.log('[CRON] Odds sync...');
  run('syncOdds');
});

console.log('[CRON] Scheduler aktywny. Zaplanowane zadania:');
console.log('  02:00 codziennie – syncMatches');
console.log('  03:00 codziennie – syncLeagues');
console.log('  co 20 minut      – syncOdds');
