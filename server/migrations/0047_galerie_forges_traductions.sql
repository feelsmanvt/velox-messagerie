-- Galerie d'automatisations : modèles relus par l'équipe VELOX. Aucun salon ni rôle n'y est gardé.
CREATE TABLE automation_templates (
  id          BIGSERIAL PRIMARY KEY,
  author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  -- Modèle écrit par VELOX.
  official    BOOLEAN NOT NULL DEFAULT false,
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  trigger     JSONB NOT NULL,
  conditions  JSONB NOT NULL DEFAULT '[]',
  actions     JSONB NOT NULL,
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'shown', 'refused')),
  reason      TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX automation_templates_state ON automation_templates (state);
CREATE TABLE automation_installs (
  template_id BIGINT NOT NULL REFERENCES automation_templates(id) ON DELETE CASCADE,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  PRIMARY KEY (template_id, server_id)
);
INSERT INTO automation_templates (official, name, description, trigger, conditions, actions, state) VALUES
  (true, 'Accueil complet', 'Souhaite la bienvenue et donne un rôle à chaque nouveau membre.', '{"type":"join"}', '[]',
   '[{"type":"message","channel_id":null,"text":"Bienvenue {user} sur {server} !"},{"type":"role_add","role_id":0}]', 'shown'),
  (true, 'Boîte à idées', 'Ajoute deux réactions de vote à chaque message du salon choisi.', '{"type":"message","what":"any","words":[],"channels":[]}', '[]',
   '[{"type":"react","emoji":"👍"},{"type":"react","emoji":"👎"}]', 'shown'),
  (true, 'Salon photos', 'Ajoute un cœur et ouvre une discussion sous chaque photo.', '{"type":"message","what":"image","words":[],"channels":[]}', '[]',
   '[{"type":"react","emoji":"❤️"},{"type":"thread","name":""}]', 'shown'),
  (true, 'Liens des nouveaux comptes', 'Supprime les liens envoyés par un compte créé depuis moins de 24 heures et prévient l''équipe.', '{"type":"message","what":"link","words":[],"channels":[]}', '[{"type":"account_within","hours":24}]',
   '[{"type":"delete"},{"type":"notify","text":"{user} a envoyé un lien avec un compte tout neuf"}]', 'shown');

-- Bot GitHub étendu à GitLab et Codeberg.
ALTER TABLE github_repos ADD COLUMN forge TEXT NOT NULL DEFAULT 'github' CHECK (forge IN ('github', 'gitlab', 'codeberg'));

-- Traductions corrigées par les membres. Une phrase acceptée remplace celle de l'application.
CREATE TABLE translations (
  id          BIGSERIAL PRIMARY KEY,
  lang        TEXT NOT NULL,
  source      TEXT NOT NULL,
  before      TEXT NOT NULL,
  proposal    TEXT NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'refused')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ
);
CREATE INDEX translations_state ON translations (state, lang);
-- Une seule proposition en attente par texte identique, une seule phrase affichée par texte français.
CREATE UNIQUE INDEX translations_same ON translations (lang, md5(source), md5(proposal)) WHERE state = 'pending';
CREATE UNIQUE INDEX translations_live ON translations (lang, md5(source)) WHERE state = 'accepted';
CREATE TABLE translation_votes (
  translation_id BIGINT NOT NULL REFERENCES translations(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (translation_id, user_id)
);
