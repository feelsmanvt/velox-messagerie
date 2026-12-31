---
name: velox-theme
description: Crée un thème CSS personnalisé pour la messagerie Zouplin (couleurs, arrondis, police, mise en forme des messages). Utiliser quand l'utilisateur demande un thème, un skin, un CSS personnalisé ou une nouvelle apparence pour Zouplin.
---

# Créer un thème CSS pour Zouplin

**Documentation complète : `docs-css.html`**, dans le même dossier (copie du guide publié). La lire avant d'écrire un thème ; en cas de différence, elle fait foi.

Zouplin est une messagerie (serveurs, salons, messages privés, appels) disponible sur le web, sur PC (Windows et Linux) et sur Android.
Un thème est un bloc de CSS que l'utilisateur colle dans **Paramètres → Mode Développeur → CSS personnalisé** (le Mode Développeur doit être activé). Il ne change que son propre affichage, sur tous ses appareils.
Guide officiel : https://chat.velox-panel.org/docs/css.html (fonds d'écran : https://chat.velox-panel.org/docs/css.html#fond)

## Méthode

1. Comprendre l'ambiance voulue : couleurs, clair ou sombre, sobre ou ludique, PC seulement ou partout. Si la demande est vague, choisir une direction originale plutôt que de poser dix questions.
2. **Toujours commencer par les variables dans `:root`** : elles pilotent presque toute l'interface et restent stables d'une version à l'autre. Les variables du CSS personnalisé remplacent celles du thème choisi dans l'appli.
3. Ajouter ensuite des règles sur les classes seulement si l'idée l'exige (animations, panneaux, bulles, arrondis…).
4. Vérifier le contraste : `--text` sur `--bg`, `--bg2`, `--bg3` (ratio ≥ 4.5:1) et `--accent-fg` sur `--accent`.
5. Pour un effet réservé au PC (survol à la souris), l'entourer de `@media (min-width: 901px) and (hover: hover) { … }` : sur téléphone, seules les couleurs s'appliqueront.
6. Répondre avec **un seul bloc ```css** prêt à coller, commenté en français, suivi de deux phrases maximum : ce que fait le thème et comment l'installer.

## Variables (valeurs du thème sombre de base)

| Variable | Rôle | Base |
|---|---|---|
| `--bg` | fond principal (zone des messages) | `#1a1a1d` |
| `--bg2` | panneaux, fenêtres, menus | `#212125` |
| `--bg3` | champs, cartes, blocs de code | `#2c2c31` |
| `--text` | texte principal | `#ededed` |
| `--muted` | texte secondaire (heures, descriptions) | `#a3a3ab` |
| `--accent` | boutons principaux, élément actif | `#fafafa` |
| `--accent-fg` | texte posé sur l'accent | `#000000` |
| `--danger` / `--ok` / `--warn` | rouge / vert (en ligne) / orange (absent) | `#ef4444` / `#22c55e` / `#f59e0b` |
| `--radius` | arrondi des boutons et champs | `6px` |
| `--font` / `--mono` | police du texte / du code | Inter / Cascadia Code |
| `--sidebar-w` | largeur de la colonne des salons | `248px` |
| `--wallpaper` | fond d'écran : `url("…")` d'une image, d'un GIF ou d'une vidéo MP4/WebM (vidéo en boucle, muette) | aucun |
| `--wallpaper-dim` / `--wallpaper-blur` | voile sombre (0 à 1) / flou du fond | `0.45` / `0px` |
| `--wallpaper-position` | cadrage du fond (`center`, `top`, `30% 50%`) | `center` |
| `--wallpaper-zoom` | agrandissement du fond (`1.1` = 10 % plus grand, utile avec un flou) | `1` |
| `--panel-opacity` / `--panel-blur` | opacité des panneaux par-dessus le fond (0 à 1) / flou derrière eux | `0.55` / `8px` |
| `--shadow` | ombre des fenêtres et menus | — |

### Identité « Studio » (forme de l'interface)

Zouplin a sa propre identité : serveurs en onglets en haut (PC), sommaire numéroté (A · 01, 02…), salon ouvert en bande claire, messages en bulles (les siens à droite), coins coupés, grille de points en fond. Tout passe par ces variables :

