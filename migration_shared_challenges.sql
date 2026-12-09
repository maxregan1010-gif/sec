-- Run this once in the existing cipher-arena-db D1 Console before deploying
-- the updated worker.js. It is additive and does not delete existing data.

CREATE TABLE IF NOT EXISTS shared_challenges (
  mode TEXT PRIMARY KEY CHECK (mode IN ('solo', 'raid')),
  id TEXT NOT NULL UNIQUE,
  secret TEXT NOT NULL,
  length INTEGER NOT NULL CHECK (length BETWEEN 7 AND 15),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS player_guess_limits (
  player_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('solo', 'raid')),
  last_attempt_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (player_id, mode),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);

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
