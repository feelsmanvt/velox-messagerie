# Mettre à jour Zouplin sans réinstaller

1. **Interface (presque toutes les mises à jour)** : rien à publier de plus que un déploiement du site.
   - La compilation du site écrit `version.json` : date de l'interface, taille et empreinte SHA-256 de chaque fichier (`apps/web/vite.config.ts`).
   - Zouplin le consulte 5 secondes après l'ouverture, toutes les 15 minutes, au retour sur la fenêtre et après une reconnexion. Une interface plus récente affiche « Mise à jour prête » (`apps/web/src/components/UpdatePrompt.tsx`, `apps/web/src/lib/update.ts`).
   - Site et Android : la page se recharge. PC : l'application télécharge les fichiers, vérifie leurs empreintes, puis recharge (`apps/desktop/src-tauri/src/update.rs`). L'adresse locale ne change pas, donc la session et les clés de chiffrement restent.
   - Retour en arrière automatique sur PC : une interface abîmée, ou qui n'a pas démarré au lancement précédent, est abandonnée pour celle de l'application.
2. **Application PC (rare : code Rust ou `tauri.conf.json` modifié)** : compiler l'installateur Windows avec Tauri.
   - La compilation signe l'installateur et publie `Zouplin_<version>_x64-setup.exe.sig` à côté. Le serveur le propose sur `/api/desktop/update/windows/<version installée>` et l'application l'installe en silence.
   - **Clé de signature** : clé privée du Tauri updater, gardée sur la machine de compilation. À sauvegarder ailleurs : sans elle, il faudrait repasser par une installation classique. Ne jamais la mettre dans le dépôt.
   - Linux : seule la version AppImage se met à jour toute seule. Il faut la compiler avec la même clé et publier `Zouplin_<version>_amd64.AppImage.sig`. Le paquet `.deb` ouvre le téléchargement.
   - Un seul clic : au moment de « Mettre à jour », l'interface redemande la version publiée. Si une nouvelle application existe, elle est installée directement, avec sa nouvelle interface, au lieu d'un rechargement suivi d'une deuxième demande.
   - Icône des raccourcis : Windows garde l'ancienne en cache après un changement de logo. Au démarrage, Zouplin écrit son icône dans `velox-<empreinte>.ico` (données locales) et y fait pointer ses raccourcis (`apps/desktop/src-tauri/src/shortcut_icon.rs`). Un nouveau logo n'a donc rien à prévoir de plus.
   - Les versions 0.1.43 et antérieures ne connaissent pas ce système : une dernière installation classique est nécessaire.
3. **Application Android (rare : code Kotlin modifié)** : publier l'APK et sa version comme avant. Zouplin le télécharge et Android demande de confirmer. Les APK 0.1.13 et antérieurs ouvrent encore le navigateur.
4. **À savoir** : une nouvelle interface peut tourner dans une ancienne application PC. Une commande Rust ajoutée après coup doit donc rester facultative côté interface, ou la version minimale doit être relevée.