| Variable | Rôle | Base |
|---|---|---|
| `--chamfer` | coin coupé des onglets, du salon ouvert et des bulles (`0px` = coins droits) | `10px` |
| `--pattern` / `--pattern-size` | motif du fond de conversation (`none` pour l'enlever) / taille | grille de points / `22px` |
| `--active-bg` / `--active-fg` | élément actif (onglet, salon ouvert, sa propre réaction) | `--text` / `--bg` |
| `--bubble-bg` / `--bubble-fg` | bulles des autres | `--bg3` / `--text` |
| `--bubble-own-bg` / `--bubble-own-fg` | ses propres bulles | `--text` / `--bg` |
| `--own-dir` / `--own-align` | place de ses messages (`row` / `flex-start` = à gauche) | `row-reverse` / `flex-end` |
| `--cat-prefix` / `--chan-prefix` / `--chan-here` | « A · », « 01 », « ICI » (`""` pour masquer) | — |
| `--font-display` / `--display-tracking` | police et espacement des titres | Space Grotesk ou Inter / `-0.03em` |
| `--topbar-h` | hauteur de la barre des onglets (PC) | `56px` |
| `--meta-tracking` | espacement des petites étiquettes en majuscules | `0.1em` |

Ces variables de couleur ne sont pas définies dans `:root` : elles retombent sur `--text`, `--bg`, `--bg3`. Les définir suffit. Les bulles sont désactivées en mode compact (`body.compact`).

`--border`, `--hover`, `--active` et `--accent-soft` sont calculées automatiquement à partir de `--text` et `--accent` : inutile de les redéfinir.

## Variables par zone (facultatives)

Sans réglage, chaque zone suit les variables de base : les anciens thèmes ne changent pas.

- **Fonds** : `--vx-topbar-bg`, `--vx-sidebar-bg`, `--vx-userbar-bg`, `--vx-head-bg`, `--vx-panel-bg`, `--vx-composer-bg`, `--vx-dock-bg` (panneau emojis du téléphone), `--vx-modal-bg`, `--vx-modal-foot-bg`, `--vx-backdrop`, `--vx-menu-bg`, `--vx-picker-bg`, `--vx-toast-bg`, `--vx-code-bg`, `--vx-card-bg` et `--vx-poll-option-bg` (sondages), `--vx-project-col-bg`, `--vx-project-card-bg`, `--vx-avatar-bg`.
- **Boutons** : `--vx-button-bg`, `--vx-button-border`, `--vx-button-radius`, `--vx-primary-bg`, `--vx-primary-fg`.
- **Formes** : `--vx-radius-xs`, `-s`, `-m`, `-l`, `-xl`, `-pill` (arrondis de toute l'interface), `--vx-avatar-radius`, `--vx-modal-radius`, `--vx-menu-radius`, `--vx-picker-radius`, `--vx-card-radius`, `--vx-composer-radius`, `--vx-composer-border`, `--vx-project-col-radius`, `--vx-project-card-radius`.
- **Messages et boîte de réception** : `--vx-inbox-row-bg`, `--vx-inbox-dot`, `--vx-voice-bg`, `--vx-voice-radius`, `--vx-translation-line`, `--vx-thread-link-bg`, `--vx-thread-w` (largeur du panneau de discussion sur PC).
- **Mouvement** : `--vx-speed` (`0` = instantané, `1` = normal).
- **Couleurs fixes, par famille** : `--vx-white`, `--vx-black`, `--vx-surface`, `--vx-gray`, `--vx-red`, `--vx-orange`, `--vx-yellow`, `--vx-green`, `--vx-cyan`, `--vx-blue`, `--vx-purple`.

Repères pour cibler un élément précis : `.app[data-server|data-channel|data-view|data-kind|data-screen]`, `.chan[data-channel|data-kind]`, `.rail-btn[data-server]`, `.msg[data-author|data-type]`, `.modal-backdrop[data-modal]`, `.ico[data-icon]`.

## Classes utilisables

| Classe | Élément |
|---|---|
| `.server-rail` | barre des serveurs : onglets en haut sur PC, colonne dans le menu sur téléphone |
| `.rail-btn`, `.rail-btn.active`, `.rail-name` | un onglet (serveur, messages privés), l'onglet ouvert, son nom |
| `.rail-brand`, `.rail-go` | logo Zouplin, bouton « Aller à… » (Ctrl K) |
| `.chan-category`, `.cat-name` | une catégorie de salons, son titre |
| `.sidebar` | colonne des salons ou des conversations |
| `.server-head`, `.server-head-banner` | en-tête du serveur, sa bannière |
| `.chan`, `.chan.active` | un salon dans la liste, le salon ouvert |
| `.chat-head` | barre du haut d'une conversation |
| `.messages` | zone de défilement des messages |
| `.msg`, `.msg-head`, `.msg-content` | un message, son en-tête (nom, heure), son texte |
| `.msg.grouped` | message qui suit un message de la même personne (sans en-tête) |
| `.messages-inner > div` | enveloppe de chaque message (les `.msg` ne sont pas frères directs) |
| `.msg.own` | ses propres messages (bulles à droite) |
| `.msg.system` | messages système (bienvenue, bots) |
| `.mention`, `.mention.me` | mentions @, et celles qui visent l'utilisateur |
| `.reactions`, `.reaction.me` | réactions sous un message, les siennes |
| `.codeblock`, `.spoiler` | blocs de code, texte masqué |
| `.composer` | zone de saisie |
| `.right-panel` | panneau de droite (membres, épinglés, fils, recherche) |
| `.rp-head`, `.rp-body`, `.rp-search` | son en-tête, son contenu, sa recherche |
| `.side-title` | titre de groupe (nom de rôle, « En ligne — 3 ») |
| `.member`, `.member.offline`, `.member-info`, `.member-name` | un membre de la liste, hors ligne, son texte, son pseudo |
| `.user-bar` | barre de l'utilisateur en bas à gauche |
| `.modal`, `.modal-backdrop` | fenêtres et fond assombri |
| `.profile-card` | carte de profil |
| `.avatar` | photos de profil |
| `.voice-room`, `.call-stage` | salon vocal, écran d'appel |
| `.update-bar`, `.update-screen` | mise à jour : message en bas, plein écran (fonds : `--vx-update-bg`, `--vx-update-screen-bg`) |
| `.toast` | notifications en bas de l'écran |
| `.chan.unread` | salon avec des messages non lus |
| `.ping-badge` | badge rouge « @n » des mentions non lues |
| `.rp-filters` / `.rp-chip` (`.rp-chip.on`) | filtres de la recherche d'un salon (Médias, GIF, Liens…) |
| `.rp-grid` / `.rp-thumb` | grille des médias trouvés par la recherche |
| `.gallery-sheet` / `.gallery-cell` (`.gallery-cell.on`) | galerie du téléphone (bouton + sur Android) |
| `body.light` | présent quand le thème clair est choisi |

## Écrans récents (boîte de réception, sondages, projets, notes, vocaux…)

Ils suivent déjà les variables de base : un thème de couleurs les habille sans rien ajouter. Pour aller plus loin :

| Classe | Élément |
|---|---|
| `.inbox-row`, `.inbox-row.unread`, `.inbox-dot`, `.inbox-filters button.on` | boîte de réception : une ligne, non lue, son point, le filtre choisi |
| `.sched-card`, `.sched-card.editing` | un message programmé, en cours de modification |
| `.translation`, `.translation-text` | traduction affichée sous un message |
| `.voice-player`, `.vp-play`, `.vp-wave span.done`, `.vp-phrase.on` | message vocal : lecteur, bouton, partie écoutée, phrase en cours |
| `.thread-link`, `.thread-panel`, `.disc-bar` | lien vers une discussion, panneau à droite (PC), sa durée |
| `.poll`, `.poll-opt`, `.poll-opt.chosen`, `.poll-fill`, `.poll-result` | sondage : carte, réponse, réponse choisie, barre de résultat, résultat final |
| `.project-board`, `.project-col`, `.project-card`, `.project-prio.p2` | tableau de projet, colonne, tâche, priorité haute |
| `.task-sheet`, `.task-side` | fiche d'une tâche, sa colonne de réglages |
| `.note-explorer`, `.note-item.active`, `.note-editor`, `.note-preview`, `.note-tag`, `.note-side` | salon de notes : liste, note ouverte, éditeur, aperçu, tag, panneau de droite |
| `.picker`, `.picker-grid`, `.picker-servers`, `.server-tab` | sélecteur d'emojis, sa grille, la barre des serveurs en bas |
| `.dock-tabs` | onglets Emojis, GIF, Autocollants à la place du clavier (téléphone) |
| `.share-mode`, `.share-mode.active` | modes du partage d'écran |

Deux variables de plus pour la barre des serveurs du sélecteur d'emojis : `--vx-picker-servers-bg` (fond) et `--vx-server-tab-bg` (pastille d'un serveur sans icône).

## Règles

- Jamais de `display: none` sur les réglages, la navigation ou les boutons : l'utilisateur pourrait se bloquer.
- Pour un fond (image, GIF, anime, vidéo), utiliser **uniquement `--wallpaper`** : jamais `background: url(…)` sur `.messages` ou `body`, car les panneaux opaques le cacheraient. Si l'utilisateur n'a pas d'adresse, lui dire d'utiliser **Paramètres → Mode Développeur → Fond d'écran → Choisir un fichier** (jusqu'à 50 Mo), qui héberge le fichier sur Zouplin. Avec un fond, garder `--panel-opacity` entre 0.4 et 0.8 pour que le texte reste lisible.
- Pas de polices externes (`@import`) sans le signaler : le site hébergeur verrait l'adresse IP (même chose pour une image externe). Préférer les polices système (`Georgia`, `'Segoe UI'`, `system-ui`, `monospace`).
- `!important` seulement si une règle ne s'applique pas sans.
- Les noms de classes peuvent évoluer ; les variables restent stables.
- Si tu changes l'espacement des messages (`padding`, `margin` sur `.msg`), garde les messages groupés serrés, sinon chaque ligne d'une même personne paraît isolée :
  ```css
  .msg:not(.grouped) { margin-top: 9px; }
  .msg.grouped { padding-top: 2px; }
  .messages-inner > div:has(+ div > .msg.grouped) > .msg { padding-bottom: 2px; }
  ```
