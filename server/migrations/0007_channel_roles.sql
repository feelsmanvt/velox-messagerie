-- Dérogations de permissions par salon (comme les permissions de salon de Discord) :
-- pour @everyone, un rôle ou un membre, des permissions autorisées (allow) et refusées (deny).
-- Une permission ni autorisée ni refusée est héritée des rôles du serveur.
CREATE TABLE IF NOT EXISTS channel_overwrites (
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    kind       TEXT   NOT NULL CHECK (kind IN ('role', 'user')),
    target_id  BIGINT NOT NULL,
    allow      BIGINT NOT NULL DEFAULT 0,
    deny       BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (channel_id, kind, target_id)
);

-- Permissions effectives d'un membre dans un salon :
--  propriétaire ou administrateur : tout ;
--  sinon permissions du serveur, puis dérogation @everyone, puis celles de ses rôles
--  (refus puis autorisations cumulés), puis la sienne. 0 si l'utilisateur n'est pas membre.
CREATE OR REPLACE FUNCTION channel_perms(p_server BIGINT, p_channel BIGINT, p_user BIGINT)
RETURNS BIGINT LANGUAGE plpgsql STABLE AS $$
DECLARE
  base BIGINT;
  a BIGINT;
  d BIGINT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM server_members WHERE server_id = p_server AND user_id = p_user) THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM servers WHERE id = p_server AND owner_id = p_user) THEN
    RETURN 4194303;
  END IF;
  SELECT coalesce(bit_or(permissions), 0) INTO base FROM roles
   WHERE server_id = p_server
     AND (is_default OR id IN (SELECT role_id FROM member_roles WHERE server_id = p_server AND user_id = p_user));
  IF base & 128 <> 0 THEN
    RETURN 4194303;
  END IF;
  SELECT coalesce(bit_or(o.allow), 0), coalesce(bit_or(o.deny), 0) INTO a, d
    FROM channel_overwrites o JOIN roles r ON r.id = o.target_id AND r.is_default AND r.server_id = p_server
   WHERE o.channel_id = p_channel AND o.kind = 'role';
  base := (base & ~d) | a;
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
