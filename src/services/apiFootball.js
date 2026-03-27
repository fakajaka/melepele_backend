const axios = require('axios');

// API-Football: https://www.api-football.com/
// Top 5 pierwsze ligi:  Premier League (39), La Liga (140), Bundesliga (78), Serie A (135), Ligue 1 (61)
// Top 5 drugie ligi:    Championship (40), Segunda División (141), 2. Bundesliga (79), Serie B (136), Ligue 2 (62)
// Pozostałe:            Eredivisie (88), Primeira Liga (94), Belgian Pro League (144)
// Polska:               Ekstraklasa (106), 1. Liga (108)
const SUPPORTED_LEAGUE_IDS = [
  // Top 5 – pierwsze ligi
  39, 140, 78, 135, 61,
  // Top 5 – drugie ligi
  40, 141, 79, 136, 62,
  // Pozostałe ligi europejskie
  88, 94, 144,
  // Polska
  106, 107,
  // Reprezentacje – turnieje międzynarodowe
  5, 1, 4, 8,
  // Kwalifikacje do MŚ
  32, 29, 30, 31, 6,
];

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const apiClient = axios.create({
  baseURL: `https://${process.env.API_FOOTBALL_HOST}`,
  headers: {
    'x-rapidapi-key': process.env.API_FOOTBALL_KEY,
    'x-rapidapi-host': process.env.API_FOOTBALL_HOST,
  },
  timeout: 15000,
});

const fetchWithRetry = async (endpoint, params, retries = 3) => {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const { data } = await apiClient.get(endpoint, { params });
      return data.response;
    } catch (err) {
      if (err.response?.status === 429) {
        console.warn('[API] Rate limited – waiting 60s...');
        await delay(60000);
      } else if (attempt === retries - 1) {
        throw err;
      } else {
        await delay(1200 * (attempt + 1));
      }
    }
  }
};

module.exports = {
  SUPPORTED_LEAGUE_IDS,
  delay,

  getLeagues: () =>
    Promise.all(
      SUPPORTED_LEAGUE_IDS.map((id) => fetchWithRetry('/leagues', { id }))
    ).then((results) => results.flat().filter(Boolean)),

  getStandings: (leagueId, season) =>
    fetchWithRetry('/standings', { league: leagueId, season }),

  getFixtures: (leagueId, season, from, to) =>
    fetchWithRetry('/fixtures', { league: leagueId, season, from, to }),

  getFixtureStatistics: (fixtureId) =>
    fetchWithRetry('/fixtures/statistics', { fixture: fixtureId }),

  getOdds: (fixtureId) =>
    fetchWithRetry('/odds', { fixture: fixtureId }),
};
