-- Automatisations, réponses automatiques, économie et journal des webhooks.

CREATE TABLE automations (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  -- Les actions sont faites avec les droits de cette personne, vérifiés à chaque fois.
  creator_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  trigger     JSONB NOT NULL,
  conditions  JSONB NOT NULL DEFAULT '[]',
  actions     JSONB NOT NULL,
  month       DATE,
  month_runs  INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX automations_server ON automations (server_id) WHERE enabled;
CREATE TABLE automation_runs (
  id             BIGSERIAL PRIMARY KEY,
  automation_id  BIGINT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  user_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  -- Vide : tout s'est bien passé.
  error          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX automation_runs_auto ON automation_runs (automation_id, id DESC);

-- Économie : des pièces fictives, propres à chaque serveur. Rien ne s'achète avec de l'argent.
CREATE TABLE wallets (
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  balance     BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
  daily_on    DATE,
  day         DATE,
  earned      INT NOT NULL DEFAULT 0,
  lost        BIGINT NOT NULL DEFAULT 0,
  wheel_at    TIMESTAMPTZ,
  PRIMARY KEY (server_id, user_id)
);
CREATE INDEX wallets_rank ON wallets (server_id, balance DESC);
CREATE TABLE economy_items (
  id          BIGSERIAL PRIMARY KEY,
  server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  role_id     BIGINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  note        TEXT NOT NULL DEFAULT '',
  price       BIGINT NOT NULL CHECK (price > 0),
  -- Durée en jours ; vide : sans limite.
  days        INT,
  UNIQUE (server_id, role_id)
);

-- Envois des webhooks sortants. Ni le contenu, ni l'adresse, ni la clé.
CREATE TABLE hook_deliveries (
  id          BIGSERIAL PRIMARY KEY,
  hook_id     BIGINT NOT NULL REFERENCES server_hooks(id) ON DELETE CASCADE,
  event       TEXT NOT NULL,
  status      INT,
  error       TEXT,
  ms          INT NOT NULL DEFAULT 0,
  tries       TIMESTAMPTZ[] NOT NULL DEFAULT '{}',
  next_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX hook_deliveries_hook ON hook_deliveries (hook_id, id DESC);
CREATE INDEX hook_deliveries_next ON hook_deliveries (next_at) WHERE next_at IS NOT NULL;
