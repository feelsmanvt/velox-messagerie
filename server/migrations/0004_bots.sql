-- Bots intégrés aux serveurs : niveaux (XP), tickets, giveaways.

-- Configuration par serveur et par bot ('xp', 'tickets', 'giveaway').
CREATE TABLE IF NOT EXISTS server_bots (
    server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    bot TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (server_id, bot)
);

-- XP par serveur (distincte de l'XP globale du profil).
CREATE TABLE IF NOT EXISTS member_xp (
    server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    xp BIGINT NOT NULL DEFAULT 0,
    level INT NOT NULL DEFAULT 0,
    last_at TIMESTAMPTZ NOT NULL DEFAULT to_timestamp(0),
    PRIMARY KEY (server_id, user_id)
);
CREATE INDEX IF NOT EXISTS member_xp_rank ON member_xp(server_id, xp DESC);

-- Salon de ticket : visible seulement par son auteur et la modération.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS ticket_owner BIGINT REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS giveaways (
    id BIGSERIAL PRIMARY KEY,
    server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
    host_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    prize TEXT NOT NULL,
    winners INT NOT NULL DEFAULT 1,
    ends_at TIMESTAMPTZ NOT NULL,
    ended BOOLEAN NOT NULL DEFAULT FALSE,
    winner_ids BIGINT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS giveaways_pending ON giveaways(ends_at) WHERE NOT ended;

CREATE TABLE IF NOT EXISTS giveaway_entries (
    giveaway_id BIGINT NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (giveaway_id, user_id)
);

-- Signalements : dossier figé au moment du signalement (profil + 100 derniers messages)
-- et serveur d'origine. Un ticket « signalement » peut y être rattaché.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS server_id BIGINT REFERENCES servers(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS target_user_id BIGINT;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS snapshot JSONB;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS ticket_report BIGINT REFERENCES reports(id) ON DELETE SET NULL;
