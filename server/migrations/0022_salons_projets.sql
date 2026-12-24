-- Salons de projet : un salon de type « project » = un tableau Kanban (colonnes, tâches, sous-tâches).
-- Nouvelles permissions (bits 27 à 29) : créer des tâches, modifier toutes les tâches, gérer le projet.

CREATE TABLE IF NOT EXISTS project_columns (
    id          BIGSERIAL PRIMARY KEY,
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    position    INT NOT NULL DEFAULT 0,
    done        BOOLEAN NOT NULL DEFAULT FALSE      -- les tâches de cette colonne sont terminées
);
CREATE INDEX IF NOT EXISTS project_columns_channel ON project_columns (channel_id, position);

CREATE TABLE IF NOT EXISTS project_tasks (
    id          BIGSERIAL PRIMARY KEY,
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    column_id   BIGINT NOT NULL REFERENCES project_columns(id) ON DELETE CASCADE,
    position    INT NOT NULL DEFAULT 0,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    priority    SMALLINT NOT NULL DEFAULT 1,        -- 0 basse, 1 normale, 2 haute
    due_date    DATE,
    author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_tasks_channel ON project_tasks (channel_id, column_id, position);
CREATE INDEX IF NOT EXISTS project_tasks_due ON project_tasks (due_date) WHERE due_date IS NOT NULL;

CREATE TABLE IF NOT EXISTS project_assignees (
    task_id     BIGINT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reminded    BOOLEAN NOT NULL DEFAULT FALSE,     -- rappel de la date limite déjà envoyé
    PRIMARY KEY (task_id, user_id)
);

CREATE TABLE IF NOT EXISTS project_subtasks (
    id          BIGSERIAL PRIMARY KEY,
    task_id     BIGINT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    done        BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS project_subtasks_task ON project_subtasks (task_id, id);

-- Permissions de départ : les rôles qui gèrent les salons ont toutes les permissions des projets.
UPDATE roles SET permissions = permissions | (7::bigint << 27) WHERE permissions & 8 <> 0;

-- Date locale d'un membre ; fuseau inconnu : heure de Paris.
CREATE OR REPLACE FUNCTION velox_local_now(tz TEXT) RETURNS TIMESTAMP AS $$
BEGIN
    RETURN now() AT TIME ZONE coalesce(nullif(tz, ''), 'Europe/Paris');
EXCEPTION WHEN others THEN
    RETURN now() AT TIME ZONE 'Europe/Paris';
END;
$$ LANGUAGE plpgsql STABLE;

-- « Tout » passe de 27 à 30 bits.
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
    RETURN 1073741823;
  END IF;
  SELECT coalesce(bit_or(permissions), 0) INTO base FROM roles
   WHERE server_id = p_server
     AND (is_default OR id IN (SELECT role_id FROM member_roles WHERE server_id = p_server AND user_id = p_user));
  IF base & 128 <> 0 THEN
    RETURN 1073741823;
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
