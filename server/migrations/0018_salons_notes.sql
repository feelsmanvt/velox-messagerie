-- Salons de notes : un salon de type « note » = une note, rangée dans une catégorie (= dossier).
-- Contenu Markdown, description, tags, historique des versions et commentaires séparés du contenu.
-- Nouvelles permissions (bits 22 à 26) : créer, modifier, commenter, supprimer et gérer les notes.

CREATE TABLE IF NOT EXISTS notes (
    channel_id  BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    content     TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    tags        TEXT[] NOT NULL DEFAULT '{}',
    author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
    updated_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    version     INT NOT NULL DEFAULT 1,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notes_tags ON notes USING gin (tags);

-- Versions enregistrées (une par session d'écriture : les sauvegardes automatiques d'une même
-- personne à moins de 5 minutes d'intervalle complètent la même version).
CREATE TABLE IF NOT EXISTS note_revisions (
    id          BIGSERIAL PRIMARY KEY,
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    version     INT NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    content     TEXT NOT NULL,
    author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS note_revisions_channel ON note_revisions (channel_id, id DESC);

CREATE TABLE IF NOT EXISTS note_comments (
    id          BIGSERIAL PRIMARY KEY,
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
    parent_id   BIGINT REFERENCES note_comments(id) ON DELETE CASCADE,
    content     TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    edited_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS note_comments_channel ON note_comments (channel_id, id);

-- Permissions de départ : tout le monde peut commenter ; les rôles qui gèrent les salons ont
-- toutes les permissions des notes.
UPDATE roles SET permissions = permissions | (1::bigint << 24) WHERE is_default;
UPDATE roles SET permissions = permissions | (31::bigint << 22) WHERE permissions & 8 <> 0;

-- « Tout » passe de 22 à 27 bits.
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
    RETURN 134217727;
  END IF;
  SELECT coalesce(bit_or(permissions), 0) INTO base FROM roles
   WHERE server_id = p_server
     AND (is_default OR id IN (SELECT role_id FROM member_roles WHERE server_id = p_server AND user_id = p_user));
  IF base & 128 <> 0 THEN
    RETURN 134217727;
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
