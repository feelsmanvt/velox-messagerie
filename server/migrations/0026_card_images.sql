-- Image d'une carte VELOX Identity, montrée en aperçu quand son lien est envoyé ailleurs (Discord, WhatsApp…).
-- Fabriquée par l'application du propriétaire ; effacée dès que les réglages ou le lien de la carte changent.
CREATE TABLE profile_card_images (
    card_id     BIGINT PRIMARY KEY REFERENCES profile_cards(id) ON DELETE CASCADE,
    -- Empreinte du contenu de la carte au moment de l'image : différente, l'image est à refaire.
    key         TEXT NOT NULL,
    width       INT NOT NULL,
    height      INT NOT NULL,
    data        BYTEA NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
