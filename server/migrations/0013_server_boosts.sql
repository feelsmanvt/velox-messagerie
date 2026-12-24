-- Boosts de serveur, flammes de serveur, effets animés, rôles en dégradé, lien court,
-- webhooks entrants et sortants, flux RSS.

-- Niveau de boost (0 à 3) donné par l'Owner de la plateforme ; boosts = nombre de boosts affichés.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS boost_level INT NOT NULL DEFAULT 0;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS boosts INT NOT NULL DEFAULT 0;
-- Effets animés (codes des effets de profil) sur l'icône et la bannière.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS icon_effect TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS banner_effect TEXT;
-- Lien court personnalisé : chat.velox-panel.org/<vanity>. Toujours en minuscules.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS vanity TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS servers_vanity ON servers(vanity) WHERE vanity IS NOT NULL;

-- Rôles : dégradé de couleur (2 ou 3 couleurs #rrggbb) et animation de l'icône.
ALTER TABLE roles ADD COLUMN IF NOT EXISTS gradient TEXT[];
ALTER TABLE roles ADD COLUMN IF NOT EXISTS icon_anim TEXT;

-- Flamme de serveur : série de jours où assez de membres différents ont posté.
CREATE TABLE IF NOT EXISTS server_flames (
    server_id       BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    count           INT NOT NULL DEFAULT 0,
    best            INT NOT NULL DEFAULT 0,
    -- Dernier jour validé (par l'activité ou par un bouclier).
    last_valid_day  DATE,
    -- Dernier jour déjà examiné par la tâche de fond.
    checked_day     DATE,
    shields_left    INT NOT NULL DEFAULT 0,
    -- Mois (AAAA-MM) de la dernière recharge des boucliers.
    shields_month   TEXT NOT NULL DEFAULT '',
    shields_used    INT NOT NULL DEFAULT 0,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS server_flames_rank ON server_flames(count DESC);

-- Membres ayant posté un jour donné (heure de Paris) : sert à compter les participants.
CREATE TABLE IF NOT EXISTS server_flame_posters (
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    day         DATE NOT NULL,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (server_id, day, user_id)
);

-- Messages publiés par un webhook ou un flux RSS : nom et avatar affichés à la place d'un auteur.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS webhook JSONB;

-- Webhooks entrants : URL secrète /api/webhooks/<id>/<token> qui poste dans un salon.
CREATE TABLE IF NOT EXISTS webhooks (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    avatar_url  TEXT,
    -- Empreinte SHA-256 du jeton : le jeton lui-même n'est montré qu'à la création.
    token_hash  TEXT NOT NULL,
    creator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    last_used_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhooks_server ON webhooks(server_id);

-- Webhooks sortants : événements du serveur envoyés (signés HMAC-SHA256) à une URL.
CREATE TABLE IF NOT EXISTS server_hooks (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    secret      TEXT NOT NULL,
    events      TEXT[] NOT NULL DEFAULT '{}',
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    last_status INT,
    last_error  TEXT,
    last_at     TIMESTAMPTZ,
    failures    INT NOT NULL DEFAULT 0,
    creator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS server_hooks_server ON server_hooks(server_id);

-- Flux RSS / Atom suivis dans un salon.
CREATE TABLE IF NOT EXISTS rss_feeds (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    seen        TEXT[] NOT NULL DEFAULT '{}',
    last_checked_at TIMESTAMPTZ,
    last_error  TEXT,
    creator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (channel_id, url)
);
