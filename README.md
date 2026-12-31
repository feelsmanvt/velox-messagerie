<p align="center"><img src="apps/web/public/logo.svg" width="120" height="120" alt="Le lapin vert citron, logo de Zouplin"></p>

# Zouplin

<p align="center">
  <a href="https://chat.velox-panel.org/download"><img src="https://img.shields.io/badge/INSTALLER%20SUR-WINDOWS-0078D4?style=for-the-badge" alt="Installer sur Windows"></a>
  <a href="https://chat.velox-panel.org/download"><img src="https://img.shields.io/badge/INSTALLER%20SUR-LINUX-B7500A?style=for-the-badge" alt="Installer sur Linux"></a>
  <a href="https://chat.velox-panel.org/download"><img src="https://img.shields.io/badge/INSTALLER%20SUR-ANDROID-2E7D32?style=for-the-badge" alt="Installer sur Android"></a>
  <a href="https://discord.gg/VTQ4HBtXJc"><img src="https://img.shields.io/badge/DISCORD-REJOINDRE-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Rejoindre le Discord de Zouplin"></a>
</p>

<p align="center">
  <a href="https://github.com/feelsmanvt/velox-messagerie/releases/latest"><img src="https://img.shields.io/github/v/release/feelsmanvt/velox-messagerie?label=release&color=E0693A" alt="Dernière version"></a>
  <a href="#application-pc-windows-et-linux"><img src="https://img.shields.io/badge/Windows%20%C2%B7%20Linux-Tauri%202-5B2FC7" alt="Windows et Linux, Tauri 2"></a>
  <a href="#application-android"><img src="https://img.shields.io/badge/Android-8%2B-3DDC84" alt="Android 8 ou plus récent"></a>
  <a href="#arborescence"><img src="https://img.shields.io/badge/serveur-Rust-B7410E?logo=rust&logoColor=white" alt="Serveur en Rust"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/feelsmanvt/velox-messagerie?label=licence&color=0277BD" alt="Licence AGPL-3.0"></a>
</p>

Messagerie instantanée **Rust First** : rapide, sécurisée, chiffrée de bout en bout pour les conversations privées.
Clients **Web**, **Windows** et **Linux** (Tauri 2), et **Android**.

* **Essayer** : <https://chat.velox-panel.org>
* **Télécharger** (Windows, Linux, Android) : <https://chat.velox-panel.org/download> · [dernière release GitHub](https://github.com/feelsmanvt/velox-messagerie/releases/latest)
* **Discord** : <https://discord.gg/VTQ4HBtXJc>
* **Aide et nouveautés** : <https://chat.velox-panel.org/aide/> · [notes de version](https://chat.velox-panel.org/aide/annonces.html) · [état des services](https://chat.velox-panel.org/uptime/)

> Cahier des charges complet : [documentation/VELOX_-_Cahier_des_charges_complet.md](documentation/VELOX_-_Cahier_des_charges_complet.md)

## Arborescence

| Dossier | Contenu |
|---|---|
| `server/` | Serveur Rust (Axum 0.8, Tokio, SQLx, PostgreSQL) — API REST + passerelle WebSocket |
| `server/migrations/` | Schéma PostgreSQL (appliqué automatiquement au démarrage) |
| `apps/web/` | Client Web React 19 + TypeScript + Vite (français, anglais, espagnol, japonais, allemand, portugais) |
| `apps/web/aide/` | Source du centre d'aide et des notes de version (`npm run aide` génère les pages) |
| `apps/web/public/docs/` | Documentation publique : bots, webhooks, Zouplin Connect, thèmes CSS |
| `apps/desktop/` | Application Windows et Linux Tauri 2 (présence native, zone de notification, mise à jour signée) |
| `apps/android/` | Application Android Kotlin (WebView durcie, notifications natives) |
| `infrastructure/` | Docker, Caddy (HTTPS), sauvegardes, script de création de la base locale |
| `shared/protocol/` | Documentation du protocole temps réel et du chiffrement |
| `documentation/` | Cahier des charges, mises à jour, traduction et transcription, maquettes |
| `.claude/skills/velox-theme/` | Skill pour créer un thème CSS Zouplin avec une IA |

