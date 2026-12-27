-- Alerte de nouvelle connexion, compte en pause, discussions masquées.

-- Empreinte de l'identifiant tiré au hasard par chaque appareil : reconnaît un appareil déjà utilisé.
ALTER TABLE login_history ADD COLUMN IF NOT EXISTS device_hash TEXT;

-- Connexion depuis un appareil inconnu. Le lien du mail (« Ce n'est pas moi ») marche 7 jours ;
-- seule l'empreinte de son jeton est gardée.
CREATE TABLE login_alerts (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id  UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  device      TEXT NOT NULL,
  place       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  refused_at  TIMESTAMPTZ
);
CREATE INDEX login_alerts_user ON login_alerts (user_id, created_at DESC);

-- « Ce n'est pas moi » : chaque connexion demande un code par mail jusqu'au changement de mot de passe.
ALTER TABLE users ADD COLUMN IF NOT EXISTS login_protected BOOLEAN NOT NULL DEFAULT FALSE;

-- Compte en pause, décidé par l'équipe VELOX : rien n'est retiré, la connexion est refusée.
-- « infinity » = sans date de retour ; une date passée n'a plus d'effet.
ALTER TABLE users ADD COLUMN IF NOT EXISTS paused_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pause_reason TEXT;

-- Code des discussions masquées (haché) ; la liste est dans les réglages, clé « maskedDms ».
ALTER TABLE users ADD COLUMN IF NOT EXISTS masked_code_hash TEXT;
