-- Bot Grades : promotions et rétrogradations temporaires (/rankup @membre 1j, /derank @membre 2h).
-- À l'échéance, le grade donné est retiré et le grade d'avant est rendu.
CREATE TABLE IF NOT EXISTS member_rank_temps (
    server_id        BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id          BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Grade donné pour la durée (NULL : rétrogradé sans grade).
    role_id          BIGINT REFERENCES roles(id) ON DELETE CASCADE,
    -- Grade rendu à l'échéance (NULL : aucun).
    previous_role_id BIGINT REFERENCES roles(id) ON DELETE SET NULL,
    granted_by       BIGINT REFERENCES users(id) ON DELETE SET NULL,
    channel_id       BIGINT REFERENCES channels(id) ON DELETE SET NULL,
    expires_at       TIMESTAMPTZ NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (server_id, user_id)
);
CREATE INDEX IF NOT EXISTS member_rank_temps_due ON member_rank_temps(expires_at);
