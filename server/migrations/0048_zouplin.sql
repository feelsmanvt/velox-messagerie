-- L'application s'appelle maintenant Zouplin : textes fournis par l'application et serveur officiel.
-- Les messages déjà écrits ne changent pas ; les noms de fichiers « VELOX_… » non plus.
UPDATE servers SET name = regexp_replace(name, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g') WHERE is_official OR (name = 'VELOX Boutique' AND owner_id = 1);
UPDATE servers SET description = regexp_replace(description, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g'),
                   rules = regexp_replace(rules, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g'),
                   welcome_message = regexp_replace(welcome_message, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g')
 WHERE is_official;
UPDATE channels SET name = regexp_replace(name, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g'),
                    topic = regexp_replace(topic, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g')
 WHERE server_id IN (SELECT id FROM servers WHERE is_official);
UPDATE categories SET name = regexp_replace(name, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g') WHERE server_id IN (SELECT id FROM servers WHERE is_official);
UPDATE roles SET name = regexp_replace(name, 'VELOX(?![_A-Za-z0-9])', 'Zouplin', 'g') WHERE server_id IN (SELECT id FROM servers WHERE is_official);
-- Un emoji est affiché d'après son numéro : les anciens messages gardent leur image.
UPDATE emojis e SET name = 'zouplin' || substr(e.name, 6)
 WHERE e.name IN ('velox', 'velox_feu') AND e.server_id IN (SELECT id FROM servers WHERE is_official)
   AND NOT EXISTS (SELECT 1 FROM emojis x WHERE x.server_id = e.server_id AND x.kind = e.kind AND x.name = 'zouplin' || substr(e.name, 6));
