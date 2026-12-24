-- Sondages avancés : vote public ou anonyme, date de fermeture précise, fermeture anticipée,
-- résultats cachés jusqu'au vote et message automatique avec le résultat final.

-- Les sondages déjà publiés restent anonymes : personne n'avait été prévenu que son vote serait visible.
ALTER TABLE polls ADD COLUMN IF NOT EXISTS author_id         BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS anonymous         BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS hide_results      BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS closed_at         TIMESTAMPTZ;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS closed_by         BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS result_message_id BIGINT;

CREATE INDEX IF NOT EXISTS messages_poll ON messages(poll_id) WHERE poll_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS polls_open ON polls(ends_at) WHERE closed_at IS NULL AND ends_at IS NOT NULL;

UPDATE polls p SET author_id = (SELECT m.author_id FROM messages m WHERE m.poll_id = p.id ORDER BY m.id LIMIT 1) WHERE author_id IS NULL;
-- Déjà terminés avant cette version : aucun message de résultat n'est publié après coup.
UPDATE polls SET closed_at = ends_at WHERE closed_at IS NULL AND ends_at <= now();
