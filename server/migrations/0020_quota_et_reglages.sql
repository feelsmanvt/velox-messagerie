-- Quota d'envoi gardé en base : il survit aux redémarrages, et les bots comptent pour leur propriétaire.
CREATE TABLE IF NOT EXISTS upload_usage (
    id          BIGSERIAL PRIMARY KEY,
    owner_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    size        BIGINT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS upload_usage_owner ON upload_usage (owner_id, created_at);

-- « Ne pas déranger » programmé : un réglage d'un type inattendu vaut « désactivé » au lieu de
-- provoquer une erreur (qui coupait les notifications de tous les destinataires du même envoi).
CREATE OR REPLACE FUNCTION velox_in_dnd(s JSONB, tz TEXT) RETURNS BOOLEAN AS $$
DECLARE
    f TIME; t TIME; n TIME;
BEGIN
    IF s IS NULL OR (s->'dndSchedule'->'enabled') IS DISTINCT FROM 'true'::jsonb THEN
        RETURN FALSE;
    END IF;
    BEGIN
        f := (s->'dndSchedule'->>'from')::time;
        t := (s->'dndSchedule'->>'to')::time;
        n := (now() AT TIME ZONE coalesce(nullif(tz, ''), 'Europe/Paris'))::time;
    EXCEPTION WHEN others THEN
        RETURN FALSE;
    END;
    IF f IS NULL OR t IS NULL OR f = t THEN RETURN FALSE; END IF;
    IF f < t THEN RETURN n >= f AND n < t; END IF;
    RETURN n >= f OR n < t;
END;
$$ LANGUAGE plpgsql STABLE;
