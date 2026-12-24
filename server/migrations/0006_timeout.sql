-- Exclusion temporaire (timeout) d'un membre : il ne peut plus écrire ni réagir jusqu'à cette date.
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS timeout_until timestamptz;
