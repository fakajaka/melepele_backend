/**
 * syncStatsFallback.js
 *
 * Pobiera statystyki meczów (rzuty rożne, strzały, posiadanie itp.)
 * dla lig synchronizowanych przez API-Football (api_id < 0 w tabeli leagues).
 *
 * Uruchomienie:
 *   node src/fetchers/syncStatsFallback.js
 *   node src/fetchers/syncStatsFallback.js --missing   (tylko bez statystyk)
 *   node src/fetchers/syncStatsFallback.js --all       (nadpisz istniejące)
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const db    = require('../config/db');
const axios = require('axios');

const API_KEY  = process.env.APISPORTS_KEY;
const BASE_URL = 'https://v3.football.api-sports.io';

// Offset drużyn z API-Football (unika kolizji z football-data.org)
const TEAM_ID_OFFSET = 10_000_000;

const FORCE_ALL = process.argv.includes('--all');
const ONLY_MISSING = !FORCE_ALL; // domyślnie tylko brakujące

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function apiGet(path, params = {}) {
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE_URL}${path}${qs ? '?' + qs : ''}`;
  const { data } = await axios.get(url, {
    headers: { 'x-apisports-key': API_KEY },
    timeout: 15000,
  });
  return data.response || [];
}

const parseStat = (stats, type) => {
  const s = stats.find((x) => x.type === type);
  if (!s || s.value === null || s.value === undefined || s.value === '') return null;
  return parseInt(String(s.value).replace('%', ''), 10) || null;
};

async function main() {
  console.log('=== syncStatsFallback – statystyki meczów (API-Football) ===\n');

  // Pobierz zakończone mecze z lig API-Football (api_id < 0)
  const missingClause = ONLY_MISSING
    ? `AND NOT EXISTS (
         SELECT 1 FROM match_statistics ms WHERE ms.match_id = m.id
       )`
    : '';

  const { rows: matches } = await db.query(`
    SELECT m.id, m.api_id, m.home_team_id, m.away_team_id,
           l.name AS league_name
    FROM matches m
    JOIN leagues l ON l.id = m.league_id
    WHERE l.api_id < 0
      AND m.status = 'FT'
      AND m.api_id IS NOT NULL
      ${missingClause}
    ORDER BY m.match_date DESC
  `);

  console.log(`Znaleziono ${matches.length} meczów do przetworzenia.\n`);

  let ok = 0, skipped = 0, errors = 0;

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];

    try {
      process.stdout.write(
        `[${i + 1}/${matches.length}] fixture=${match.api_id} (${match.league_name})... `
      );

      const statsResponse = await apiGet('/fixtures/statistics', { fixture: match.api_id });

      if (!statsResponse || statsResponse.length === 0) {
        console.log('brak danych');
        skipped++;
        await delay(300);
        continue;
      }

      for (const entry of statsResponse) {
        const apiTeamId = entry.team?.id;
        if (!apiTeamId) continue;

        const dbApiId = apiTeamId + TEAM_ID_OFFSET;

        // Rozwiąż team_id w bazie
        const { rows: teamRows } = await db.query(
          'SELECT id FROM teams WHERE api_id = $1',
          [dbApiId]
        );
        if (!teamRows.length) {
          console.warn(`  Nie znaleziono drużyny api_id=${dbApiId}`);
          continue;
        }

        const teamId = teamRows[0].id;
        const s = entry.statistics || [];

        const shotsOnTarget  = parseStat(s, 'Shots on Goal');
        const shotsTotal     = parseStat(s, 'Total Shots');
        const shotsBlocked   = parseStat(s, 'Blocked Shots');
        const fouls          = parseStat(s, 'Fouls');
        const cornerKicks    = parseStat(s, 'Corner Kicks');
        const offsides       = parseStat(s, 'Offsides');
        const ballPossession = parseStat(s, 'Ball Possession');
        const yellowCards    = parseStat(s, 'Yellow Cards');
        const redCards       = parseStat(s, 'Red Cards');
        const gkSaves        = parseStat(s, 'Goalkeeper Saves');
        const passesTotal    = parseStat(s, 'Total passes');
        const passesAccurate = parseStat(s, 'Passes accurate');
        const passAccuracy   = parseStat(s, 'Passes %');

        await db.query(
          `INSERT INTO match_statistics
             (match_id, team_id,
              shots_on_target, shots_total, shots_blocked,
              fouls, corner_kicks, offsides, ball_possession,
              yellow_cards, red_cards, goalkeeper_saves,
              passes_total, passes_accurate, pass_accuracy)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           ON CONFLICT (match_id, team_id) DO UPDATE SET
             shots_on_target  = EXCLUDED.shots_on_target,
             shots_total      = EXCLUDED.shots_total,
             shots_blocked    = EXCLUDED.shots_blocked,
             fouls            = EXCLUDED.fouls,
             corner_kicks     = EXCLUDED.corner_kicks,
             offsides         = EXCLUDED.offsides,
             ball_possession  = EXCLUDED.ball_possession,
             yellow_cards     = EXCLUDED.yellow_cards,
             red_cards        = EXCLUDED.red_cards,
             goalkeeper_saves = EXCLUDED.goalkeeper_saves,
             passes_total     = EXCLUDED.passes_total,
             passes_accurate  = EXCLUDED.passes_accurate,
             pass_accuracy    = EXCLUDED.pass_accuracy`,
          [
            match.id, teamId,
            shotsOnTarget, shotsTotal, shotsBlocked,
            fouls, cornerKicks, offsides, ballPossession,
            yellowCards, redCards, gkSaves,
            passesTotal, passesAccurate, passAccuracy,
          ]
        );
      }

      console.log(`OK (${statsResponse.length} drużyny)`);
      ok++;
    } catch (err) {
      console.log(`BŁĄD: ${err.message}`);
      errors++;
    }

    // Pauza między zapytaniami (respektuj rate limit API)
    await delay(350);
  }

  console.log(`\nGotowe: ${ok} OK, ${skipped} bez danych, ${errors} błędów`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
