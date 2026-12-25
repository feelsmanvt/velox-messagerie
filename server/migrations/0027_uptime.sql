-- Page /uptime : état des services de VELOX. Ajout seulement : aucune table existante n'est modifiée.

-- Un contrôle par service et par minute, gardé 48 heures. state : 0 panne, 1 en ligne, 2 maintenance.
CREATE TABLE uptime_checks (
    monitor  TEXT NOT NULL,
    at       TIMESTAMPTZ NOT NULL,
    state    SMALLINT NOT NULL,
    ms       INT,
    PRIMARY KEY (monitor, at)
);
CREATE INDEX uptime_checks_at ON uptime_checks(at);

-- Totaux par jour (heure de Paris), gardés 100 jours. La maintenance n'est pas comptée.
CREATE TABLE uptime_days (
    monitor  TEXT NOT NULL,
    day      DATE NOT NULL,
    ok       INT NOT NULL DEFAULT 0,
    total    INT NOT NULL DEFAULT 0,
    PRIMARY KEY (monitor, day)
);

-- monitor = 'velox' : tout VELOX était arrêté (constaté au redémarrage).
CREATE TABLE uptime_incidents (
    id          BIGSERIAL PRIMARY KEY,
    monitor     TEXT NOT NULL,
    started_at  TIMESTAMPTZ NOT NULL,
    ended_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX uptime_incidents_open ON uptime_incidents(monitor) WHERE ended_at IS NULL;
CREATE INDEX uptime_incidents_started ON uptime_incidents(started_at DESC);
