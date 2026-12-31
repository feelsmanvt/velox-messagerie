-- Lot 4 : tournois, défis entre serveurs, formulaires, agenda à suivre, mode calme, raisons, images bloquées.

-- ------------------------------------------------------------------ Tournois
CREATE TABLE tournaments (
  id            BIGSERIAL PRIMARY KEY,
  server_id     BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  channel_id    BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  -- Salon où l'équipe tranche les scores différents (facultatif : elle est prévenue dans tous les cas).
  staff_channel_id BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  creator_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  game          TEXT NOT NULL DEFAULT '',
  format        TEXT NOT NULL CHECK (format IN ('direct', 'pools')),
  -- Taille maximale d'une équipe ; 1 : chacun joue seul.
  team_size     INT NOT NULL DEFAULT 1 CHECK (team_size BETWEEN 1 AND 6),
  places        INT NOT NULL CHECK (places BETWEEN 4 AND 64),
  closes_at     TIMESTAMPTZ NOT NULL,
  starts_at     TIMESTAMPTZ NOT NULL,
  role_id       BIGINT REFERENCES roles(id) ON DELETE SET NULL,
  role_days     INT,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'running', 'done', 'cancelled')),
  winner_id     BIGINT,
  finished_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX tournaments_server ON tournaments (server_id, status);
CREATE INDEX tournaments_due ON tournaments (starts_at) WHERE status = 'open';

CREATE TABLE tournament_entries (
  id            BIGSERIAL PRIMARY KEY,
  tournament_id BIGINT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  name          TEXT NOT NULL DEFAULT '',
  captain_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pool          INT
);
CREATE INDEX tournament_entries_t ON tournament_entries (tournament_id);
CREATE UNIQUE INDEX tournament_entries_name ON tournament_entries (tournament_id, lower(name)) WHERE name <> '';
CREATE TABLE tournament_members (
  tournament_id BIGINT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id      BIGINT NOT NULL REFERENCES tournament_entries(id) ON DELETE CASCADE,
  PRIMARY KEY (tournament_id, user_id)
);
CREATE INDEX tournament_members_entry ON tournament_members (entry_id);

CREATE TABLE tournament_matches (
  id            BIGSERIAL PRIMARY KEY,
  tournament_id BIGINT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  phase         TEXT NOT NULL CHECK (phase IN ('pool', 'final')),
  -- Poule, ou tour du tableau (0 : premier tour).
  round         INT NOT NULL,
  slot          INT NOT NULL,
  a_id          BIGINT REFERENCES tournament_entries(id) ON DELETE SET NULL,
  b_id          BIGINT REFERENCES tournament_entries(id) ON DELETE SET NULL,
  -- Scores donnés par chaque côté : [score de a, score de b].
  a_says        INT[],
  b_says        INT[],
  said_at       TIMESTAMPTZ,
  a_score       INT,
  b_score       INT,
  winner_id     BIGINT,
  status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'ready', 'dispute', 'done')),
  thread_id     BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  UNIQUE (tournament_id, phase, round, slot)
);
CREATE INDEX tournament_matches_late ON tournament_matches (said_at) WHERE status = 'ready' AND said_at IS NOT NULL;

-- ------------------------------------------------------------------ Défi entre serveurs alliés
CREATE TABLE server_duels (
  id          BIGSERIAL PRIMARY KEY,
  from_id     BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  to_id       BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'refused')),
  starts_at   TIMESTAMPTZ,
  ends_at     TIMESTAMPTZ,
  -- Nombre de membres au départ : le total est rapporté à la taille, et ne bouge plus.
  from_size   INT NOT NULL DEFAULT 0,
  to_size     INT NOT NULL DEFAULT 0,
  winner_id   BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_id <> to_id)
);
CREATE INDEX server_duels_from ON server_duels (from_id, status);
CREATE INDEX server_duels_to ON server_duels (to_id, status);
CREATE TABLE server_duel_points (
  duel_id     BIGINT NOT NULL REFERENCES server_duels(id) ON DELETE CASCADE,
  server_id   BIGINT NOT NULL,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('game', 'quest')),
  key         TEXT NOT NULL,
  points      INT NOT NULL,
  day         DATE NOT NULL,
  PRIMARY KEY (duel_id, user_id, kind, key)
);

-- ------------------------------------------------------------------ Formulaires et résultats
-- questions : [{"title": "…", "kind": "one|many|note|text", "required": true, "choices": ["…"]}]
CREATE TABLE server_forms (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  creator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  title       TEXT NOT NULL,
  intro       TEXT NOT NULL DEFAULT '',
  questions   JSONB NOT NULL DEFAULT '[]'::jsonb,
  anonymous   BOOLEAN NOT NULL DEFAULT TRUE,
  role_id     BIGINT REFERENCES roles(id) ON DELETE SET NULL,
  for_role    BOOLEAN NOT NULL DEFAULT FALSE,
  closes_at   TIMESTAMPTZ,
  open        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX server_forms_server ON server_forms (server_id);
-- Identifiant tiré au sort et aucune date : rien ne relie une réponse anonyme à une personne.
CREATE TABLE server_form_answers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id     BIGINT NOT NULL REFERENCES server_forms(id) ON DELETE CASCADE,
  user_id     BIGINT REFERENCES users(id) ON DELETE CASCADE,
  answers     JSONB NOT NULL
);
CREATE INDEX server_form_answers_form ON server_form_answers (form_id);
-- Qui a répondu (une réponse par personne), sans dire quoi.
CREATE TABLE server_form_done (
  form_id     BIGINT NOT NULL REFERENCES server_forms(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (form_id, user_id)
);

-- ------------------------------------------------------------------ Agenda à suivre
CREATE TABLE calendar_feeds (
  token       TEXT PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mine_only   BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (server_id, user_id)
);

-- ------------------------------------------------------------------ Mode calme (les réglages des salons ne sont pas touchés)
CREATE TABLE server_calm (
  server_id   BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  mode        TEXT NOT NULL CHECK (mode IN ('slow', 'read', 'closed')),
  except_ids  BIGINT[] NOT NULL DEFAULT '{}',
  message     TEXT NOT NULL DEFAULT '',
  by_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  until       TIMESTAMPTZ NOT NULL
);

-- ------------------------------------------------------------------ Raisons toutes prêtes
CREATE TABLE mod_reasons (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  text        TEXT NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('warn', 'timeout', 'kick', 'ban')),
  seconds     BIGINT NOT NULL DEFAULT 0,
  position    INT NOT NULL DEFAULT 0
);
CREATE INDEX mod_reasons_server ON mod_reasons (server_id, position);

-- ------------------------------------------------------------------ Images déjà supprimées
CREATE TABLE image_guard (
  server_id   BIGINT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  enabled     BOOLEAN NOT NULL DEFAULT FALSE,
  alert       BOOLEAN NOT NULL DEFAULT TRUE,
  keep_days   INT NOT NULL DEFAULT 365
);
-- Seulement des empreintes, jamais l'image.
CREATE TABLE blocked_images (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  sha         BYTEA NOT NULL,
  -- Empreinte visuelle (16 octets) ; vide si l'image est trop unie ou d'un format non lu.
  look        BYTEA,
  reason      TEXT NOT NULL DEFAULT '',
  added_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  hits        INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (server_id, sha)
);