## Démarrage en développement (Windows)

Prérequis : Rust stable, Node.js 20.19+ ou 22.12+, PostgreSQL (installé dans `C:\Program Files\PostgreSQL\19`).

1. **Créer la base** (une seule fois — le mot de passe du superutilisateur `postgres` est demandé) :
   ```powershell
   powershell -ExecutionPolicy Bypass -File infrastructure\setup-db.ps1
   ```
2. **Lancer le serveur** (les migrations s'appliquent automatiquement) :
   ```powershell
   cd server; cargo run
   ```
3. **Lancer le client Web** dans un second terminal :
   ```powershell
   cd apps\web; npm install; npm run dev
   ```
4. Ouvrir <http://localhost:5173> et **créer le compte fondateur `feelsman`** : tant que la base est vide, seul ce pseudo est accepté. Il reçoit l'ID 1 et le rôle **Owner** (tableau de bord d'administration, badge 👑, immunité au gel des flammes — sans aucun accès aux conversations privées).

Le fichier `server/.env` (non versionné) contient la configuration locale : clés **de test** Cloudflare Turnstile, clé maîtresse `SERVER_SECRET_KEY`, URL de la base, etc.

### Application PC (Windows et Linux)

```powershell
cd apps\desktop; npm install; npm run dev     # développement (utilise le serveur Vite)
cd apps\desktop; npm run build                 # installateurs NSIS + MSI
```
Pour une version distribuée, construire le client Web avec `VITE_API_URL=https://votre-domaine` afin qu'il joigne le serveur. Le fonctionnement des mises à jour (interface rechargée, application signée) est décrit dans [documentation/mises-a-jour.md](documentation/mises-a-jour.md).

### Application Android

Ouvrir `apps/android` dans Android Studio (JDK 17 ou 21). En `debug`, l'application charge `http://10.0.2.2:8090` (le serveur lancé sur la machine hôte avec `BIND_ADDR=127.0.0.1:8090` et `WEB_DIST=../apps/web/dist`). En `release`, elle charge `https://chat.velox-panel.org` (modifiable dans `app/build.gradle.kts`).

## Production (Docker)

```bash
cd infrastructure/docker
cp .env.example .env        # compléter : domaine, mots de passe, clés Turnstile, SERVER_SECRET_KEY
docker compose up -d --build
```
Caddy obtient automatiquement le certificat HTTPS. Ports à ouvrir : 80/443 (tcp) et 443/udp, **50000/udp** (SFU vocal). Pour le relais TURN : `docker compose --profile turn up -d` (ports 3478 tcp/udp et 49160-49400/udp), avec `TURN_SECRET`, `TURN_URLS` et `SFU_PUBLIC_IP` renseignés dans `.env`. Une sauvegarde PostgreSQL est faite chaque jour dans `infrastructure/backups/dumps` (rotation 14 jours) ; restauration avec `infrastructure/backups/restore.sh`.

## Fonctionnalités principales

* **Comptes** : inscription avec **vérification de l'adresse e-mail par code** + Turnstile (les comptes créés avant restent utilisables et vérifient leur adresse dans Paramètres → Compte & sécurité), Argon2id, 2FA TOTP gratuite avec codes de secours, **code de connexion par e-mail** activable, sessions/appareils révocables, historique de connexion.
* **E-mails** (envoi par Resend depuis `noreply@velox-panel.org`) : codes de vérification et de connexion (valables 15 min, 5 essais), e-mails d'information de Zouplin activés par défaut mais envoyés seulement aux adresses vérifiées, option « Recevoir les e-mails de Zouplin » dans les paramètres et lien de désinscription dans chaque e-mail.
* **Messagerie** : serveurs, catégories, salons texte / vocaux / annonces, DM et groupes **chiffrés de bout en bout** (ECDH P-256 + AES-256-GCM), fils, réponses, réactions, mentions `@pseudo` / `<@ID>` / `@everyone`, Markdown (gras, italique, souligné, barré, spoilers, code, citations, titres, listes), épinglés, signets, recherche, messages programmés, suppression programmée, **sondages** (vote public ou anonyme, date de fermeture, fermeture anticipée, résultats cachés jusqu'au vote, résultat publié automatiquement, contenu chiffré en message privé), messages vocaux (vitesse ×1 / ×1,5 / ×2, transcription), GIFs (GIPHY et KLIPY au choix), emojis et autocollants personnalisés, accusés de lecture.
* **Vocal / vidéo** : WebRTC (micro, caméra, partage d'écran), appels privés avec sonnerie, **bouton pour retourner la caméra** (avant ↔ arrière, sans couper l'appel) sur les appareils qui en ont deux. Salons vocaux de serveurs via le **SFU intégré** (Rust, webrtc-rs, un seul port UDP) : pas de limite pratique de participants. DM et groupes en pair-à-pair, le média ne passe jamais par le serveur. Relais **TURN** (coturn) avec identifiants temporaires pour les réseaux stricts.
* **Notifications hors application** : **Web Push** chiffré (VAPID, sans service tiers à configurer) quand aucun onglet n'est ouvert ; **Android** : service d'arrière-plan connecté au seul serveur Zouplin (messages privés, mentions, appels entrants, sans Firebase) ; **Windows** : l'application reste dans la zone de notification. Le contenu chiffré n'apparaît jamais dans une notification envoyée par le serveur. Les messages chiffrés s'affichent en clair dans la notification Android (0.1.15+) : le téléphone les déchiffre lui-même, avec des clés de lecture par contact rangées dans le coffre Android ; le serveur n'en voit jamais le contenu.
* **Flammes** 🔥 : défi quotidien photo (caméra intégrée uniquement, horodatage serveur, jeton à usage unique), échéance 23h59 dans le fuseau choisi, perte = conversation gelée 24 h (l'Owner en est immunisé).
* **Boosts de serveur** : un boost gratuit par personne, qui fait seulement monter le serveur sur la page d'accueil. Tous les serveurs ont la **flamme du serveur** (série de jours où assez de membres différents postent, boucliers mensuels, onglet « Communautés actives » de Découvrir), les effets animés sur l'icône et la bannière, les rôles en dégradé ou à icône animée et le **lien court** `chat.velox-panel.org/<identifiant>`.
* **Salons de projet** : tableau Kanban par salon (colonnes modifiables, tâches à déplacer, description, sous-tâches, responsables, priorité, date limite), notification à l'attribution et rappel la veille, trois permissions (créer, modifier, gérer). Module : `server/core/features/projects.rs`.
* **Salons de notes** : documents Markdown à plusieurs, façon Obsidian (dossiers, tags, liens entre notes, commentaires, historique), avec leurs propres permissions. Module : `server/core/features/notebook.rs`.
* **Bots** : bots intégrés à activer par serveur (niveaux, tickets, giveaways, fils automatiques, menus de rôles, échelle de grades, rôle d'arrivée, AutoMod, alerte anti-raid, tableau d'honneur) et **API publique** pour créer les siens : commandes `/slash`, boutons, menus et son en vocal. Bibliothèques JavaScript et Python dans `apps/web/public/sdk`, documentation : `/docs/bots.html`.
* **Import Discord** : recrée un serveur sur Zouplin (rôles, catégories, salons, permissions, emojis, autocollants, soundboard, icône et bannière). Aucun message ni membre n'est copié, et la personne doit prouver qu'elle gère le serveur. Un lien de modèle (`discord.new/…`) suffit pour copier seulement les rôles, les catégories et les salons.
* **Intégrations** : webhooks entrants (URL secrète par salon, JSON générique ou GitHub), webhooks sortants signés HMAC-SHA256 et flux RSS / Atom suivis dans un salon. Documentation : `/docs/webhooks.html`.
* **Social** : amis, blocage, profils (bannière, bio, cadres d'avatar, effets de profil animés posés au-dessus de la carte), profils multiples, statuts personnalisés, rich presence, niveaux, XP et succès. Six décors illustrés et animés (lapin, loir, poulpe, phare, dragon, géode) et deux effets de profil illustrés (méduse de minuit, départ des montgolfières), avec une arrivée puis une boucle calme, sont ouverts à tout le monde. Cadres et effets se choisissent dans une grille d'aperçus (seulement ceux que l'on possède) ; pour rester fluides, ils ne s'animent que sur la carte de profil, l'élément choisi et au survol dans les listes.
* **Zouplin Identity** (carte de profil) : une carte par profil avec photo, décoration, bannière et QR code pour s'ajouter en ami. Deux styles, trois formats, couleurs libres, informations masquables, couleurs du CSS personnalisé en option, image PNG ou GIF animé fabriquée sur l'appareil, aperçu de la carte dans les liens (Discord…), lien public `/c/<code>` hors des moteurs de recherche, scanner (caméra ou image), code « en personne » de 5 minutes à usage unique. Module : `server/core/cards`.
* **Zouplin Connect** (bêta privée) : « Se connecter avec Zouplin » sur d'autres sites, avec OpenID Connect. Éteint tant que `IDENTITY_KEY_FILE` n'est pas défini. Module : `server/core/identity`, documentation : `/docs/identity.html`.
* **Serveurs** : rôles et 30 permissions, modèles prêts à l'emploi, salons scène, salons vocaux temporaires, étiquettes de forum, soundboard, statistiques, casier de modération, bienvenue, règles à accepter, invitations, bannissements, événements avec rappels, journal d'audit **infalsifiable** (chaîne de hachage + trigger PostgreSQL), découverte des serveurs publics. Serveur officiel rejoint automatiquement à l'inscription.
* **Sécurité** : **limite de requêtes par adresse IP** (connexion, temps réel, envois de fichiers, API, fichiers du site) avec **bannissement de 15 min** en cas d'inondation (300 refus en une minute), **verrou par compte** contre le brute force réparti (30 erreurs), verrous sur le mot de passe et la 2FA une fois connecté, anti-spam, détection d'hameçonnage des liens, validation stricte des fichiers (type + signature binaire), signalements, RGPD (export / suppression du compte).
* **Owner** : statistiques, utilisateurs, bannissements, serveurs, performances (CPU, RAM, PostgreSQL), signalements, maintenance, annonces globales, **envoi groupé d'e-mails** (éditeur : gras, italique, taille, alignement, listes, liens, images avec lien facultatif), versions des clients (version proposée et version minimale : en dessous, la mise à jour est obligatoire), journal de sécurité.
* **Mises à jour sans réinstaller** : « Mise à jour prête » recharge l'interface en quelques secondes et ramène au salon ouvert. Sur PC, l'interface téléchargée est vérifiée (SHA-256) et l'application s'installe seule, signée ; un seul clic suffit pour les deux. Sur Android, Zouplin télécharge l'APK et Android demande de confirmer. Le paquet `.deb` se télécharge à la main.
* **Boutique** : cadres, packs d'autocollants et boucliers de flamme. Aucun paiement dans l'application : les objets sont offerts par l'équipe.
* **Personnalisation** : 7 thèmes + thème personnalisé, galerie de thèmes CSS de la communauté, polices, taille du texte, mode compact, sons (dont sons importés), mode confidentialité (Ctrl+Maj+P), **Mode Développeur** (console réseau/WebSocket, inspection JSON, overlay de performances, CSS personnalisé, documenté dans `/docs/css.html`) — les secrets n'y apparaissent jamais.
* **Boîte de réception** : mentions, réponses, invitations de serveur, demandes d'ami et autres notifications au même endroit, avec filtres, réponse directe (Accepter / Refuser) et lecture une par une.
* **Messages programmés** : texte et date modifiables jusqu'à l'envoi, ou « Envoyer maintenant ». En conversation privée, le message reste chiffré.
* **Clés d'accès** : connexion avec l'empreinte, le visage ou le code de l'appareil (WebAuthn), sur le site et Android. Le mot de passe reste demandé une fois par nouvel appareil pour ouvrir les conversations chiffrées. Android : empreinte du certificat de signature dans `ANDROID_CERT_SHA256`. Module : `server/core/auth/passkeys.rs`.
* **Hors ligne** : les 100 derniers messages des 30 conversations les plus récentes restent lisibles sans réseau (messages privés gardés chiffrés), et les messages écrits partent au retour de la connexion. Désactivable, effacé à la déconnexion.
* **Accueil guidé** : jusqu'à 5 questions pour les nouveaux membres, dont les réponses donnent des rôles ou ouvrent des salons ; obligatoire ou non, au choix du serveur.
* **Images et vidéos en spoiler** : floutées jusqu'au clic, y compris en conversation privée.
* **Photo à vue unique** (conversations privées et groupes) : chiffrée, ouverte une seule fois par personne, effacée du serveur quand tout le monde l'a ouverte ou après 7 jours. Les fichiers sont hors de l'accès public. Module : `server/core/messaging/view_once.rs`.
* **Retouche avant l'envoi** : recadrer, dessiner, écrire, flouter ; tout se fait sur l'appareil.
* **Listes à cocher partagées** : dans les salons et en conversation privée (contenu chiffré).
* **Code et formules** : blocs de code en couleurs avec bouton Copier, formules LaTeX entre `$$` affichées en MathML, sans bibliothèque externe.
* **Aller à une date** : calendrier des jours qui ont des messages ; au choix de chaque salon sur un serveur.
* **Contacts vérifiés** : code de 60 chiffres ou QR code, calculés sur l'appareil ; si la clé d'un contact vérifié change, l'envoi attend un accord. Module : `apps/web/src/lib/verify.ts`.
* **Discussions masquées** : retirées de la liste, de la recherche et des notifications nommées, retrouvées avec un code vérifié par le serveur.
* **Alerte de nouvelle connexion** : mail et notification, « Ce n'est pas moi » déconnecte l'appareil et exige un code par mail jusqu'au changement de mot de passe. Module : `server/core/auth/guard.rs`.
* **Mot de passe déjà volé** : liste publique Have I Been Pwned lue par le serveur, qui n'en reçoit que 5 caractères d'empreinte (`PWNED_API_URL` pour une autre source).
* **Compte en pause** : par l'Owner ou l'équipe, avec raison et date de retour.
* **Activités pendant un appel** : vidéo et musique en commun (fichiers ou lecteur officiel YouTube, sans clé), tableau blanc, Puissance 4, Morpion, Dessin à deviner et Quiz. Contenu chiffré en appel privé, rien n'est gardé après l'appel. Module : `server/core/voice/activity.rs`.
* **Écran partagé annoté** : la personne qui partage choisit qui peut dessiner ; traits signés, effacés après 8 secondes.
* **Salon d'absence** : déplace les personnes inactives en vocal après 5 à 60 minutes, micro coupé.
* **Sons par personne** : sonnerie et son de message au choix pour chaque contact.
* **Affichage en jeu** (Windows, avec la prochaine version PC) : qui parle, dans une fenêtre transparente au-dessus du jeu, sans rien modifier dans le jeu. Activé de base, masqué quand Zouplin est au premier plan.
* **Pages publiques de serveur** : `/server/<nom>` lisible sans compte et vitrine `/server`, classée par nombre de boosts. Au choix de chaque serveur. Module : `server/core/servers/pages.rs`.
* **Candidatures** : formulaires pour entrer dans un serveur ou obtenir un rôle, traités par l'équipe. Module : `server/core/servers/applications.rs`.
* **Rôles pour une durée et rôles automatiques** : retrait à la date choisie ; ancienneté ou jours actifs (seules les dates sont gardées, 90 jours). Module : `server/core/servers/timed_roles.rs`.
* **Salons galerie** : photos et vidéos en mosaïque.
* **Bots Compteurs et Comptage** : nombre de membres, de boosts ou flamme affiché dans la liste des salons ; salon où les membres comptent ensemble, un nombre par message.
* **Compte Discord lié** : page `/connexion/discord`, à déclarer sur le portail Discord (point d'entrée de connexion et redirection OAuth2). Seuls l'identifiant et le pseudo Discord sont gardés. Utilise `DISCORD_IMPORT_CLIENT_SECRET` ; `DISCORD_LINK_SCOPES` change les autorisations demandées.
* **Annonces suivies et serveurs alliés** : copies des annonces dans un salon d'un autre serveur, modifiées et supprimées avec l'original, sans mentions. Module : `server/core/servers/announce.rs`.
* **Avis sur les serveurs** : 1 à 5 étoiles après 7 jours, réponse de l'équipe, note affichée à partir de 5 avis. L'Owner peut retirer un serveur de la vitrine et de Découvrir. Module : `server/core/servers/reviews.rs`.
* **Sauvegarde d'un serveur** : salons, rôles, permissions et réglages (ni messages ni membres), copie chaque semaine, restauration sans rien supprimer. Module : `server/core/servers/backups.rs`.
* **Salons saisonniers** : ouverts entre deux dates, cachés le reste du temps avec leurs messages. Module : `server/core/servers/seasons.rs`.
* **Voir comme un membre** : aperçu du serveur avec un seul rôle, sans perdre ses droits. Code : `apps/web/src/lib/preview.ts`.
* **Statistiques des invitations** : qui a invité qui, et qui est resté. Module : `server/core/servers/invite_stats.rs`.
* **Signalements par serveur** : à l'équipe du serveur ou à Zouplin, réunis par cas, sans montrer qui signale ; planning de garde et statistiques d'équipe. Modules : `server/core/moderation/reports.rs`, `duty.rs`.
* **Sanctions progressives**, bots **Quarantaine** et **Contestation** : éteints au départ, jamais de bannissement automatique. Modules : `server/core/moderation/sanctions.rs`, `server/core/bots/quarantine.rs`, `appeals.rs`.
* **Stories, listes d'amis, surnoms, anniversaires, quêtes (un effet de profil au choix par quête finie), parrainage, recherche de joueurs et de dates**. Module : `server/core/social/`.
* **Lapin à habiller**, lapin des flammes, saisons et autocollants personnels découpés sur l'appareil. Code : `apps/web/src/components/Hare.tsx`.
* **Salons tableur et cartes de révision**, compte rendu d'appel (sans enregistrer le son), tâche créée depuis un message. Modules : `server/core/features/sheet.rs`, `decks.rs`, `server/core/voice/meetings.rs`.
* **Bot GitHub** : chaque serveur relie jusqu'à 10 dépôts en collant une adresse secrète dans GitHub ; commits, branches, versions, pull requests et tickets arrivent en cartes dans le salon choisi. Module : `server/core/bots/github.rs`.
* **Automatisations sans code**, bot **Réponses automatiques** et bot **Économie** (monnaie fictive ; jeux de hasard éteints au départ). Une automatisation ne dépasse jamais les droits de la personne qui l'a créée. Modules : `server/core/bots/automations.rs`, `economy.rs`.
* **Raccourcis au choix**, démarrage avec Windows et raccourcis pendant un jeu (prochaine version PC) ; bulles, raccourcis d'icône et tablette (prochaine version Android).
* **Boîte à idées et feuille de route** (`/idees`, lisible sans compte), signalement d'un bug et visite guidée. Module : `server/core/help/`.
* **Connexion par QR code** (la clé des conversations privées est chiffrée pour l'ordinateur seulement), **ordinateur prêté** d'une heure, **appareil effacé à distance** et **code d'urgence** sur Android.
* **Capsules temporelles**, messages répétés, relances sans réponse, brouillons partagés entre appareils, sélection de plusieurs messages, comparaison avant et après, **Mes fichiers** et **Mon espace**.
* **Appels organisés** : tours de parole, petits groupes, voix prioritaire, salle d'attente, changement d'appareil, flou de l'arrière-plan calculé sur l'appareil (MediaPipe, servi par Zouplin). Modules : `server/core/voice/floor.rs`, `apps/web/src/lib/blur.ts`.
* **Jeux en appel** : échecs, bataille navale, petit bac et loup-garou, arbitrés par le serveur. Module : `server/core/voice/games.rs`.
* **Tournois, défis entre serveurs alliés, formulaires, mode calme, agenda (`.ics`) et affiches avec QR code**. Modules : `server/core/servers/tournaments.rs`, `duels.rs`, `forms.rs`, `calm.rs`, `agenda.rs`.
* **Outils de modération** : raisons préparées, essai d'une phrase dans AutoMod, blocage d'une image déjà supprimée grâce à son empreinte. Modules : `server/core/moderation/reasons.rs`, `images.rs`.
* **Entre amis** : dépenses partagées chiffrées, prêts, question du jour, heure chez l'autre et statuts à heure fixe. **Temps de jeu** éteint au départ, effacé après 12 mois ; planning de révision avant un examen.
* **Galerie d'automatisations** relue par l'équipe, **GitLab et Codeberg** en plus de GitHub, propositions de traduction, couleurs adaptées et signal visuel.
* **Accessibilité** : navigation complète au clavier, lecture à voix haute avec la voix de l'appareil, dictée transcrite par le serveur Zouplin (si `TRANSCRIBE_URL` est défini), police OpenDyslexic.
* **Langues** : français, anglais, espagnol, japonais, allemand et portugais (traductions pas encore relues par des natifs ; les messages du serveur restent en français).
* **Android** : verrouillage par code, empreinte ou visage, et écran protégé (à partir de la 0.1.17).
* **Discussions** ouvertes depuis un message : à droite du salon sur PC, fermeture automatique après 1 h, 1 jour, 3 jours ou 1 semaine sans message ; une discussion fermée reste lisible et peut être rouverte.
* **Traduction et texte des messages vocaux** (facultatif, gratuit, sans service extérieur) : LibreTranslate et whisper.cpp installés à côté de Zouplin, via `TRANSLATE_URL` / `TRANSCRIBE_URL`. Installation : `documentation/traduction-et-transcription.md`. Dans une conversation chiffrée, l'accord est demandé avant d'envoyer le contenu au serveur.

## Limites connues / évolutions prévues

* Appels privés (DM / groupes) en pair-à-pair pour préserver la confidentialité : confortables jusqu'à ~8 participants ; les grands groupes ont les salons vocaux de serveurs (SFU).
* Web Push : nécessite HTTPS (ou `localhost`) ; sur iPhone, uniquement après « Ajouter à l'écran d'accueil ».
* Android : la connexion d'arrière-plan affiche une notification discrète permanente (exigence d'Android) ; désactivable dans Paramètres → Notifications.
* Localisation des connexions : approximative (réseau local / Internet), pas de base GeoIP embarquée.

## Licence

Zouplin est distribué sous licence [GNU AGPL-3.0](LICENSE). Toute version modifiée, même seulement proposée en ligne, doit être partagée avec son code source sous la même licence.
