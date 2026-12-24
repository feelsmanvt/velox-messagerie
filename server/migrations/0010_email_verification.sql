-- Vérification de l'adresse e-mail et connexion avec un code reçu par e-mail.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT false;
-- Seuls les comptes créés après l'activation de l'envoi d'e-mails doivent vérifier leur adresse
-- pour se connecter ; les comptes existants restent utilisables et peuvent la vérifier dans les paramètres.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verify_required boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_2fa boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS email_codes (
    user_id    bigint      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose    text        NOT NULL,          -- 'verify' (adresse) ou 'login' (connexion)
    code_hash  text        NOT NULL,
    expires_at timestamptz NOT NULL,
    attempts   int         NOT NULL DEFAULT 0,
    sent_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, purpose)
);
