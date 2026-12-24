-- VELOX — schéma initial PostgreSQL

-- ============================================================ COMPTES
CREATE TABLE users (
    id                      BIGSERIAL PRIMARY KEY,
    username                TEXT NOT NULL,
    email                   TEXT NOT NULL,
    password_hash           TEXT NOT NULL,
    display_name            TEXT,
    avatar_url              TEXT,
    banner_url              TEXT,
    bio                     TEXT NOT NULL DEFAULT '',
    accent_color            TEXT,
    frame                   TEXT NOT NULL DEFAULT 'none',
    profile_effect          TEXT NOT NULL DEFAULT 'none',
    status                  TEXT NOT NULL DEFAULT 'online',
    custom_status_text      TEXT,
    custom_status_emoji     TEXT,
    custom_status_expires_at TIMESTAMPTZ,
    activity                JSONB,
    activity_visible        BOOLEAN NOT NULL DEFAULT TRUE,
    xp                      BIGINT NOT NULL DEFAULT 0,
    level                   INT NOT NULL DEFAULT 1,
    messages_sent           BIGINT NOT NULL DEFAULT 0,
    last_xp_at              TIMESTAMPTZ,
    last_daily_bonus        DATE,
    totp_secret_enc         TEXT,
    totp_pending_enc        TEXT,
    totp_enabled            BOOLEAN NOT NULL DEFAULT FALSE,
    totp_backup_codes       TEXT[] NOT NULL DEFAULT '{}',
    e2ee_public_key         TEXT,
    e2ee_private_key_enc    TEXT,
    timezone                TEXT NOT NULL DEFAULT 'Europe/Paris',
    settings                JSONB NOT NULL DEFAULT '{}'::jsonb,
    banned_until            TIMESTAMPTZ,
    ban_reason              TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX users_email_lower ON users (lower(email));

CREATE TABLE user_profiles (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    display_name    TEXT,
    avatar_url      TEXT,
    banner_url      TEXT,
    bio             TEXT NOT NULL DEFAULT '',
    accent_color    TEXT,
    frame           TEXT NOT NULL DEFAULT 'none',
    profile_effect  TEXT NOT NULL DEFAULT 'none',
    active          BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
    id          UUID PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    client      TEXT NOT NULL DEFAULT 'web',
    device      TEXT NOT NULL DEFAULT '',
    ip          TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    revoked     BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_history (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    success     BOOLEAN NOT NULL,
    client      TEXT NOT NULL DEFAULT '',
    device      TEXT NOT NULL DEFAULT '',
    ip          TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX login_history_user ON login_history(user_id, created_at DESC);

CREATE TABLE relationships (
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    other_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status      TEXT NOT NULL, -- 'friend' | 'outgoing' | 'incoming' | 'blocked'
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, other_id)
);

CREATE TABLE achievements (
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code        TEXT NOT NULL,
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, code)
);

CREATE TABLE notifications (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    data        JSONB NOT NULL DEFAULT '{}'::jsonb,
    read        BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user ON notifications(user_id, created_at DESC);

-- ============================================================ SERVEURS
CREATE TABLE servers (
    id                  BIGSERIAL PRIMARY KEY,
    name                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    icon_url            TEXT,
    banner_url          TEXT,
    owner_id            BIGINT NOT NULL REFERENCES users(id),
    is_official         BOOLEAN NOT NULL DEFAULT FALSE,
    is_public           BOOLEAN NOT NULL DEFAULT FALSE,
    tags                TEXT[] NOT NULL DEFAULT '{}',
    welcome_message     TEXT NOT NULL DEFAULT 'Bienvenue {user} sur **{server}** !',
    welcome_channel_id  BIGINT,
    rules               TEXT NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE server_members (
    server_id       BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nickname        TEXT,
    accepted_rules  BOOLEAN NOT NULL DEFAULT FALSE,
    joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (server_id, user_id)
);
CREATE INDEX server_members_user ON server_members(user_id);

CREATE TABLE roles (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    color       TEXT,
    icon        TEXT,
    permissions BIGINT NOT NULL DEFAULT 0,
    position    INT NOT NULL DEFAULT 0,
    hoist       BOOLEAN NOT NULL DEFAULT FALSE,
    is_default  BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE member_roles (
    server_id   BIGINT NOT NULL,
    user_id     BIGINT NOT NULL,
    role_id     BIGINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    PRIMARY KEY (server_id, user_id, role_id),
    FOREIGN KEY (server_id, user_id) REFERENCES server_members(server_id, user_id) ON DELETE CASCADE
);

CREATE TABLE server_bans (
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason      TEXT NOT NULL DEFAULT '',
    actor_id    BIGINT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (server_id, user_id)
);

CREATE TABLE invites (
    code        TEXT PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    creator_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uses        INT NOT NULL DEFAULT 0,
    max_uses    INT,
    expires_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE categories (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    position    INT NOT NULL DEFAULT 0
);

-- kind : text | voice | announcement | dm | group | thread
CREATE TABLE channels (
    id                  BIGSERIAL PRIMARY KEY,
    server_id           BIGINT REFERENCES servers(id) ON DELETE CASCADE,
    category_id         BIGINT REFERENCES categories(id) ON DELETE SET NULL,
    kind                TEXT NOT NULL,
    name                TEXT NOT NULL DEFAULT '',
    topic               TEXT NOT NULL DEFAULT '',
    icon_url            TEXT,
    position            INT NOT NULL DEFAULT 0,
    owner_id            BIGINT REFERENCES users(id) ON DELETE SET NULL,
    parent_channel_id   BIGINT REFERENCES channels(id) ON DELETE CASCADE,
    parent_message_id   BIGINT,
    e2ee                BOOLEAN NOT NULL DEFAULT FALSE,
    locked_until        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX channels_server ON channels(server_id);
CREATE INDEX channels_parent ON channels(parent_channel_id);

CREATE TABLE channel_members (
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX channel_members_user ON channel_members(user_id);

CREATE TABLE read_states (
    user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id      BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    last_read_id    BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, channel_id)
);

-- ============================================================ MESSAGES
CREATE TABLE polls (
    id          BIGSERIAL PRIMARY KEY,
    channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    question    TEXT NOT NULL,
    options     JSONB NOT NULL,
    multiple    BOOLEAN NOT NULL DEFAULT FALSE,
    ends_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE poll_votes (
    poll_id      BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_index INT NOT NULL,
    PRIMARY KEY (poll_id, user_id, option_index)
);

-- kind : default | system | voice | flame_photo | poll | sticker
CREATE TABLE messages (
    id              BIGSERIAL PRIMARY KEY,
    channel_id      BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
    content         TEXT NOT NULL DEFAULT '',
    encrypted       BOOLEAN NOT NULL DEFAULT FALSE,
    kind            TEXT NOT NULL DEFAULT 'default',
    reply_to_id     BIGINT,
    attachments     JSONB NOT NULL DEFAULT '[]'::jsonb,
    mentions        BIGINT[] NOT NULL DEFAULT '{}',
    poll_id         BIGINT REFERENCES polls(id) ON DELETE SET NULL,
    sticker_id      BIGINT,
    thread_id       BIGINT,
    pinned          BOOLEAN NOT NULL DEFAULT FALSE,
    edited_at       TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX messages_channel ON messages(channel_id, id DESC);
CREATE INDEX messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX messages_author ON messages(author_id);

CREATE TABLE reactions (
    message_id  BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji       TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE bookmarks (
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id  BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, message_id)
);

CREATE TABLE scheduled_messages (
    id              BIGSERIAL PRIMARY KEY,
    channel_id      BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content         TEXT NOT NULL,
    encrypted       BOOLEAN NOT NULL DEFAULT FALSE,
    attachments     JSONB NOT NULL DEFAULT '[]'::jsonb,
    mentions        BIGINT[] NOT NULL DEFAULT '{}',
    send_at         TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX scheduled_due ON scheduled_messages(send_at);

CREATE TABLE emojis (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    url         TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'emoji', -- emoji | sticker
    creator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================ AUDIT (chaîne de hachage, append-only)
CREATE TABLE audit_logs (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL,
    actor_id    BIGINT,
    action      TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id   BIGINT,
    details     JSONB NOT NULL DEFAULT '{}'::jsonb,
    prev_hash   TEXT NOT NULL,
    hash        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_server ON audit_logs(server_id, id DESC);

CREATE FUNCTION audit_logs_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs est en ajout seul (infalsifiable)';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();

-- ============================================================ ÉVÉNEMENTS
CREATE TABLE events (
    id          BIGSERIAL PRIMARY KEY,
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    creator_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    channel_id  BIGINT REFERENCES channels(id) ON DELETE SET NULL,
    starts_at   TIMESTAMPTZ NOT NULL,
    ends_at     TIMESTAMPTZ,
    reminded    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE event_interests (
    event_id    BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (event_id, user_id)
);

-- ============================================================ FLAMMES
-- status : pending | active | lost
CREATE TABLE flames (
    id              BIGSERIAL PRIMARY KEY,
    channel_id      BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    creator_id      BIGINT REFERENCES users(id) ON DELETE SET NULL,
    status          TEXT NOT NULL DEFAULT 'pending',
    count           INT NOT NULL DEFAULT 0,
    best            INT NOT NULL DEFAULT 0,
    timezone        TEXT NOT NULL DEFAULT 'Europe/Paris',
    current_day     DATE,
    started_at      TIMESTAMPTZ,
    lost_at         TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX flames_one_per_channel ON flames(channel_id);

CREATE TABLE flame_members (
    flame_id    BIGINT NOT NULL REFERENCES flames(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accepted    BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (flame_id, user_id)
);

CREATE TABLE flame_nonces (
    nonce       TEXT PRIMARY KEY,
    flame_id    BIGINT NOT NULL REFERENCES flames(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    issued_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    used        BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE flame_submissions (
    id              BIGSERIAL PRIMARY KEY,
    flame_id        BIGINT NOT NULL REFERENCES flames(id) ON DELETE CASCADE,
    user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day             DATE NOT NULL,
    nonce           TEXT NOT NULL UNIQUE,
    message_id      BIGINT,
    submitted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (flame_id, user_id, day)
);

CREATE TABLE flame_history (
    id          BIGSERIAL PRIMARY KEY,
    flame_id    BIGINT NOT NULL REFERENCES flames(id) ON DELETE CASCADE,
    event       TEXT NOT NULL, -- started | validated | lost | restarted
    count       INT NOT NULL,
    day         DATE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================ ADMINISTRATION & SÉCURITÉ
CREATE TABLE reports (
    id          BIGSERIAL PRIMARY KEY,
    reporter_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    target_type TEXT NOT NULL, -- user | message | server
    target_id   BIGINT NOT NULL,
    reason      TEXT NOT NULL,
    details     TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'open', -- open | reviewing | resolved | rejected
    handled_by  BIGINT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE security_events (
    id          BIGSERIAL PRIMARY KEY,
    kind        TEXT NOT NULL,
    user_id     BIGINT,
    ip          TEXT NOT NULL DEFAULT '',
    details     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX security_events_time ON security_events(created_at DESC);

CREATE TABLE announcements (
    id          BIGSERIAL PRIMARY KEY,
    author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL,
    level       TEXT NOT NULL DEFAULT 'info', -- info | warning | critical
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE app_config (
    key     TEXT PRIMARY KEY,
    value   JSONB NOT NULL
);
INSERT INTO app_config (key, value) VALUES
    ('maintenance', '{"enabled": false, "message": ""}'),
    ('versions', '{"web": {"current": "0.1.0", "minimum": "0.1.0"}, "windows": {"current": "0.1.0", "minimum": "0.1.0"}, "android": {"current": "0.1.0", "minimum": "0.1.0"}}');
