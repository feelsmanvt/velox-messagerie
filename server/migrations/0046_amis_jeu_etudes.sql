-- Lot 5 : heure et statuts programmés, question du jour, prêts, temps de jeu, planning de révision.

-- ------------------------------------------------------------------ Heure chez l'autre et statuts programmés
CREATE TABLE user_clock (
  user_id   BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Qui voit l'heure (jamais la ville) : personne au départ.
  audience  TEXT NOT NULL DEFAULT 'off' CHECK (audience IN ('off', 'friends', 'all')),
  -- Plage en cours et statut d'avant, remis à la fin. `by_hand` : la personne a choisi autre chose entre-temps.
  slot_id   BIGINT,
  before    JSONB,
  by_hand   BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE status_slots (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  emoji      TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL CHECK (status IN ('online', 'idle', 'dnd')),
  -- Un bit par jour, lundi = 1.
  days       INT NOT NULL CHECK (days BETWEEN 1 AND 127),
  start_min  INT NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min    INT NOT NULL CHECK (end_min BETWEEN 0 AND 1439)
);
CREATE INDEX status_slots_user ON status_slots (user_id);

-- ------------------------------------------------------------------ Question du jour
CREATE TABLE daily_chats (
  channel_id  BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  timezone    TEXT NOT NULL,
  on_since    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE daily_rounds (
  id          BIGSERIAL PRIMARY KEY,
  channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  question    INT NOT NULL,
  opened_at   TIMESTAMPTZ,
  UNIQUE (channel_id, day)
);
-- Réponses chiffrées sur l'appareil : le serveur garde les enveloppes et ne les donne qu'au bon moment.
CREATE TABLE daily_answers (
  round_id    BIGINT NOT NULL REFERENCES daily_rounds(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, user_id)
);

-- ------------------------------------------------------------------ Prêts
CREATE TABLE loans (
  id           BIGSERIAL PRIMARY KEY,
  owner_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  borrower_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  -- Personne sans compte, ou nom gardé si elle retire le prêt de sa liste.
  name         TEXT NOT NULL DEFAULT '',
  item         TEXT NOT NULL,
  lent_on      DATE NOT NULL,
  due_on       DATE,
  returned_at  TIMESTAMPTZ,
  reminded     BOOLEAN NOT NULL DEFAULT FALSE,
  pinged_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX loans_owner ON loans (owner_id);
CREATE INDEX loans_borrower ON loans (borrower_id);
CREATE INDEX loans_due ON loans (due_on) WHERE returned_at IS NULL AND NOT reminded;

-- ------------------------------------------------------------------ Temps de jeu (éteint au départ, 12 mois)
CREATE TABLE playtime_settings (
  user_id       BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled       BOOLEAN NOT NULL DEFAULT FALSE,
  friends       BOOLEAN NOT NULL DEFAULT FALSE,
  warn_minutes  INT NOT NULL DEFAULT 0,
  warned_on     DATE
);
CREATE TABLE playtime (
  user_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day      DATE NOT NULL,
  game     TEXT NOT NULL,
  seconds  INT NOT NULL,
  PRIMARY KEY (user_id, day, game)
);
CREATE INDEX playtime_day ON playtime (day);

-- ------------------------------------------------------------------ Planning de révision (un par personne et par salon)
CREATE TABLE exam_plans (
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  exam_on     DATE NOT NULL,
  -- Vide : tous les paquets du salon.
  decks       BIGINT[] NOT NULL DEFAULT '{}',
  off_days    DATE[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (user_id, channel_id)
);
ALTER TABLE card_progress ADD COLUMN reviewed_on DATE;
