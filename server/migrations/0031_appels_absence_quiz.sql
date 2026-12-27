-- Salon d'absence, quiz personnels et fichiers prêtés à une activité d'appel.

-- Personnes inactives en vocal : déplacées dans ce salon après ce délai (en minutes).
ALTER TABLE servers ADD COLUMN IF NOT EXISTS afk_channel_id BIGINT REFERENCES channels(id) ON DELETE SET NULL;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS afk_minutes INT NOT NULL DEFAULT 15;

-- Quiz écrits par un membre, gardés pour une prochaine fois.
-- questions : [{"q": "…", "a": ["…", "…"], "c": 0}] (c = position de la bonne réponse).
CREATE TABLE quizzes (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  questions   JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX quizzes_user ON quizzes (user_id, updated_at DESC);

-- Musiques et vidéos envoyées pour « Écouter / Regarder ensemble » : effacées à la fin de l'activité
-- (ou au démarrage du serveur, les activités n'étant gardées qu'en mémoire).
CREATE TABLE activity_files (
  name        TEXT PRIMARY KEY,
  channel_id  BIGINT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
