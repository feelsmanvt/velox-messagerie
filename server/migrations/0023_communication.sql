-- Discussions temporaires : un fil peut se fermer après une durée sans message (lecture seule).
-- auto_close_hours : 1, 24, 72 ou 168 ; NULL = jamais (tous les fils créés avant cette version).
ALTER TABLE channels ADD COLUMN IF NOT EXISTS auto_close_hours INT;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS activity_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS channels_auto_close ON channels (activity_at)
    WHERE kind = 'thread' AND closed_at IS NULL AND auto_close_hours IS NOT NULL;

-- Boîte de réception : retrouver vite les notifications non lues d'un compte.
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications (user_id) WHERE NOT read;
