-- VELOX+ (abonnement offert par l'Owner pour l'instant) et grade d'équipe (Support, Modérateur…).
ALTER TABLE users ADD COLUMN IF NOT EXISTS plus_until timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_role text;
