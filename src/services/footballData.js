const axios = require('axios');

// football-data.org v4
// Docs: https://www.football-data.org/documentation/quickstart
// afId = odpowiadający ID z API-Football (stabilny klucz w bazie danych)
// Plan free obsługuje tylko: PL, PD, BL1, SA, FL1, ELC
// Pozostałe ligi (SD, BL2, SB, FL2, DED, PPL i polskie) są obsługiwane
// przez syncLeaguesFallback.js + syncMatchesFallback.js

const COMPETITIONS = [
  { code: 'PL',  name: 'Premier League', country: 'England', afId: 39  },
  { code: 'PD',  name: 'La Liga',        country: 'Spain',   afId: 140 },
  { code: 'BL1', name: 'Bundesliga',     country: 'Germany', afId: 78  },
  { code: 'SA',  name: 'Serie A',        country: 'Italy',   afId: 135 },
  { code: 'FL1', name: 'Ligue 1',        country: 'France',  afId: 61  },
  { code: 'ELC', name: 'Championship',   country: 'England'            }, // api_id = compData.id = 2016
];

// Mapowanie statusów football-data.org → nasze
const STATUS_MAP = {
  SCHEDULED:   'NS',
  TIMED:       'NS',
  IN_PLAY:     '1H',
  PAUSED:      'HT',
  FINISHED:    'FT',
  POSTPONED:   'PST',
  CANCELLED:   'CANC',
  SUSPENDED:   'ABD',
  AWARDED:     'FT',
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const client = axios.create({
  baseURL: 'https://api.football-data.org/v4',
  headers: { 'X-Auth-Token': process.env.FD_API_KEY },
  timeout: 15000,
});

const get = async (endpoint, params = {}, retries = 3) => {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const { data } = await client.get(endpoint, { params });
      return data;
    } catch (err) {
      if (err.response?.status === 429) {
        console.warn('[FD] Rate limited – waiting 65s...');
        await delay(65000);
      } else if (attempt === retries - 1) {
        throw err;
      } else {
        await delay(1000 * (attempt + 1));
      }
    }
  }
};

module.exports = {
  COMPETITIONS,
  STATUS_MAP,
  delay,

  getCompetitions: () => get('/competitions'),

  getStandings: (code) => get(`/competitions/${code}/standings`),

  getMatches: (code, params = {}) =>
    get(`/competitions/${code}/matches`, params),

  getMatch: (id) => get(`/matches/${id}`),

  getTeamMatches: (teamId, params = {}) =>
    get(`/teams/${teamId}/matches`, params),
};
