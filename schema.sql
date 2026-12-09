CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  auth_hash TEXT NOT NULL UNIQUE,
  tokens INTEGER NOT NULL DEFAULT 20 CHECK (tokens >= 1),
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_players_online ON players(last_seen DESC);
CREATE INDEX IF NOT EXISTS idx_players_tokens ON players(tokens DESC);

-- Legacy per-player challenge table is kept so existing databases and reward
-- history remain compatible. New gameplay uses shared_challenges below.
CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('solo', 'raid')),
  target_id TEXT,
  secret TEXT NOT NULL,
  length INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL DEFAULT 0,
  solved INTEGER NOT NULL DEFAULT 0 CHECK (solved IN (0, 1)),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (target_id) REFERENCES players(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_challenges_player ON challenges(player_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reward_events (
  challenge_id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS raid_events (
  challenge_id TEXT PRIMARY KEY,
  attacker_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL,
  CHECK (attacker_id <> target_id),
  FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE,
  FOREIGN KEY (attacker_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (target_id) REFERENCES players(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_raid_events_created ON raid_events(created_at DESC);

-- Exactly one active global code per game mode:
-- solo = shared by all CMD windows (7-11 characters)
-- raid = shared by all SERVER terminals, regardless of selected target (8-15 characters)
-- A row is replaced only after one player solves that mode's current code.
CREATE TABLE IF NOT EXISTS shared_challenges (
  mode TEXT PRIMARY KEY CHECK (mode IN ('solo', 'raid')),
  id TEXT NOT NULL UNIQUE,
  secret TEXT NOT NULL,
  length INTEGER NOT NULL CHECK (length BETWEEN 7 AND 15),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at INTEGER NOT NULL
);

-- Per-player, per-mode rate limit; it does not block other players from guessing.
CREATE TABLE IF NOT EXISTS player_guess_limits (
  player_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('solo', 'raid')),
  last_attempt_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (player_id, mode),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);

-- Separate event tables for globally shared challenges. Legacy event tables above
-- remain intact so no historical rows or foreign-key relationships are removed.
CREATE TABLE IF NOT EXISTS shared_reward_events (
  challenge_id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS shared_raid_events (
  challenge_id TEXT PRIMARY KEY,
  attacker_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL,
  CHECK (attacker_id <> target_id),
  FOREIGN KEY (attacker_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (target_id) REFERENCES players(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_shared_reward_created ON shared_reward_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_raid_created ON shared_raid_events(created_at DESC);
