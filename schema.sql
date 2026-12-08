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
  -- Legacy compatibility only: zero means no expiry; the Worker never checks this field.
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
