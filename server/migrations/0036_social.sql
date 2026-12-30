-- Stories, listes d'amis, surnoms privés, anniversaires, quêtes, parrainage, joueurs et dates à trouver.

-- ------------------------------------------------------------------ Listes et surnoms (privés)
CREATE TABLE friend_lists (
  id        BIGSERIAL PRIMARY KEY,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name      TEXT NOT NULL,
  position  INT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX friend_lists_name ON friend_lists (user_id, lower(name));
CREATE TABLE friend_list_members (
  list_id   BIGINT NOT NULL REFERENCES friend_lists(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, user_id)
);
ALTER TABLE users ADD COLUMN friend_lists_ready BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE private_names (
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name      TEXT NOT NULL,
  PRIMARY KEY (user_id, target_id)
);

-- Une personne qui n'est plus amie sort des listes : elle ne verra pas les prochaines stories.
CREATE FUNCTION friend_lists_forget() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'friend' AND (TG_OP = 'DELETE' OR NEW.status <> 'friend') THEN
    DELETE FROM friend_list_members m USING friend_lists l WHERE l.id = m.list_id AND l.user_id = OLD.user_id AND m.user_id = OLD.other_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER friend_lists_forget AFTER UPDATE OR DELETE ON relationships FOR EACH ROW EXECUTE FUNCTION friend_lists_forget();

-- ------------------------------------------------------------------ Stories
CREATE TABLE stories (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Fichier hors des adresses publiques ; vide pour une story en texte.
  file        UUID,
  mime        TEXT,
  content     TEXT NOT NULL DEFAULT '',
  style       INT NOT NULL DEFAULT 0,
  list_name   TEXT,
  replies     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE INDEX stories_user ON stories (user_id, id);
CREATE INDEX stories_expiry ON stories (expires_at);
-- Personnes choisies au moment de publier : ajouter quelqu'un à la liste ensuite ne lui montre rien.
CREATE TABLE story_audience (
  story_id  BIGINT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ,
  PRIMARY KEY (story_id, user_id)
);
CREATE INDEX story_audience_user ON story_audience (user_id);

-- ------------------------------------------------------------------ Anniversaires (jamais l'année)
CREATE TABLE birthdays (
  user_id        BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  day            INT,
  month          INT,
  notify_friends BOOLEAN NOT NULL DEFAULT TRUE,
  -- Dernière année fêtée : effacer puis remettre sa date ne prévient pas deux fois.
  last_year      INT NOT NULL DEFAULT 0
);
CREATE TABLE birthday_servers (
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, server_id)
);
CREATE TABLE birthday_posts (
  id         BIGSERIAL PRIMARY KEY,
  server_id  BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year       INT NOT NULL,
  message_id BIGINT,
  UNIQUE (server_id, user_id, year)
);
CREATE TABLE birthday_wishes (
  post_id   BIGINT NOT NULL REFERENCES birthday_posts(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, user_id)
);

-- ------------------------------------------------------------------ Quêtes de la semaine
CREATE TABLE quest_hits (
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week      DATE NOT NULL,
  quest     TEXT NOT NULL,
  -- Ce qui a compté (un jour, un sondage, une partie) : la même chose ne compte pas deux fois.
  key       TEXT NOT NULL,
  PRIMARY KEY (user_id, week, quest, key)
);
CREATE TABLE quest_done (
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week      DATE NOT NULL,
  quest     TEXT NOT NULL,
  done_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, week, quest)
);

-- ------------------------------------------------------------------ Parrainage
ALTER TABLE users ADD COLUMN referral_code TEXT;
CREATE UNIQUE INDEX users_referral_code ON users (referral_code) WHERE referral_code IS NOT NULL;
CREATE TABLE referrals (
  user_id     BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sponsor_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Vrai une fois l'adresse e-mail confirmée.
  confirmed   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX referrals_sponsor ON referrals (sponsor_id);

-- ------------------------------------------------------------------ Trouver des joueurs
CREATE TABLE player_searches (
  id            BIGSERIAL PRIMARY KEY,
  channel_id    BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  note          TEXT NOT NULL DEFAULT '',
  voice_id      BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  places        INT NOT NULL,
  starts_at     TIMESTAMPTZ NOT NULL,
  reminded      BOOLEAN NOT NULL DEFAULT FALSE,
  closed_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX player_searches_due ON player_searches (starts_at) WHERE NOT reminded AND closed_at IS NULL;
CREATE TABLE player_search_members (
  search_id BIGINT NOT NULL REFERENCES player_searches(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  maybe     BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (search_id, user_id)
);

-- ------------------------------------------------------------------ Trouver une date
CREATE TABLE date_polls (
  id         BIGSERIAL PRIMARY KEY,
  channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  slots      TIMESTAMPTZ[] NOT NULL,
  ends_at    TIMESTAMPTZ,
  closed_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE date_poll_answers (
  poll_id   BIGINT NOT NULL REFERENCES date_polls(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Créneaux où la personne est libre ; vide = aucun.
  picks     INT[] NOT NULL DEFAULT '{}',
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, user_id)
);
