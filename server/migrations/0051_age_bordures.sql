-- Âge minimum et conditions : date et version acceptées à l'inscription (vide pour les comptes d'avant).
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version TEXT NOT NULL DEFAULT '';

-- Bordure de carte de profil : libre pour tous, portée avec un décor et un effet.
ALTER TABLE users ADD COLUMN IF NOT EXISTS card_border TEXT NOT NULL DEFAULT 'none';
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS card_border TEXT NOT NULL DEFAULT 'none';

-- Effacement après 12 mois : ces deux tables n'avaient pas d'index sur la date seule.
CREATE INDEX IF NOT EXISTS login_history_time ON login_history (created_at);
CREATE INDEX IF NOT EXISTS sessions_last_seen ON sessions (last_seen);
