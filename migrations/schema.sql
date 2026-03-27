-- ============================================================
-- Meczyki - schemat bazy danych PostgreSQL
-- Uruchom: psql $DATABASE_URL -f migrations/schema.sql
-- ============================================================

-- Ligi synchronizowane przez football-data.org (syncLeagues.js):
--   Premier League, La Liga, Bundesliga, Serie A, Ligue 1
--   Championship, Segunda División, 2. Bundesliga, Serie B, Ligue 2
--   Eredivisie, Primeira Liga
-- Ligi synchronizowane przez API-Football (syncLeaguesFallback.js):
--   Ekstraklasa (apiId: 106), 1. Liga PL (apiId: 108), Belgian Pro League (apiId: 144)
--   (przechowywane z ujemnym api_id: -106, -108, -144)
CREATE TABLE IF NOT EXISTS leagues (
  id              SERIAL PRIMARY KEY,
  api_id          INTEGER UNIQUE NOT NULL,
  name            VARCHAR(150) NOT NULL,
  country         VARCHAR(100),
  logo_url        TEXT,
  current_season  INTEGER,
  is_active       BOOLEAN DEFAULT true,
  created_at      TIMESTAMP DEFAULT NOW()
);

-- Drużyny
CREATE TABLE IF NOT EXISTS teams (
  id         SERIAL PRIMARY KEY,
  api_id     INTEGER UNIQUE NOT NULL,
  name       VARCHAR(150) NOT NULL,
  short_name VARCHAR(20),
  logo_url   TEXT,
  country    VARCHAR(100)
);

-- Tabela ligowa (standings)
CREATE TABLE IF NOT EXISTS standings (
  id               SERIAL PRIMARY KEY,
  league_id        INTEGER REFERENCES leagues(id) ON DELETE CASCADE,
  team_id          INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  season           INTEGER NOT NULL,
  rank             INTEGER DEFAULT 0,
  points           INTEGER DEFAULT 0,
  played           INTEGER DEFAULT 0,
  won              INTEGER DEFAULT 0,
  drawn            INTEGER DEFAULT 0,
  lost             INTEGER DEFAULT 0,
  goals_for        INTEGER DEFAULT 0,
  goals_against    INTEGER DEFAULT 0,
  goal_difference  INTEGER DEFAULT 0,
  form             VARCHAR(20),
  updated_at       TIMESTAMP DEFAULT NOW(),
  UNIQUE (league_id, team_id, season)
);

-- Mecze
CREATE TABLE IF NOT EXISTS matches (
  id              SERIAL PRIMARY KEY,
  api_id          INTEGER UNIQUE NOT NULL,
  league_id       INTEGER REFERENCES leagues(id),
  season          INTEGER NOT NULL,
  home_team_id    INTEGER REFERENCES teams(id),
  away_team_id    INTEGER REFERENCES teams(id),
  match_date      TIMESTAMPTZ,
  status          VARCHAR(20) DEFAULT 'NS',
  home_score      INTEGER,
  away_score      INTEGER,
  home_score_ht   INTEGER,
  away_score_ht   INTEGER,
  venue           VARCHAR(200),
  round           VARCHAR(100),
  elapsed         INTEGER,
  created_at      TIMESTAMP DEFAULT NOW(),
  updated_at      TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_matches_league_season ON matches (league_id, season);
CREATE INDEX IF NOT EXISTS idx_matches_date          ON matches (match_date);
CREATE INDEX IF NOT EXISTS idx_matches_home_team     ON matches (home_team_id);
CREATE INDEX IF NOT EXISTS idx_matches_away_team     ON matches (away_team_id);
CREATE INDEX IF NOT EXISTS idx_matches_status        ON matches (status);

-- Statystyki meczowe (strzały, posiadanie, kartki, itp.)
CREATE TABLE IF NOT EXISTS match_statistics (
  id                 SERIAL PRIMARY KEY,
  match_id           INTEGER REFERENCES matches(id) ON DELETE CASCADE,
  team_id            INTEGER REFERENCES teams(id),
  shots_on_target    INTEGER,
  shots_total        INTEGER,
  shots_blocked      INTEGER,
  fouls              INTEGER,
  corner_kicks       INTEGER,
  offsides           INTEGER,
  ball_possession    INTEGER,
  yellow_cards       INTEGER,
  red_cards          INTEGER,
  goalkeeper_saves   INTEGER,
  passes_total       INTEGER,
  passes_accurate    INTEGER,
  pass_accuracy      INTEGER,
  UNIQUE (match_id, team_id)
);

-- Kursy bukmacherskie
CREATE TABLE IF NOT EXISTS odds (
  id              SERIAL PRIMARY KEY,
  match_id        INTEGER REFERENCES matches(id) ON DELETE CASCADE,
  bookmaker_id    INTEGER NOT NULL,
  bookmaker_name  VARCHAR(100) NOT NULL,
  home_win        DECIMAL(8, 2),
  draw            DECIMAL(8, 2),
  away_win        DECIMAL(8, 2),
  btts_yes        DECIMAL(8, 2),
  btts_no         DECIMAL(8, 2),
  over_25         DECIMAL(8, 2),
  under_25        DECIMAL(8, 2),
  updated_at      TIMESTAMP DEFAULT NOW(),
  UNIQUE (match_id, bookmaker_id)
);

CREATE INDEX IF NOT EXISTS idx_odds_match_id ON odds (match_id);

-- ============================================================
-- Seed: Wspierane ligi (API-Football IDs)
-- Uruchom npm run sync:leagues po wypełnieniu .env
-- ============================================================
-- Premier League : 39
-- La Liga        : 140
-- Bundesliga     : 78
-- Serie A        : 135
-- Ligue 1        : 61
-- Ekstraklasa    : 106
