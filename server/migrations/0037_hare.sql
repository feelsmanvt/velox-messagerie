-- Lièvre à personnaliser, autocollants personnels et animés, saisons.

-- Dernière tenue enregistrée : {"color", "eyes", "head", "neck", "face"}.
ALTER TABLE users ADD COLUMN hare JSONB;

-- Accessoires et lots de saison récupérés (« noel », « saison:noel »…). Le reste se calcule : flammes,
-- quêtes, parrainage et VELOX+.
CREATE TABLE hare_items (
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code      TEXT NOT NULL,
  got_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, code)
);

-- Un autocollant appartient à un serveur, à une personne (« Mes autocollants ») ou à VELOX (pack).
ALTER TABLE emojis ALTER COLUMN server_id DROP NOT NULL;
ALTER TABLE emojis ADD COLUMN owner_id BIGINT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE emojis ADD COLUMN pack TEXT;
ALTER TABLE emojis ADD CONSTRAINT emojis_one_home CHECK (num_nonnulls(server_id, owner_id, pack) = 1);
CREATE INDEX emojis_owner ON emojis (owner_id) WHERE owner_id IS NOT NULL;

INSERT INTO emojis (name, url, kind, pack)
SELECT v.name, '/stickers/' || v.file || '.svg', 'sticker', v.pack FROM (VALUES
  ('Salut', 'salut', 'lievre'), ('Content', 'content', 'lievre'), ('Trop cool', 'cool', 'lievre'), ('Bravo', 'bravo', 'lievre'),
  ('Dodo', 'dodo', 'lievre'), ('On fête ça', 'fete', 'lievre'), ('Coup de cœur', 'coeur', 'lievre'), ('Musique', 'musique', 'lievre'),
  ('À table', 'table', 'lievre'), ('Pirate', 'pirate', 'lievre'),
  ('Bonnet', 'noel-bonnet', 'noel'), ('Au chaud', 'noel-chaud', 'noel'), ('Sieste', 'noel-sieste', 'noel'), ('Fête', 'noel-fete', 'noel'),
  ('Sorcier', 'halloween-sorcier', 'halloween'), ('Citrouille', 'halloween-citrouille', 'halloween'), ('Brr', 'halloween-brr', 'halloween'), ('Moustache', 'halloween-moustache', 'halloween'),
  ('Paille', 'ete-paille', 'ete'), ('Soleil', 'ete-soleil', 'ete'), ('Sieste', 'ete-sieste', 'ete'), ('Fleur', 'ete-fleur', 'ete')
) AS v(name, file, pack);
