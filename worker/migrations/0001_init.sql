-- Esquema inicial de Casa Mugardos check-in.
-- Los datos personales de los viajeros NO se guardan en claro: se guardan
-- cifrados con AES-GCM en payload_ciphertext (ver worker/src/index.js).

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_invitations_created_at
  ON invitations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_expires_at
  ON invitations (expires_at);

CREATE TABLE IF NOT EXISTS checkins (
  id TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL UNIQUE,
  traveler_count INTEGER NOT NULL CHECK (traveler_count BETWEEN 1 AND 6),
  payload_iv TEXT NOT NULL,
  payload_ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  email_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (email_status IN ('pending', 'sent', 'failed')),
  email_attempts INTEGER NOT NULL DEFAULT 0,
  next_email_attempt_at INTEGER NOT NULL,
  email_last_error TEXT,
  email_sent_at INTEGER,
  FOREIGN KEY (invitation_id) REFERENCES invitations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_checkins_created_at
  ON checkins (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_checkins_email_queue
  ON checkins (email_status, next_email_attempt_at);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time
  ON login_attempts (ip_hash, attempted_at);
