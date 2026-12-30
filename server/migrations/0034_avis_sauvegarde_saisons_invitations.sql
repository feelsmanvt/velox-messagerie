-- Avis sur les serveurs, retrait de la vitrine, sauvegardes, salons saisonniers, statistiques des invitations.

-- ------------------------------------------------------------------ Avis
-- Un avis par personne. Retiré par l'équipe VELOX, il reste en base (invisible) pour ne pas être republié.
CREATE TABLE server_reviews (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars       INT NOT NULL CHECK (stars BETWEEN 1 AND 5),
  content     TEXT NOT NULL DEFAULT '',
  -- Date d'arrivée au moment de l'avis : reste affichée si la personne quitte le serveur.
  member_since TIMESTAMPTZ NOT NULL,
  reply       TEXT,
  reply_at    TIMESTAMPTZ,
  removed_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (server_id, user_id)
);
CREATE INDEX server_reviews_list ON server_reviews (server_id, updated_at DESC) WHERE removed_at IS NULL;

-- Serveurs retirés de la vitrine et de Découvrir par l'Owner de VELOX.
CREATE TABLE showcase_removals (
  server_id   BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL,
  removed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------------ Sauvegardes
CREATE TABLE server_backups (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  auto        BOOLEAN NOT NULL DEFAULT FALSE,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  data        JSONB NOT NULL,
  channels    INT NOT NULL,
  roles       INT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX server_backups_server ON server_backups (server_id, id);

ALTER TABLE servers ADD COLUMN backup_auto BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE servers ADD COLUMN backup_auto_at TIMESTAMPTZ;

-- ------------------------------------------------------------------ Salons saisonniers
CREATE TABLE channel_seasons (
  channel_id  BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  opens_at    TIMESTAMPTZ NOT NULL,
  closes_at   TIMESTAMPTZ NOT NULL,
  yearly      BOOLEAN NOT NULL DEFAULT FALSE,
  announce    BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (closes_at > opens_at)
);
-- Hors saison : seules les personnes qui gèrent les salons ou le serveur le voient.
ALTER TABLE channels ADD COLUMN season_closed BOOLEAN NOT NULL DEFAULT FALSE;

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
  -- 8 = gérer les salons, 8192 = gérer le serveur
  IF base & 8200 = 0 AND EXISTS (SELECT 1 FROM channels WHERE id = p_channel AND season_closed) THEN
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

CREATE OR REPLACE FUNCTION channel_is_public(p_channel BIGINT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT c.parent_channel_id IS NULL AND NOT c.is_ticket AND c.temp_owner IS NULL AND NOT c.season_closed
       AND (r.permissions & 128 <> 0 OR ((r.permissions & ~coalesce(o.deny, 0)) | coalesce(o.allow, 0)) & 1 <> 0)
      FROM channels c
      JOIN roles r ON r.server_id = c.server_id AND r.is_default
      LEFT JOIN channel_overwrites o ON o.channel_id = c.id AND o.kind = 'role' AND o.target_id = r.id
     WHERE c.id = p_channel LIMIT 1), FALSE)
$$;

-- ------------------------------------------------------------------ Statistiques des invitations
-- Dernière arrivée de chaque personne. inviter_id vide et code vide : page publique ou Découvrir.
CREATE TABLE invite_joins (
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source      TEXT NOT NULL CHECK (source IN ('invite', 'short', 'public')),
  inviter_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  code        TEXT NOT NULL DEFAULT '',
  joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at     TIMESTAMPTZ,
  PRIMARY KEY (server_id, user_id)
);
CREATE INDEX invite_joins_time ON invite_joins (server_id, joined_at);
