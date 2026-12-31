-- Salons vocaux : voix prioritaire et salle d'attente.
-- {"priority_role": id, "priority_level": 20, "waiting": true, "direct": [ids]}
ALTER TABLE channels ADD COLUMN voice_options JSONB NOT NULL DEFAULT '{}';
