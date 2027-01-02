-- Panneau Minecraft : un serveur Minecraft relié par serveur Zouplin. Le plugin appelle Zouplin, jamais l'inverse.
CREATE TABLE IF NOT EXISTS mc_servers (
    id             BIGSERIAL PRIMARY KEY,
    server_id      BIGINT NOT NULL UNIQUE REFERENCES servers(id) ON DELETE CASCADE,
    channel_id     BIGINT REFERENCES channels(id) ON DELETE SET NULL,
    token_hash     TEXT   NOT NULL UNIQUE,
    linked_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
    linked_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    software       TEXT   NOT NULL DEFAULT '',
    plugin_version TEXT   NOT NULL DEFAULT '',
    address        TEXT   NOT NULL DEFAULT '',
    last_seen      TIMESTAMPTZ,
    -- Droits : 0 = réglage de départ (voir : tout le monde ; joueurs : administration ; console : propriétaire), sinon un rôle.
    -- Pas de clé étrangère : un rôle supprimé ne doit ouvrir l'accès à personne.
    view_role      BIGINT NOT NULL DEFAULT 0,
    players_role   BIGINT NOT NULL DEFAULT 0,
    console_role   BIGINT NOT NULL DEFAULT 0,
    chat_channel   BIGINT REFERENCES channels(id) ON DELETE SET NULL,
    chat_events    TEXT[] NOT NULL DEFAULT '{chat,join,death,advancement}',
    alert_channel  BIGINT REFERENCES channels(id) ON DELETE SET NULL,
    alert_down     BOOLEAN NOT NULL DEFAULT TRUE,
    alert_slow     BOOLEAN NOT NULL DEFAULT TRUE,
    alert_players  INT NOT NULL DEFAULT 0,
    is_down        BOOLEAN NOT NULL DEFAULT FALSE,
    full_alert_on  DATE,
    -- Rôle « Joueur », créé à la première liaison d'un compte.
    player_role    BIGINT,
    host_kind      TEXT NOT NULL DEFAULT '',
    host_url       TEXT NOT NULL DEFAULT '',
    host_server    TEXT NOT NULL DEFAULT '',
    host_key       TEXT
);

CREATE TABLE IF NOT EXISTS mc_players (
    mc_id      BIGINT NOT NULL REFERENCES mc_servers(id) ON DELETE CASCADE,
    uuid       TEXT   NOT NULL,
    name       TEXT   NOT NULL,
    first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
    skin_url   TEXT,
    head       BYTEA,
    PRIMARY KEY (mc_id, uuid)
);

CREATE TABLE IF NOT EXISTS mc_playtime (
    mc_id   BIGINT NOT NULL REFERENCES mc_servers(id) ON DELETE CASCADE,
    uuid    TEXT   NOT NULL,
    day     DATE   NOT NULL,
    seconds INT    NOT NULL DEFAULT 0,
    PRIMARY KEY (mc_id, uuid, day)
);

CREATE TABLE IF NOT EXISTS mc_samples (
    mc_id   BIGINT NOT NULL REFERENCES mc_servers(id) ON DELETE CASCADE,
    at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    online  BOOLEAN NOT NULL,
    players INT  NOT NULL DEFAULT 0,
    tps     REAL,
    PRIMARY KEY (mc_id, at)
);

CREATE TABLE IF NOT EXISTS mc_tiles (
    mc_id BIGINT NOT NULL REFERENCES mc_servers(id) ON DELETE CASCADE,
    world TEXT   NOT NULL,
    x     INT    NOT NULL,
    z     INT    NOT NULL,
    png   BYTEA  NOT NULL,
    at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (mc_id, world, x, z)
);

-- Compte Minecraft d'une personne, prouvé par un code affiché dans le jeu, valable sur ce serveur seulement.
CREATE TABLE IF NOT EXISTS mc_accounts (
    mc_id        BIGINT NOT NULL REFERENCES mc_servers(id) ON DELETE CASCADE,
    user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uuid         TEXT   NOT NULL,
    name         TEXT   NOT NULL,
    show_profile BOOLEAN NOT NULL DEFAULT FALSE,
    use_name     BOOLEAN NOT NULL DEFAULT TRUE,
    hide_map     BOOLEAN NOT NULL DEFAULT FALSE,
    linked_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (mc_id, user_id),
    UNIQUE (mc_id, uuid)
);
CREATE INDEX IF NOT EXISTS mc_accounts_user ON mc_accounts (user_id);
