-- Accueil guidé, anti-raid, tableau d'honneur et clés d'accès (passkeys).

-- ------------------------------------------------------------------ Accueil guidé
CREATE TABLE server_onboarding (
  server_id  BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  required   BOOLEAN NOT NULL DEFAULT FALSE,
  -- [{id, title, multiple, answers: [{id, label, icon, roles: [id], channels: [id]}]}]
  questions  JSONB NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- '' : rien à faire (membres déjà là) ; 'todo' : à proposer ; 'required' : aucun salon avant la réponse ;
-- 'done' : répondu ; 'skipped' : passé.
ALTER TABLE server_members ADD COLUMN onboarding TEXT NOT NULL DEFAULT ''
  CHECK (onboarding IN ('', 'todo', 'required', 'done', 'skipped'));
ALTER TABLE server_members ADD COLUMN onboarding_answers JSONB NOT NULL DEFAULT '{}';

-- Ce que les réponses ont donné : repris si la réponse change, effacé au départ du serveur.
CREATE TABLE onboarding_grants (
  server_id BIGINT NOT NULL,
  user_id   BIGINT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('role', 'channel')),
  target_id BIGINT NOT NULL,
  PRIMARY KEY (server_id, user_id, kind, target_id),
  FOREIGN KEY (server_id, user_id) REFERENCES server_members(server_id, user_id) ON DELETE CASCADE
);

-- Mêmes règles qu'avant, avec deux ajouts : réponse d'accueil obligatoire pas encore donnée (aucun
-- salon), et salon ouvert par une réponse (comme un rôle : une dérogation plus précise l'emporte).
CREATE OR REPLACE FUNCTION channel_perms(p_server BIGINT, p_channel BIGINT, p_user BIGINT)
RETURNS BIGINT LANGUAGE plpgsql STABLE AS $$
DECLARE
  base BIGINT;
  a BIGINT;
  d BIGINT;
  welcome TEXT;
BEGIN
  SELECT onboarding INTO welcome FROM server_members WHERE server_id = p_server AND user_id = p_user;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM servers WHERE id = p_server AND owner_id = p_user) THEN
    RETURN 1073741823;
  END IF;
  SELECT coalesce(bit_or(permissions), 0) INTO base FROM roles
   WHERE server_id = p_server
     AND (is_default OR id IN (SELECT role_id FROM member_roles WHERE server_id = p_server AND user_id = p_user));
  IF base & 128 <> 0 THEN
    RETURN 1073741823;
  END IF;
  IF welcome = 'required' THEN
    RETURN 0;
  END IF;
  SELECT coalesce(bit_or(o.allow), 0), coalesce(bit_or(o.deny), 0) INTO a, d
    FROM channel_overwrites o JOIN roles r ON r.id = o.target_id AND r.is_default AND r.server_id = p_server
   WHERE o.channel_id = p_channel AND o.kind = 'role';
  base := (base & ~d) | a;
  IF EXISTS (SELECT 1 FROM onboarding_grants g
              WHERE g.server_id = p_server AND g.user_id = p_user AND g.kind = 'channel' AND g.target_id = p_channel) THEN
    base := base | 1;
  END IF;
  SELECT coalesce(bit_or(o.allow), 0), coalesce(bit_or(o.deny), 0) INTO a, d
    FROM channel_overwrites o JOIN member_roles mr ON mr.role_id = o.target_id AND mr.server_id = p_server AND mr.user_id = p_user
   WHERE o.channel_id = p_channel AND o.kind = 'role';
  base := (base & ~d) | a;
  SELECT coalesce(bit_or(o.allow), 0), coalesce(bit_or(o.deny), 0) INTO a, d
    FROM channel_overwrites o WHERE o.channel_id = p_channel AND o.kind = 'user' AND o.target_id = p_user;
  base := (base & ~d) | a;
  RETURN base;
END
$$;

-- ------------------------------------------------------------------ Anti-raid
CREATE TABLE server_join_pause (
  server_id BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  until     TIMESTAMPTZ NOT NULL,
  actor_id  BIGINT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE raid_alerts (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  -- Comptes arrivés pendant l'alerte (500 au plus).
  user_ids    BIGINT[] NOT NULL DEFAULT '{}',
  window_secs INT NOT NULL,
  minutes     INT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'stopped', 'ignored', 'reopened')),
  actor_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  test        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_join   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX raid_alerts_server ON raid_alerts (server_id, last_join DESC);

-- ------------------------------------------------------------------ Tableau d'honneur
CREATE TABLE honor_posts (
  -- Message d'origine (sans clé étrangère : la ligne survit à sa suppression, voir le déclencheur).
  message_id BIGINT PRIMARY KEY,
  server_id  BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  source_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id    BIGINT,
  emoji      TEXT NOT NULL,
  count      INT NOT NULL,
  gone       BOOLEAN NOT NULL DEFAULT FALSE,
  content    TEXT NOT NULL DEFAULT '',
  attachments JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX honor_posts_gone ON honor_posts (server_id) WHERE gone;

-- Quel que soit le chemin de suppression (à la main, /purge, bannissement, expiration), la carte le sait.
CREATE FUNCTION honor_source_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE honor_posts SET gone = TRUE, content = OLD.content, attachments = coalesce(to_jsonb(OLD.attachments), '[]'::jsonb)
   WHERE message_id = OLD.id;
  RETURN OLD;
END
$$;
CREATE TRIGGER honor_source_deleted BEFORE DELETE ON messages FOR EACH ROW EXECUTE FUNCTION honor_source_deleted();

-- ------------------------------------------------------------------ Clés d'accès
CREATE TABLE passkeys (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id BYTEA NOT NULL UNIQUE,
  -- Clé publique au format COSE, telle que l'appareil l'a donnée.
  public_key    BYTEA NOT NULL,
  sign_count    BIGINT NOT NULL DEFAULT 0,
  user_handle   BYTEA NOT NULL,
  name          TEXT NOT NULL,
  mobile        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ
);
CREATE INDEX passkeys_user ON passkeys (user_id);
