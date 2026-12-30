-- Bot GitHub : dépôts reliés à un salon par une adresse secrète.
CREATE TABLE github_repos (
  id             BIGSERIAL PRIMARY KEY,
  server_id      BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  -- Vide : salon supprimé, plus rien n'est publié tant qu'un autre n'est pas choisi.
  channel_id     BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  repo           TEXT NOT NULL,
  -- Numéro du dépôt chez GitHub, retenu au premier message : il ne change pas si le dépôt est renommé.
  github_id      BIGINT,
  events         TEXT[] NOT NULL,
  token_hash     TEXT NOT NULL,
  creator_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  linked_at      TIMESTAMPTZ,
  last_event_at  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX github_repos_server ON github_repos (server_id);
