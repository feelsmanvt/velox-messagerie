-- Boosts appartenant aux utilisateurs : chacun peut placer ses boosts sur le serveur de son choix.
-- Origine : 'plus' (2 boosts inclus avec VELOX+, valables tant que l'abonnement court),
-- 'gift' (offert par l'Owner, 1 mois), 'purchase' (acheté, quand le paiement sera en place).
CREATE TABLE IF NOT EXISTS user_boosts (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id   BIGINT REFERENCES servers(id) ON DELETE SET NULL,
    source      TEXT NOT NULL,
    expires_at  TIMESTAMPTZ,
    granted_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    placed_at   TIMESTAMPTZ,
    -- Boosts VELOX+ : numéro du boost inclus (1, 2…), pour n'en créer qu'un par numéro.
    slot        SMALLINT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_boosts_user ON user_boosts(user_id);
CREATE INDEX IF NOT EXISTS user_boosts_server ON user_boosts(server_id) WHERE server_id IS NOT NULL;
-- Boosts VELOX+ : un par numéro et par compte.
CREATE UNIQUE INDEX IF NOT EXISTS user_boosts_plus ON user_boosts(user_id, slot) WHERE source = 'plus';

-- Niveau donné directement par l'Owner (0 à 3). Le niveau affiché (boost_level) se calcule à partir
-- des boosts de ce niveau et de ceux placés par les membres.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS granted_level INT NOT NULL DEFAULT 0;
UPDATE servers SET granted_level = boost_level WHERE granted_level = 0 AND boost_level > 0;
