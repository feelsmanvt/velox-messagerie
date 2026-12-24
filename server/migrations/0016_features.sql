-- Fonctions de la liste « idées VELOX » : rappels, forums, scènes, AutoMod, vérification, salons
-- temporaires, casier, notes, ne pas déranger programmé, soundboard, API des bots, thèmes,
-- profils par serveur, boutique (objets donnés par l'administration), stockage en plus.

-- Rappels sur un message
CREATE TABLE IF NOT EXISTS reminders (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id  BIGINT,
    channel_id  BIGINT REFERENCES channels(id) ON DELETE CASCADE,
    server_id   BIGINT,
    note        TEXT NOT NULL DEFAULT '',
    preview     TEXT NOT NULL DEFAULT '',
    remind_at   TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders(remind_at);
CREATE INDEX IF NOT EXISTS reminders_user ON reminders(user_id);

-- Salons : étiquettes de forum, étiquettes d'un fil, créateur de salons temporaires
ALTER TABLE channels ADD COLUMN IF NOT EXISTS forum_tags JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS temp_creator BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS temp_owner BIGINT REFERENCES users(id) ON DELETE SET NULL;

-- Serveurs : niveau de vérification à l'entrée, emplacements supplémentaires (offerts par l'administration)
ALTER TABLE servers ADD COLUMN IF NOT EXISTS verification_level INT NOT NULL DEFAULT 0;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS extra_slots INT NOT NULL DEFAULT 0;

-- Profil par serveur (VELOX+)
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS banner_url TEXT;
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS bio TEXT;

-- Casier de modération
CREATE TABLE IF NOT EXISTS mod_cases (
    id            BIGSERIAL PRIMARY KEY,
    server_id     BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    moderator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    kind          TEXT NOT NULL,
    reason        TEXT NOT NULL DEFAULT '',
    details       JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mod_cases_member ON mod_cases(server_id, user_id, created_at DESC);

-- Notes privées sur un utilisateur
CREATE TABLE IF NOT EXISTS user_notes (
    owner_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    note        TEXT NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, target_id)
);

-- Soundboard
CREATE TABLE IF NOT EXISTS server_sounds (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    emoji       TEXT,
    url         TEXT NOT NULL,
    volume      REAL NOT NULL DEFAULT 1,
    creator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS server_sounds_server ON server_sounds(server_id);

-- Bots créés par les développeurs (comptes robots avec jeton)
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_bot BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS bot_apps (
    bot_id            BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    owner_id          BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    description       TEXT NOT NULL DEFAULT '',
    interactions_url  TEXT,
    public            BOOLEAN NOT NULL DEFAULT FALSE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_apps_owner ON bot_apps(owner_id);
CREATE TABLE IF NOT EXISTS bot_commands (
    id           BIGSERIAL PRIMARY KEY,
    bot_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    options      JSONB NOT NULL DEFAULT '[]'::jsonb,
    UNIQUE (bot_id, name)
);
-- Boutons et menus déroulants des messages de bots
ALTER TABLE messages ADD COLUMN IF NOT EXISTS components JSONB;

-- Galerie de thèmes
CREATE TABLE IF NOT EXISTS themes (
    id           BIGSERIAL PRIMARY KEY,
    author_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    css          TEXT NOT NULL,
    colors       JSONB NOT NULL DEFAULT '[]'::jsonb,
    installs     INT NOT NULL DEFAULT 0,
    hidden       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS theme_installs (
    theme_id  BIGINT NOT NULL REFERENCES themes(id) ON DELETE CASCADE,
    user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (theme_id, user_id)
);

-- Boutique : objets possédés (donnés par l'administration tant que le paiement n'existe pas)
-- kind : frame | effect | sticker_pack | flame_shield
CREATE TABLE IF NOT EXISTS user_items (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    item        TEXT NOT NULL,
    quantity    INT NOT NULL DEFAULT 1,
    granted_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    gift_note   TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, kind, item)
);
-- Bouclier de flamme mensuel de VELOX+ : mois (AAAA-MM) où il a été utilisé.
ALTER TABLE users ADD COLUMN IF NOT EXISTS plus_shield_month TEXT;

-- Ne pas déranger programmé : vrai si l'heure locale de l'utilisateur est dans sa plage.
CREATE OR REPLACE FUNCTION velox_in_dnd(s JSONB, tz TEXT) RETURNS BOOLEAN AS $$
DECLARE
    f TIME; t TIME; n TIME;
BEGIN
    IF s IS NULL OR NOT coalesce((s->'dndSchedule'->>'enabled')::boolean, false) THEN
        RETURN FALSE;
    END IF;
    BEGIN
        f := (s->'dndSchedule'->>'from')::time;
        t := (s->'dndSchedule'->>'to')::time;
        n := (now() AT TIME ZONE coalesce(nullif(tz, ''), 'Europe/Paris'))::time;
    EXCEPTION WHEN others THEN
        RETURN FALSE;
    END;
    IF f = t THEN RETURN FALSE; END IF;
    IF f < t THEN RETURN n >= f AND n < t; END IF;
    RETURN n >= f OR n < t;
END;
$$ LANGUAGE plpgsql STABLE;

-- Arrivées et départs des membres (statistiques du serveur, sources d'invitation)
CREATE TABLE IF NOT EXISTS member_flow (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL,
    kind        TEXT NOT NULL,            -- join | leave
    source      TEXT NOT NULL DEFAULT '', -- code d'invitation, « vanity », « découvrir », « modèle »…
    at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS member_flow_server ON member_flow(server_id, at);
