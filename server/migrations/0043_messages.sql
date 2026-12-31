-- Lot « Messages » : brouillons, capsules temporelles, relances, dépenses, messages répétés, fichiers.

-- Un brouillon par conversation, chiffré par l'appareil dans les conversations privées.
CREATE TABLE drafts (
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    content    TEXT NOT NULL,
    encrypted  BOOLEAN NOT NULL DEFAULT FALSE,
    device     TEXT NOT NULL DEFAULT 'web',
    client_id  TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, channel_id)
);

-- « Mon espace » : une seule conversation avec soi-même par compte.
CREATE UNIQUE INDEX channels_self ON channels(owner_id) WHERE kind = 'self';

-- Capsule : le contenu (salon) ou la moitié de la clé (conversation chiffrée) attend ici la date.
CREATE TABLE capsules (
    message_id  BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    author_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    open_at     TIMESTAMPTZ NOT NULL,
    opened_at   TIMESTAMPTZ,
    notify      BOOLEAN NOT NULL DEFAULT TRUE,
    content     TEXT NOT NULL DEFAULT '',
    key_half    TEXT,
    attachments JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX capsules_due ON capsules(open_at) WHERE opened_at IS NULL;

-- Relance : un rappel qui disparaît si l'autre personne a répondu.
ALTER TABLE reminders ADD COLUMN unless_reply BOOLEAN NOT NULL DEFAULT FALSE;

-- Dépenses d'une conversation privée : tout est chiffré par les appareils, le serveur ne fait que ranger.
CREATE TABLE expenses (
    id         BIGSERIAL PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    content    TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX expenses_channel ON expenses(channel_id, id DESC);

-- Messages qui se répètent dans un salon de serveur.
CREATE TABLE message_repeats (
    id         BIGSERIAL PRIMARY KEY,
    server_id  BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content    TEXT NOT NULL,
    every      TEXT NOT NULL CHECK (every IN ('day', 'week', 'month')),
    days       INT[] NOT NULL DEFAULT '{}',
    at_minute  INT NOT NULL CHECK (at_minute BETWEEN 0 AND 1439),
    timezone   TEXT NOT NULL DEFAULT 'Europe/Paris',
    until_day  DATE,
    replace    BOOLEAN NOT NULL DEFAULT FALSE,
    active     BOOLEAN NOT NULL DEFAULT TRUE,
    last_id    BIGINT,
    next_at    TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX message_repeats_server ON message_repeats(server_id);
CREATE INDEX message_repeats_due ON message_repeats(next_at) WHERE active;

-- Qui a envoyé chaque fichier : une personne ne peut effacer du disque que les siens.
CREATE TABLE media_files (
    name       TEXT PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    size       BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX messages_attachments ON messages USING gin (attachments jsonb_path_ops) WHERE attachments <> '[]'::jsonb;
