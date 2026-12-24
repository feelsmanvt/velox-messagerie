-- Personnalisation du profil : couleur ou dégradé du nom et du fond, police du nom.
-- Format : {"name": {"colors": ["#rrggbb", ...], "angle": 90}, "bg": {...}, "font": "default"}
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_style JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS profile_style JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Salons : mode lent (secondes entre deux messages d'un membre) et emoji affiché devant le nom.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS slowmode INT NOT NULL DEFAULT 0;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS emoji TEXT;
CREATE INDEX IF NOT EXISTS messages_channel_author ON messages(channel_id, author_id, created_at DESC);
