-- Modération : signalements traités par les serveurs, sanctions progressives, planning, quarantaine et contestations.

-- ------------------------------------------------------------------ Signalements
-- Un cas réunit tous les signalements d'une même cible dans un serveur.
CREATE TABLE report_groups (
  id             BIGSERIAL PRIMARY KEY,
  server_id      BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  target_type    TEXT NOT NULL CHECK (target_type IN ('user', 'message')),
  target_id      BIGINT NOT NULL,
  target_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  channel_id     BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  -- Nom du salon au moment du signalement (statistiques, même si le salon est supprimé).
  channel_name   TEXT NOT NULL DEFAULT '',
  excerpt        TEXT NOT NULL DEFAULT '',
  reason         TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'taken', 'closed')),
  assignee_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  assigned_at    TIMESTAMPTZ,
  outcome        TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('', 'handled', 'none')),
  -- Transmis à l'équipe VELOX (cas grave, ou à la demande de l'équipe du serveur).
  velox          BOOLEAN NOT NULL DEFAULT FALSE,
  -- Toute l'équipe a été prévenue (personne de garde, ou pas de réponse en 15 minutes).
  team_alerted   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_at       TIMESTAMPTZ,
  closed_at      TIMESTAMPTZ
);
CREATE UNIQUE INDEX report_groups_open ON report_groups (server_id, target_type, target_id) WHERE status <> 'closed';
CREATE INDEX report_groups_list ON report_groups (server_id, status, id DESC);
CREATE INDEX report_groups_wait ON report_groups (created_at) WHERE status = 'open' AND NOT team_alerted;

CREATE TABLE report_notes (
  id         BIGSERIAL PRIMARY KEY,
  group_id   BIGINT NOT NULL REFERENCES report_groups(id) ON DELETE CASCADE,
  author_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  -- note : texte écrit par l'équipe ; action : ce qui a été fait depuis le cas
  kind       TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'action')),
  content    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX report_notes_group ON report_notes (group_id, id);

ALTER TABLE reports ADD COLUMN group_id BIGINT REFERENCES report_groups(id) ON DELETE SET NULL;
-- Visible par l'équipe VELOX ? Non quand la personne a choisi l'équipe du serveur (hors cas graves).
ALTER TABLE reports ADD COLUMN velox BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX reports_group ON reports (group_id) WHERE group_id IS NOT NULL;

-- ------------------------------------------------------------------ Sanctions progressives
CREATE TABLE server_sanctions (
  server_id   BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  enabled     BOOLEAN NOT NULL DEFAULT FALSE,
  steps       JSONB NOT NULL,
  expire_days INT NOT NULL DEFAULT 90,
  channel_id  BIGINT REFERENCES channels(id) ON DELETE SET NULL
);

-- ------------------------------------------------------------------ Planning de l'équipe
CREATE TABLE server_duty (
  id        BIGSERIAL PRIMARY KEY,
  server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday   INT NOT NULL CHECK (weekday BETWEEN 1 AND 7), -- 1 = lundi
  start_min INT NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min   INT NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  tz        TEXT NOT NULL,
  CHECK (end_min > start_min)
);
CREATE INDEX server_duty_server ON server_duty (server_id);

-- ------------------------------------------------------------------ Quarantaine
-- Pas de lien avec server_members : quitter puis revenir ne lève pas la quarantaine.
CREATE TABLE member_quarantine (
  server_id  BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  actor_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reason     TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, user_id)
);
CREATE INDEX member_quarantine_channel ON member_quarantine (channel_id);

-- ------------------------------------------------------------------ Contestations
CREATE TABLE ban_appeals (
  id           BIGSERIAL PRIMARY KEY,
  server_id    BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id   BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  message      TEXT NOT NULL,
  ban_reason   TEXT NOT NULL DEFAULT '',
  banned_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  banned_at    TIMESTAMPTZ NOT NULL,
  suggested_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused')),
  reply        TEXT NOT NULL DEFAULT '',
  handled_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX ban_appeals_pending ON ban_appeals (server_id, user_id) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION channel_perms(p_server BIGINT, p_channel BIGINT, p_user BIGINT)
RETURNS BIGINT LANGUAGE plpgsql STABLE AS $$
DECLARE
  base BIGINT;
  a BIGINT;
  d BIGINT;
  welcome TEXT;
  isolated BIGINT;
BEGIN
  SELECT onboarding INTO welcome FROM server_members WHERE server_id = p_server AND user_id = p_user;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM servers WHERE id = p_server AND owner_id = p_user) THEN
    RETURN 1073741823;
  END IF;
  -- Quarantaine : un seul salon, pour lire et répondre (1 + 2), quels que soient les rôles gardés de côté.
  SELECT channel_id INTO isolated FROM member_quarantine WHERE server_id = p_server AND user_id = p_user;
  IF FOUND THEN
    RETURN CASE WHEN isolated = p_channel THEN 3 ELSE 0 END;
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
