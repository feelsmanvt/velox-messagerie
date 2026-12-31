# Page /uptime : état des services

1. **À quoi ça sert** : `https://chat.velox-panel.org/uptime` montre en direct si Zouplin fonctionne, sans compte. Page : `apps/web/public/uptime/index.html`. Contrôles et historique : `server/core/uptime/mod.rs`. Tables : migration `0027_uptime.sql`.
2. **Ce qui est contrôlé, chaque minute**
   - `site` : `version.json` à l'adresse publique, donc en passant par Internet et le proxy.
   - `api` : `/api/health`, en local.
   - `ws` : ouverture d'une connexion WebSocket sur `/api/ws`.
   - `db` : `SELECT 1`.
   - `media` : écriture, lecture puis suppression d'un petit fichier dans le dossier des médias.
   - `voice` : le relais vocal lit bien les paquets reçus sur son port (il s'en envoie un à lui-même ; caché si `SFU_ENABLED=false`). Ce test reste dans la machine : il ne dit pas si le port UDP est ouvert depuis Internet, ni si `SFU_PUBLIC_IP` est juste.
3. **Règles**
   - Un échec est revérifié 3 secondes plus tard avant d'être compté.
   - Maintenance activée dans l'administration : affichée en bleu, jamais comptée comme une panne.
   - Arrêt complet de plus de 3 minutes : constaté au redémarrage et ajouté à l'historique. Un redémarrage plus court (déploiement) n'est pas compté.
   - Base en panne : les contrôles restent en mémoire et sont écrits à son retour.
   - Contrôles gardés 48 heures, totaux par jour 100 jours, pannes 1 an. Les jours suivent l'heure de Paris.
4. **API** : `GET /api/uptime`, public, gardé 15 secondes en mémoire. Aucune adresse, version ou cause technique n'y figure : la cause d'une panne est dans les journaux du serveur (« uptime : »).
5. **Pourquoi pas Uptime Kuma** : il ne sait pas fonctionner dans un sous-dossier comme `/uptime`, il lui faut sa propre adresse.
6. **Limite** : Zouplin se contrôle lui-même. S'il est arrêté, la page l'est aussi, et personne n'est prévenu. Pour une surveillance indépendante, installer Uptime Kuma sur une autre machine et lui faire surveiller `https://chat.velox-panel.org/api/health`.
7. **Essais** : `UPTIME_INTERVAL_SECS` (5 à 300) change l'intervalle ; ne pas le définir en production.
