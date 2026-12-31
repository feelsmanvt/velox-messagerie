-- Appareils : session sur un ordinateur prêté (fin automatique) et effacement à distance.
ALTER TABLE sessions ADD COLUMN expires_at TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN wipe_requested_at TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN wiped_at TIMESTAMPTZ;
CREATE INDEX sessions_expiring ON sessions (expires_at) WHERE expires_at IS NOT NULL AND NOT revoked;
