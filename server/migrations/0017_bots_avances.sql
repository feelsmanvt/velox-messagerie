-- API des bots, deuxième vague : commandes par serveur, commandes de message et de membre,
-- permissions par commande, badge « vérifié », événements par webhook et statistiques.

ALTER TABLE bot_commands ADD COLUMN IF NOT EXISTS server_id BIGINT REFERENCES servers(id) ON DELETE CASCADE;
-- slash (commande tapée), message (clic droit sur un message), user (clic droit sur un membre)
ALTER TABLE bot_commands ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'slash';
-- Permission demandée pour voir et utiliser la commande (nom de permission, ex. « manage_messages »)
ALTER TABLE bot_commands ADD COLUMN IF NOT EXISTS permission TEXT;
ALTER TABLE bot_commands DROP CONSTRAINT IF EXISTS bot_commands_bot_id_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS bot_commands_unique ON bot_commands (bot_id, kind, name, coalesce(server_id, 0));
CREATE INDEX IF NOT EXISTS bot_commands_server ON bot_commands (server_id) WHERE server_id IS NOT NULL;

ALTER TABLE bot_apps ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE;
-- Événements envoyés par POST signé à l'adresse d'interactions (bots sans connexion permanente)
ALTER TABLE bot_apps ADD COLUMN IF NOT EXISTS event_types TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS bot_stats (
    bot_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day          DATE NOT NULL DEFAULT current_date,
    commands     INTEGER NOT NULL DEFAULT 0,
    clicks       INTEGER NOT NULL DEFAULT 0,
    modals       INTEGER NOT NULL DEFAULT 0,
    reactions    INTEGER NOT NULL DEFAULT 0,
    undelivered  INTEGER NOT NULL DEFAULT 0,
    events_sent  INTEGER NOT NULL DEFAULT 0,
    events_failed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bot_id, day)
);
