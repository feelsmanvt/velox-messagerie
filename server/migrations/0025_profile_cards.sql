-- VELOX Identity : carte de profil à partager, avec un lien et un QR code pour s'ajouter en ami.
-- Ajout seulement : aucune table existante n'est modifiée.

CREATE TABLE profile_cards (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- NULL : compte sans profil multiple.
    profile_id  BIGINT REFERENCES user_profiles(id) ON DELETE CASCADE,
    -- Code du lien : le changer rend inutiles l'ancien lien et l'ancien QR code.
    code        TEXT NOT NULL UNIQUE,
    -- Numéro affiché sur la carte, tiré au hasard (sans rapport avec l'identifiant du compte).
    number      TEXT NOT NULL UNIQUE,
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    options     JSONB NOT NULL DEFAULT '{}'::jsonb,
    expires_at  TIMESTAMPTZ,
    max_uses    INT CHECK (max_uses > 0),
    uses        INT NOT NULL DEFAULT 0,
    opens       BIGINT NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX profile_cards_owner ON profile_cards(user_id, coalesce(profile_id, 0));

-- Code « en personne » : 5 minutes, une seule utilisation, un seul à la fois par compte.
CREATE TABLE profile_card_live (
    user_id     BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    card_id     BIGINT NOT NULL REFERENCES profile_cards(id) ON DELETE CASCADE,
    code_hash   TEXT NOT NULL UNIQUE,
    expires_at  TIMESTAMPTZ NOT NULL
);
