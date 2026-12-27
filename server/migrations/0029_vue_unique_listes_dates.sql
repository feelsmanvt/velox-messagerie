-- Photos à vue unique, listes à cocher partagées, calendrier par salon.

-- Bouton « Aller à une date » : choisi salon par salon (toujours présent en conversation privée).
ALTER TABLE channels ADD COLUMN IF NOT EXISTS date_jump BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS messages_channel_created ON messages (channel_id, created_at);

-- Photo à vue unique : le fichier (déjà chiffré par l'appareil) est rangé hors de /media et n'a
-- aucune adresse publique. Il est effacé quand tout le monde l'a ouvert, ou après 7 jours.
CREATE TABLE view_once_files (
  id          UUID PRIMARY KEY,
  owner_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  channel_id  BIGINT REFERENCES channels(id) ON DELETE SET NULL,
  message_id  BIGINT UNIQUE REFERENCES messages(id) ON DELETE SET NULL,
  sent        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT now() + interval '7 days',
  erased_at   TIMESTAMPTZ
);
CREATE INDEX view_once_pending ON view_once_files (created_at) WHERE erased_at IS NULL;

-- Une ligne par destinataire, créée à l'envoi : seules ces personnes peuvent ouvrir, une fois.
CREATE TABLE view_once_opens (
  message_id  BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  opened_at   TIMESTAMPTZ,
  PRIMARY KEY (message_id, user_id)
);

-- Listes à cocher. Conversation chiffrée : titre et lignes de départ sont dans l'enveloppe du
-- message (repérés par `pos`), une ligne ajoutée ensuite porte sa propre enveloppe dans `label`.
CREATE TABLE checklists (
  id          BIGSERIAL PRIMARY KEY,
  channel_id  BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  title       TEXT NOT NULL DEFAULT '',
  open_add    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE checklist_items (
  id            BIGSERIAL PRIMARY KEY,
  checklist_id  BIGINT NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
  pos           INT,
  label         TEXT NOT NULL DEFAULT '',
  added_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  checked_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  checked_at    TIMESTAMPTZ
);
CREATE INDEX checklist_items_list ON checklist_items (checklist_id, id);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS checklist_id BIGINT REFERENCES checklists(id) ON DELETE SET NULL;

-- Icône de rôle : une image envoyée sur VELOX, à la place de l'émoji (`icon`).
ALTER TABLE roles ADD COLUMN IF NOT EXISTS icon_url TEXT;