- Rester raisonnable : 10 à 80 lignes, des animations courtes (≤ 0,4 s), rien qui clignote en continu.

## Exemple 1 : couleurs seules (marche partout)

```css
/* Thème « Aurore » : nuit polaire, accents turquoise et violet */
:root {
  --bg: #07131a; --bg2: #0b1c25; --bg3: #12293a;
  --text: #e6fbf6; --muted: #86a9a8;
  --accent: #5eead4; --accent-fg: #042420;
  --radius: 10px;
}
.messages { background: radial-gradient(120% 60% at 15% -10%, rgb(94 234 212 / .10), transparent 60%), var(--bg); }
.mention { background: rgb(94 234 212 / .16); color: #99f6e4; }
```

## Exemple 2 : effet interactif réservé au PC

```css
/* Thème « Dock » : panneau des membres replié qui s'ouvre au survol */
@media (min-width: 901px) and (hover: hover) {
  .right-panel { position: relative; z-index: 20; width: 76px; overflow: hidden; transition: width .28s, margin-left .28s; }
  .member-info, .rp-head b { opacity: 0; width: 0; flex: 0 0 0; overflow: hidden; }
  .rp-search { display: none; }
  .member { justify-content: center; }
  /* margin-left négatif : le panneau passe par-dessus le chat sans le décaler */
  .right-panel:hover { width: 290px; margin-left: -214px; }
  .right-panel:hover .member-info, .right-panel:hover .rp-head b { opacity: 1; width: auto; flex: 1; }
  .right-panel:hover .rp-search { display: block; }
  .right-panel:hover .member { justify-content: flex-start; }
}
```

