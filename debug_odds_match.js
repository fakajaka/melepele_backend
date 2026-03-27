require('dotenv').config();
const db = require('./src/config/db');
const axios = require('axios');

async function main() {
  const { rows } = await db.query(`
    SELECT m.id, m.api_id, m.status, m.match_date,
           m.home_score, m.away_score,
           ht.name AS home_team, at.name AS away_team,
           l.api_id AS league_api_id, l.name AS league_name
    FROM matches m
    JOIN teams ht ON ht.id = m.home_team_id
    JOIN teams at ON at.id = m.away_team_id
    JOIN leagues l ON l.id = m.league_id
    WHERE (ht.name ILIKE '%sociedad%' OR at.name ILIKE '%sociedad%')
      AND (ht.name ILIKE '%eibar%' OR at.name ILIKE '%eibar%')
    ORDER BY m.match_date DESC
    LIMIT 5
  `);
  console.log('Mecze w bazie:', JSON.stringify(rows, null, 2));

  if (rows[0]?.api_id) {
    const fixtureApiId = rows[0].api_id;
    console.log('\nSprawdzam API-Football /odds dla fixture:', fixtureApiId);
    try {
      const { data } = await axios.get('https://v3.football.api-sports.io/odds', {
        params: { fixture: fixtureApiId },
        headers: { 'x-apisports-key': process.env.APISPORTS_KEY },
        timeout: 15000,
      });
      console.log('errors:', JSON.stringify(data.errors));
      console.log('Liczba wyników:', data.response?.length);
      if (data.response?.length) {
        console.log('Bukmacherzy:', data.response[0]?.bookmakers?.map(b => b.name));
      } else {
        console.log('Brak kursów. paging:', data.paging);
      }
    } catch (e) {
      console.error('Błąd API:', e.message);
    }
  }
  await db.end();
}

main().catch(console.error);
