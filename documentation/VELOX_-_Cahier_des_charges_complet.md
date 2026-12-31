---
title: Zouplin — Cahier des charges complet du projet
tags:
  - projet
  - velox
  - cahier-des-charges
  - rust
  - messagerie
date: 2026-12-07
status: En conception
url: https://chat.velox-panel.org
---

# Zouplin — Cahier des charges complet du projet

> **Devise :** *Zouplin — Communiquez librement. Rapidement. En toute confidentialité.*

- **Nom du projet :** Zouplin
- **Site officiel :** [https://chat.velox-panel.org](https://chat.velox-panel.org)
- **Type de logiciel :** Application de messagerie instantanée et de communication communautaire
- **Plateformes :** Web, Windows et Android
- **Langue principale :** Français
- **Modèle économique :** Gratuit, sans publicité
- **Orientation technique :** *Rust First* — performance, légèreté, sécurité et évolutivité.

---

## 1. Présentation générale

Zouplin est un projet d'application de messagerie instantanée moderne, gratuite et sans publicité, conçue pour permettre aux utilisateurs de communiquer facilement, rapidement et en toute confidentialité.

L'application s'inspire de l'ergonomie des logiciels de communication communautaire comme Discord, tout en développant sa propre identité visuelle, ses propres fonctionnalités et son propre fonctionnement.

Zouplin permet de :
- Discuter individuellement ou en groupes, avec chiffrement de bout en bout (E2EE).
- Rejoindre automatiquement un serveur communautaire officiel dès la création du compte et explorer un catalogue public de serveurs.
- Partager des fichiers, photos, vidéos, messages vocaux avancés, GIFs, emojis et autocollants personnalisés.
- Communiquer en temps réel via salons vocaux, appels de groupe, caméra et partage d'écran.
- Personnaliser son profil et son interface (avatars/bannières animés, cadres, thèmes, CSS personnalisé, profils multiples).
- Participer à des fonctionnalités sociales et de gamification originales : **système de flammes**, niveaux, XP et succès.

Le projet est développé avec une priorité absolue accordée à la **légèreté du logiciel**, à la **rapidité des échanges**, à la **sécurité des données** et à la **consommation minimale de ressources**.

---

## 2. Plateformes compatibles

Zouplin doit être disponible sur trois plateformes :
- **Web :** Accessible depuis un navigateur Internet à l'adresse `https://chat.velox-panel.org`.
- **Windows :** Application de bureau installable (via Tauri 2), offrant une expérience native légère.
- **Android :** Application mobile dédiée en Kotlin, optimisée pour les smartphones et tablettes.

> [!NOTE] Exclusion
> iOS ne fait pas partie des plateformes prévues pour le projet.

Les trois versions partagent le même système de comptes, les mêmes conversations et les mêmes fonctionnalités principales. Un utilisateur peut commencer une conversation sur son ordinateur et la retrouver instantanément sur son téléphone.

---

## 3. Identité visuelle, interface et personnalisation poussée

Zouplin possède une interface **sombre, moderne, élégante et minimaliste** par défaut, mais hautement personnalisable par chaque utilisateur.

### Organisation de l'interface (Bureau & Web)
- Une barre latérale de navigation (serveurs, découverte, accueil, paramètres).
- Une liste des conversations privées et des groupes.
- Une zone centrale consacrée à la conversation sélectionnée (ou au fil de discussion ouvert).
- Un panneau latéral droit affichant les informations, les rôles, l'activité en temps réel et les membres du serveur ou du groupe.
- Une zone de rédaction enrichie (Markdown, mentions `@`, sélecteur de GIFs, emojis, autocollants, sondages, pièces jointes, enregistrement vocal).
- Un accès rapide aux paramètres, au profil, aux messages enregistrés et aux notifications.

### Personnalisation de l'expérience utilisateur
- **Thèmes personnalisés :** Possibilité de créer et choisir ses propres palettes de couleurs (fond, accentuation, texte).
- **CSS personnalisé :** Éditeur permettant une personnalisation avancée de l'interface (réservé au Mode Développeur).
- **Polices personnalisées :** Sélection parmi plusieurs typographies pour l'interface et la lecture des messages.
- **Interface compacte :** Mode dense réduisant la taille des messages, masquant certains avatars et resserrant les espacements.
- **Disposition personnalisable :** Possibilité de déplacer, redimensionner ou masquer certains panneaux latéraux.
- **Sons personnalisés :** Choix et personnalisation des sons de notifications et d'appels.

---

## 4. Système de comptes, profils et gamification

### Inscription et sécurité d'accès
- **Champs obligatoires à l'inscription :**
  - **Pseudo** (nom d'utilisateur unique).
  - **Adresse e-mail**.
  - **Mot de passe** + **Confirmation du mot de passe**.
  - **Validation Captcha :** Vérification anti-robot intégrée (ex. Cloudflare Turnstile, hCaptcha ou captcha auto-hébergé) lors de l'inscription.
- **Vérification de l'adresse e-mail par code :** Après le formulaire et le captcha, un code à 6 chiffres est envoyé à l'adresse indiquée (valable 15 minutes, 5 essais, nouvel envoi possible après 60 secondes). Le compte n'est utilisable qu'une fois ce code saisi. Les comptes créés avant cette étape restent utilisables et peuvent vérifier leur adresse dans **Paramètres → Compte & sécurité**.
- **Code de connexion par e-mail (facultatif) :** Activable dans les paramètres (mot de passe demandé). Après le mot de passe, un code à 6 chiffres est envoyé par e-mail. Si la 2FA par application est active, c'est elle qui est demandée.
- **Envoi des e-mails :** Par le service Resend depuis `noreply@velox-panel.org` (domaine authentifié SPF, DKIM et DMARC). Offre gratuite : 100 e-mails par jour.
- **Authentification à deux facteurs (2FA) gratuite :** Protection du compte via une application d'authentification standard (**TOTP** — *Time-based One-Time Password*, compatible avec Google Authenticator, Aegis, Authy, Bitwarden, etc.). Fonctionne de manière 100 % autonome côté serveur (ex. `totp-rs`) sans API payante, avec génération de codes de secours.

### Système d'identifiants numériques (ID)
- **Attribution séquentielle des IDs :** Chaque utilisateur reçoit un identifiant numérique unique (`BIGSERIAL` en base de données) incrémenté automatiquement à la création du compte (`1`, `2`, `3`, etc.).
- **Compte Fondateur (`ID 1`) :** Le tout premier utilisateur enregistré dans le système porte le pseudo **`feelsman`** et possède l'**`ID 1`**. Il détient le statut exclusif d'**Owner** de l'application.

### Personnalisation avancée des profils
- **Photo de profil et bannière animées :** Prise en charge des formats statiques (PNG, JPG, WebP) et animés (GIF, WebP animé, APNG).
- **Cadres de profil personnalisés :** Déblocage ou création de cadres animés entourant l'avatar.
- **Effets de profil :** Animations visuelles, particules, effets lumineux et arrière-plans animés, posés en calque au-dessus de la carte de profil.
- **Choix des cadres et effets :** Grille d'aperçus ne montrant que les éléments possédés ; pour rester fluides, ils ne s'animent que sur la carte de profil, l'élément choisi et au survol.
- **Profils multiples :** Possibilité de configurer plusieurs profils visuels distincts (avatar, bannière, bio, cadre) et de basculer facilement de l'un à l'autre.
- **Description personnelle (Bio)** compatible avec le formatage Markdown.

### Statuts, statut personnalisé et activité en temps réel
- **Statuts de présence :** En ligne, Hors ligne, Absent, Ne pas déranger, Invisible.
- **Statut personnalisé :** Texte et emoji temporaires affichés à côté du statut (ex. : *« En développement sur Zouplin 🚀 »*).
- **Activité en temps réel (Rich Presence) :** Affichage dynamique de l'activité en cours :
  - *Joue à un jeu.*
  - *Écoute de la musique.*
  - *Regarde une vidéo.*
  - *Utilise Zouplin.*
  - *(Paramètre activable ou désactivable à tout moment dans les options de confidentialité).*

### Gamification : Niveaux, XP et Succès
- **Système de niveaux et XP :** Gain d'expérience en participant à la communauté, en envoyant des messages ou en relevant des défis quotidiens. La progression débloque des titres, des badges et des éléments de personnalisation (cadres, effets).
- **Succès et trophées :** Collection de récompenses jalonnant l'utilisation de Zouplin :
  - *Premier message envoyé.*
  - *100 jours sur Zouplin.*
  - *30 jours de flammes.*
  - *Premier serveur créé.*
  - *1 000 messages envoyés.*

---

## 5. Administration système et statut d'Owner (`feelsman` — ID 1)

En tant que créateur et propriétaire (`Owner`) de Zouplin, le compte **`feelsman` (`ID 1`)** dispose d'un statut particulier encadré par le respect strict de la vie privée des utilisateurs :

### Immunité au blocage des flammes
- Si une flamme impliquant l'Owner est perdue (qu'il ait lui-même oublié d'envoyer sa photo ou que l'autre participant ait manqué l'échéance), le compteur retombe à zéro et le blocage de 24 heures s'applique aux autres participants, **mais l'Owner conserve le droit d'écrire et d'envoyer des médias normalement** dans la conversation.
- *Confidentialité garantie :* L'Owner ne dispose d'aucun accès en lecture aux conversations privées ou aux groupes dont il n'est pas membre. Tous les échanges privés restent strictement protégés par le chiffrement de bout en bout (E2EE).

### Panneau d'administration système (Dashboard Owner)
L'Owner dispose d'un panneau de contrôle technique permettant d'administrer l'infrastructure et la santé de la plateforme (sans accès au contenu privé des discussions) :
- **Statistiques globales :** Nombre total de comptes créés, utilisateurs connectés en temps réel, volume global de messages transitant sur le serveur.
- **Gestion des utilisateurs :** Recherche de comptes par pseudo ou par ID numérique (gestion administrative, sanctions en cas d'abus avéré).
- **Gestion des serveurs :** Consultation de la liste des serveurs publics et de leurs statistiques d'activité.
- **Surveillance des performances :** Monitoring en direct du serveur (CPU, RAM, état de PostgreSQL, connexions WebSocket actives).
- **Gestion des signalements :** Centralisation et traitement des rapports volontaires envoyés par les utilisateurs.
- **Centre de maintenance :** Activation/désactivation d'un mode maintenance global avec message d'information.
- **Annonces globales :** Diffusion d'une bannière ou notification système officielle à tous les utilisateurs.
- **Envoi groupé d'e-mails :** Onglet « E-mails » réservé à l'Owner : objet, message mis en forme avec des boutons (tailles, gras, italique, souligné, barré, alignement, listes, liens sur le texte sélectionné, images envoyées ou par adresse avec lien facultatif au clic), aperçu, nombre de destinataires et confirmation avant envoi. Le serveur nettoie le message (pas de script, liens et images en `https` uniquement) et ajoute un lien de désinscription.
- **Gestion des versions :** Suivi des versions déployées et minimales requises pour Web, Windows et Android.
- **Centre de sécurité :** Journal des alertes techniques et événements de sécurité (tentatives de brute-force bloquées, alertes anti-spam).

---

## 6. Communauté, serveurs et temps réel (Audio/Vidéo)

### Serveur officiel et découverte
- **Serveur complet à adhésion automatique :** Zouplin intègre un serveur communautaire officiel complet structuré en salons et catégories. Tout nouvel utilisateur rejoint automatiquement ce serveur dès la création de son compte.
- **Découverte de serveurs :** Catalogue public intégré permettant d'explorer, rechercher et rejoindre des communautés thématiques.

### Gestion avancée des serveurs et groupes
- **Système de rôles avancé :** Création de rôles personnalisés avec couleurs, icônes et permissions granulaires indépendantes (ex. *Administrateur*, *Modérateur*, *Développeur*, *Membre*, *VIP*).
- **Système de bienvenue :** Message automatisé personnalisable lors de l'arrivée d'un nouveau membre, intégrant la présentation du serveur et l'acceptation des règles.
- **Journal d'audit (Audit Logs) :** Historique infalsifiable des actions de modération et d'administration sur chaque serveur (suppression de messages, bannissements, modifications de rôles, modifications de salons, changements de permissions).
- **Événements communautaires :** Planification d'événements au sein d'un serveur avec titre, date/heure, description, gestion des participants intéressés et rappels automatiques.
- **Conversations de groupe :** Création libre de groupes privés sans plafond logiciel arbitraire de membres.

### Salons vocaux, vidéo et partage d'écran
- **Salons vocaux et appels de groupe :** Communication audio haute qualité à faible latence (WebRTC / SFU Rust).
- **Caméra en temps réel :** Activation de la webcam lors des appels privés, appels de groupe ou dans les salons vocaux.
- **Partage d'écran en temps réel :** Diffusion de son écran ou d'une fenêtre d'application avec audio système.

---

## 7. Système de messagerie avancée

La messagerie constitue le cœur de Zouplin. Elle allie rapidité, richesse fonctionnelle et chiffrement.

### Organisation et productivité
- **Fils de discussion (Threads) :** Possibilité de créer un fil dédié à partir de n'importe quel message pour organiser les débats sans encombrer le salon principal. La discussion s'affiche à côté du salon sur PC et se ferme après une durée choisie sans message (1 h, 1 jour, 3 jours, 1 semaine ou jamais) ; fermée, elle reste lisible et peut être rouverte.
- **Messages programmés :** Rédaction d'un message avec choix de la date et de l'heure exactes d'envoi automatique. Le texte et la date restent modifiables jusqu'à l'envoi.
- **Messages enregistrés (Signets) :** Espace personnel permettant de sauvegarder des messages importants pour les retrouver facilement.
- **Messages épinglés :** Mise en avant des messages clés en haut d'une conversation ou d'un salon.
- **Sondages :** Création de sondages interactifs à choix unique ou multiple directement dans les conversations et serveurs.
  - Vote public (chacun voit qui a voté quoi) ou anonyme.
  - Fermeture après une durée, à une date précise ou à la main ; un sondage fermé peut être rouvert.
  - Résultats cachés jusqu'au vote, en option.
  - À la fermeture, le résultat est publié automatiquement dans le salon.
  - En message privé, la question et les réponses sont chiffrées : le serveur ne connaît que le nombre de réponses et les votes.
- **Salons de projet :** Un salon de type « Projet » est un tableau Kanban.
  - Colonnes modifiables (À faire, En cours et Terminé au départ) et tâches à déplacer.
  - Tâche : description, sous-tâches à cocher, responsables, priorité et date limite.
  - Notification quand une tâche est attribuée, puis rappel la veille de la date limite.
  - Permissions : créer des tâches, modifier toutes les tâches, gérer le projet.
- **Suppression programmée :** Option permettant de définir un délai d'autodestruction automatique pour certains messages sensibles.

### Audio et accessibilité intelligente
- **Messages vocaux avancés :**
  - Écoute et prévisualisation de son enregistrement avant l'envoi.
  - Lecteur intégré avec barre de progression interactive.
  - Contrôle de la vitesse de lecture (**x1**, **x1,5**, **x2**).
  - **Transcription automatique** (Speech-to-Text) permettant de lire le contenu d'un vocal sans l'écouter. Chaque phrase est cliquable pour écouter ce passage.
- **Traduction instantanée :** Option permettant de traduire n'importe quel message dans sa propre langue d'un simple clic, sans altérer le message original. Un salon peut aussi être traduit automatiquement, pour soi seul.
- **Boîte de réception :** mentions, réponses, invitations, demandes de contact et notifications dans une seule fenêtre, avec filtres et réponse directe.

### Mentions, Markdown et médias expressifs
- **Système de mentions (Pings) :**
  - Mention par pseudo (`@feelsman`) avec menu d'autocomplétion.
  - Mention brute par identifiant (`<@ID>`) : écrire `<@1>` est automatiquement résolu en **`@feelsman`** et notifie l'utilisateur correspondant.
- **Formatage Markdown complet :** Titres (`#`, `##`, `###`), **gras**, *italique*, ~~barré~~, __souligné__, code en ligne, blocs de code multi-lignes, listes, citations (`>`) et spoilers (`||texte masqué||`).
- **GIFs, Emojis et Autocollants :**
  - Sélecteur de GIFs intégré (via API gratuite Giphy / Tenor avec cache).
  - Emojis standards, réactions multiples et autocollants grand format.
  - **Emojis et Stickers personnalisés par serveur :** Ajout d'emojis et d'autocollants propres à chaque communauté.
- **Fonctions essentielles :** Réponses directes, édition, suppression, recherche dans l'historique, indicateurs de lecture et d'écriture, partage de fichiers, photos et vidéos.

---

## 8. Système de flammes

Les flammes constituent l'une des fonctionnalités sociales signatures de Zouplin : un défi quotidien de régularité entre amis ou en groupe.

### Création et validation quotidienne
1. **Proposition :** Un utilisateur propose une flamme à un contact ou un groupe. Tous les membres doivent accepter pour démarrer.
2. **Caméra intégrée obligatoire :** Chaque jour, chaque participant doit envoyer une photo prise **directement depuis la caméra intégrée** à Zouplin (l'importation depuis la galerie est bloquée).
3. **Horodatage serveur :** Seule l'heure du serveur fait foi (l'horloge de l'appareil n'est jamais utilisée). Chaque photo est liée à un identifiant unique et un nonce anti-réutilisation.

### Échéance et blocage temporaire
- L'échéance est fixée à **23h59** (selon le fuseau horaire enregistré côté serveur pour la flamme), sans délai de grâce.
- Si un membre ne valide pas avant 23h59 :
  1. **La flamme est perdue** et le compteur retombe à zéro (l'historique et les records sont conservés).
  2. **Blocage de 24 heures :** La conversation est gelée pendant 24 heures pour les participants (historique lisible, mais envoi de messages et médias bloqué). *Exception : l'Owner (`feelsman` — ID 1) bénéficie d'une immunité totale et peut continuer à écrire normalement.*
  3. Après 24 heures, la conversation est automatiquement débloquée.

---

## 9. Sécurité, confidentialité et protection des données

La confidentialité est un pilier fondamental de Zouplin.

- **Chiffrement de bout en bout (E2EE) :** Chiffrement intégral des conversations privées, messages, médias et clés cryptographiques (inspiré des standards éprouvés comme Matrix/Olm/Megolm ou Signal Protocol). Le serveur n'a jamais accès au contenu en clair des échanges privés.
- **Clés de session et appareils :** Visualisation de toutes les sessions actives et révocation à distance d'un appareil en un clic.
- **Historique de connexion :** Journal détaillé des connexions récentes (date, heure, type d'appareil, localisation approximative) consultable par l'utilisateur.
- **Anti-spam intelligent :** Détection comportementale des messages répétitifs, du flood et des actions automatisées.
- **Protection anti-phishing :** Analyse des liens partagés et affichage d'un avertissement avant ouverture en cas d'URL suspecte ou malveillante.
- **Mode confidentialité :** Option permettant de masquer instantanément les aperçus de messages, notifications et informations sensibles à l'écran.
- **Notifications respectueuses :** Le contenu des messages privés est masqué par défaut sur l'écran de verrouillage.
- **Limite de requêtes et anti-DDoS :** Limite par adresse IP selon le type de requête (connexion, temps réel, envois de fichiers, API, fichiers du site) ; une inondation (300 refus en une minute) entraîne un bannissement de 15 minutes. Le réseau local n'est pas limité.
- **Anti-brute force :** Verrou par compte après 30 erreurs de mot de passe, même réparties sur plusieurs adresses IP ; verrous aussi sur la vérification du mot de passe et de la 2FA une fois connecté (changement de mot de passe, désactivation de la 2FA, suppression du compte).
- **E-mails d'information :** Activés par défaut mais envoyés seulement aux adresses vérifiées ; désactivables dans **Paramètres → Compte & sécurité → Recevoir les e-mails de Zouplin** ou par le lien « Se désinscrire » (lien signé) présent dans chaque e-mail.
- **Conformité RGPD & Exportation :** Droit d'accès, suppression complète du compte et outil d'**exportation des données** permettant de télécharger une archive complète de ses informations personnelles.

---

## 10. Outils Développeur (Mode Développeur)

Un **Mode Développeur** activable dans les paramètres débloque des outils techniques avancés pour les créateurs et utilisateurs avertis :

- **Inspecteur d'identifiants :** Option *« Copier l'identifiant »* dans les menus contextuels pour copier les IDs des utilisateurs, messages, salons et serveurs.
- **Inspecteur réseau :** Visualisation en temps réel des requêtes API REST et des trames WebSocket entrantes/sortantes.
- **Informations techniques :** Affichage des métadonnées détaillées d'un message (ID exact, horodatage précis à la milliseconde, statut de chiffrement).
- **Console de diagnostic :** Journal des erreurs, avertissements et événements techniques du client.
- **Statistiques de connexion :** Monitoring en direct du ping, de la latence, du débit et de l'état de la passerelle WebSocket.
- **Affichage JSON :** Inspection de la structure JSON brute d'un objet (utilisateur, message, serveur).
- **Test de performances :** Overlay optionnel affichant les FPS, l'empreinte mémoire (RAM) et la consommation CPU de l'application.
- **CSS personnalisé :** Accès à la feuille de style personnalisée du client.

> [!CAUTION] Règle de sécurité stricte des outils développeur
> Les outils développeur et l'affichage JSON sont strictement filtrés côté client et serveur : **ils ne doivent jamais exposer les mots de passe (ni leurs empreintes), les secrets TOTP (2FA), les clés privées de chiffrement E2EE ou les jetons d'authentification (tokens de session).**

---

## 11. Stack technique (*Rust First*)

| Composant | Technologies choisies | Rôle principal |
| :--- | :--- | :--- |
| **Backend** | **Rust**, Tokio, Axum, SQLx, Serde, Tracing | API REST/WebSocket, validation Captcha, 2FA TOTP, gestion des flammes, XP/succès, anti-spam et routes d'administration système. |
| **Temps réel Audio/Vidéo** | **WebRTC** (ex. `webrtc-rs` / LiveKit) | Salons vocaux, appels de groupe, flux vidéo caméra et partage d'écran. |
| **Base de données** | **PostgreSQL** | Comptes (`ID` séquentiel), profils, secrets 2FA chiffrés, serveurs, rôles, audit logs, événements, XP/succès, historique des flammes. |
| **Client Web** | **React**, TypeScript, CSS moderne | Interface web (`https://chat.velox-panel.org`), chiffrement E2EE client, lecteur vocal avancé, outils développeur, dashboard Owner. |
| **Client Windows** | **Tauri 2** + React/TypeScript | Application desktop native ultra-légère réutilisant l'interface Web sans embarquer Chromium. |
| **Client Android** | **Kotlin** | Application mobile native (accès direct caméra flammes, appels WebRTC, notifications push, optimisation batterie). |
| **Infrastructure** | **Caddy**, Docker, WSL2 | Reverse proxy, certificats HTTPS automatiques, conteneurisation sur serveur personnel Windows. |

### Architecture indicative du dépôt
```text
Zouplin/
├── apps/
│   ├── web/          # React + TypeScript
│   ├── desktop/      # Tauri 2 + React
│   └── android/      # Kotlin
├── server/
│   ├── core/
│   │   ├── auth/          # Inscription (pseudo, mail, mdp, captcha), vérification e-mail, TOTP 2FA, code par e-mail, sessions
│   │   ├── users/         # Profils, ID séquentiel, XP/niveaux, succès, cadres/effets
│   │   ├── admin/         # Dashboard Owner (stats, maintenance, annonces, signalements)
│   │   ├── servers/       # Serveur global, découverte, rôles, bienvenue, audit logs, events
│   │   ├── messaging/     # Chat E2EE, fils, sondages, messages programmés/enregistrés
│   │   ├── voice/         # Salons vocaux, WebRTC, caméra, partage d'écran, transcription
│   │   ├── flames/        # Défis quotidiens, cron 23h59, blocage 24h (immunité ID 1)
│   │   ├── security/      # Anti-spam, anti-phishing, audit sécurité, export RGPD
│   │   ├── media/         # Stockage chiffré et optimisation (WebP/GIF/Audio)
│   │   ├── notifications/
│   │   ├── database/
│   │   └── main.rs
│   └── Cargo.toml
├── shared/
│   └── protocol/
├── infrastructure/
│   ├── docker/
│   ├── caddy/
│   └── backups/
└── documentation/
```

---

## 12. Feuille de route (Roadmap)

- [ ] **Phase 1 — Fondations & Comptes :** Environnement Rust, PostgreSQL, inscription (pseudo, e-mail, mot de passe + confirmation, Captcha), initialisation de `feelsman` (`ID 1` / Owner), 2FA (TOTP), gestion des sessions/historique de connexion et serveur officiel à adhésion automatique.
- [ ] **Phase 2 — Messagerie & Chiffrement E2EE :** Conversations privées et groupes chiffrés de bout en bout, WebSockets, Markdown, mentions (`@pseudo` et `<@ID>`), fils de discussion, sondages, messages épinglés/enregistrés/programmés, suppression programmée, GIFs, emojis et autocollants personnalisés.
- [ ] **Phase 3 — Communauté, Profils & Gamification :** Découverte de serveurs, système de rôles avancé, messages de bienvenue, journal d'audit, événements communautaires, profils multiples, avatars/bannières/cadres animés, activité en temps réel, niveaux, XP et succès.
- [ ] **Phase 4 — Temps réel Audio/Vidéo & IA locale :** Salons vocaux, appels de groupe, caméra, partage d'écran, messages vocaux avancés (vitesse x1,5/x2, transcription automatique) et traduction instantanée.
- [ ] **Phase 5 — Système de flammes :** Propositions, validation caméra, horodatage serveur, blocage automatique de 24h et immunité d'écriture pour l'Owner.
- [ ] **Phase 6 — Sécurité avancée, Outils Dev & Dashboard Owner :** Anti-spam, anti-phishing, exportation RGPD, thèmes/CSS personnalisé, suite complète d'outils développeur (sans fuite de secrets) et panneau d'administration système de l'Owner.
- [ ] **Phase 7 — Clients multiplateformes & Lancement :** Finalisation Web, Windows (Tauri 2) et Android (Kotlin), déploiement sur `https://chat.velox-panel.org` avec Caddy HTTPS et sauvegardes automatisées.