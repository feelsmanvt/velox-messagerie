-- Un ticket reste privé même si le compte de son auteur est supprimé : la clé étrangère remet
-- alors ticket_owner à NULL, et le salon devenait un salon ordinaire visible par tout le serveur.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS is_ticket BOOLEAN NOT NULL DEFAULT FALSE;

-- Tickets existants, y compris ceux dont l'auteur a déjà disparu (reconnus à leur message d'ouverture).
UPDATE channels c SET is_ticket = TRUE
 WHERE c.server_id IS NOT NULL AND c.kind = 'text'
   AND (c.ticket_owner IS NOT NULL OR c.ticket_report IS NOT NULL
        OR EXISTS(SELECT 1 FROM messages m WHERE m.channel_id = c.id AND m.kind = 'system'
                    AND (m.content LIKE '[[ticket:open:%' OR m.content LIKE '[[report:%')));
