-- Bots Compteurs et Comptage, et discussion entre un compte en pause et l'équipe VELOX.

-- Les salons compteurs dépendent maintenant du bot « Compteurs » : activé là où il y en a déjà.
INSERT INTO server_bots (server_id, bot, enabled, config)
SELECT DISTINCT server_id, 'counters', TRUE, '{}'::jsonb FROM channels WHERE kind = 'counter'
ON CONFLICT DO NOTHING;

-- Bot Comptage : où en est le compte de chaque serveur.
CREATE TABLE counting_state (
  server_id   BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  count       BIGINT NOT NULL DEFAULT 0,
  best        BIGINT NOT NULL DEFAULT 0,
  last_user   BIGINT
);

-- Une personne en pause n'a plus de session : sa discussion avec l'équipe vit à part des conversations.
CREATE TABLE pause_chats (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  taken_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX pause_chats_open ON pause_chats (user_id) WHERE closed_at IS NULL;

CREATE TABLE pause_messages (
  id          BIGSERIAL PRIMARY KEY,
  chat_id     BIGINT NOT NULL REFERENCES pause_chats(id) ON DELETE CASCADE,
  author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  from_team   BOOLEAN NOT NULL,
  content     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX pause_messages_chat ON pause_messages (chat_id, id);

-- Compte Discord lié (« Se connecter au compte » sur Discord). Aucun jeton Discord n'est gardé.
CREATE TABLE discord_links (
  user_id     BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  discord_id  TEXT NOT NULL UNIQUE,
  username    TEXT NOT NULL,
  linked_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
