-- VELOX Identity : VELOX comme fournisseur d'identité OpenID Connect (bêta privée).
-- Ajout seulement : aucune table existante n'est modifiée. Les jetons, codes et secrets ne sont
-- gardés que sous forme d'empreinte SHA-256.

-- 1. Applications (sites) déclarées par les développeurs.
CREATE TABLE identity_apps (
    id                BIGSERIAL PRIMARY KEY,
    client_id         TEXT NOT NULL UNIQUE,
    owner_id          BIGINT REFERENCES users(id) ON DELETE SET NULL,
    name              TEXT NOT NULL,
    website           TEXT NOT NULL,
    privacy_url       TEXT NOT NULL,
    logo_url          TEXT,
    secret_hash       TEXT NOT NULL,
    secret_created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    scopes            TEXT[] NOT NULL DEFAULT '{}',
    require_mfa       BOOLEAN NOT NULL DEFAULT FALSE,
    session_secs      INT NOT NULL DEFAULT 604800 CHECK (session_secs BETWEEN 3600 AND 2592000),
    test_mode         BOOLEAN NOT NULL DEFAULT TRUE,
    status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
    status_reason     TEXT NOT NULL DEFAULT '',
    verified          BOOLEAN NOT NULL DEFAULT FALSE,
    logout_url        TEXT,
    logout_tested_at  TIMESTAMPTZ,
    erasure_url       TEXT,
    erasure_tested_at TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX identity_apps_owner ON identity_apps(owner_id);

-- 2. Adresses de retour, comparées caractère par caractère.
CREATE TABLE identity_redirects (
    app_id BIGINT NOT NULL REFERENCES identity_apps(id) ON DELETE CASCADE,
    uri    TEXT NOT NULL,
    PRIMARY KEY (app_id, uri)
);

-- 3. Personnes fictives d'une application (mode test).
CREATE TABLE identity_test_users (
    id        BIGSERIAL PRIMARY KEY,
    app_id    BIGINT NOT NULL REFERENCES identity_apps(id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    profile   JSONB NOT NULL DEFAULT '{}'::jsonb,
    suspended BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX identity_test_users_app ON identity_test_users(app_id);

-- 4. Identifiant stable d'une personne pour une application. Séparé de l'accord : il survit à une révocation.
CREATE TABLE identity_subjects (
    sub          TEXT PRIMARY KEY,
    app_id       BIGINT NOT NULL REFERENCES identity_apps(id) ON DELETE CASCADE,
    user_id      BIGINT REFERENCES users(id) ON DELETE CASCADE,
    test_user_id BIGINT REFERENCES identity_test_users(id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (test_user_id IS NULL)),
    UNIQUE (app_id, user_id),
    UNIQUE (app_id, test_user_id)
);
CREATE INDEX identity_subjects_user ON identity_subjects(user_id);

-- 5. Accords. Un accord retiré n'est jamais réactivé : un nouvel accord crée une nouvelle ligne.
CREATE TABLE identity_grants (
    id         BIGSERIAL PRIMARY KEY,
    sub        TEXT NOT NULL REFERENCES identity_subjects(sub) ON DELETE CASCADE,
    -- NULL : profil principal. Sans clé étrangère : si le profil choisi est supprimé, l'accord ne vaut plus,
    -- au lieu de présenter sans prévenir le profil principal.
    profile_id BIGINT,
    scopes     TEXT[] NOT NULL,
    asked      TEXT[] NOT NULL,
    duration   TEXT NOT NULL DEFAULT 'forever',
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used  TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX identity_grants_active ON identity_grants(sub) WHERE revoked_at IS NULL;

-- 6. Sessions ouvertes sur les sites.
CREATE TABLE identity_sessions (
    id         UUID PRIMARY KEY,
    grant_id   BIGINT NOT NULL REFERENCES identity_grants(id) ON DELETE CASCADE,
    scopes     TEXT[] NOT NULL,
    auth_time  TIMESTAMPTZ NOT NULL,
    mfa        BOOLEAN NOT NULL DEFAULT FALSE,
    nonce      TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX identity_sessions_grant ON identity_sessions(grant_id);

-- 7. Codes d'autorisation : 60 secondes, usage unique.
CREATE TABLE identity_codes (
    code_hash    TEXT PRIMARY KEY,
    app_id       BIGINT NOT NULL REFERENCES identity_apps(id) ON DELETE CASCADE,
    grant_id     BIGINT NOT NULL REFERENCES identity_grants(id) ON DELETE CASCADE,
    redirect_uri TEXT NOT NULL,
    challenge    TEXT NOT NULL,
    nonce        TEXT,
    scopes       TEXT[] NOT NULL,
    auth_time    TIMESTAMPTZ NOT NULL,
    mfa          BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at   TIMESTAMPTZ NOT NULL,
    used_at      TIMESTAMPTZ,
    session_id   UUID REFERENCES identity_sessions(id) ON DELETE SET NULL
);
CREATE INDEX identity_codes_expiry ON identity_codes(expires_at);

-- 8. Jetons des sites. Table séparée de `sessions` : ils n'ouvrent aucune route de VELOX.
CREATE TABLE identity_tokens (
    token_hash TEXT PRIMARY KEY,
    session_id UUID NOT NULL REFERENCES identity_sessions(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('access','refresh')),
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ
);
CREATE INDEX identity_tokens_session ON identity_tokens(session_id);
CREATE INDEX identity_tokens_expiry ON identity_tokens(expires_at);

-- 9. Historique : noms des informations transmises, jamais leur valeur. Gardé 12 mois.
CREATE TABLE identity_history (
    id           BIGSERIAL PRIMARY KEY,
    app_id       BIGINT NOT NULL REFERENCES identity_apps(id) ON DELETE CASCADE,
    user_id      BIGINT REFERENCES users(id) ON DELETE CASCADE,
    test_user_id BIGINT REFERENCES identity_test_users(id) ON DELETE CASCADE,
    session_id   UUID,
    action       TEXT NOT NULL,
    data         TEXT[] NOT NULL DEFAULT '{}',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX identity_history_user ON identity_history(user_id, app_id, id DESC);
CREATE INDEX identity_history_app ON identity_history(app_id, id DESC);
CREATE INDEX identity_history_session ON identity_history(session_id);

-- 10. Demandes de suppression. Elles restent suivies après la suppression du compte VELOX.
CREATE TABLE identity_erasures (
    id          BIGSERIAL PRIMARY KEY,
    app_id      BIGINT NOT NULL REFERENCES identity_apps(id) ON DELETE CASCADE,
    user_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    sub         TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','received','in_progress','completed','partial','refused','no_response')),
    reason      TEXT NOT NULL DEFAULT '',
    reminders   INT NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    received_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    deadline    TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 days'
);
-- Une seule demande en cours par personne et par application.
CREATE UNIQUE INDEX identity_erasures_open ON identity_erasures(app_id, sub) WHERE finished_at IS NULL;
CREATE INDEX identity_erasures_user ON identity_erasures(user_id);

-- 11. Notifications signées à envoyer aux sites.
CREATE TABLE identity_events (
    id          BIGSERIAL PRIMARY KEY,
    app_id      BIGINT NOT NULL REFERENCES identity_apps(id) ON DELETE CASCADE,
    user_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('logout','erasure')),
    cause       TEXT NOT NULL,
    batch       UUID,
    sub         TEXT NOT NULL,
    erasure_id  BIGINT REFERENCES identity_erasures(id) ON DELETE CASCADE,
    status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','no_response','unsupported')),
    attempts    INT NOT NULL DEFAULT 0,
    next_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    done_at     TIMESTAMPTZ
);
CREATE INDEX identity_events_due ON identity_events(next_at) WHERE status = 'pending';
CREATE INDEX identity_events_app ON identity_events(app_id, id DESC);
CREATE INDEX identity_events_user ON identity_events(user_id, id DESC);
