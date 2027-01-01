-- Droits par grade : les modèles (Administrateur, Modérateur…) ont des droits fixes, écrits dans core/auth/staff.rs.
-- Un nom libre n'a que les droits cochés par l'Owner ; il n'en a aucun au départ.
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_rights TEXT[] NOT NULL DEFAULT '{}';

-- Qui a mis le compte en pause : un Modérateur ne lève que ses propres pauses.
ALTER TABLE users ADD COLUMN IF NOT EXISTS paused_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
UPDATE users u SET paused_by = a.id
FROM (SELECT DISTINCT ON (user_id) user_id, details->>'by' AS by FROM security_events WHERE kind = 'admin_pause' ORDER BY user_id, id DESC) e
JOIN users a ON a.id::text = e.by
WHERE u.id = e.user_id AND u.paused_until > now() AND u.paused_by IS NULL;
