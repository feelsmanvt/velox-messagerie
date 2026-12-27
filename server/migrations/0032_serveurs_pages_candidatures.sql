-- Page publique d'un serveur, candidatures, rôles temporaires et automatiques, salons galerie et
-- compteur, salons d'annonces suivis, serveurs alliés.

-- ------------------------------------------------------------------ Page publique
CREATE TABLE server_pages (
  server_id         BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  enabled           BOOLEAN NOT NULL DEFAULT FALSE,
  slug              TEXT NOT NULL UNIQUE,
  intro             TEXT NOT NULL DEFAULT '',
  show_rules        BOOLEAN NOT NULL DEFAULT TRUE,
  show_members      BOOLEAN NOT NULL DEFAULT TRUE,
  show_channels     BOOLEAN NOT NULL DEFAULT TRUE,
  show_announcement BOOLEAN NOT NULL DEFAULT FALSE,
  listed            BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Salon visible par toute personne qui entre sur le serveur (rôle @everyone seul, comme `channel_perms`).
CREATE FUNCTION channel_is_public(p_channel BIGINT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT c.parent_channel_id IS NULL AND NOT c.is_ticket AND c.temp_owner IS NULL
       AND (r.permissions & 128 <> 0 OR ((r.permissions & ~coalesce(o.deny, 0)) | coalesce(o.allow, 0)) & 1 <> 0)
      FROM channels c
      JOIN roles r ON r.server_id = c.server_id AND r.is_default
      LEFT JOIN channel_overwrites o ON o.channel_id = c.id AND o.kind = 'role' AND o.target_id = r.id
     WHERE c.id = p_channel LIMIT 1), FALSE)
$$;

-- ------------------------------------------------------------------ Candidatures
-- questions : [{"title": "…", "kind": "long|choice|yesno", "required": true, "choices": ["…"]}]
CREATE TABLE application_forms (
  id               BIGSERIAL PRIMARY KEY,
  server_id        BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  purpose          TEXT NOT NULL CHECK (purpose IN ('join', 'role')),
  role_id          BIGINT REFERENCES roles(id) ON DELETE SET NULL,
  -- Rôle qui traite les demandes, en plus de « Gérer le serveur ».
  reviewer_role_id BIGINT REFERENCES roles(id) ON DELETE SET NULL,
  questions        JSONB NOT NULL DEFAULT '[]'::jsonb,
  retry_days       INT NOT NULL DEFAULT 7,
  open             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX application_forms_server ON application_forms (server_id);
-- Un seul formulaire d'entrée par serveur.
CREATE UNIQUE INDEX application_forms_join ON application_forms (server_id) WHERE purpose = 'join';

-- answers : [{"q": "question", "a": "réponse"}], copiées à l'envoi (le formulaire peut changer ensuite).
CREATE TABLE applications (
  id          BIGSERIAL PRIMARY KEY,
  form_id     BIGINT NOT NULL REFERENCES application_forms(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answers     JSONB NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused')),
  decided_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  decided_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX applications_pending ON applications (form_id, user_id) WHERE status = 'pending';
CREATE INDEX applications_user ON applications (user_id, form_id);

-- ------------------------------------------------------------------ Rôles temporaires et automatiques
-- Liées à l'attribution : le rôle retiré autrement, l'échéance disparaît avec lui.
CREATE TABLE role_expiries (
  server_id   BIGINT NOT NULL,
  user_id     BIGINT NOT NULL,
  role_id     BIGINT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (server_id, user_id, role_id),
  FOREIGN KEY (server_id, user_id, role_id) REFERENCES member_roles(server_id, user_id, role_id) ON DELETE CASCADE
);
CREATE INDEX role_expiries_due ON role_expiries (expires_at);

CREATE TABLE auto_role_rules (
  id           BIGSERIAL PRIMARY KEY,
  server_id    BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  role_id      BIGINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('seniority', 'active')),
  days         INT NOT NULL,
  window_days  INT NOT NULL DEFAULT 30,
  remove       BOOLEAN NOT NULL DEFAULT FALSE,
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  checked_day  DATE
);
CREATE INDEX auto_role_rules_server ON auto_role_rules (server_id);

-- Rôles donnés par une règle : elle ne retire jamais un rôle reçu autrement.
CREATE TABLE auto_role_grants (
  server_id  BIGINT NOT NULL,
  user_id    BIGINT NOT NULL,
  role_id    BIGINT NOT NULL,
  rule_id    BIGINT NOT NULL REFERENCES auto_role_rules(id) ON DELETE CASCADE,
  PRIMARY KEY (server_id, user_id, role_id),
  FOREIGN KEY (server_id, user_id, role_id) REFERENCES member_roles(server_id, user_id, role_id) ON DELETE CASCADE
);

-- Jours où un membre a écrit ou passé quelques minutes en vocal (gardés 90 jours).
CREATE TABLE member_days (
  server_id  BIGINT NOT NULL,
  user_id    BIGINT NOT NULL,
  day        DATE NOT NULL,
  PRIMARY KEY (server_id, user_id, day),
  FOREIGN KEY (server_id, user_id) REFERENCES server_members(server_id, user_id) ON DELETE CASCADE
);
CREATE INDEX member_days_day ON member_days (day);
INSERT INTO member_days (server_id, user_id, day)
SELECT DISTINCT c.server_id, m.author_id, (m.created_at AT TIME ZONE 'Europe/Paris')::date
  FROM messages m
  JOIN channels c ON c.id = m.channel_id
  JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = m.author_id
 WHERE m.created_at > now() - interval '90 days' AND m.kind <> 'system'
ON CONFLICT DO NOTHING;

-- ------------------------------------------------------------------ Salons
ALTER TABLE channels ADD COLUMN gallery BOOLEAN NOT NULL DEFAULT FALSE;
-- Salon d'annonces que d'autres serveurs peuvent suivre.
ALTER TABLE channels ADD COLUMN followable BOOLEAN NOT NULL DEFAULT FALSE;
-- Salon compteur (kind = 'counter') : {"what": "members|boosts|online|role|flame", "role_id": 1, "text": "Membres : {n}"}
ALTER TABLE channels ADD COLUMN counter JSONB;
ALTER TABLE channels ADD COLUMN counter_at TIMESTAMPTZ;

-- ------------------------------------------------------------------ Annonces suivies et alliés
-- Copie d'une annonce : supprimée avec l'original, quel que soit le moyen.
ALTER TABLE messages ADD COLUMN copy_of BIGINT REFERENCES messages(id) ON DELETE CASCADE;
CREATE INDEX messages_copy_of ON messages (copy_of) WHERE copy_of IS NOT NULL;

CREATE TABLE announcement_follows (
  id          BIGSERIAL PRIMARY KEY,
  source_id   BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  target_id   BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_id, target_id)
);
CREATE INDEX announcement_follows_target ON announcement_follows (target_id);

ALTER TABLE servers ADD COLUMN allies_channel_id BIGINT REFERENCES channels(id) ON DELETE SET NULL;
CREATE TABLE server_alliances (
  id          BIGSERIAL PRIMARY KEY,
  from_id     BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  to_id       BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  message     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at  TIMESTAMPTZ,
  CHECK (from_id <> to_id)
);
CREATE UNIQUE INDEX server_alliances_pair ON server_alliances (least(from_id, to_id), greatest(from_id, to_id));
CREATE INDEX server_alliances_to ON server_alliances (to_id);
