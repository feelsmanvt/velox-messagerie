-- Salons tableur et révisions, message vers tâche, comptes rendus de réunion.

-- ------------------------------------------------------------------ Tableur (salon de type « sheet »)
CREATE TABLE sheets (
  channel_id  BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  -- {"B4": {"v": "=SOMME(B1:B3)", "b": true}} : seulement les cases remplies.
  cells       JSONB NOT NULL DEFAULT '{}',
  version     INT NOT NULL DEFAULT 0
);
CREATE TABLE sheet_revisions (
  id          BIGSERIAL PRIMARY KEY,
  channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  label       TEXT NOT NULL,
  changes     INT NOT NULL DEFAULT 1,
  cells       JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sheet_revisions_channel ON sheet_revisions (channel_id, id DESC);

-- ------------------------------------------------------------------ Cartes de révision (salon « cards »)
CREATE TABLE card_decks (
  id          BIGSERIAL PRIMARY KEY,
  channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX card_decks_channel ON card_decks (channel_id);
CREATE TABLE deck_cards (
  id        BIGSERIAL PRIMARY KEY,
  deck_id   BIGINT NOT NULL REFERENCES card_decks(id) ON DELETE CASCADE,
  front     TEXT NOT NULL,
  back      TEXT NOT NULL,
  position  INT NOT NULL DEFAULT 0
);
CREATE INDEX deck_cards_deck ON deck_cards (deck_id, position);
-- Progression de chaque personne : jamais montrée aux autres.
CREATE TABLE card_progress (
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id   BIGINT NOT NULL REFERENCES deck_cards(id) ON DELETE CASCADE,
  days      DOUBLE PRECISION NOT NULL DEFAULT 0,
  due       TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, card_id)
);
CREATE INDEX card_progress_card ON card_progress (card_id);

-- ------------------------------------------------------------------ Message vers tâche
ALTER TABLE project_tasks ADD COLUMN source_message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL;

-- ------------------------------------------------------------------ Comptes rendus (coupés au départ)
-- Note où ranger les comptes rendus de ce salon vocal ; vide = pas de compte rendu.
ALTER TABLE channels ADD COLUMN meeting_note_id BIGINT REFERENCES channels(id) ON DELETE SET NULL;
ALTER TABLE channels ADD COLUMN meeting_team_only BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE meetings (
  id          BIGSERIAL PRIMARY KEY,
  channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  started_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  present     BIGINT[] NOT NULL DEFAULT '{}',
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX meetings_open ON meetings (channel_id) WHERE ended_at IS NULL;
CREATE TABLE meeting_lines (
  id          BIGSERIAL PRIMARY KEY,
  meeting_id  BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('decision', 'todo', 'note')),
  content     TEXT NOT NULL
);
CREATE INDEX meeting_lines_meeting ON meeting_lines (meeting_id);
