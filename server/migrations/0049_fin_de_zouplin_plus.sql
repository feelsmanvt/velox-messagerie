-- Fin de Zouplin+ : ses avantages vont à tout le monde. Les effets de profil se gagnent avec les quêtes,
-- un boost ne fait que monter un serveur sur la page d'accueil, et deux badges sans avantage arrivent.
-- Rien n'est supprimé du schéma (plus_until, boost_level…) : l'ancienne version peut encore redémarrer.

-- ------------------------------------------------------------------ Testeur et Soutien
ALTER TABLE users ADD COLUMN IF NOT EXISTS tester BOOLEAN NOT NULL DEFAULT FALSE;
-- Date où l'équipe a donné le badge Soutien (vide : pas de badge).
ALTER TABLE users ADD COLUMN IF NOT EXISTS supporter_since TIMESTAMPTZ;
-- Toutes les personnes déjà inscrites aujourd'hui, sauf un pseudo écarté par l'équipe (empreinte, le dépôt est public).
UPDATE users SET tester = TRUE WHERE NOT is_bot AND md5(lower(username)) <> '5d39add2cf3ccfcb9b49b07b7f6ea19a' AND md5(lower(trim(coalesce(display_name, '')))) <> '5d39add2cf3ccfcb9b49b07b7f6ea19a';

-- Rôles du serveur officiel donnés tout seuls d'après un badge. Ils sont reconnus par cette marque, jamais par
-- leur nom : un ancien rôle du même nom, avec ses droits, n'est donné à personne.
ALTER TABLE roles ADD COLUMN IF NOT EXISTS badge TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS roles_badge_one ON roles(server_id, badge) WHERE badge IS NOT NULL;
-- L'ancien rôle Zouplin+ devient « Soutien » ; il repart vide, l'équipe choisit.
UPDATE roles SET name = 'Soutien', badge = 'supporter' WHERE id = (SELECT r.id FROM roles r JOIN servers s ON s.id = r.server_id WHERE s.is_official AND r.name = 'Zouplin+' ORDER BY r.id LIMIT 1);
DELETE FROM member_roles WHERE role_id IN (SELECT id FROM roles WHERE badge = 'supporter');
INSERT INTO roles (server_id, name, permissions, position, hoist, badge)
SELECT id, 'Soutien', 0, 1, FALSE, 'supporter' FROM servers s WHERE is_official AND NOT EXISTS (SELECT 1 FROM roles r WHERE r.server_id = s.id AND r.badge = 'supporter');
-- Rôle « Testeur » : tout en bas de la liste, sans droit ni couleur, pour ne changer ni les noms ni les groupes.
UPDATE roles SET position = position + 1 WHERE NOT is_default AND server_id IN (SELECT id FROM servers WHERE is_official);
INSERT INTO roles (server_id, name, permissions, position, hoist, icon_url, badge)
SELECT id, 'Testeur', 0, 1, FALSE, '/media/badges/testeur.png', 'tester' FROM servers WHERE is_official;
INSERT INTO member_roles (server_id, user_id, role_id)
SELECT m.server_id, m.user_id, r.id FROM roles r JOIN server_members m ON m.server_id = r.server_id JOIN users u ON u.id = m.user_id
 WHERE r.badge = 'tester' AND u.tester
ON CONFLICT DO NOTHING;

-- ------------------------------------------------------------------ Effets de profil
-- « quest » : choisi avec une quête finie (compte dans les effets déjà pris) ; « gift » : offert ou gardé.
ALTER TABLE user_items ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'gift';
-- Chacun garde ce qu'il avait débloqué par son niveau ou par Zouplin+, et l'effet qu'il porte.
INSERT INTO user_items (user_id, kind, item)
SELECT u.id, 'effect', e.code FROM users u
  JOIN (VALUES ('etincelles', 5), ('lueur', 15), ('particules', 25), ('aurore_boreale', 40)) e(code, lvl) ON u.level >= e.lvl
 WHERE NOT u.is_bot
UNION
SELECT u.id, 'effect', e.code FROM users u
  CROSS JOIN (VALUES ('pluie_etoiles'), ('braises_plus'), ('neige'), ('holo'), ('orbite')) e(code)
 WHERE u.plus_until > now()
UNION
SELECT x.user_id, 'effect', x.code FROM (
    SELECT id AS user_id, profile_effect AS code FROM users
    UNION SELECT user_id, profile_effect FROM user_profiles) x
 WHERE x.code IN ('etincelles', 'lueur', 'particules', 'aurore_boreale', 'scene-meduse', 'scene-montgolfieres')
ON CONFLICT (user_id, kind, item) DO NOTHING;

-- ------------------------------------------------------------------ Boosts : un seul par personne, gratuit
-- On garde le boost encore valable posé en premier sur un serveur dont la personne est membre.
DELETE FROM user_boosts b USING (
    SELECT b.id, row_number() OVER (PARTITION BY b.user_id ORDER BY (m.user_id IS NOT NULL AND (b.expires_at IS NULL OR b.expires_at > now())) DESC, b.placed_at NULLS LAST, b.id) AS n,
           m.user_id IS NOT NULL AND (b.expires_at IS NULL OR b.expires_at > now()) AS live
      FROM user_boosts b LEFT JOIN server_members m ON m.server_id = b.server_id AND m.user_id = b.user_id) x
 WHERE x.id = b.id AND (x.n > 1 OR NOT x.live);
UPDATE user_boosts SET source = 'free', expires_at = NULL, granted_by = NULL, slot = NULL;
CREATE UNIQUE INDEX IF NOT EXISTS user_boosts_one ON user_boosts(user_id);

-- Une ancienne série d'un serveur qui n'était plus boosté ne revient pas.
UPDATE server_flames f SET count = 0 FROM servers s WHERE s.id = f.server_id AND s.boost_level = 0;
-- Tout ce que les niveaux débloquaient est ouvert à tous les serveurs. Le niveau 3 reste écrit pour les
-- applications PC déjà installées, qui le lisent encore.
ALTER TABLE servers ALTER COLUMN boost_level SET DEFAULT 3;
UPDATE servers s SET boost_level = 3, granted_level = 0, boosts = (SELECT count(*) FROM user_boosts b WHERE b.server_id = s.id);
-- Quatre boucliers par mois pour chaque flamme de serveur, moins ceux déjà utilisés ce mois-ci.
UPDATE server_flames SET shields_left = greatest(shields_left, 4 - shields_used);