## Exemple 3 : fond animé (image, GIF ou vidéo)

```css
/* Thème « Miku » : vidéo en fond, panneaux verre dépoli turquoise */
:root {
  --wallpaper: url("https://chat.velox-panel.org/media/…/miku.mp4"); /* ou le fichier choisi dans Paramètres */
  --wallpaper-dim: 0.35;
  --panel-opacity: 0.5;
  --panel-blur: 12px;
  --accent: #39c5bb; --accent-fg: #00201d;
  --radius: 12px;
}
.mention { background: rgb(57 197 187 / .2); color: #8ff3ea; }
```

## Exemple 4 : habiller les écrans récents

```css
/* Thème « Encre » : bleu nuit, accents ambre, cartes douces */
:root {
  --bg: #0b1020; --bg2: #11182c; --bg3: #1a2340;
  --text: #eef1fb; --muted: #9aa6c8;
  --accent: #ffc46b; --accent-fg: #241600;
  --radius: 8px;
  --vx-card-bg: #141d36; --vx-card-radius: 14px;        /* sondages, messages programmés */
  --vx-inbox-row-bg: transparent; --vx-inbox-dot: #ffc46b;
  --vx-project-col-bg: #0f1629; --vx-project-card-bg: #1a2340; --vx-project-card-radius: 10px;
  --vx-voice-bg: #1a2340; --vx-voice-radius: 18px;
  --vx-translation-line: #7aa2ff;
  --vx-dock-bg: #11182c; --vx-picker-servers-bg: #0b1020;
  --vx-thread-w: 480px;
}
.note-preview h1, .note-preview h2 { color: var(--accent); }
.poll-opt.chosen { font-weight: 600; }
```
