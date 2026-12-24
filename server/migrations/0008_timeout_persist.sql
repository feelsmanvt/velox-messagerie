-- Exclusions temporaires conservées quand le membre quitte le serveur,
-- réappliquées s'il revient avant la fin (sinon quitter puis revenir effaçait la sanction).
CREATE TABLE IF NOT EXISTS server_timeouts (
    server_id   BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    until       TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (server_id, user_id)
);
