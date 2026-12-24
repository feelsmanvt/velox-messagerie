-- Accord pour recevoir les e-mails d'information envoyés par le fondateur (désactivé par défaut).
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_news boolean NOT NULL DEFAULT false;
