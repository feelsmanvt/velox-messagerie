// Contenu du centre d'aide Zouplin. Chaque article : slug, cat, title, summary, keywords, body (HTML), related.
// {{i:nom-lucide}} insère une icône Lucide. Les captures viennent d'une instance locale de démonstration
// (comptes fictifs « testeur », « camille », « noah ») : aucune donnée d'utilisateur réel.
const fig = (file, caption, phone = false) =>
  `<figure${phone ? ' class="phone"' : ''}><img src="/aide/img/${file}.jpg" alt="${caption.replace(/"/g, '&quot;')}" loading="lazy"><figcaption>${caption}</figcaption></figure>`;
const note = (html, warn = false) => `<div class="note${warn ? ' warn' : ''}"><p>${html}</p></div>`;
const steps = (...items) => `<ol class="steps">${items.map((s) => `<li>${s}</li>`).join('')}</ol>`;

export const CATEGORIES = [
  { id: 'premiers-pas', icon: 'sparkles', title: 'Premiers pas', desc: "Créer un compte, se repérer dans l'interface, personnaliser son profil et ajouter des amis." },
  { id: 'serveurs-salons', icon: 'hash', title: 'Serveurs et salons', desc: 'Créer un serveur, inviter du monde, organiser les salons et utiliser les messages.' },
  { id: 'roles-permissions', icon: 'shield', title: 'Rôles, permissions et modération', desc: 'Donner des droits, rendre un salon privé et modérer votre communauté.' },
  { id: 'bots', icon: 'bot', title: 'Bots intégrés', desc: 'Niveaux et XP, tickets, giveaways, menus de rôles et fils automatiques.' },
  { id: 'appels', icon: 'phone', title: 'Appels, voix et vidéo', desc: 'Salons vocaux, appels privés, caméra, partage d’écran et réglages du micro.' },
  { id: 'mp-flammes', icon: 'flame', title: 'Messages privés et flammes', desc: 'Conversations chiffrées de bout en bout, groupes et défis photo quotidiens.' },
  { id: 'securite', icon: 'lock', title: 'Sécurité et compte', desc: 'Double authentification, appareils connectés, confidentialité et données personnelles.' },
  { id: 'personnalisation', icon: 'palette', title: 'Apparence et thèmes', desc: "Thèmes, police, notifications, sons et CSS personnalisé." },
  { id: 'applications', icon: 'monitor-smartphone', title: 'Applications PC et Android', desc: "Installer Zouplin sur Windows ou Android et le garder à jour." },
];

export const DOCS = [
  { icon: 'code', title: 'Guide CSS : créer un thème personnalisé', desc: 'Variables, classes utiles, fond d’écran, exemples complets et règles du CSS personnalisé.', href: '/docs/css.html', keywords: 'css thème variables classes fond écran wallpaper documentation' },
  { icon: 'webhook', title: 'Webhooks et intégrations', desc: 'Poster dans un salon depuis GitHub ou un script, recevoir les événements d’un serveur (signés HMAC), suivre des flux RSS.', href: '/docs/webhooks.html', keywords: 'webhook webhooks github rss atom hmac signature api intégration json documentation' },
  { icon: 'bot', title: 'API des bots', desc: 'Créer un bot : jeton, passerelle temps réel, commandes /slash, boutons et menus, interactions signées.', href: '/docs/bots.html', keywords: 'bot bots api développeur jeton token slash commande bouton menu interaction websocket documentation' },
  { icon: 'wand-sparkles', title: 'Créer un thème avec une IA', desc: 'Faire écrire un thème Zouplin par Claude, ChatGPT ou Gemini, avec les fichiers d’instructions prêts à l’emploi.', href: '/docs/ia.html', keywords: 'ia claude chatgpt gemini skill thème documentation' },
];

export const POPULAR = ['creer-un-serveur', 'creer-des-roles', 'double-authentification', 'salons-vocaux', 'flammes', 'themes-css', 'application-pc', 'bot-niveaux'];

export const ARTICLES = [
  // ================================================================== Premiers pas
  {
    slug: 'creer-un-compte', cat: 'premiers-pas', title: 'Créer un compte et se connecter',
    summary: 'Inscription en quelques secondes, connexion par pseudo ou e-mail, et déverrouillage de vos conversations sur un nouvel appareil.',
    keywords: ['inscription', 'connexion', 'mot de passe', 'pseudo', 'login', 'clé', 'déverrouiller'],
    related: ['decouvrir-interface', 'double-authentification', 'mp-chiffres'],
    body: `
<h2>S'inscrire</h2>
${steps(
  'Ouvrez <a href="/">chat.velox-panel.org</a> (ou l’application PC / Android) et choisissez l’onglet <b>Inscription</b>.',
  'Choisissez un <b>pseudo</b> : 3 à 32 caractères, lettres et chiffres uniquement (pas d’espace, d’accent ni de caractère spécial). C’est votre @, unique sur Zouplin.',
  'Indiquez une <b>adresse e-mail</b> et un <b>mot de passe</b> (8 caractères minimum, avec des lettres et des chiffres ou symboles), puis confirmez-le.',
  'Cochez <b>J’ai 15 ans ou plus</b>, puis acceptez les <a href="/legal/conditions.html">conditions d’utilisation</a> après avoir lu la <a href="/legal/confidentialite.html">politique de confidentialité</a>.',
  'Validez la vérification anti-robot si elle s’affiche, puis cliquez sur <b>Créer mon compte</b>.',
)}
<p>Un <b>code à 6 chiffres</b> vous est envoyé par e-mail pour confirmer votre adresse : saisissez-le pour activer le compte. Il expire dans 15 minutes ; pensez à regarder dans les spams. Au même moment, votre appareil crée votre <b>clé de chiffrement</b>, protégée par votre mot de passe. Elle sert à chiffrer vos messages privés de bout en bout.</p>
${note('Choisissez un mot de passe que vous n’utilisez nulle part ailleurs. Il protège à la fois votre compte et votre clé de chiffrement.')}

<h2>Se connecter</h2>
<p>Dans l’onglet <b>Connexion</b>, saisissez votre pseudo <b>ou</b> votre adresse e-mail, puis votre mot de passe. Si la double authentification est active, Zouplin vous demande ensuite le code à 6 chiffres de votre application d’authentification (ou un code de secours).</p>

<h2>Lire vos conversations sur un nouvel appareil</h2>
<p>La première fois que vous vous connectez sur un nouvel appareil, Zouplin peut afficher <b>Dernière étape sur cet appareil</b> : votre clé de chiffrement n’est pas encore sur cet appareil. Saisissez votre mot de passe : la clé est déchiffrée <b>localement</b>, sans jamais quitter votre appareil en clair.</p>
${fig('mobile-deverrouiller', 'La fenêtre « Dernière étape sur cet appareil » : le mot de passe rend les messages privés lisibles.', true)}
<p><b>Plus tard</b> ferme la fenêtre : vous pouvez utiliser les serveurs, mais vos messages privés restent illisibles tant que la clé n’est pas déverrouillée.</p>`,
  },
  {
    slug: 'decouvrir-interface', cat: 'premiers-pas', title: "Se repérer dans l'interface",
    summary: 'La barre des serveurs, la liste des salons, la zone de discussion, le panneau de droite et votre profil en bas à gauche.',
    keywords: ['interface', 'barre', 'menu', 'navigation', 'accueil', 'panneau'],
    related: ['creer-un-serveur', 'dossiers-serveurs', 'ecrire-des-messages', 'profil-et-statut'],
    body: `
${fig('serveur-salons', "L'interface de Zouplin sur ordinateur, ici dans un serveur.")}
<h2>Les zones de l'écran</h2>
<table>
  <tr><th>Zone</th><th>À quoi elle sert</th></tr>
  <tr><td>Colonne de gauche</td><td>Le logo Zouplin (le lapin) ramène à l’accueil (amis et messages privés). En dessous : vos serveurs, puis {{i:plus}} <b>Créer un serveur</b> et {{i:compass}} <b>Découvrir des serveurs</b>.</td></tr>
  <tr><td>Liste des salons</td><td>Dans un serveur : le nom du serveur (cliquez dessus pour ouvrir son menu), puis les catégories et leurs salons textuels {{i:hash}} et vocaux {{i:volume-2}}. À l’accueil : Amis, Messages enregistrés, Mes flammes, Messages programmés et vos conversations privées.</td></tr>
  <tr><td>Zone centrale</td><td>Les messages du salon ouvert et la barre de saisie. En haut à droite : fils de discussion, messages épinglés, recherche, événements et liste des membres.</td></tr>
  <tr><td>Panneau de droite</td><td>Membres du serveur, profil de votre correspondant, flamme, fils… selon le bouton choisi.</td></tr>
  <tr><td>En bas à gauche</td><td>Votre avatar (statut, profil, changement de compte), micro {{i:mic}}, sourdine {{i:headphones}}, notifications {{i:bell}} et paramètres {{i:settings}}.</td></tr>
</table>
<p>Vous pouvez changer l’ordre de vos serveurs et les ranger dans des dossiers : voir <a href="/aide/a/dossiers-serveurs.html">Ranger ses serveurs</a>.</p>
<h2>Sur téléphone</h2>
<p>Sur mobile, l’écran affiche une seule zone à la fois. Touchez {{i:menu}} en haut à gauche (ou balayez vers la droite) pour ouvrir la liste des serveurs et des salons, et balayez vers la gauche pour revenir à la discussion. Voir <a href="/aide/a/application-android.html">L'application Android</a>.</p>`,
  },
  {
    slug: 'dossiers-serveurs', cat: 'premiers-pas', title: 'Ranger ses serveurs : ordre et dossiers',
    summary: 'Déplacer un serveur par appui long et regrouper vos serveurs dans des dossiers déroulants.',
    keywords: ['dossier', 'dossiers', 'ranger', 'trier', 'ordre', 'déplacer', 'glisser', 'serveurs', 'barre', 'appui long'],
    related: ['decouvrir-interface', 'notifications-sons', 'inviter-rejoindre'],
    body: `
<h2>Changer l’ordre des serveurs</h2>
${steps(
  'Restez appuyé environ une demi-seconde sur un serveur de la barre (souris ou doigt).',
  'Sans relâcher, glissez-le : un trait indique où il va se poser.',
  'Relâchez à l’endroit voulu. L’ordre est enregistré sur votre compte et vous suit sur tous vos appareils.',
)}
<h2>Créer un dossier</h2>
<ul>
  <li><b>En glissant</b> : posez un serveur <b>au centre</b> d’un autre serveur. Un dossier « Dossier » est créé avec les deux.</li>
  <li><b>Par le menu</b> : clic droit (ou appui long sans bouger) sur un serveur → <b>Nouveau dossier avec ce serveur</b>, puis donnez-lui un nom.</li>
  <li>Pour ajouter un serveur à un dossier existant : posez-le au centre du dossier, ou clic droit → <b>Ranger dans « … »</b>.</li>
</ul>
<h2>Utiliser un dossier</h2>
<p>Un dossier {{i:folder}} affiche son nom et le nombre de serveurs qu’il contient, ainsi que les mentions et non-lus de ses serveurs. Cliquez dessus pour le dérouler, comme un dossier de favoris dans un navigateur : il se referme tout seul dès que vous choisissez un serveur, ou si vous cliquez à côté (ou <kbd>Échap</kbd>).</p>
<h2>Sortir un serveur d’un dossier</h2>
<ul>
  <li>Ouvrez le dossier, restez appuyé sur le serveur et <b>glissez-le dans la barre</b>, à côté des autres serveurs ou dossiers ;</li>
  <li>ou clic droit sur le serveur → <b>Sortir du dossier</b>.</li>
</ul>
<p>Dans un dossier ouvert, vous pouvez aussi glisser les serveurs vers le haut ou le bas pour changer leur ordre. Un dossier vidé disparaît tout seul.</p>
<h2>Renommer ou supprimer un dossier</h2>
<p>Clic droit sur le dossier : <b>Renommer le dossier</b>, <b>Tout marquer comme lu</b> ou <b>Supprimer le dossier (garder les serveurs)</b>. La suppression ne fait quitter aucun serveur : ils reviennent simplement dans la barre.</p>`,
  },
  {
    slug: 'profil-et-statut', cat: 'premiers-pas', title: 'Personnaliser son profil et son statut',
    summary: 'Nom affiché, biographie, avatar, bannière, couleur d’accent, statut et activité.',
    keywords: ['profil', 'avatar', 'bannière', 'bordure', 'contour', 'biographie', 'statut', 'activité', 'ne pas déranger', 'invisible', 'pseudo'],
    related: ['profils-multiples', 'amis', 'apparence'],
    body: `
<h2>Modifier son profil</h2>
${steps(
  'Cliquez sur {{i:settings}} <b>Paramètres</b> en bas à gauche, puis sur <b>Mon profil</b>.',
  'Renseignez votre <b>nom affiché</b> (il peut être différent de votre @) et votre <b>biographie</b> (le Markdown est accepté : <code>**gras**</code>, <code>*italique*</code>…).',
  'Sous <b>Avatar</b> et <b>Bannière</b>, cliquez sur <b>Choisir</b> pour envoyer une image.',
  'Choisissez une <b>couleur d’accent</b> : elle colore votre nom, le contour de votre carte et la bannière si vous n’avez pas d’image.',
  'Enregistrez. L’aperçu à droite montre votre carte de profil telle que les autres la verront.',
)}
${fig('parametres-profil', 'Paramètres → Mon profil, avec l’aperçu de la carte de profil.')}
<p>Un <b>cadre d’avatar</b> décore votre photo, un <b>effet de profil</b> anime votre carte. Les cadres et effets illustrés (lapin de givre, dragon de jade, méduse de minuit, départ des montgolfières…) sont ouverts à tout le monde. À l’ouverture du profil, un effet illustré joue une arrivée de quelques secondes, puis une boucle calme. Pour ne voir que des images fixes, activez <b>Paramètres → Accessibilité → Réduire les animations</b>.</p>
<p>Une <b>bordure de carte</b> entoure toute votre carte de profil : givre et cristaux, racines et mousse, courant électrique ou récif de minuit. Elle est gratuite, se porte avec un cadre et un effet, et ne cache pas le texte. Elle se choisit dans <b>Mon profil</b>, sous l’effet.</p>
<h2>Changer de statut</h2>
<p>Cliquez sur votre avatar en bas à gauche et choisissez <b>En ligne</b>, <b>Absent</b>, <b>Ne pas déranger</b> ou <b>Invisible</b>. Le même menu propose :</p>
<ul>
  <li><b>Statut personnalisé…</b> : un court texte (et un emoji) affiché sous votre nom ;</li>
  <li><b>Activité…</b> : ce que vous faites en ce moment (jeu, musique…). La détection automatique se règle dans <b>Paramètres → Confidentialité</b>.</li>
</ul>
<h2>Changer de @</h2>
<p>Dans <b>Paramètres → Compte &amp; sécurité</b>, la section <b>Changer de @</b> vérifie que le pseudo est libre avant de l’appliquer. Votre nom affiché, lui, n’a pas besoin d’être unique.</p>
<h2>Voir le profil d'un membre</h2>
<p>Cliquez sur le nom ou l’avatar d’un membre : sa carte montre son activité, son niveau, ses rôles sur le serveur et les serveurs en commun. Les boutons permettent d’écrire un <b>Message</b>, de retirer l’ami, de <b>Bloquer</b> ou de <b>Signaler</b>.</p>
${fig('profil-membre', 'La carte de profil d’un membre.')}`,
  },
  {
    slug: 'amis', cat: 'premiers-pas', title: 'Ajouter et gérer des amis',
    summary: 'Envoyer une demande d’ami, accepter ou refuser une demande, bloquer quelqu’un.',
    keywords: ['ami', 'amis', 'demande', 'bloquer', 'ajouter'],
    related: ['mp-chiffres', 'profil-et-statut', 'signaler'],
    body: `
${steps(
  'Cliquez sur le logo Zouplin (le lapin) en haut à gauche pour revenir à l’accueil, puis sur <b>Amis</b>.',
  'Cliquez sur <b>Ajouter un ami</b> et saisissez le @ de la personne. Vous pouvez aussi ouvrir son profil depuis un serveur.',
  'La demande apparaît chez elle dans l’onglet <b>En attente</b>. Quand elle l’accepte, vous voyez son statut dans <b>En ligne</b> et <b>Tous</b>.',
)}
${fig('amis', 'Onglet « En attente » : accepter, refuser ou bloquer une demande reçue.')}
<p>Pour une demande reçue, les boutons à droite permettent d’<b>accepter</b>, de <b>refuser</b> ou de <b>bloquer</b>. L’onglet <b>Bloqués</b> liste les personnes bloquées : elles ne peuvent plus vous écrire ni vous appeler.</p>`,
  },
  {
    slug: 'carte-de-profil', cat: 'premiers-pas', title: 'Zouplin Identity : votre carte de profil',
    summary: 'Créer sa carte, enregistrer l’image, partager le lien et ajouter des amis avec un QR code.',
    keywords: ['carte', 'identity', 'gif', 'png', 'css', 'discord', 'qr code', 'scanner', 'profil', 'ami', 'partager'],
    related: ['amis', 'profil-et-statut', 'profils-multiples'],
    body: `
<h2>Créer sa carte</h2>
<p>Dans <b>Paramètres → Zouplin Identity</b>, choisissez le style (Membre ou Collection), le format, les couleurs et les informations à montrer. Votre photo, votre nom, votre bannière et le QR code sont toujours affichés. Chaque profil a sa propre carte.</p>
<p>Cochez <b>Utiliser mon CSS</b> pour que la carte prenne toute seule les couleurs de votre <b>CSS personnalisé</b>. Elles suivent votre CSS quand vous le changez et rouvrez cette page, et les autres les voient aussi.</p>
<h2>PNG ou GIF</h2>
<p>Le <b>PNG</b> est une image fixe. Avec le <b>GIF</b>, votre photo et votre bannière animées tournent en boucle, 5 secondes au plus. Si aucune des deux n’est animée, le GIF reste fixe. La copie d’image se fait toujours en PNG.</p>
<h2>La partager</h2>
<p>Enregistrez ou copiez l’image, envoyez la carte dans une conversation Zouplin ou copiez son lien. Toute personne qui a l’image ou le lien peut voir la carte, même sans compte. Une image déjà enregistrée ne change plus, mais son QR code ouvre toujours votre carte à jour.</p>
<p>Collé sur <b>Discord</b> ou une autre messagerie, votre lien affiche l’image de votre carte, dans le style choisi. Zouplin prépare cet aperçu quand vous ouvrez <b>Paramètres → Zouplin Identity</b> : passez-y une fois après avoir changé de photo ou de bannière. Un aperçu déjà affiché par une autre application peut y rester quelque temps.</p>
<h2>Ajouter quelqu’un</h2>
<p>Dans <b>Amis → Scanner</b>, montrez le QR code à la caméra ou choisissez une image. La personne reçoit une demande à accepter. Pour s’ajouter sans demande, utilisez <b>Ajouter en personne</b> : le code dure 5 minutes et ne sert qu’une fois.</p>
<h2>Garder le contrôle</h2>
<p>Dans l’onglet <b>Lien et QR code</b>, vous pouvez désactiver la carte, limiter sa durée ou le nombre de demandes, ou changer de QR code. L’ancien ne marche alors plus. Les personnes bloquées ne peuvent pas vous ajouter avec votre carte.</p>`,
  },
  {
    slug: 'profils-multiples', cat: 'premiers-pas', title: 'Profils multiples et changement de compte',
    summary: 'Préparer plusieurs identités visuelles, ou passer d’un compte Zouplin à un autre en un clic.',
    keywords: ['profils', 'compte', 'plusieurs comptes', 'basculer', 'changer de compte', 'ajouter un compte'],
    related: ['profil-et-statut', 'creer-un-compte'],
    body: `
<h2>Profils multiples (un seul compte)</h2>
<p>Dans <b>Paramètres → Profils multiples</b>, préparez plusieurs apparences (travail, jeux, amis…) avec chacune leur avatar, cadre et nom affiché. Cliquez sur <b>Activer</b> pour basculer. Votre @ et vos conversations restent les mêmes.</p>
<h2>Plusieurs comptes sur le même appareil</h2>
${steps(
  'Cliquez sur votre avatar en bas à gauche.',
  'Sous <b>Changer de compte</b>, cliquez sur <b>Ajouter un compte</b> et connectez-vous avec l’autre compte.',
  'Ensuite, le même menu liste vos comptes : un clic suffit pour passer de l’un à l’autre, sans retaper le mot de passe.',
)}`,
  },

  // ================================================================== Serveurs et salons
  {
    slug: 'creer-un-serveur', cat: 'serveurs-salons', title: 'Créer un serveur',
    summary: 'Créer votre espace en quelques secondes, le rendre public ou privé, puis le personnaliser.',
    keywords: ['serveur', 'créer', 'communauté', 'public', 'privé'],
    related: ['inviter-rejoindre', 'import-discord', 'creer-des-salons', 'parametres-serveur', 'creer-des-roles'],
    body: `
${steps(
  'Dans la colonne de gauche, cliquez sur {{i:plus}} <b>Créer un serveur</b>.',
  'Donnez-lui un <b>nom</b>. Activez <b>Serveur public</b> si vous voulez qu’il apparaisse dans <b>Découvrir</b> (n’importe qui pourra le rejoindre sans invitation).',
  'Cliquez sur <b>Créer</b>. Le serveur s’ouvre avec un salon textuel <b>#général</b> et un salon vocal <b>Général</b>.',
)}
${fig('creer-serveur', 'La fenêtre « Créer un serveur ». En bas, vous pouvez aussi rejoindre un serveur avec un code d’invitation.')}
${note('Vous avez déjà un serveur Discord ? Dans la même fenêtre, {{i:download}} <b>Importer un serveur Discord</b> crée un serveur Zouplin avec les mêmes rôles, catégories et salons : voir <a href="/aide/a/import-discord.html">Importer un serveur Discord</a>.')}
<h2>Et ensuite ?</h2>
<ul>
  <li>Ouvrez le menu du serveur (cliquez sur son nom en haut de la liste des salons) pour <a href="/aide/a/creer-des-salons.html">créer des salons</a> et des catégories ;</li>
  <li>définissez des <a href="/aide/a/creer-des-roles.html">rôles</a> pour votre équipe de modération ;</li>
  <li>ajoutez une icône, une bannière, un message de bienvenue et des règles dans les <a href="/aide/a/parametres-serveur.html">paramètres du serveur</a> ;</li>
  <li>activez les <a href="/aide/c/bots.html">bots intégrés</a> (niveaux, tickets, giveaways…) ;</li>
  <li>et <a href="/aide/a/inviter-rejoindre.html">invitez vos amis</a>.</li>
</ul>`,
  },
  {
    slug: 'inviter-rejoindre', cat: 'serveurs-salons', title: 'Inviter des membres et rejoindre un serveur',
    summary: 'Créer un lien d’invitation, découvrir les serveurs publics et rejoindre avec un code.',
    keywords: ['invitation', 'inviter', 'lien', 'code', 'rejoindre', 'découvrir', 'public', 'règles'],
    related: ['creer-un-serveur', 'parametres-serveur'],
    body: `
<h2>Inviter quelqu'un</h2>
${steps(
  'Ouvrez le menu du serveur (son nom, en haut de la liste des salons).',
  'Cliquez sur {{i:user-plus}} <b>Inviter des membres</b>. Zouplin génère un code et un lien à copier.',
  'Envoyez le lien. En collant un lien d’invitation dans une conversation Zouplin, il s’affiche sous forme de carte avec un bouton pour rejoindre.',
)}
${fig('menu-serveur', 'Le menu du serveur : invitations, événements, paramètres, salons, tickets, niveaux, giveaway…')}
<p>Les invitations existantes se gèrent dans <b>Paramètres du serveur → Invitations</b> (nombre d’utilisations, date d’expiration, suppression). Il faut la permission <b>Créer des invitations</b>.</p>
<p>L’onglet <b>Statistiques</b>, visible par les personnes qui gèrent le serveur, montre qui a invité qui et combien de personnes sont restées.</p>
<h2>Rejoindre un serveur</h2>
<ul>
  <li><b>Avec une invitation</b> : cliquez sur le lien, ou collez le code dans {{i:compass}} <b>Découvrir</b> (champ « Code ou lien d’invitation ») ou dans la fenêtre <b>Créer un serveur</b>.</li>
  <li><b>Serveur public</b> : ouvrez {{i:compass}} <b>Découvrir</b>, filtrez par thème (#jeux, #musique, #tech…) ou cherchez par nom, puis cliquez sur <b>Ouvrir</b>.</li>
</ul>
${fig('decouvrir', 'La page Découvrir : recherche, thèmes et code d’invitation.')}
${note('Si le serveur a des <b>règles</b>, elles s’affichent à votre arrivée : il faut les accepter avant de pouvoir écrire.')}`,
  },
  {
    slug: 'creer-des-salons', cat: 'serveurs-salons', title: 'Créer et organiser les salons',
    summary: 'Salons textuels, vocaux et d’annonces, catégories, mode lent, emoji de salon et salons privés.',
    keywords: ['salon', 'canal', 'catégorie', 'textuel', 'vocal', 'annonces', 'mode lent', 'slowmode', 'privé', 'réorganiser', 'projet', 'note'],
    related: ['salons-projet', 'salons-notes', 'permissions-par-salon', 'salons-vocaux'],
    body: `
<h2>Créer un salon</h2>
${steps(
  'Ouvrez le menu du serveur puis <b>Créer un salon</b>, ou cliquez sur {{i:plus}} à côté du nom d’une catégorie.',
  'Choisissez le type : <b>Textuel</b> (messages, images, GIF, sondages), <b>Vocal</b> (voix, vidéo et partage d’écran) ou <b>Annonces</b> (seuls les modérateurs publient). <b>Scène</b> sert aux conférences, <b>Note</b> à écrire un document à plusieurs et <b>Projet</b> à suivre des tâches.',
  'Donnez un nom (les espaces deviennent des tirets pour les salons textuels), un <b>sujet</b> et éventuellement un <b>emoji</b> de salon.',
  'Réglez le <b>mode lent</b> si besoin : délai minimal entre deux messages d’un même membre (l’équipe de modération n’est pas concernée).',
  'Dans <b>Permissions du salon</b>, cochez <b>Salon privé</b> pour le réserver à certains rôles ou membres, puis validez.',
)}
${fig('creer-salon', 'La fenêtre « Créer un salon » et ses types : textuel, vocal, annonces, scène, note, projet…')}
<p>Deux types ont leur propre guide : <a href="/aide/a/salons-projet.html">salons de projet</a> et <a href="/aide/a/salons-notes.html">salons de notes</a>.</p>
<h2>Catégories et ordre</h2>
<p>Le menu du serveur propose aussi <b>Créer une catégorie</b>. Pour réordonner salons et catégories, faites-les glisser (appui long sur mobile). Un clic droit sur un salon → <b>Modifier le salon</b> donne accès à ses réglages, à ses permissions et à sa suppression.</p>
<p>Il faut la permission <b>Gérer les salons</b> pour créer, modifier ou supprimer des salons.</p>
<h2>Emoji et calendrier d’un salon</h2>
<p>Dans <b>Modifier le salon</b>, l’emoji affiché devant le nom peut être collé (n’importe quel emoji) ou choisi parmi ceux de votre serveur. Le même choix existe pour les étiquettes d’un forum. L’option <b>Calendrier « Aller à une date »</b> ajoute un bouton en haut du salon pour revenir à un jour précis ; elle est désactivée au départ.</p>`,
  },
  {
    slug: 'parametres-serveur', cat: 'serveurs-salons', title: 'Paramètres du serveur',
    summary: 'Icône, bannière, description, visibilité, message de bienvenue, règles, emojis, journal d’audit et suppression.',
    keywords: ['paramètres', 'serveur', 'icône', 'bannière', 'bienvenue', 'règles', 'emojis', 'autocollants', 'audit', 'supprimer', 'quitter'],
    related: ['creer-des-roles', 'bots-presentation', 'moderation'],
    body: `
<p>Ouvrez le menu du serveur puis {{i:settings}} <b>Paramètres du serveur</b>. Les onglets affichés dépendent de vos permissions.</p>
${fig('parametres-serveur', 'Paramètres du serveur → Vue d’ensemble.')}
<table>
  <tr><th>Onglet</th><th>Contenu</th></tr>
  <tr><td>Vue d’ensemble</td><td>Nom, icône, bannière, description, <b>Serveur public</b> et tags (5 maximum), <b>message de bienvenue</b> (<code>{user}</code> mentionne le nouveau membre) et son salon, <b>règles</b> en Markdown que les nouveaux doivent accepter.</td></tr>
  <tr><td>Rôles</td><td>Créer et régler les rôles : voir <a href="/aide/a/creer-des-roles.html">Créer et attribuer des rôles</a>.</td></tr>
  <tr><td>Bots</td><td>Niveaux, tickets, giveaway, fils automatiques, rôles par réaction : voir <a href="/aide/c/bots.html">Bots intégrés</a>.</td></tr>
  <tr><td>Membres</td><td>La liste des membres, leurs rôles et pseudos sur le serveur.</td></tr>
  <tr><td>Bannissements</td><td>Les personnes bannies, avec la possibilité de lever le bannissement.</td></tr>
  <tr><td>Invitations</td><td>Les codes actifs, leurs utilisations et leur expiration.</td></tr>
  <tr><td>Emojis &amp; autocollants</td><td>Ajouter les emojis et autocollants propres au serveur.</td></tr>
  <tr><td>Journal d’audit</td><td>Qui a fait quoi : créations, suppressions, changements de rôles, sanctions…</td></tr>
  <tr><td>Supprimer / Quitter</td><td>Le propriétaire peut supprimer le serveur ; les autres membres peuvent le quitter.</td></tr>
</table>`,
  },
  {
    slug: 'accueil-guide', cat: 'serveurs-salons', title: 'Accueil guidé : des questions pour les nouveaux membres',
    summary: 'Jusqu’à 5 questions à l’arrivée. Chaque réponse donne des rôles ou ouvre des salons.',
    keywords: ['accueil', 'bienvenue', 'questions', 'onboarding', 'nouveau membre', 'rôles', 'arrivée'],
    related: ['parametres-serveur', 'verification-entree', 'bot-menus-de-roles', 'creer-des-roles'],
    body: `
<h2>Mise en place</h2>
${steps(
  'Paramètres du serveur → <b>Accueil guidé</b> (permission <b>Gérer le serveur</b>).',
  'Ajoutez une question, puis ses réponses. Pour chaque réponse, choisissez une icône, les <b>rôles</b> donnés et les <b>salons</b> ouverts.',
  'Cliquez sur « Plusieurs réponses possibles » pour passer à une seule réponse.',
  'Activez l’accueil, puis <b>enregistrez</b>.',
)}
<p><b>Réponse obligatoire</b> : aucun salon n’est visible avant d’avoir répondu. Sans cette option, un bouton <b>Passer</b> est proposé. Les membres déjà présents ne sont jamais bloqués.</p>
${note('Un rôle qui donne des permissions de modération, ou placé au-dessus du vôtre, ne peut pas être distribué par l’accueil.')}
<h2>Changer ses réponses</h2>
<p>Menu du serveur → <b>Mes réponses d’accueil</b> : choisissez d’autres réponses. Les rôles et salons donnés par les anciennes sont repris. Un rôle reçu autrement n’est jamais retiré.</p>`,
  },
  {
    slug: 'ecrire-des-messages', cat: 'serveurs-salons', title: 'Écrire, répondre et réagir',
    summary: 'Mise en forme, mentions, réponses, réactions, fils, épingles, messages enregistrés, transfert et suppression programmée.',
    keywords: ['message', 'répondre', 'réaction', 'emoji', 'fil', 'thread', 'épingler', 'markdown', 'mention', 'modifier', 'supprimer', 'transférer', 'enregistrer', 'gif', 'vocal', 'fichier', 'vue unique', 'photo', 'retoucher', 'flouter', 'recadrer', 'liste', 'cocher', 'code', 'formule', 'latex'],
    related: ['discussions', 'traduction-vocaux', 'sondages-programmes', 'commandes'],
    body: `
<h2>Écrire</h2>
<p>Tapez dans la barre en bas et appuyez sur <kbd>Entrée</kbd> (<kbd>Maj</kbd> + <kbd>Entrée</kbd> pour aller à la ligne). La barre propose aussi {{i:plus}} pour joindre des fichiers, {{i:mic}} pour un message vocal, <b>GIF</b>, les autocollants, les emojis et {{i:ellipsis}} pour d’autres options.</p>
<table>
  <tr><th>Vous tapez</th><th>Résultat</th></tr>
  <tr><td><code>**gras**</code> · <code>*italique*</code> · <code>__souligné__</code> · <code>~~barré~~</code></td><td>Mise en forme du texte</td></tr>
  <tr><td><code>&#96;code&#96;</code> · <code>||spoiler||</code> · <code>&gt; citation</code></td><td>Code, texte caché à révéler, citation</td></tr>
  <tr><td><code>&#96;&#96;&#96;js</code> puis votre code, puis <code>&#96;&#96;&#96;</code></td><td>Bloc de code en couleurs, avec un bouton <b>Copier</b>. Remplacez <code>js</code> par votre langage (<code>python</code>, <code>rust</code>, <code>css</code>…)</td></tr>
  <tr><td><code>$$x = \\frac{a}{b}$$</code></td><td>Formule mathématique, dans une phrase ou seule sur sa ligne. <code>$x$</code> marche aussi dans une phrase, sans espace contre les signes. Un aperçu s’affiche avant l’envoi</td></tr>
  <tr><td><code>@pseudo</code> · <code>@rôle</code> · <code>@everyone</code></td><td>Mentionne une personne, tous les membres d’un rôle, ou tout le serveur (si vous en avez le droit)</td></tr>
  <tr><td><code>/</code></td><td>Ouvre la liste des <a href="/aide/a/commandes.html">commandes</a></td></tr>
</table>
<h2>Cacher une image</h2>
<p>Avant l’envoi, cliquez sur <b>Mettre en spoiler</b> sous l’image ou la vidéo : elle arrive floutée, et chacun choisit de l’afficher. Cela marche aussi dans les conversations privées.</p>
<h2>Retoucher une image</h2>
<p>Sous l’image, cliquez sur {{i:pencil}} <b>Retoucher</b> pour la recadrer, dessiner, écrire ou flouter une zone (un visage, une plaque, une adresse). Le flou est inscrit dans l’image envoyée : personne ne peut le retirer. Les GIF ne se retouchent pas.</p>
<h2>Envoyer une photo à vue unique</h2>
<p>Dans une conversation privée ou un groupe, cliquez sur {{i:timer}} <b>Vue unique</b> sous la photo. Chaque personne peut l’ouvrir une seule fois. Le fichier est chiffré, puis effacé du serveur quand tout le monde l’a ouvert, ou après 7 jours. Vous voyez qui l’a ouverte. Une capture d’écran reste possible : n’envoyez pas une photo que vous ne voulez pas voir circuler.</p>
<h2>Partager une liste à cocher</h2>
<p>Dans {{i:ellipsis}} de la barre de saisie, choisissez {{i:list-todo}} <b>Créer une liste</b>. Tout le monde peut cocher, et on voit qui a coché quoi. Vous choisissez si les autres peuvent ajouter des lignes ; seuls vous et les modérateurs pouvez en retirer. Dans une conversation privée, la liste est chiffrée.</p>
<h2>Agir sur un message</h2>
<p>Survolez un message (ou faites un appui long sur mobile) : une barre apparaît avec des réactions rapides, {{i:reply}} répondre, {{i:forward}} transférer et {{i:ellipsis}} plus d’options. Le clic droit ouvre le menu complet.</p>
${fig('menu-message', 'Le menu d’un message : répondre, réagir, transférer, ouvrir une discussion, épingler, enregistrer, signaler…')}
<ul>
  <li><b>Répondre</b> : votre message cite l’original ; sur mobile, glissez le message vers la gauche.</li>
  <li><b>Réagir</b> : ajoutez un emoji ; un clic droit (ou appui long) sur une réaction montre qui a réagi.</li>
  <li><b>Ouvrir une discussion</b> : répondez à part, dans une <a href="/aide/a/discussions.html">discussion</a> rattachée au message ({{i:messages-square}} en haut liste celles du salon).</li>
  <li><b>Traduire</b> : affiche la <a href="/aide/a/traduction-vocaux.html">traduction</a> sous le message.</li>
  <li><b>Épingler</b> : garde le message dans {{i:pin}} Messages épinglés (permission <b>Épingler des messages</b>).</li>
  <li><b>Enregistrer le message</b> : le retrouve dans <b>Messages enregistrés</b> à l’accueil.</li>
  <li><b>Modifier</b> / <b>Supprimer</b> : sur vos propres messages (ou ceux des autres avec <b>Gérer les messages</b>).</li>
</ul>
<h2>Suppression programmée</h2>
<p>Dans {{i:ellipsis}} de la barre de saisie, <b>Suppression programmée</b> fait disparaître vos prochains messages après 1 min, 5 min, 1 h, 24 h ou 7 jours.</p>`,
  },
  {
    slug: 'sondages-programmes', cat: 'serveurs-salons', title: 'Sondages, messages programmés et événements',
    summary: 'Poser une question au salon, envoyer un message plus tard et organiser des événements.',
    keywords: ['sondage', 'vote', 'programmer', 'plus tard', 'événement', 'rappel', 'agenda'],
    related: ['ecrire-des-messages', 'bot-giveaway'],
    body: `
<h2>Créer un sondage</h2>
${steps(
  'Dans la barre de saisie, cliquez sur {{i:ellipsis}} puis {{i:chart-column}} <b>Créer un sondage</b>.',
  'Écrivez la question et 2 à 10 réponses. Choisissez un vote <b>public</b> (chacun voit qui a voté quoi) ou <b>anonyme</b>, et la fermeture : une durée, une date précise ou sans limite.',
  'Si besoin, autorisez plusieurs réponses ou cachez les résultats jusqu’au vote.',
  'Publiez : chacun vote d’un clic, les pourcentages se mettent à jour en direct.',
)}
<p>L’auteur du sondage et les modérateurs peuvent le <b>fermer</b> avant la fin ou le <b>rouvrir</b>. À la fermeture, le résultat est publié dans le salon. En message privé, la question et les réponses sont chiffrées.</p>
${fig('serveur-salons', 'Un sondage publié dans un salon.')}
<h2>Programmer un message</h2>
<p>Écrivez votre message, puis {{i:ellipsis}} → {{i:alarm-clock}} <b>Programmer l’envoi</b> et choisissez la date et l’heure. Vos envois prévus se trouvent dans <b>Messages programmés</b> à l’accueil. Jusqu’à l’envoi, vous pouvez <b>modifier</b> le texte et la date, choisir <b>Envoyer maintenant</b> ou supprimer le message. Cela fonctionne aussi en message privé (le texte reste chiffré).</p>
<h2>Événements</h2>
<p>Le menu du serveur → {{i:calendar}} <b>Événements</b> (ou l’icône calendrier en haut d’un salon) liste les événements à venir. Avec la permission <b>Gérer les événements</b>, créez-en un avec un titre, une date, une description et éventuellement un salon vocal : les membres intéressés reçoivent un rappel.</p>`,
  },
  {
    slug: 'commandes', cat: 'serveurs-salons', title: 'Liste des commandes « / »',
    summary: 'Les commandes à taper dans la barre de message : actions animées, dés, bots et modération.',
    keywords: ['commande', 'slash', '/', 'calin', 'roll', 'flip', 'rank', 'top', 'ticket', 'giveaway', 'ban', 'kick', 'timeout', 'purge', 'rankup', 'derank'],
    related: ['moderation', 'bot-niveaux', 'bot-tickets'],
    body: `
<p>Tapez <code>/</code> dans la barre de message : la liste des commandes disponibles s’affiche avec leur description. Continuez à taper pour filtrer, puis <kbd>Tab</kbd> ou un clic pour compléter.</p>
<h2>Partout (serveurs, messages privés, groupes)</h2>
<table>
  <tr><th>Commande</th><th>Effet</th></tr>
  <tr><td><code>/calin @pseudo</code>, <code>/bisou</code>, <code>/caresse</code>, <code>/gifle</code>, <code>/poke</code>, <code>/tape5</code>, <code>/blottir</code>, <code>/mord</code></td><td>Action envers un membre, avec un GIF animé. La personne peut vous la rendre d’un clic.</td></tr>
  <tr><td><code>/coucou</code>, <code>/pleure</code>, <code>/danse</code>, <code>/content</code></td><td>Action sans cible, avec un GIF.</td></tr>
  <tr><td><code>/roll 20</code></td><td>Lance un dé (à 20 faces ici).</td></tr>
  <tr><td><code>/flip</code></td><td>Pile ou face.</td></tr>
</table>
<h2>Dans un serveur (bots)</h2>
<table>
  <tr><th>Commande</th><th>Effet</th></tr>
  <tr><td><code>/rank</code> · <code>/top</code></td><td>Votre niveau sur le serveur · le classement (bot <a href="/aide/a/bot-niveaux.html">Niveaux</a>).</td></tr>
  <tr><td><code>/ticket</code></td><td>Ouvre un ticket privé avec l’équipe du serveur (bot <a href="/aide/a/bot-tickets.html">Tickets</a>).</td></tr>
  <tr><td><code>/giveaway</code></td><td>Lance un giveaway (bot <a href="/aide/a/bot-giveaway.html">Giveaway</a>).</td></tr>
  <tr><td><code>/importdiscord ID</code></td><td>Recopie la structure d’un serveur Discord dans ce serveur (<a href="/aide/a/import-discord.html">Import depuis Discord</a>, administrateurs).</td></tr>
</table>
<h2>Modération</h2>
<table>
  <tr><th>Commande</th><th>Effet</th></tr>
  <tr><td><code>/ban @pseudo [raison]</code> · <code>/unban @pseudo</code></td><td>Bannir · débannir (permission <b>Bannir des membres</b>).</td></tr>
  <tr><td><code>/kick @pseudo [raison]</code></td><td>Expulser (permission <b>Expulser des membres</b>).</td></tr>
  <tr><td><code>/timeout @pseudo 10m [raison]</code> · <code>/untimeout @pseudo</code></td><td>Exclure temporairement (<code>30s</code>, <code>10m</code>, <code>2h</code>, <code>1j</code>, <code>1w</code>) · lever l’exclusion.</td></tr>
  <tr><td><code>/purge 20 [@pseudo]</code></td><td>Supprime les 20 derniers messages du salon (éventuellement d’un seul membre).</td></tr>
  <tr><td><code>/rankup @pseudo [1j] [raison]</code> · <code>/derank @pseudo [1j] [raison]</code></td><td>Monter · descendre d’un grade, éventuellement pour une durée (bot <a href="/aide/a/bot-grades.html">Grades</a>, permission <b>Gérer les rôles</b>).</td></tr>
</table>`,
  },

  // ================================================================== Rôles et permissions
  {
    slug: 'creer-des-roles', cat: 'roles-permissions', title: 'Créer et attribuer des rôles',
    summary: 'Créer un rôle, choisir sa couleur et ses permissions, l’afficher à part et le donner à des membres.',
    keywords: ['rôle', 'roles', 'couleur', 'attribuer', 'donner', 'hiérarchie', 'modérateur', 'admin'],
    related: ['liste-des-permissions', 'permissions-par-salon', 'bot-menus-de-roles'],
    body: `
<h2>Créer un rôle</h2>
${steps(
  'Ouvrez le menu du serveur → {{i:settings}} <b>Paramètres du serveur</b> → <b>Rôles</b> (permission <b>Gérer les rôles</b>).',
  'Cliquez sur {{i:plus}} <b>Créer un rôle</b>, puis donnez-lui un nom, une couleur et éventuellement une icône.',
  'Activez <b>Afficher séparément dans la liste des membres</b> pour regrouper ses membres sous le nom du rôle.',
  'Cochez les <b>permissions</b> voulues (voir <a href="/aide/a/liste-des-permissions.html">la liste des permissions</a>) et enregistrez.',
)}
${fig('roles', 'Paramètres du serveur → Rôles : liste des rôles à gauche, réglages et permissions à droite.')}
<h2>Donner un rôle à un membre</h2>
<ul>
  <li>Faites un <b>clic droit</b> sur le membre (dans la liste ou sur un message) et cochez le rôle ;</li>
  <li>ou ouvrez son profil et cliquez sur <b>+</b> à côté de « Rôles sur … » ;</li>
  <li>ou passez par <b>Paramètres du serveur → Membres</b>.</li>
</ul>
<h2>Hiérarchie</h2>
<p>L’ordre des rôles compte : on ne peut gérer que les rôles placés <b>en dessous</b> de son propre rôle le plus haut, ni donner une permission que l’on n’a pas. Le rôle <b>@everyone</b> représente tous les membres : ses permissions servent de base à tout le monde.</p>
${note('Pour que les membres choisissent eux-mêmes certains rôles (centres d’intérêt, notifications…), utilisez un <a href="/aide/a/bot-menus-de-roles.html">menu de rôles</a>.')}
<h2>Une image comme icône</h2>
<p>Dans l’éditeur du rôle, cliquez sur <b>Choisir une image</b> : elle s’affiche à côté du nom des membres, à la place de l’emoji. Une image carrée et simple reste la plus lisible.</p>`,
  },
  {
    slug: 'liste-des-permissions', cat: 'roles-permissions', title: 'Comprendre chaque permission',
    summary: 'Ce que permet exactement chaque permission de rôle, de « Voir les salons » à « Administrateur ».',
    keywords: ['permission', 'droits', 'administrateur', 'gérer', 'bannir', 'expulser', 'voir', 'envoyer', 'parler', 'vidéo'],
    related: ['creer-des-roles', 'permissions-par-salon', 'moderation'],
    body: `
<table>
  <tr><th>Permission</th><th>Ce qu’elle permet</th></tr>
  <tr><td>Administrateur</td><td>Toutes les permissions, partout, sans exception. À réserver aux personnes de confiance.</td></tr>
  <tr><td>Voir les salons</td><td>Voir les salons et lire leurs messages.</td></tr>
  <tr><td>Envoyer des messages</td><td>Écrire dans les salons textuels.</td></tr>
  <tr><td>Joindre des fichiers</td><td>Envoyer images, vidéos et fichiers.</td></tr>
  <tr><td>Ajouter des réactions</td><td>Réagir aux messages avec des emojis.</td></tr>
  <tr><td>Créer des fils</td><td>Ouvrir des fils de discussion à partir d’un message.</td></tr>
  <tr><td>Mentionner @everyone</td><td>Notifier tout le serveur avec <code>@everyone</code>.</td></tr>
  <tr><td>Se connecter aux salons vocaux</td><td>Rejoindre un salon vocal.</td></tr>
  <tr><td>Parler</td><td>Être entendu dans un salon vocal.</td></tr>
  <tr><td>Caméra et partage d’écran</td><td>Activer sa caméra ou partager son écran en vocal.</td></tr>
  <tr><td>Créer des invitations</td><td>Générer des liens d’invitation.</td></tr>
  <tr><td>Gérer les messages</td><td>Supprimer les messages des autres, gérer les tickets.</td></tr>
  <tr><td>Épingler des messages</td><td>Épingler et désépingler.</td></tr>
  <tr><td>Gérer les pseudos</td><td>Changer le pseudo d’un membre sur le serveur.</td></tr>
  <tr><td>Expulser des membres</td><td>Expulser (le membre peut revenir avec une invitation) et exclure temporairement.</td></tr>
  <tr><td>Bannir des membres</td><td>Bannir et débannir.</td></tr>
  <tr><td>Gérer les salons</td><td>Créer, modifier, supprimer et réordonner salons et catégories.</td></tr>
  <tr><td>Gérer les rôles</td><td>Créer et modifier les rôles placés sous le sien, et les attribuer.</td></tr>
  <tr><td>Gérer emojis et autocollants</td><td>Ajouter ou retirer les emojis et autocollants du serveur.</td></tr>
  <tr><td>Gérer les événements</td><td>Créer et modifier les événements.</td></tr>
  <tr><td>Notes : créer, modifier, commenter, supprimer</td><td>Écrire et discuter dans les <a href="/aide/a/salons-notes.html">salons de notes</a>.</td></tr>
  <tr><td>Notes : gérer</td><td>Organiser les tags, les dossiers et les commentaires des notes.</td></tr>
  <tr><td>Projets : créer des tâches</td><td>Ajouter des tâches dans un <a href="/aide/a/salons-projet.html">salon de projet</a>.</td></tr>
  <tr><td>Projets : modifier toutes les tâches</td><td>Modifier et déplacer les tâches des autres.</td></tr>
  <tr><td>Projets : gérer</td><td>Modifier les colonnes et supprimer des tâches.</td></tr>
  <tr><td>Voir le journal d’audit</td><td>Consulter l’historique des actions de modération et d’administration.</td></tr>
  <tr><td>Gérer le serveur</td><td>Modifier les paramètres généraux et les bots.</td></tr>
</table>`,
  },
  {
    slug: 'permissions-par-salon', cat: 'roles-permissions', title: 'Salons privés et permissions par salon',
    summary: 'Réserver un salon à certains rôles ou membres, ou changer ce qu’un rôle peut faire dans un seul salon.',
    keywords: ['salon privé', 'permissions', 'dérogation', 'accès', 'cacher', 'restreindre', 'lecture seule'],
    related: ['creer-des-salons', 'liste-des-permissions', 'creer-des-roles'],
    body: `
<p>Les permissions d’un rôle valent pour tout le serveur. Chaque salon peut ensuite les <b>ajuster</b> (dérogations) : autoriser ou refuser une permission pour un rôle ou un membre précis, uniquement dans ce salon.</p>
<h2>Rendre un salon privé</h2>
${steps(
  'Faites un clic droit sur le salon → <b>Modifier le salon</b>, section <b>Permissions du salon</b> (ou réglez-les à la création du salon).',
  'Activez <b>Salon privé</b> : plus personne ne voit le salon par défaut.',
  'Ajoutez les rôles ou membres qui doivent y accéder, avec <b>Voir le salon</b> autorisé.',
)}
<h2>Exemples utiles</h2>
<ul>
  <li><b>Salon en lecture seule</b> : pour <code>@everyone</code>, refusez « Envoyer des messages » ; autorisez-le pour le rôle Modération. (Le type <b>Annonces</b> fait déjà cela.)</li>
  <li><b>Vocal réservé</b> : refusez « Se connecter » à <code>@everyone</code> et autorisez-le à un rôle.</li>
  <li><b>Pas de fichiers</b> dans un salon : refusez « Joindre des fichiers ».</li>
</ul>
<p>Un petit cadenas à côté d’un salon indique des permissions personnalisées. Modifier ou supprimer un salon, ou changer ses permissions, demande la permission <b>Gérer les salons</b> dans ce salon.</p>`,
  },
  {
    slug: 'journal-audit', cat: 'roles-permissions', title: 'Lire le journal d’audit',
    summary: 'Qui a fait quoi sur le serveur : filtres par catégorie et par auteur, recherche, détails et sceau d’intégrité.',
    keywords: ['audit', 'journal', 'historique', 'logs', 'qui a fait', 'sanction', 'modération', 'intégrité'],
    related: ['moderation', 'bot-grades', 'creer-des-roles'],
    body: `
<p>Paramètres du serveur → <b>Journal d’audit</b> (permission <b>Voir le journal d’audit</b>). Chaque action d’administration et de modération y est enregistrée, de la plus récente à la plus ancienne, regroupée par jour.</p>
${fig('journal-audit', 'Le journal d’audit : une phrase par action, avec les détails en dessous.')}
<h2>Lire une entrée</h2>
<ul>
  <li>L’<b>icône colorée</b> à gauche donne la catégorie : Membres, Modération, Grades, Rôles, Salons, Serveur, Bots et intégrations, Messages.</li>
  <li>La <b>phrase</b> dit qui a fait quoi, et sur qui : <i>testeur a modifié les rôles de Tom</i>. Les actions automatiques (fin d’un grade temporaire…) sont signées <b>Zouplin</b>.</li>
  <li>Les <b>pastilles</b> en dessous donnent le détail : <span style="color:#34d399"><b>+ rôle</b></span> ajouté, <span style="color:#f43f5e"><b>− rôle</b></span> retiré, ancien grade → nouveau grade, durée, raison, niveau de boost…</li>
  <li>Cliquez sur une entrée pour voir la date exacte, le nom technique de l’action et son <b>sceau</b>.</li>
</ul>
<h2>Trouver une action</h2>
<ul>
  <li>Les <b>catégories</b> (avec leur nombre d’entrées) filtrent la liste ; cliquez de nouveau pour revenir à <b>Tout</b>.</li>
  <li><b>Tous les auteurs</b> : ne garder que les actions d’une personne.</li>
  <li>La <b>recherche</b> trouve un membre, un rôle, un salon ou une raison.</li>
</ul>
${fig('journal-audit-grades', 'Filtre « Grades » et détail d’une entrée ouverte.')}
<h2>Un journal infalsifiable</h2>
<p>Chaque entrée est scellée avec la précédente (chaîne de hachage). Le bandeau vert <b>Journal intact</b> confirme qu’aucune entrée n’a été modifiée ni supprimée, même par l’équipe du serveur. S’il devient rouge, une entrée a été altérée : contactez l’équipe Zouplin.</p>`,
  },
  {
    slug: 'moderation', cat: 'roles-permissions', title: 'Modérer votre serveur',
    summary: 'Expulser, bannir, exclure temporairement, supprimer des messages et suivre le journal d’audit.',
    keywords: ['modération', 'ban', 'bannir', 'kick', 'expulser', 'timeout', 'exclusion', 'purge', 'audit', 'sanction'],
    related: ['commandes', 'signaler', 'bot-tickets'],
    body: `
<h2>Depuis l'interface</h2>
<p>Faites un clic droit sur un membre (ou ouvrez son profil) : selon vos permissions, vous pouvez gérer ses rôles, changer son pseudo, l’<b>exclure temporairement</b>, l’<b>expulser</b> ou le <b>bannir</b>. Un membre exclu temporairement ne peut plus écrire, réagir ni parler en vocal jusqu’à la fin du délai, même s’il quitte puis rejoint le serveur.</p>
<h2>Avec les commandes</h2>
<p><code>/ban</code>, <code>/unban</code>, <code>/kick</code>, <code>/timeout</code>, <code>/untimeout</code> et <code>/purge</code> : voir <a href="/aide/a/commandes.html">la liste des commandes</a>.</p>
<h2>Garder une trace</h2>
<ul>
  <li><b>Journal d’audit</b> (Paramètres du serveur) : chaque action de modération et d’administration y est enregistrée. Voir <a href="/aide/a/journal-audit.html">Lire le journal d’audit</a>.</li>
  <li><b>Tickets</b> : pour échanger en privé avec un membre, activez le <a href="/aide/a/bot-tickets.html">bot Tickets</a> ; à la fermeture, une transcription est publiée dans le salon choisi.</li>
  <li><b>Mode lent</b> sur un salon agité : voir <a href="/aide/a/creer-des-salons.html">Créer et organiser les salons</a>.</li>
</ul>
${note('Les messages privés sont chiffrés de bout en bout : personne, pas même l’administration de Zouplin, ne peut les lire. En cas de problème dans une conversation privée, utilisez <b>Signaler</b> et décrivez précisément la situation.')}`,
  },
  {
    slug: 'signaler', cat: 'roles-permissions', title: 'Signaler un message, un membre ou un serveur',
    summary: 'Prévenir l’équipe de modération de Zouplin d’un contenu ou d’un comportement problématique.',
    keywords: ['signaler', 'signalement', 'abus', 'harcèlement', 'spam', 'bloquer'],
    related: ['moderation', 'amis'],
    body: `
${steps(
  'Sur un <b>message</b> : clic droit → <b>Signaler</b>. Sur un <b>membre</b> : ouvrez son profil → {{i:flag}} <b>Signaler</b>. Sur un <b>serveur</b> : menu du serveur → <b>Signaler le serveur</b>.',
  'Choisissez le motif et décrivez ce qui s’est passé.',
  'Envoyez. Le signalement est confidentiel : la personne signalée ne sait pas qui l’a signalée.',
)}
<p>Un message chiffré de bout en bout ne peut pas être lu par la modération : décrivez précisément le problème. Pour ne plus être contacté par quelqu’un, <b>bloquez</b>-le depuis son profil.</p>`,
  },

  // ================================================================== Bots
  {
    slug: 'bots-presentation', cat: 'bots', title: 'Activer les bots intégrés',
    summary: 'Zouplin inclut des bots prêts à l’emploi : il suffit de les activer dans les paramètres du serveur.',
    keywords: ['bot', 'bots', 'activer', 'automatique'],
    related: ['bot-niveaux', 'bot-tickets', 'bot-giveaway', 'bot-menus-de-roles', 'fils-automatiques'],
    body: `
${steps(
  'Ouvrez le menu du serveur → {{i:settings}} <b>Paramètres du serveur</b> → <b>Bots</b> (permission <b>Gérer le serveur</b>).',
  'Activez l’interrupteur du bot voulu, puis réglez ses options qui s’affichent juste en dessous.',
)}
<table>
  <tr><th>Bot</th><th>Rôle</th></tr>
  <tr><td>{{i:trophy}} <a href="/aide/a/bot-niveaux.html">Niveaux</a></td><td>XP en discutant, passages de niveau, rôles de récompense, <code>/rank</code> et <code>/top</code>.</td></tr>
  <tr><td>{{i:ticket}} <a href="/aide/a/bot-tickets.html">Tickets</a></td><td>Salon privé entre un membre et la modération, avec transcription.</td></tr>
  <tr><td>{{i:gift}} <a href="/aide/a/bot-giveaway.html">Giveaway</a></td><td>Concours avec tirage au sort automatique.</td></tr>
  <tr><td>{{i:messages-square}} <a href="/aide/a/fils-automatiques.html">Fils automatiques</a></td><td>Chaque message d’un salon choisi ouvre son propre fil.</td></tr>
  <tr><td>{{i:smile}} <a href="/aide/a/bot-menus-de-roles.html">Rôles par réaction</a></td><td>Menus où les membres choisissent leurs rôles avec un emoji.</td></tr>
  <tr><td>{{i:rocket}} <a href="/aide/a/bot-remerciements-boost.html">Remerciements de boost</a></td><td>Un message de remerciement dans le salon choisi à chaque boost.</td></tr>
  <tr><td>{{i:medal}} <a href="/aide/a/bot-grades.html">Grades</a></td><td>Échelle de rôles : <code>/rankup</code> et <code>/derank</code> font monter ou descendre un membre, pour toujours ou pour une durée.</td></tr>
  <tr><td>{{i:user-plus}} <a href="/aide/a/bot-role-arrivee.html">Rôle d’arrivée</a></td><td>Un rôle donné automatiquement à chaque nouveau membre.</td></tr>
  <tr><td>{{i:triangle-alert}} <a href="/aide/a/bot-anti-raid.html">Anti-raid</a></td><td>Prévient l’équipe quand trop de comptes arrivent d’un coup. L’équipe décide quoi faire.</td></tr>
  <tr><td>{{i:star}} <a href="/aide/a/bot-tableau-honneur.html">Tableau d’honneur</a></td><td>Affiche les messages les plus aimés dans un salon à part.</td></tr>
  <tr><td>{{i:folder-git-2}} <a href="/aide/a/bot-github.html">GitHub</a></td><td>Annonce les nouvelles de vos dépôts dans un salon : commits, versions, pull requests, tickets.</td></tr>
  <tr><td>{{i:download}} <a href="/aide/a/import-discord.html">Import depuis Discord</a></td><td>Le bot Zouplin recopie un serveur Discord (rôles, salons, permissions, emojis et stickers).</td></tr>
</table>`,
  },
  {
    slug: 'bot-niveaux', cat: 'bots', title: 'Bot Niveaux : XP, classement et récompenses',
    summary: 'Les membres gagnent de l’XP en discutant, montent de niveau et débloquent des rôles.',
    keywords: ['niveau', 'xp', 'rank', 'top', 'classement', 'récompense', 'level'],
    related: ['bots-presentation', 'creer-des-roles', 'commandes'],
    body: `
<h2>Mise en place</h2>
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Niveaux</b>.',
  '<b>Annoncer les passages de niveau</b> : choisissez le salon des annonces, ou « Le salon où le membre a écrit ».',
  '<b>Délai entre deux gains d’XP</b> : aucun, 30 secondes, 1 minute ou 5 minutes. Un délai évite que le spam rapporte.',
  '<b>Rôles de récompense</b> : cliquez sur <b>Ajouter une récompense</b>, puis choisissez un niveau et le rôle donné automatiquement en l’atteignant.',
)}
${fig('bots-niveaux', 'Le bot Niveaux et ses réglages.')}
${note('Les rôles de récompense doivent être placés sous votre propre rôle, et un rôle qui donne des permissions de modération ne peut pas servir de récompense.')}
<h2>Pour les membres</h2>
<p>Tapez <code>/rank</code> pour voir votre niveau et l’XP manquante, <code>/top</code> (ou menu du serveur → <b>Niveaux</b>) pour le classement.</p>
${fig('niveaux', 'La fenêtre « Niveaux du serveur » : votre rang et le classement.')}
<p>Indépendamment des serveurs, votre compte a aussi un niveau global et des <b>succès</b> : voir <b>Paramètres → Niveaux &amp; succès</b>.</p>`,
  },
  {
    slug: 'bot-tickets', cat: 'bots', title: 'Bot Tickets : support privé avec la modération',
    summary: 'Un membre ouvre un salon privé avec l’équipe ; à la fermeture, la conversation est archivée.',
    keywords: ['ticket', 'support', 'aide', 'transcript', 'transcription', 'modération'],
    related: ['bots-presentation', 'moderation'],
    body: `
<h2>Mise en place</h2>
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Tickets</b>.',
  '<b>Rôles qui voient les tickets</b> : ajoutez les rôles de votre équipe (10 au plus). Sans rôle choisi, seul le créateur du serveur voit les tickets.',
  '<b>Catégorie des tickets</b> : où les salons de ticket sont créés.',
  '<b>Salon des transcripts</b> : où la transcription de chaque ticket fermé est publiée (ou « Aucun »).',
)}
${fig('bots-tickets-giveaway', 'Les réglages des bots Tickets et Giveaway.')}
<h2>Ouvrir et fermer un ticket</h2>
<ul>
  <li>Un membre ouvre un ticket avec <code>/ticket</code> ou via menu du serveur → {{i:ticket}} <b>Ouvrir un ticket</b>.</li>
  <li>Un salon privé est créé : seuls <b>l’auteur du ticket</b>, <b>le créateur du serveur</b> et les membres des <b>rôles choisis</b> le voient. Les autres rôles, même administrateurs, n’y ont pas accès.</li>
  <li>Quand c’est réglé, fermez le ticket : la conversation est enregistrée et publiée dans le salon des transcripts. Seules ces mêmes personnes peuvent l’ouvrir avec le bouton <b>Lire</b>.</li>
</ul>`,
  },
  {
    slug: 'bot-giveaway', cat: 'bots', title: 'Bot Giveaway : organiser un concours',
    summary: 'Un lot, un nombre de gagnants, une durée : le tirage au sort est automatique.',
    keywords: ['giveaway', 'concours', 'tirage', 'lot', 'gagnant', 'cadeau'],
    related: ['bots-presentation', 'sondages-programmes'],
    body: `
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Giveaway</b>.',
  'Cliquez sur {{i:gift}} <b>Lancer un giveaway</b> (ou tapez <code>/giveaway</code>, ou menu du serveur → <b>Lancer un giveaway</b>).',
  'Choisissez le salon, le lot, le nombre de gagnants et la durée, puis publiez.',
)}
${fig('giveaway', 'Une carte de giveaway dans un salon d’annonces.')}
<p>Les membres cliquent sur <b>Participer</b>. À la fin du délai, les gagnants sont tirés au sort et mentionnés sur la carte. L’organisateur peut <b>Terminer maintenant</b>, puis lancer un <b>Nouveau tirage</b> si un gagnant ne répond pas.</p>`,
  },
  {
    slug: 'bot-menus-de-roles', cat: 'bots', title: 'Menus de rôles : les membres choisissent leurs rôles',
    summary: 'Publier un menu où chacun réagit avec un emoji pour obtenir un rôle, et retire la réaction pour le perdre.',
    keywords: ['menu de rôles', 'rôles par réaction', 'reaction roles', 'auto-rôle', 'emoji'],
    related: ['creer-des-roles', 'bots-presentation'],
    body: `
${steps(
  'Créez d’abord les rôles à proposer (onglet <b>Rôles</b>).',
  'Paramètres du serveur → <b>Bots</b> → activez <b>Rôles par réaction</b>, puis cliquez sur {{i:plus}} <b>Créer un menu de rôles</b>.',
  'Choisissez le salon et le titre, puis pour chaque ligne un <b>emoji</b> et le <b>rôle</b> associé. Ajoutez autant de lignes que nécessaire.',
  'Cliquez sur <b>Publier le menu</b>.',
)}
${fig('menu-roles', 'Un menu de rôles publié : un emoji par rôle, avec le nombre de membres.')}
<p>Les membres réagissent avec l’emoji pour recevoir le rôle, et retirent leur réaction pour le perdre. Seuls les rôles placés sous le vôtre peuvent être proposés, et jamais un rôle qui donne des permissions de modération.</p>`,
  },
  {
    slug: 'bot-grades', cat: 'bots', title: 'Bot Grades : /rankup et /derank',
    summary: 'Faire monter ou descendre un membre d’un grade (par exemple Modérateur test → Modérateur), pour toujours ou pour une durée.',
    keywords: ['grade', 'rang', 'rank', 'rankup', 'derank', 'promotion', 'rétrograder', 'promouvoir', 'modérateur test', 'staff', 'durée'],
    related: ['bots-presentation', 'creer-des-roles', 'commandes', 'journal-audit'],
    body: `
<h2>Mise en place</h2>
${steps(
  'Créez les rôles de votre équipe dans l’onglet <b>Rôles</b> et rangez-les du plus haut au plus bas (par exemple Administrateur, Modérateur, Modérateur test).',
  'Paramètres du serveur → <b>Bots</b> → activez <b>Grades</b>.',
  'Dans <b>Ajouter un grade…</b>, choisissez les rôles qui forment l’échelle (au moins deux). Ils se rangent tout seuls dans l’ordre des rôles du serveur.',
)}
${fig('grades-bot', 'L’échelle des grades : Modérateur test → Modérateur → Administrateur.')}
<h2>Les commandes</h2>
<table>
  <tr><th>Commande</th><th>Effet</th></tr>
  <tr><td><code>/rankup @pseudo</code></td><td>Monte d’un grade. Un membre sans grade reçoit le premier grade de l’échelle.</td></tr>
  <tr><td><code>/derank @pseudo</code></td><td>Descend d’un grade. Au premier grade, le membre n’a plus de grade.</td></tr>
  <tr><td><code>/rankup @pseudo 7j période d’essai</code></td><td>Promotion <b>temporaire</b> de 7 jours, avec une raison. À la fin, le membre retrouve son grade d’avant.</td></tr>
  <tr><td><code>/derank @pseudo 2h</code></td><td>Rétrogradation temporaire de 2 heures, puis retour au grade d’avant.</td></tr>
</table>
<p>Le membre perd son ancien grade et reçoit le nouveau : un Modérateur test promu devient Modérateur (il n’a pas les deux rôles). Ses autres rôles (Membre, VIP…) ne changent pas.</p>
<p><b>Durées</b> : un nombre suivi d’une unité, dans la langue de votre choix : <code>30m</code>, <code>12h</code>, <code>1j</code> ou <code>1d</code>, <code>1sem</code> ou <code>1w</code>, <code>1mois</code>, <code>3日</code>… Sans durée, le changement est définitif.</p>
${fig('grades-commande', 'Les changements de grade sont annoncés dans le salon où la commande a été tapée.')}
<h2>Qui peut utiliser les commandes ?</h2>
<ul>
  <li>Il faut la permission <b>Gérer les rôles</b>.</li>
  <li>Le membre visé doit avoir un rôle inférieur au vôtre, et vous ne pouvez pas donner un grade égal ou supérieur au vôtre.</li>
  <li>Personne ne peut changer son propre grade.</li>
</ul>
${note('Chaque changement de grade, et chaque fin de grade temporaire, est enregistré dans le <a href="/aide/a/journal-audit.html">journal d’audit</a> avec l’auteur, la durée et la raison.')}`,
  },
  {
    slug: 'bot-role-arrivee', cat: 'bots', title: 'Rôle d’arrivée : un rôle pour chaque nouveau membre',
    summary: 'Donner automatiquement un rôle (par exemple « Membre ») à toute personne qui rejoint le serveur.',
    keywords: ['rôle', 'arrivée', 'autorole', 'auto-rôle', 'nouveau membre', 'défaut', 'membre', 'bienvenue'],
    related: ['bots-presentation', 'creer-des-roles', 'bot-grades'],
    body: `
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Rôle d’arrivée</b>.',
  'Choisissez le <b>rôle donné à l’arrivée</b>.',
  'Facultatif : cliquez sur {{i:users}} <b>Donner aussi aux membres actuels</b> pour l’attribuer à ceux qui sont déjà là.',
)}
${fig('role-arrivee', 'Le rôle « Membre » est donné à chaque nouvel arrivant.')}
<p>Dès qu’une personne rejoint le serveur (invitation ou bouton <b>Rejoindre</b>), elle reçoit ce rôle. Le rôle doit être placé sous le vôtre et ne donner aucune permission de modération : on ne distribue pas de pouvoirs automatiquement.</p>
<h2>Avec un règlement</h2>
<p>Si votre serveur a un <b>règlement</b> (Paramètres du serveur → Vue d’ensemble), le rôle n’est donné <b>qu’après l’acceptation du règlement</b> : le nouveau membre lit les règles, clique sur <b>Accepter</b>, puis reçoit le rôle. Le bouton <b>Donner aussi aux membres actuels</b> ne le donne de même qu’aux membres qui ont accepté le règlement.</p>
${note('Pratique pour réserver les salons de discussion aux membres qui ont lu les règles : donnez au rôle d’arrivée l’accès à ces salons, et retirez-le à @everyone.')}
<p>Sur le serveur officiel Zouplin, ce rôle est <b>Membre</b>, donné après l’acceptation du règlement.</p>`,
  },
  {
    slug: 'bot-remerciements-boost', cat: 'bots', title: 'Remerciements de boost',
    summary: 'Remercier automatiquement, dans le salon de votre choix, chaque membre qui booste le serveur.',
    keywords: ['boost', 'remerciement', 'merci', 'booster', 'bot'],
    related: ['bots-presentation'],
    body: `
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Remerciements de boost</b>.',
  'Choisissez le <b>salon des remerciements</b> (un salon texte ou d’annonces).',
  'Personnalisez le <b>message</b> si vous le souhaitez : il est enregistré dès que vous quittez le champ.',
)}
<p>Variables du message : <code>{user}</code> mentionne le membre, <code>{server}</code> donne le nom du serveur, et <code>{boosts}</code> le nombre de boosts. Sans message personnalisé, Zouplin publie : « 🚀 Merci @membre d’avoir boosté <b>le serveur</b> ! Le serveur compte maintenant <b>N boosts</b> ! »</p>
<p>Un membre n’est remercié qu’une fois toutes les 10 minutes : retirer puis replacer un boost ne remplit pas le salon.</p>`,
  },
  {
    slug: 'bot-anti-raid', cat: 'bots', title: 'Anti-raid : être prévenu des arrivées en masse',
    summary: 'Une alerte pour l’équipe quand trop de comptes rejoignent le serveur d’un coup. C’est vous qui décidez quoi faire.',
    keywords: ['raid', 'anti-raid', 'arrivées', 'spam', 'faux comptes', 'expulser', 'sécurité', 'bot'],
    related: ['bots-presentation', 'verification-entree', 'moderation'],
    body: `
<h2>Mise en place</h2>
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Anti-raid</b>.',
  '<b>Prévenir à partir de</b> : le nombre d’arrivées et la durée (10 arrivées en 1 minute au départ).',
  '<b>Salon de l’alerte</b> : choisissez un salon réservé à l’équipe. Sans salon, aucune alerte n’est envoyée.',
  '<b>Rôle à prévenir</b> : facultatif, ce rôle reçoit une mention.',
  'Cliquez sur <b>Envoyer une alerte d’essai</b> pour voir la carte. Ses boutons ne font rien.',
)}
<h2>Répondre à une alerte</h2>
<p>Rien n’est automatique. La carte liste les comptes arrivés et leur date de création. Un <b>administrateur</b> choisit :</p>
<ul>
  <li><b>Arrêter les arrivées</b> : plus personne ne peut rejoindre le serveur pendant la durée proposée (30 minutes au départ), même avec une invitation. Vous pouvez <b>rouvrir</b> ou <b>prolonger</b> à tout moment ;</li>
  <li><b>Choisir qui expulser</b> : cochez les comptes un par un, tous, ou seulement ceux créés depuis moins d’un jour ;</li>
  <li><b>Ne rien faire</b> : l’alerte est classée.</li>
</ul>
${note('Une personne expulsée peut revenir avec une invitation. Pour l’empêcher, <a href="/aide/a/moderation.html">bannissez-la</a>.')}`,
  },
  {
    slug: 'bot-tableau-honneur', cat: 'bots', title: 'Tableau d’honneur : garder les meilleurs messages',
    summary: 'Les messages qui reçoivent assez de réactions sont affichés dans un salon à part.',
    keywords: ['honneur', 'étoile', 'starboard', 'réactions', 'meilleurs moments', 'bot'],
    related: ['bots-presentation', 'ecrire-des-messages'],
    body: `
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Tableau d’honneur</b>.',
  'Choisissez la <b>réaction</b> à compter (l’étoile au départ) et le <b>nombre de réactions</b>.',
  'Choisissez le <b>salon des meilleurs moments</b>.',
  'Facultatif : ajoutez des <b>salons ignorés</b>.',
)}
<p>La carte montre le message, son auteur et le nombre de réactions, qui se met à jour tout seul. <b>Voir le message</b> ouvre l’original.</p>
<ul>
  <li>La réaction de l’auteur sur son propre message ne compte pas, sauf si vous activez l’option.</li>
  <li>Si le message d’origine est supprimé, sa carte disparaît aussi. Cette option peut être coupée.</li>
</ul>
${note('Un salon que tout le monde ne peut pas lire n’est jamais recopié. S’il devient privé plus tard, la carte cache son contenu à ceux qui n’y ont plus accès.')}`,
  },
  {
    slug: 'bot-github', cat: 'bots', title: 'Bot GitHub, GitLab et Codeberg : les nouvelles de vos dépôts',
    summary: 'Commits, branches, versions, pull requests et tickets sont annoncés tout seuls dans le salon choisi.',
    keywords: ['github', 'gitlab', 'codeberg', 'forgejo', 'dépôt', 'repository', 'commit', 'branche', 'release', 'version', 'pull request', 'issue', 'webhook', 'bot'],
    related: ['bots-presentation'],
    body: `
<p>Il faut la permission <b>Gérer le serveur</b> sur Zouplin, et gérer le dépôt sur GitHub. Les dépôts publics et privés fonctionnent. Aucun compte GitHub n’est relié à Zouplin. <b>GitLab</b> et <b>Codeberg</b> marchent aussi : choisissez le site au moment de relier, la fenêtre explique où coller l’adresse.</p>
<h2>Relier un dépôt</h2>
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>GitHub</b>, puis <b>Gérer les dépôts</b> → <b>Relier un dépôt</b>.',
  'Écrivez le nom du dépôt (<code>compte/dépôt</code>) et choisissez le salon, puis <b>Continuer</b>.',
  'Copiez l’adresse affichée, puis cliquez sur <b>Ouvrir sur GitHub</b>.',
  'Sur GitHub, collez l’adresse dans <b>Payload URL</b>, choisissez <b>Send me everything</b>, puis <b>Add webhook</b>. Ne changez pas le reste.',
  'La fenêtre de Zouplin affiche <b>Relié</b> dès que GitHub répond.',
)}
${note('L’adresse est secrète : toute personne qui l’a peut écrire dans ce salon. Si elle a fuité, ouvrez le menu du dépôt → <b>Changer l’adresse</b>. L’ancienne cesse aussitôt de fonctionner.')}
<h2>Choisir les nouvelles</h2>
<p>Chaque dépôt a son salon et ses cases à cocher. Au départ : commits, branches et étiquettes, versions publiées, pull requests et tickets. Vous pouvez ajouter les commentaires, les étoiles, les copies (forks) et les résultats de compilation.</p>
<ul>
  <li>10 dépôts au plus par serveur.</li>
  <li>Une adresse sert à un seul dépôt : pour en suivre un autre, reliez-le aussi.</li>
  <li>Si vous retirez un dépôt dans Zouplin, retirez aussi le webhook dans ses réglages sur GitHub.</li>
</ul>`,
  },
  {
    slug: 'panneau-minecraft', cat: 'bots', title: 'Panneau Minecraft : votre serveur dans Zouplin',
    summary: 'Joueurs, carte, chat relié, statistiques, alertes et console, pour un serveur Minecraft hébergé n’importe où.',
    keywords: ['minecraft', 'paper', 'spigot', 'purpur', 'plugin', 'panneau', 'serveur', 'joueurs', 'carte', 'console', 'liste blanche', 'pterodactyl', 'pelican', 'hébergeur'],
    related: ['compte-minecraft', 'bots-presentation', 'journal-audit'],
    body: `
<p>Il faut un serveur <b>Paper</b>, <b>Spigot</b> ou <b>Purpur</b> en version 1.17 ou plus récente, qui tourne avec Java 17 ou plus récent. Les serveurs à mods (Fabric, NeoForge) et Bedrock ne sont pas encore pris en charge.</p>
<h2>Relier votre serveur</h2>
${steps(
  'Paramètres du serveur Zouplin → <b>Bots</b> → <b>Panneau Minecraft</b> → <b>Relier un serveur</b>. Il faut la permission <b>Gérer le serveur</b>.',
  'Téléchargez le plugin <code>zouplin.jar</code> et déposez-le dans le dossier <code>plugins</code> de votre serveur Minecraft, puis redémarrez-le.',
  'Dans la console du serveur Minecraft, tapez la commande affichée par Zouplin : <code>zouplin lier</code> suivi du code. Il sert une seule fois et expire après 10 minutes.',
  'La fenêtre affiche <b>Serveur relié</b>, et un salon <b>minecraft</b> apparaît dans votre liste.',
)}
${note('Votre serveur appelle Zouplin : vous n’ouvrez aucun port et vous ne donnez aucun mot de passe.')}
<h2>Ce que montre le panneau</h2>
<ul>
  <li><b>Infos</b> : en ligne ou éteint, personnes en jeu, fluidité (TPS), mémoire, monde.</li>
  <li><b>Joueurs</b> : qui joue, qui est déjà venu, les bannissements et la liste blanche.</li>
  <li><b>Carte</b> : le monde vu du dessus, dessiné là où des personnes jouent.</li>
  <li><b>Statistiques</b> : sur 7 ou 30 jours, et le temps de jeu de chacun.</li>
  <li><b>Console</b> : les dernières lignes et l’envoi de commandes. Les adresses IP sont masquées.</li>
</ul>
<h2>Qui peut faire quoi</h2>
<p>Trois droits se règlent dans <b>Réglages du panneau</b> :</p>
<ul>
  <li><b>Voir le panneau</b> : tout le monde au départ.</li>
  <li><b>Gérer les joueurs</b> (expulser, bannir, liste blanche, inventaire en lecture seule) : l’administration au départ, puis le rôle de votre choix.</li>
  <li><b>Utiliser la console</b> : la personne propriétaire au départ. Ce droit donne tous les pouvoirs sur le serveur Minecraft.</li>
</ul>
<p>Chaque action est notée dans le <a href="/aide/a/journal-audit.html">journal d’audit</a>. Pour interdire complètement la console, mettez <code>console: false</code> dans <code>plugins/Zouplin/config.yml</code>.</p>
<h2>Relier le chat</h2>
<p>Choisissez un salon dans les réglages : les messages du jeu y arrivent, et ceux du salon s’affichent dans le jeu. Cochez les arrivées, les morts et les succès à envoyer. Le filtre de mots de votre serveur s’applique aussi aux messages du jeu, qui ne peuvent mentionner personne.</p>
<h2>Être prévenu</h2>
<p>Choisissez un salon d’alertes : Zouplin y écrit quand le serveur s’arrête, revient ou ralentit, ou quand un nombre de personnes est atteint.</p>
<h2>Rallumer un serveur éteint</h2>
<p>C’est facultatif, et réservé à la personne propriétaire. Si votre hébergeur utilise le panneau <b>Pterodactyl</b> ou <b>Pelican</b>, ajoutez une clé API dans <b>Démarrage à distance</b>. Elle est chiffrée et n’est plus jamais affichée.</p>
<h2>Arrêter d’utiliser le panneau</h2>
<p><b>Couper le lien</b> supprime le salon, la carte, les statistiques et les comptes reliés. Votre monde Minecraft ne change pas. Dans la console Minecraft, <code>zouplin couper</code> fait oublier le lien au plugin : coupez-le aussi dans Zouplin pour retirer le panneau.</p>`,
  },
  {
    slug: 'compte-minecraft', cat: 'premiers-pas', title: 'Relier son compte Minecraft',
    summary: 'Votre nom Zouplin dans le chat relié, le rôle « Joueur », et votre place sur la carte.',
    keywords: ['minecraft', 'compte', 'pseudo', 'relier', 'joueur', 'carte', 'cacher', 'position'],
    related: ['panneau-minecraft', 'profil-et-statut'],
    body: `
<p>Cela marche sur les serveurs Minecraft reliés à un serveur Zouplin dont vous êtes membre.</p>
${steps(
  'Dans le jeu, tapez <code>/zouplin compte</code> : un code s’affiche.',
  'Dans Zouplin, ouvrez le salon du panneau Minecraft, puis {{i:user}} <b>Mon compte Minecraft</b>.',
  'Recopiez le code et choisissez <b>Relier</b>. Vous recevez le rôle <b>Joueur</b>.',
)}
<h2>Vos choix</h2>
<ul>
  <li><b>Afficher ce pseudo sur mon profil</b> : éteint au départ.</li>
  <li><b>Écrire sous mon nom Zouplin</b> : vos messages du jeu portent votre nom dans le salon.</li>
  <li><b>Me cacher de la carte</b> : votre position n’est montrée à personne. Sans compte Zouplin, tapez <code>/zouplin cacher</code> dans le jeu.</li>
</ul>
<p>Une personne qui joue apparaît dans le panneau même sans compte relié. La <a href="/legal/confidentialite.html#minecraft">politique de confidentialité</a> explique ce qui est gardé.</p>`,
  },
  {
    slug: 'fils-automatiques', cat: 'bots', title: 'Fils automatiques',
    summary: 'Chaque message des salons choisis ouvre son propre fil, pour garder les discussions rangées.',
    keywords: ['fil', 'fils', 'thread', 'automatique', 'galerie', 'suggestions'],
    related: ['bots-presentation', 'ecrire-des-messages'],
    body: `
${steps(
  'Paramètres du serveur → <b>Bots</b> → activez <b>Fils automatiques</b>.',
  'Dans <b>Ajouter un salon</b>, tapez le début du nom (ou de sa catégorie) puis cliquez sur le salon, ou appuyez sur Entrée pour prendre le premier résultat.',
  'Les salons choisis s’affichent en dessous : cliquez sur {{i:x}} pour ne plus créer de fils dans l’un d’eux.',
)}
<p>Désormais, chaque nouveau message dans ces salons ouvre un fil nommé d’après le début du message. Idéal pour un salon de suggestions, de partage de créations ou de questions : les réponses restent groupées sous chaque message. Les fils se retrouvent avec {{i:messages-square}} en haut du salon.</p>`,
  },
  {
    slug: 'import-discord', cat: 'bots', title: 'Importer un serveur Discord',
    summary: 'Le bot Zouplin recopie votre serveur Discord : rôles, catégories, salons, permissions, emojis et stickers.',
    keywords: ['discord', 'import', 'importer', 'migrer', 'migration', 'copier', 'recopier', 'bot', 'forum', 'transférer', 'emoji', 'sticker', 'oauth', 'connexion discord', 'modèle', 'template', 'discord.new'],
    related: ['creer-un-serveur', 'fils-automatiques', 'permissions-par-salon', 'liste-des-permissions'],
    body: `
<p>Vous quittez Discord ? Zouplin recopie votre serveur en une minute : rôles, catégories, salons, permissions, emojis et stickers. <b>Aucun message ni aucun membre</b> n’est copié.</p>
<h2>Avant de commencer</h2>
<ul>
  <li>Sur Discord, il faut être <b>propriétaire</b> du serveur ou y avoir la permission <b>Administrateur</b> : l’import lit aussi les salons masqués.</li>
  <li>Sur Zouplin, il suffit d’un compte : l’import peut créer un nouveau serveur. Pour importer dans un serveur existant, il faut en être propriétaire ou administrateur.</li>
  <li>Comptez une à deux minutes. Rien n’est modifié sur Discord : le bot lit seulement la structure.</li>
</ul>
<h2>Le plus rapide : un lien de modèle</h2>
<p>Discord sait créer un <b>modèle</b> d’un serveur. Dans la fenêtre d’import, choisissez <b>Lien de modèle</b>, collez un lien <code>https://discord.new/…</code>, puis <b>Vérifier</b>. Il n’y a ni bot à ajouter, ni propriété à prouver.</p>
<p>Pour créer ce lien sur Discord : <b>Paramètres du serveur → Modèle de serveur → Générer un modèle</b>. Un modèle contient les rôles, les catégories, les salons et leurs permissions, mais pas les emojis, les autocollants, les sons ni les images. Pour les copier aussi, suivez les étapes ci-dessous.</p>
<h2>1. Copier l’identifiant du serveur Discord</h2>
${steps(
  'Dans Discord, ouvrez {{i:settings}} <b>Paramètres utilisateur → Avancés</b> et activez le <b>Mode développeur</b>.',
  'Faites un clic droit sur l’icône de votre serveur (dans la colonne de gauche) → <b>Copier l’identifiant du serveur</b>. C’est un nombre de 17 à 20 chiffres.',
)}
<h2>2. Ouvrir l’import dans Zouplin</h2>
<p>Deux façons de faire :</p>
<ul>
  <li><b>Nouveau serveur</b> : dans la colonne de gauche, {{i:plus}} <b>Créer un serveur</b> → {{i:download}} <b>Importer un serveur Discord</b>. Le serveur Zouplin sera créé directement avec la structure de Discord.</li>
  <li><b>Serveur existant</b> (propriétaire ou administrateur) : Paramètres du serveur → <b>Bots</b> → <b>Import depuis Discord</b> → <b>Importer</b>, ou tapez <code>/importdiscord</code> suivi de l’identifiant dans un salon du serveur.</li>
</ul>
${fig('import-discord-creer', 'La fenêtre « Créer un serveur » : le bouton « Importer un serveur Discord » se trouve tout en bas.')}
<p>Collez l’identifiant copié à l’étape 1, puis cliquez sur {{i:search}} <b>Vérifier</b>.</p>
<h2>3. Ajouter le bot Zouplin sur Discord</h2>
<p>Si le bot n’est pas encore sur votre serveur Discord, Zouplin vous le propose. Le plus simple est {{i:key-round}} <b>Se connecter avec Discord</b> : en une seule autorisation, le bot est ajouté <b>et</b> la propriété du serveur est vérifiée (il reste à recopier un code, étape 4). Sinon :</p>
${fig('import-discord-bot', 'Le bot Zouplin n’est pas encore sur le serveur Discord : cliquez sur « Ajouter le bot sur Discord ».')}
${steps(
  'Cliquez sur {{i:bot}} <b>Ajouter le bot sur Discord</b> : la page d’autorisation de Discord s’ouvre, avec votre serveur déjà choisi.',
  'Cliquez sur <b>Continuer</b> puis <b>Autoriser</b>. Le bot demande la permission <b>Administrateur</b>, la seule que Discord accepte pour voir aussi les salons masqués. Zouplin s’en sert uniquement pour lire la structure : il n’écrit rien et ne lit aucun message.',
  'Revenez dans Zouplin et cliquez sur {{i:rotate-cw}} <b>C’est fait, vérifier</b>.',
)}
<h2>4. Prouver que le serveur Discord est à vous</h2>
<p>Pour que personne ne puisse copier le serveur d’un autre, Zouplin vous demande de vous connecter avec Discord, puis de recopier un code.</p>
${steps(
  'Cliquez sur {{i:key-round}} <b>Se connecter avec Discord</b> : la page d’autorisation de Discord s’ouvre dans votre navigateur.',
  'Vérifiez que c’est bien votre serveur, puis cliquez sur <b>Autoriser</b>. Discord confirme à Zouplin que vous êtes propriétaire ou administrateur du serveur.',
  'La page affiche un <b>code à 8 caractères</b> : recopiez-le dans Zouplin et cliquez sur <b>Valider</b>. Ne donnez ce code à personne : il permet de copier la structure de votre serveur.',
)}
<p>Zouplin ne lit que votre nom Discord et la liste de vos serveurs, une seule fois, pour cette vérification. Elle reste valable une heure.</p>
<h3>Si la connexion Discord n’est pas proposée</h3>
<p>Quand elle n’est pas activée sur votre serveur Zouplin, Zouplin affiche à la place un <b>code de vérification</b> propre à votre compte, par exemple <code>velox-1a2b3c4d</code> :</p>
${fig('import-discord-code', 'Le code de vérification à donner comme nom de rôle sur Discord.')}
${steps(
  'Cliquez sur {{i:copy}} <b>Copier</b>.',
  'Sur Discord : menu du serveur → <b>Paramètres du serveur → Rôles → Créer un rôle</b>. Collez le code comme <b>nom du rôle</b> et enregistrez. Inutile de donner ce rôle à qui que ce soit.',
  'Revenez dans Zouplin et cliquez sur {{i:rotate-cw}} <b>C’est fait, vérifier</b>.',
)}
<h2>5. Vérifier l’aperçu et lancer l’import</h2>
<p>Zouplin affiche ce qui va être recopié : nombre de rôles, catégories, salons, forums et permissions, ainsi que ce qui sera ignoré. <b>Voir les rôles et salons</b> déplie la liste complète.</p>
${fig('import-discord-apercu', 'L’aperçu avant l’import : ici 48 rôles, 6 catégories et 27 salons.')}
${steps(
  'Pour un nouveau serveur : choisissez son <b>nom</b> (celui de Discord par défaut) et s’il est <b>public</b>, puis cliquez sur {{i:download}} <b>Créer le serveur</b>.',
  'Pour un serveur existant : cochez éventuellement <b>Remplacer la structure actuelle</b> (voir plus bas), puis cliquez sur {{i:download}} <b>Importer dans ce serveur</b>.',
)}
<p>La progression s’affiche, puis un <b>rapport</b> récapitule ce qui a été recopié, converti ou ignoré.</p>
${fig('import-discord-rapport', 'Le rapport de fin d’import.')}
${fig('import-discord-resultat', 'Le résultat : catégories et salons dans le même ordre que sur Discord, salons privés compris.')}
<h2>6. Après l’import</h2>
<ul>
  <li>Supprimez le rôle de vérification sur Discord si vous en avez créé un, et retirez le bot Zouplin si vous n’en avez plus besoin.</li>
  <li>Vérifiez les rôles et les permissions dans les paramètres du serveur, ajoutez une icône et une bannière. Vos emojis et stickers sont déjà dans <b>Emojis &amp; autocollants</b>.</li>
  <li>Les anciens forums utilisent le bot {{i:messages-square}} <b>Fils automatiques</b>, déjà activé : vous le retrouvez dans Paramètres du serveur → <b>Bots</b>.</li>
  <li><a href="/aide/a/inviter-rejoindre.html">Invitez vos membres</a> : ils doivent créer un compte Zouplin, les membres Discord ne sont pas transférés.</li>
</ul>
${fig('import-discord-bots', 'Paramètres du serveur → Bots : les fils automatiques activés pour l’ancien forum.')}
<h2>Ce qui est recopié</h2>
<table>
  <tr><th>Discord</th><th>Sur Zouplin</th></tr>
  <tr><td>Rôles</td><td>Même ordre, nom, couleur, affichage séparé et permissions (voir la correspondance ci-dessous). Le rôle <b>@everyone</b> reprend ses permissions.</td></tr>
  <tr><td>Catégories et salons</td><td>Même ordre ; salons textuels, d’annonces et vocaux, avec leur sujet et leur mode lent.</td></tr>
  <tr><td>Permissions des salons</td><td>Les autorisations et refus pour @everyone et pour chaque rôle (salons privés compris).</td></tr>
  <tr><td>Forums et salons média</td><td>Un salon textuel avec le bot {{i:messages-square}} <a href="/aide/a/fils-automatiques.html">Fils automatiques</a> activé : chaque message ouvre son fil, comme un post de forum.</td></tr>
  <tr><td>Salons de conférence (scène)</td><td>Un salon vocal.</td></tr>
  <tr><td>Salon des messages système</td><td>Salon de bienvenue du serveur Zouplin.</td></tr>
  <tr><td>Emojis et stickers</td><td>Copiés avec leur nom et leur image (animés compris), dans la limite de 200 emojis et 200 stickers ; un nom déjà utilisé sur le serveur Zouplin n’est pas recopié en double.</td></tr>
</table>
<h2>Ce qui n’est pas recopié</h2>
<ul>
  <li>Les messages, les membres, les invitations, les webhooks et les fils existants ;</li>
  <li>les rôles gérés par Discord ou par un bot (rôles de bots, rôle Booster) ;</li>
  <li>les permissions propres à un membre (les comptes Discord ne sont pas des comptes Zouplin) ;</li>
  <li>les icônes de rôles et les stickers animés au format Lottie (à ajouter à la main dans les paramètres) ;</li>
  <li>les salons que le bot Zouplin ne peut pas voir sur Discord (par exemple le salon réservé à la modération des serveurs Communauté) : pour les inclure, donnez au rôle <b>Zouplin</b> l’accès à ces salons, puis relancez l’import.</li>
</ul>
<h2>Correspondance des permissions</h2>
<table>
  <tr><th>Discord</th><th>Zouplin</th></tr>
  <tr><td>Voir les salons</td><td>Voir les salons</td></tr>
  <tr><td>Envoyer des messages</td><td>Envoyer des messages</td></tr>
  <tr><td>Gérer les messages</td><td>Gérer les messages et Épingler</td></tr>
  <tr><td>Épingler des messages</td><td>Épingler des messages</td></tr>
  <tr><td>Joindre des fichiers</td><td>Joindre des fichiers</td></tr>
  <tr><td>Ajouter des réactions</td><td>Ajouter des réactions</td></tr>
  <tr><td>Mentionner @everyone</td><td>Mentionner tout le monde</td></tr>
  <tr><td>Créer des fils publics</td><td>Créer des fils</td></tr>
  <tr><td>Se connecter, Parler, Vidéo</td><td>Se connecter, Parler, Vidéo</td></tr>
  <tr><td>Créer une invitation</td><td>Créer des invitations</td></tr>
  <tr><td>Expulser, Bannir</td><td>Expulser, Bannir</td></tr>
  <tr><td>Gérer les salons, les rôles, le serveur</td><td>Mêmes permissions</td></tr>
  <tr><td>Voir les logs du serveur</td><td>Voir le journal d’audit</td></tr>
  <tr><td>Gérer les événements, Créer des événements</td><td>Gérer les événements</td></tr>
  <tr><td>Gérer et créer des expressions</td><td>Gérer les emojis</td></tr>
  <tr><td>Gérer les pseudos</td><td>Gérer les pseudos</td></tr>
  <tr><td>Administrateur</td><td>Administrateur</td></tr>
</table>
<p>Les permissions Discord sans équivalent (messages TTS, liens intégrés, historique, emojis externes, applications…) sont ignorées. Une fois l’import fait, tout se règle comme d’habitude : voir <a href="/aide/a/liste-des-permissions.html">la liste des permissions</a> et <a href="/aide/a/permissions-par-salon.html">les permissions par salon</a>.</p>
<h2>Importer dans un serveur existant</h2>
<p>Par défaut, les rôles, catégories et salons importés sont <b>ajoutés à la suite</b> de l’existant. Le propriétaire peut cocher <b>Remplacer la structure actuelle</b> : les salons (avec leurs messages), catégories et rôles du serveur Zouplin sont alors supprimés avant l’import. Un administrateur qui n’est pas propriétaire voit les rôles importés placés juste sous son rôle le plus haut.</p>
<h2>Problèmes fréquents</h2>
<table>
  <tr><th>Message</th><th>Solution</th></tr>
  <tr><td>« Le bot Zouplin n’est pas sur ce serveur Discord »</td><td>Ajoutez le bot avec le bouton prévu, vérifiez sur Discord qu’il apparaît dans la liste des membres, puis cliquez sur <b>C’est fait, vérifier</b>. Vérifiez aussi l’identifiant : c’est celui du <b>serveur</b>, pas d’un salon ni d’un utilisateur.</td></tr>
  <tr><td>« Vérification manquante »</td><td>Avec la méthode du rôle, le rôle doit porter <b>exactement</b> le code affiché (copiez-le avec le bouton) et être enregistré sur Discord. Avec la connexion Discord, cliquez sur <b>Autoriser</b> jusqu’au bout, puis recopiez dans Zouplin le code affiché (valable 10 minutes).</td></tr>
  <tr><td>« Il faut être propriétaire… » après la connexion Discord</td><td>Votre compte Discord n’est pas <b>Administrateur</b> de ce serveur : demandez au propriétaire de faire l’import.</td></tr>
  <tr><td>Un salon manque</td><td>Le bot ne voit pas ce salon (salon privé ou salon réservé à la modération). Sur Discord, donnez au rôle <b>Zouplin</b> la permission <b>Voir le salon</b>, puis relancez l’import.</td></tr>
  <tr><td>« Trop d’imports »</td><td>Pour éviter les abus, le nombre d’imports est limité : réessayez un peu plus tard.</td></tr>
</table>
${note('L’import n’est possible que si vous êtes propriétaire ou administrateur du serveur Zouplin, et seulement pour un serveur Discord que vous gérez (propriétaire ou « Administrateur » sur Discord).')}`,
  },

  // ================================================================== Appels
  {
    slug: 'salons-vocaux', cat: 'appels', title: 'Rejoindre un salon vocal',
    summary: 'Parler, couper son micro, activer la caméra, régler le volume de chacun et raccrocher.',
    keywords: ['vocal', 'voix', 'salon vocal', 'appel', 'micro', 'muet', 'sourdine', 'caméra', 'volume', 'raccrocher'],
    related: ['partage-ecran', 'appels-prives', 'reglages-micro'],
    body: `
${steps(
  'Cliquez sur un salon vocal {{i:volume-2}} dans la liste des salons : vous le rejoignez aussitôt. La première fois, autorisez l’accès au micro.',
  'Les participants s’affichent en grand ; un contour indique qui parle.',
  'Utilisez la barre d’appel pour {{i:mic}} couper / réactiver le micro, {{i:headphones}} vous mettre en sourdine, {{i:video}} activer la caméra, {{i:monitor}} partager l’écran ou {{i:phone-off}} raccrocher.',
)}
<h2>Pendant l'appel</h2>
<ul>
  <li><b>Volume de chacun</b> : sur la vignette d’un participant, le bouton {{i:volume-2}} <b>Volume de cette personne</b> règle son volume de 0 à 400 %, pour vous seul.</li>
  <li><b>Plein écran</b> : double-cliquez sur une vidéo.</li>
  <li><b>Fenêtre flottante</b> {{i:picture-in-picture-2}} : gardez l’appel visible en continuant à discuter ailleurs. {{i:minimize-2}} <b>Réduire l’appel</b> affiche la discussion du salon.</li>
  <li>Si vous changez de salon, une mini-fenêtre garde l’appel ; <b>Revenir à l’appel</b> le remet en grand.</li>
</ul>
<p>Les permissions <b>Se connecter</b>, <b>Parler</b> et <b>Caméra et partage d’écran</b> déterminent ce que chaque rôle peut faire dans un salon vocal.</p>
${note('Un salon vocal en cours affiche « EN DIRECT » dans la liste des salons, avec les avatars des personnes connectées.')}`,
  },
  {
    slug: 'appels-prives', cat: 'appels', title: 'Appeler un ami ou un groupe',
    summary: 'Appels vocaux et vidéo en message privé ou en groupe, avec sonnerie et réponse vidéo.',
    keywords: ['appel', 'appeler', 'vidéo', 'privé', 'groupe', 'sonnerie', 'répondre', 'refuser'],
    related: ['salons-vocaux', 'mp-chiffres', 'reglages-micro'],
    body: `
${steps(
  'Ouvrez la conversation privée ou le groupe.',
  'En haut à droite, cliquez sur {{i:phone}} <b>Appel vocal</b> ou {{i:video}} <b>Appel vidéo</b>.',
  'Votre correspondant reçoit une sonnerie avec <b>Répondre</b>, <b>Répondre en vidéo</b> ou <b>Refuser</b>.',
)}
${fig('mp-chiffre', 'Les boutons d’appel vocal et vidéo en haut d’une conversation privée.')}
<p>Un message « a commencé un appel » apparaît dans la conversation, avec un bouton <b>Rejoindre</b> tant que l’appel est en cours : pratique si vous avez manqué la sonnerie. La sonnerie se choisit dans <b>Paramètres → Sons</b>.</p>`,
  },
  {
    slug: 'partage-ecran', cat: 'appels', title: "Partager son écran",
    summary: 'Montrer une fenêtre, un onglet ou tout votre écran pendant un appel.',
    keywords: ['partage d’écran', 'écran', 'stream', 'diffuser', 'montrer', 'fenêtre', 'son'],
    related: ['salons-vocaux', 'appels-prives'],
    body: `
${steps(
  'Rejoignez un salon vocal ou lancez un appel.',
  'Cliquez sur {{i:monitor}} <b>Partage d’écran</b> dans la barre d’appel.',
  'Choisissez la source (<b>Applications</b>, <b>Écran entier</b>, ou <b>Onglet</b> dans un navigateur), le mode (<b>Fluide</b> pour les jeux et vidéos, <b>Net</b> pour le texte, ou <b>Personnalisé</b>) et activez <b>Partager le son</b> si besoin.',
  'Cliquez sur <b>Choisir la source</b>, sélectionnez la fenêtre ou l’écran, puis validez.',
  'Cliquez de nouveau sur le bouton pour arrêter le partage.',
)}
<p>Le son se partage depuis l’écran entier ou un onglet. Vous pouvez choisir jusqu’à la 4K et 60 images/s. Les autres voient votre partage comme une vidéo ; un double-clic l’affiche en plein écran. Il faut la permission <b>Caméra et partage d’écran</b> dans un salon de serveur.</p>
${note('Sur Android, le partage d’écran dépend de la prise en charge par le téléphone ; sur ordinateur, préférez l’application PC ou un navigateur récent (Chrome, Edge, Firefox).')}`,
  },
  {
    slug: 'reglages-micro', cat: 'appels', title: 'Régler son micro et sa caméra',
    summary: 'Choisir le micro, la suppression de bruit, l’annulation d’écho et tester son micro.',
    keywords: ['micro', 'microphone', 'bruit', 'écho', 'caméra', 'test', 'son', 'grésille', 'on ne m’entend pas'],
    related: ['salons-vocaux', 'notifications-sons'],
    body: `
<p>Ouvrez {{i:settings}} <b>Paramètres → Voix &amp; vidéo</b>.</p>
${fig('voix-video', 'Paramètres → Voix & vidéo.')}
<table>
  <tr><th>Réglage</th><th>Conseil</th></tr>
  <tr><td>Micro</td><td>Choisissez votre micro. Il est mémorisé, même si son identifiant change (casque rebranché…), et Zouplin ne le remplace plus de lui-même.</td></tr>
  <tr><td>Suppression de bruit</td><td><b>Standard</b> (recommandé, aucun délai) ; <b>Porte de bruit</b> coupe aussi le micro quand vous ne parlez pas ; <b>Désactivée</b> pour la musique ou un micro de qualité.</td></tr>
  <tr><td>Annulation d’écho</td><td>À laisser activée : votre micro ne renvoie pas la voix des autres.</td></tr>
  <tr><td>Anti-écho renforcé</td><td>Pour les haut-parleurs : baisse votre micro quand l’autre parle.</td></tr>
  <tr><td>Réglage automatique du volume</td><td>Égalise votre niveau de voix.</td></tr>
  <tr><td>Tester le micro</td><td>Écoutez-vous et regardez le niveau capté.</td></tr>
</table>
<h2>On ne m'entend pas ?</h2>
<ul>
  <li>Vérifiez que {{i:mic}} n’est pas barré en bas à gauche, et que le navigateur ou Windows autorise le micro pour Zouplin.</li>
  <li>Choisissez explicitement le bon micro au lieu de « Par défaut », puis utilisez <b>Tester le micro</b>.</li>
  <li>Dans un serveur, vérifiez que votre rôle a la permission <b>Parler</b> et que vous n’êtes pas exclu temporairement.</li>
</ul>`,
  },

  // ================================================================== Messages privés et flammes
  {
    slug: 'mp-chiffres', cat: 'mp-flammes', title: 'Messages privés chiffrés de bout en bout',
    summary: 'Écrire en privé à un membre : vos messages et fichiers sont chiffrés sur votre appareil.',
    keywords: ['message privé', 'mp', 'dm', 'chiffrement', 'chiffré', 'bout en bout', 'e2e', 'confidentialité', 'clé', 'vérifier', 'code de sécurité', 'masquer', 'cacher', 'discussion masquée'],
    related: ['groupes', 'flammes', 'creer-un-compte'],
    body: `
<h2>Écrire à quelqu'un</h2>
${steps(
  'Ouvrez le profil d’un membre (clic sur son nom) et cliquez sur {{i:message-square}} <b>Message</b>.',
  'La conversation s’ouvre et apparaît à l’accueil, sous <b>Messages privés</b>.',
)}
${fig('mp-chiffre', 'Une conversation privée : son début rappelle qu’elle est chiffrée de bout en bout.')}
<h2>Comment fonctionne le chiffrement</h2>
<ul>
  <li>Les messages et fichiers des conversations privées et des groupes sont <b>chiffrés sur votre appareil</b> avant l’envoi. Personne d’autre, pas même Zouplin, ne peut les lire.</li>
  <li>Votre clé privée est protégée par votre mot de passe. Changer de mot de passe la ré-chiffre automatiquement.</li>
  <li>Sur un nouvel appareil, saisissez votre mot de passe pour <a href="/aide/a/creer-un-compte.html">déverrouiller vos conversations</a>.</li>
  <li>Le petit cadenas {{i:lock}} à côté de l’heure d’un message indique qu’il est chiffré.</li>
</ul>
<h2>Vérifier un contact</h2>
<p>En haut d’une conversation à deux, cliquez sur <b>Chiffré de bout en bout</b>. Comparez le code de 60 chiffres avec celui affiché chez votre contact, en personne ou pendant un appel, puis choisissez <b>Les codes sont identiques</b>. Sur téléphone, scannez son QR code : la vérification est automatique. S’ils sont identiques, personne ne lit vos messages à votre place.</p>
<p>Si le code d’un contact vérifié change, votre prochain message attend votre accord. C’est normal après une réinitialisation de son compte ; vérifiez-le de nouveau avant d’écrire quelque chose de sensible.</p>
<h2>Masquer une conversation</h2>
<p>Clic droit sur la conversation (ou appui long), puis <b>Masquer la conversation</b>. Choisissez un code de 6 chiffres : le même sert pour toutes. La conversation quitte la liste et la recherche, et ses notifications disent seulement « Nouveau message ». Pour la retrouver, cliquez sur <b>Discussions masquées</b>, en bas de vos messages privés, et tapez ce code. Elle se cache de nouveau quand vous cliquez sur <b>Fermer</b> ou quittez Zouplin. Code oublié ? Votre mot de passe permet d’en choisir un autre.</p>
<p>Masquer cache la conversation sur vos écrans, ce n’est pas un chiffrement de plus.</p>
${note('Conséquence du chiffrement : si vous perdez votre mot de passe, l’historique de vos messages privés ne peut pas être récupéré. La modération ne peut pas non plus lire un message privé signalé.', true)}`,
  },
  {
    slug: 'groupes', cat: 'mp-flammes', title: 'Créer un groupe privé',
    summary: 'Discuter à plusieurs (jusqu’à 25 personnes) dans une conversation chiffrée.',
    keywords: ['groupe', 'conversation de groupe', 'plusieurs', 'ajouter un membre'],
    related: ['mp-chiffres', 'appels-prives', 'flammes'],
    body: `
${steps(
  'À l’accueil, cliquez sur {{i:plus}} à côté de <b>Messages privés</b> (ou <b>Nouveau groupe</b> dans le panneau de droite).',
  'Choisissez les participants parmi vos amis et donnez un nom au groupe.',
  'Créez : le groupe apparaît dans vos messages privés.',
)}
<p>Les groupes sont chiffrés de bout en bout et comptent jusqu’à 25 membres. Les <b>Paramètres du groupe</b> permettent de le renommer, d’ajouter ou retirer des membres. Les nouveaux venus ne peuvent pas lire les messages chiffrés envoyés avant leur arrivée.</p>`,
  },
  {
    slug: 'flammes', cat: 'mp-flammes', title: 'Les flammes : un défi photo quotidien',
    summary: 'Chaque jour, chaque membre envoie une photo prise avec la caméra Zouplin avant 23 h 59 pour garder la flamme allumée.',
    keywords: ['flamme', 'flammes', 'streak', 'série', 'photo du jour', 'défi', 'caméra', 'gelée'],
    related: ['mp-chiffres', 'groupes'],
    body: `
<h2>Lancer une flamme</h2>
${steps(
  'Ouvrez une conversation privée ou un groupe et cliquez sur {{i:flame}} <b>Flamme</b> en haut à droite.',
  'Choisissez le <b>fuseau horaire</b> de la flamme (la journée se termine à 23 h 59 dans ce fuseau).',
  'Cliquez sur <b>Proposer une flamme</b>. Chaque membre doit <b>Accepter</b> ; tant que tout le monde n’a pas répondu, vous pouvez annuler.',
)}
${fig('flamme', 'Le panneau Flamme d’une conversation : compteur de jours, record et proposition.')}
<h2>Garder la flamme allumée</h2>
<ul>
  <li>Chaque jour, cliquez sur <b>Prendre ma photo du jour</b> et prenez une photo avec la caméra (<b>Changer de caméra</b> pour passer à l’avant ou à l’arrière, puis <b>Capturer</b>).</li>
  <li>Seule la caméra intégrée est acceptée, pas l’import depuis la galerie. Chaque capture est horodatée par le serveur.</li>
  <li>Quand tout le monde a envoyé sa photo, le compteur augmente d’un jour. Le record est conservé.</li>
</ul>
<h2>Oubli et fin</h2>
<p>Si un membre oublie un jour, la flamme est perdue et la conversation est <b>gelée 24 h</b>, sauf si un membre a un <a href="/aide/a/boutique.html">bouclier de flamme</a> : un seul bouclier est utilisé et sauve la flamme pour tout le monde, peu importe qui a oublié. Ensuite, vous pouvez <b>Rallumer la flamme</b>. <b>Terminer la flamme ici</b> l’arrête volontairement. Toutes vos flammes se retrouvent dans <b>Mes flammes</b> à l’accueil, avec leur historique.</p>`,
  },

  {
    slug: 'boosts-serveur', cat: 'serveurs-salons', title: 'Booster un serveur : effets, flamme et lien court',
    summary: 'Un boost gratuit par personne pour faire monter un serveur, et les options ouvertes à tous les serveurs.',
    keywords: ['boost', 'boosts', 'classement', 'accueil', 'flamme', 'serveur en feu', 'bouclier', 'lien court', 'vanity', 'effet', 'dégradé', 'icône animée', 'communautés actives'],
    related: ['parametres-serveur', 'flammes', 'creer-des-roles', 'page-publique'],
    body: `
<h2>Votre boost</h2>
<p>Chaque personne a <b>un boost gratuit</b>. Ouvrez le menu du serveur, puis {{i:rocket}} <b>Booster le serveur</b>. Vous pouvez le déplacer ou le retirer quand vous voulez.</p>
<p>Un boost fait monter le serveur sur la page <a href="/server">Serveurs à découvrir</a> : plus un serveur a de boosts, plus il est haut. Il ne donne rien d’autre, et un boost ne s’achète pas.</p>
<h2>La flamme du serveur</h2>
<p>Tous les serveurs ont une flamme. Sous le nom du serveur, la barre {{i:flame}} <b>Serveur en feu : N jours</b> montre la série en cours. Un jour compte quand assez de membres <b>différents</b> postent un message ou une photo (heure de Paris) :</p>
<ul>
  <li>jusqu’à 5 membres : 2 participants ; jusqu’à 25 : 3 ; jusqu’à 100 : 5 ; jusqu’à 500 : 8 ; au-delà : 12.</li>
  <li>Un jour creux consomme automatiquement un {{i:shield}} <b>bouclier</b> : la série continue. Sans bouclier, elle repart de zéro (le record est conservé).</li>
  <li>Chaque serveur reçoit 4 boucliers le 1er du mois.</li>
</ul>
<p>Dans {{i:compass}} <b>Découvrir</b>, l’onglet <b>Communautés actives</b> classe les serveurs publics par série la plus longue.</p>
<h2>Effets animés</h2>
${steps(
  'Ouvrez <b>Paramètres du serveur → Boost</b> (permission « Gérer le serveur »).',
  'Choisissez un effet pour l’icône et un pour la bannière. Un aperçu est affiché pour chaque effet.',
  'Cliquez sur <b>Enregistrer</b> : l’effet apparaît dans la barre des serveurs, en haut de la liste des salons et dans Découvrir.',
)}
<h2>Rôles en dégradé et icônes animées</h2>
<p>L’éditeur de rôle propose <b>Nom en dégradé</b> (2 ou 3 couleurs) et une <b>animation de l’icône</b> (pulsation, rotation, rebond, éclat, flottement). Ils s’affichent dans la liste des membres et sur le pseudo dans les messages.</p>
<h2>Lien court</h2>
<p>Dans l’onglet <b>Boost</b>, choisissez un identifiant (3 à 32 caractères : lettres minuscules, chiffres et tirets). <code>chat.velox-panel.org/identifiant</code> fonctionne alors comme une invitation permanente. Écrit dans un message sous la forme <code>velox/identifiant</code>, il s’affiche aussi comme une carte d’invitation. Certains noms sont réservés (api, aide, docs…) et chaque identifiant est unique.</p>`,
  },
  {
    slug: 'webhooks-integrations', cat: 'serveurs-salons', title: 'Webhooks, intégrations et flux RSS',
    summary: 'Publier dans un salon depuis GitHub ou un script, envoyer les événements du serveur vers une URL, suivre un flux RSS.',
    keywords: ['webhook', 'webhooks', 'github', 'rss', 'atom', 'intégration', 'api', 'hmac', 'signature', 'json'],
    related: ['boosts-serveur', 'parametres-serveur', 'bots-presentation'],
    body: `
<p>Tout se règle dans <b>Paramètres du serveur → Intégrations</b> (permission « Gérer le serveur »). La <a href="/docs/webhooks.html">documentation technique</a> détaille les formats et donne des exemples de code.</p>
<h2>Webhook entrant</h2>
${steps(
  'Dans {{i:webhook}} <b>Webhooks entrants</b>, donnez un nom, choisissez le salon et cliquez sur <b>Créer</b>.',
  'Copiez l’URL secrète affichée : elle n’est montrée qu’une fois. Quiconque la possède peut poster dans le salon.',
  'Collez-la dans GitHub (<b>Settings → Webhooks</b>, type <code>application/json</code>) ou envoyez un <code>POST</code> JSON <code>{"content": "Bonjour"}</code>.',
)}
<p>Les messages portent le nom et l’avatar du webhook et l’étiquette <b>WEBHOOK</b>. Le bouton {{i:rotate-cw}} génère une nouvelle URL et désactive l’ancienne.</p>
<h2>Webhook sortant</h2>
<p>Dans {{i:plug}} <b>Webhooks sortants</b>, indiquez une URL <b>https://</b> et cochez les événements (nouveau message, arrivée ou départ d’un membre, salon créé ou supprimé, boost, flamme). Chaque envoi est signé avec un secret (HMAC-SHA256), affiché à la création. {{i:send}} envoie un test. Les messages des salons privés et des tickets ne sont jamais envoyés.</p>
<h2>Flux RSS</h2>
<p>Dans {{i:rss}} <b>Flux RSS</b>, collez l’adresse d’un flux RSS ou Atom et choisissez le salon. Le dernier article est publié tout de suite, puis les nouveaux toutes les 10 minutes environ.</p>`,
  },

  // ================================================================== Sécurité
  {
    slug: 'double-authentification', cat: 'securite', title: 'Activer la double authentification (2FA)',
    summary: 'Protéger son compte avec un code à 6 chiffres en plus du mot de passe. Gratuit, avec codes de secours.',
    keywords: ['2fa', 'double authentification', 'totp', 'authenticator', 'aegis', 'authy', 'code', 'codes de secours', 'sécurité'],
    related: ['cles-d-acces', 'appareils-connexions', 'creer-un-compte'],
    body: `
<h2>Activer la 2FA</h2>
${steps(
  'Installez une application d’authentification : Google Authenticator, Aegis, Authy, 1Password…',
  'Dans Zouplin, ouvrez {{i:settings}} <b>Paramètres → Compte &amp; sécurité</b> et cliquez sur <b>Activer la 2FA (gratuite)</b>.',
  'Scannez le QR code avec l’application (ou ouvrez <b>Saisie manuelle</b> pour taper la clé).',
  'Entrez le code à 6 chiffres affiché par l’application et cliquez sur <b>Valider</b>.',
  'Zouplin affiche vos <b>codes de secours</b> : copiez-les et rangez-les en lieu sûr, ils ne seront plus affichés. Cliquez sur <b>J’ai noté mes codes</b>.',
)}
${fig('2fa', 'Activation de la 2FA : QR code à scanner puis code à 6 chiffres (QR code flouté sur cette capture).')}
<h2>Se connecter avec la 2FA</h2>
<p>Après votre mot de passe, Zouplin demande le code à 6 chiffres de l’application. Sans votre téléphone, utilisez un <b>code de secours</b> (chacun ne sert qu’une fois). Par sécurité, les essais de codes sont limités.</p>
<h2>Gérer la 2FA</h2>
<ul>
  <li><b>Régénérer les codes de secours</b> si vous les avez utilisés ou perdus.</li>
  <li><b>Désactiver la 2FA</b> demande votre mot de passe et un code 2FA (ou de secours). Pour changer de téléphone, désactivez puis réactivez la 2FA avec le nouveau.</li>
</ul>`,
  },
  {
    slug: 'appareils-connexions', cat: 'securite', title: 'Mot de passe, appareils et historique des connexions',
    summary: 'Changer de mot de passe, voir les appareils connectés, les déconnecter et vérifier les connexions récentes.',
    keywords: ['mot de passe', 'appareils', 'sessions', 'déconnecter', 'historique', 'connexion', 'piratage', 'compromis', 'alerte', 'ce n’est pas moi', 'discord', 'lier', 'volé', 'fuite', 'pause'],
    related: ['double-authentification', 'confidentialite-donnees'],
    body: `
<h2>Changer de mot de passe</h2>
<p>Dans <b>Paramètres → Compte &amp; sécurité</b>, saisissez votre mot de passe actuel puis le nouveau (10 caractères minimum) deux fois. Votre clé de chiffrement de bout en bout est automatiquement ré-chiffrée avec le nouveau mot de passe.</p>
<h2>Appareils connectés</h2>
<p><b>Paramètres → Appareils &amp; connexions</b> liste chaque session ouverte (Web, PC, Android) avec sa dernière activité. <b>Déconnecter</b> ferme une session ; <b>Déconnecter tous les autres appareils</b> ne garde que celui que vous utilisez.</p>
<h2>Historique des connexions</h2>
<p>La même page montre les dernières tentatives de connexion : résultat, client, appareil et localisation approximative.</p>
<h2>Alerte de nouvelle connexion</h2>
<p>Quand votre compte s’ouvre sur un appareil inconnu, vous recevez une notification et un mail. Si c’était vous, vous n’avez rien à faire. Sinon, choisissez <b>Ce n’est pas moi</b> et confirmez : cet appareil est déconnecté, et chaque connexion demande un code reçu par mail jusqu’à ce que vous changiez de mot de passe.</p>
<h2>Mot de passe déjà volé</h2>
<p>À l’inscription et au changement de mot de passe, Zouplin vous prévient si le mot de passe choisi figure dans une fuite connue d’un autre site (liste publique Have I Been Pwned). Votre mot de passe n’est jamais envoyé : seulement 5 caractères d’une empreinte. Vous pouvez continuer, mais un autre serait plus sûr.</p>
<h2>Lier son compte Discord</h2>
<p>Sur Discord, l’activité Zouplin peut proposer <b>Se connecter au compte</b>. Vous pouvez aussi ouvrir <b>Paramètres → Confidentialité → Compte Discord → Lier</b>. Zouplin garde seulement votre identifiant et votre pseudo Discord, et ne les affiche pas sur votre profil. <b>Délier</b> les efface.</p>
<h2>Compte en pause</h2>
<p>L’équipe Zouplin peut mettre un compte en pause. La page de connexion affiche alors la raison et la date de retour. Vos messages, vos amis et vos serveurs sont gardés.</p>
<p>Vous pouvez écrire à l’équipe depuis cette même page. Une personne prend votre demande en charge et vous répond là. Cette discussion n’est pas chiffrée de bout en bout et elle est effacée 30 jours après sa fin.</p>
${note('Une connexion que vous ne reconnaissez pas ? Changez immédiatement votre mot de passe, déconnectez les autres appareils et activez la <a href="/aide/a/double-authentification.html">double authentification</a>.', true)}`,
  },
  {
    slug: 'cles-d-acces', cat: 'securite', title: 'Clés d’accès : se connecter sans mot de passe',
    summary: 'Se connecter avec l’empreinte, le visage ou le code de son appareil.',
    keywords: ['clé d’accès', 'passkey', 'empreinte', 'visage', 'windows hello', 'biométrie', 'connexion', 'sans mot de passe'],
    related: ['double-authentification', 'creer-un-compte', 'appareils-connexions'],
    body: `
<h2>Ajouter une clé</h2>
${steps(
  'Ouvrez {{i:settings}} <b>Paramètres → Compte &amp; sécurité</b>, partie <b>Clés d’accès</b>, puis <b>Ajouter une clé</b>.',
  'Donnez-lui un nom et saisissez votre mot de passe (et votre code si la 2FA est active).',
  'Votre appareil demande votre empreinte, votre visage ou son code.',
)}
<p>Zouplin ne reçoit jamais votre empreinte ni votre visage : ils restent sur l’appareil. Vous pouvez renommer ou retirer chaque clé au même endroit.</p>
<h2>Se connecter</h2>
<p>Sur la page de connexion, choisissez <b>Empreinte, visage ou code de l’appareil</b>. Aucun pseudo ni mot de passe n’est demandé.</p>
<h2>Sur un nouvel appareil</h2>
<p>Vos messages privés sont chiffrés avec votre mot de passe : Zouplin le demande <b>une seule fois</b> sur chaque nouvel appareil pour lire les anciens. Ensuite, l’empreinte suffit sur cet appareil, même après une déconnexion. Vous pouvez aussi toujours vous connecter avec votre mot de passe.</p>
<p>Avec une clé lue depuis un autre appareil (téléphone par QR code, clé USB), rien ne reste sur l’ordinateur utilisé après la déconnexion.</p>
${note('Les clés s’ajoutent et s’utilisent depuis le site, ou depuis l’application Android à partir de la version 0.1.17. L’application PC garde la connexion par mot de passe.')}`,
  },
  {
    slug: 'hors-ligne', cat: 'applications', title: 'Lire et écrire sans connexion',
    summary: 'Vos derniers messages restent lisibles sans Internet, et ceux que vous écrivez partent au retour du réseau.',
    keywords: ['hors ligne', 'sans internet', 'sans connexion', 'réseau', 'avion', 'en attente'],
    related: ['application-android', 'confidentialite-donnees', 'mp-chiffres'],
    body: `
<p>Zouplin garde sur votre appareil les <b>100 derniers messages</b> de vos <b>30 conversations les plus récentes</b>. Sans connexion, un bandeau vous le signale et vous pouvez continuer à les lire.</p>
<p>Un message écrit hors ligne reste <b>en attente</b> et part tout seul au retour du réseau. Vous pouvez l’annuler avant. Les fichiers, eux, demandent une connexion.</p>
<h2>Réglages</h2>
<p><b>Paramètres → Mes données → Lecture hors ligne</b> : coupez l’option, voyez la place utilisée ou choisissez <b>Tout effacer</b>.</p>
${note('Vos messages privés restent chiffrés sur l’appareil. Tout est effacé quand vous vous déconnectez. Sur un ordinateur partagé, coupez l’option.')}`,
  },
  {
    slug: 'confidentialite-donnees', cat: 'securite', title: 'Confidentialité et données personnelles',
    summary: 'Mode confidentialité, activité visible, contenu des notifications, export RGPD et suppression du compte.',
    keywords: ['confidentialité', 'vie privée', 'rgpd', 'export', 'données', 'supprimer mon compte', 'activité', 'notifications'],
    related: ['appareils-connexions', 'notifications-sons', 'mp-chiffres'],
    body: `
<h2>Confidentialité</h2>
<p><b>Paramètres → Confidentialité</b> regroupe :</p>
<ul>
  <li><b>Afficher mon activité</b> et <b>Détecter automatiquement mon activité</b> : choisissez si les autres voient ce que vous faites ;</li>
  <li><b>Mode confidentialité</b> : floute les messages et les aperçus jusqu’au survol, et rend les notifications anonymes (pratique en public). Raccourci : <kbd>Ctrl</kbd> + <kbd>Maj</kbd> + <kbd>P</kbd> ;</li>
  <li><b>Masquer le contenu des notifications</b> : les notifications indiquent seulement qu’un message est arrivé, sans son texte.</li>
</ul>
<h2>Exporter ses données</h2>
<p><b>Paramètres → Mes données</b> → <b>Exporter mes données</b> télécharge un fichier JSON : profil, paramètres, relations, serveurs, historique de connexion et messages publics. Les messages chiffrés sont exportés sous leur forme chiffrée.</p>
<h2>Supprimer son compte</h2>
<p>Dans la même page, <b>Supprimer mon compte</b> (mot de passe demandé) efface votre compte, vos sessions et vos données personnelles. Vos messages dans les serveurs sont anonymisés. Cette action est définitive.</p>
<h2>Textes légaux</h2>
<p><b>Paramètres → Textes légaux</b> ouvre la <a href="/legal/confidentialite.html">politique de confidentialité</a>, les <a href="/legal/conditions.html">conditions d’utilisation</a>, les <a href="/legal/regles.html">règles de la communauté</a> et les <a href="/legal/mentions.html">mentions légales</a>. L’historique de connexion et les adresses IP sont effacés après 12 mois.</p>`,
  },

  // ================================================================== Personnalisation
  {
    slug: 'apparence', cat: 'personnalisation', title: "Changer l'apparence",
    summary: 'Langue, thème de couleurs, police, taille du texte, mode compact et disposition.',
    keywords: ['apparence', 'thème', 'couleur', 'clair', 'sombre', 'police', 'taille', 'compact', 'langue', 'anglais'],
    related: ['themes-css', 'notifications-sons', 'profil-et-statut'],
    body: `
<p>Ouvrez {{i:settings}} <b>Paramètres → Apparence</b>. Les changements s’appliquent tout de suite et suivent votre compte sur tous vos appareils.</p>
<table>
  <tr><th>Section</th><th>Options</th></tr>
  <tr><td>Langue</td><td>Français, English, Español, 日本語.</td></tr>
  <tr><td>Thème</td><td>Plusieurs thèmes prêts à l’emploi : <b>Zouplin Sombre</b> (par défaut, un gris foncé), <b>Zouplin Nuit</b> (noir), <b>Clair</b>… Le choix est aussi proposé à la création du compte. Ou <b>Personnalisé</b> pour choisir vous-même le fond, l’accent, le texte…</td></tr>
  <tr><td>Texte</td><td>Police et taille du texte (de 80 à 140 %).</td></tr>
  <tr><td>Disposition</td><td>Mode compact, liste des membres affichée par défaut, barre latérale masquée ou plus large, animations réduites.</td></tr>
</table>
<p><b>Réinitialiser l’apparence</b> revient aux réglages d’origine. Pour aller plus loin (arrondis, fond d’écran, mise en forme des messages), utilisez un <a href="/aide/a/themes-css.html">thème CSS</a>.</p>`,
  },
  {
    slug: 'themes-css', cat: 'personnalisation', title: 'Créer un thème CSS personnalisé',
    summary: 'Activer le Mode Développeur, coller du CSS, ajouter un fond d’écran et trouver la documentation complète.',
    keywords: ['css', 'thème', 'skin', 'personnalisé', 'mode développeur', 'variables', 'fond d’écran', 'wallpaper'],
    related: ['apparence', 'theme-avec-ia'],
    body: `
${steps(
  'Ouvrez {{i:settings}} <b>Paramètres → Mode Développeur</b> et activez-le.',
  'Collez votre CSS dans le champ <b>CSS personnalisé</b>, puis cliquez sur <b>Appliquer</b>.',
  'Optionnel : sous <b>Fond d’écran</b>, choisissez une image, un GIF ou une vidéo (fichier ou adresse).',
  'Un souci ? <b>Réinitialiser</b> efface tout ; désactiver le Mode Développeur suffit aussi à retrouver l’apparence d’origine.',
)}
${fig('css-personnalise', 'Paramètres → Mode Développeur : fond d’écran et CSS personnalisé.')}
<h2>Exemple</h2>
<pre><code>:root {
  --accent: #e5e5e5;   /* boutons et éléments actifs */
  --radius: 10px;      /* arrondi des boutons et champs */
}
.msg { border-radius: 12px; }</code></pre>
<p>Toutes les variables, les classes utiles, les réglages du fond d’écran (<code>--wallpaper-dim</code>, <code>--wallpaper-blur</code>, <code>--panel-opacity</code>) et des thèmes complets sont dans le <a href="/docs/css.html">guide CSS</a>.</p>
${note('Le Mode Développeur ajoute aussi des identifiants copiables, l’inspection JSON et une console réseau (<kbd>Ctrl</kbd> + <kbd>Maj</kbd> + <kbd>D</kbd>). Ces outils n’affichent jamais vos mots de passe, jetons, secrets 2FA ni clés privées.')}`,
  },
  {
    slug: 'theme-avec-ia', cat: 'personnalisation', title: 'Faire créer un thème par une IA',
    summary: 'Décrire le thème voulu à Claude, ChatGPT ou Gemini, avec les instructions Zouplin prêtes à l’emploi.',
    keywords: ['ia', 'claude', 'chatgpt', 'gemini', 'skill', 'thème', 'générer'],
    related: ['themes-css', 'apparence'],
    body: `
<p>Vous n’écrivez pas de CSS ? Une IA peut le faire pour vous, à condition de lui donner les règles de Zouplin.</p>
${steps(
  'Ouvrez la page <a href="/docs/ia.html">Créer un thème avec une IA</a> et récupérez le prompt rapide ou le fichier d’instructions adapté à votre outil (skill Claude, AGENTS.md, GEMINI.md…).',
  'Donnez-le à l’IA, puis décrivez le thème voulu : couleurs, ambiance, arrondis, police, fond d’écran.',
  'Copiez le CSS obtenu dans <b>Paramètres → Mode Développeur → CSS personnalisé</b> et cliquez sur <b>Appliquer</b>.',
)}`,
  },
  {
    slug: 'notifications-sons', cat: 'personnalisation', title: 'Notifications et sons',
    summary: 'Recevoir les notifications même onglet fermé, choisir pour chaque serveur, salon ou message privé, régler les sons.',
    keywords: ['notifications', 'notification', 'son', 'sonnerie', 'muet', 'push', 'mention', 'couper', 'sourdine', 'mentions uniquement', 'sans son'],
    related: ['confidentialite-donnees', 'reglages-micro', 'application-android'],
    body: `
<h2>Activer les notifications</h2>
${steps(
  'Ouvrez {{i:settings}} <b>Paramètres → Notifications</b> et cliquez sur <b>Autoriser les notifications</b> (le navigateur ou le téléphone demande votre accord).',
  'Activez <b>Rester connecté en arrière-plan</b> pour être prévenu même quand aucun onglet Zouplin n’est ouvert.',
  'Utilisez <b>Envoyer une notification de test</b> pour vérifier.',
)}
<p>La cloche {{i:bell}} en bas à gauche rassemble vos mentions, réponses et rappels.</p>
<h2>Choisir pour un serveur, un salon ou un message privé</h2>
${steps(
  'Faites un clic droit (ou un appui long sur téléphone) sur un <b>serveur</b>, un <b>salon</b> ou une <b>conversation privée</b> → <b>Notifications…</b>. Dans un salon ouvert, la cloche {{i:bell}} en haut ouvre la même fenêtre.',
  'Choisissez un niveau : <b>Tous les messages</b>, <b>Mentions uniquement</b> (vous êtes mentionné, ou <code>@everyone</code>) ou <b>Aucune</b>.',
  'Activez ou non <b>Avec son</b> : sans son, la notification s’affiche quand même, en silence.',
)}
<table>
  <tr><th>Où</th><th>Réglage par défaut</th></tr>
  <tr><td>Serveur</td><td>Mentions uniquement, avec son</td></tr>
  <tr><td>Salon</td><td>Comme son serveur, sauf si vous lui donnez son propre réglage</td></tr>
  <tr><td>Message privé</td><td>Tous les messages, avec son</td></tr>
</table>
<p>Un salon ou une conversation en sourdine affiche une cloche barrée {{i:bell-off}}. <b>Revenir au réglage par défaut</b>, en bas de la fenêtre, efface votre choix. Vos réglages vous suivent sur tous vos appareils.</p>
${note('Sur Android, les réglages s’appliquent aussi application fermée à partir de la version <b>0.1.10</b> (« Tous les messages » dans un serveur, notifications sans son). Le texte des messages privés s’affiche à partir de la version <b>0.1.15</b>.')}
<h2>Sons</h2>
<p><b>Paramètres → Sons</b> permet de choisir le son des messages et la sonnerie d’appel, de les écouter avec {{i:volume-2}}, ou d’envoyer vos propres sons.</p>`,
  },

  // ================================================================== Applications
  {
    slug: 'application-pc', cat: 'applications', title: "L'application PC (Windows)",
    summary: 'Installer Zouplin sur Windows, profiter des notifications natives et des mises à jour proposées au lancement.',
    keywords: ['pc', 'windows', 'application', 'installer', 'desktop', 'télécharger', 'exe'],
    related: ['application-android', 'mises-a-jour'],
    body: `
<div class="dl"><a class="btn" href="https://chat.velox-panel.org/media/download/Zouplin_0.1.48_x64-setup.exe">{{i:download}} Télécharger pour Windows (0.1.48)</a></div>
${steps(
  'Téléchargez l’installateur ci-dessus (ou depuis <b>Paramètres → Mises à jour</b> dans Zouplin).',
  'Lancez le fichier <code>.exe</code> et suivez l’installation. Si Windows SmartScreen affiche un avertissement, cliquez sur <b>Informations complémentaires</b> puis <b>Exécuter quand même</b>.',
  'Ouvrez Zouplin depuis le menu Démarrer et connectez-vous.',
)}
<p>Toutes les applications et leurs versions précédentes sont aussi sur la page <a href="/download/">chat.velox-panel.org/download</a>.</p>
<p>L’application offre les mêmes fonctionnalités que le site, avec en plus les notifications Windows, le partage d’écran natif et un micro mémorisé même si vous débranchez votre casque.</p>
<h2>Mises à jour</h2>
<p>Zouplin se met à jour sans réinstallation : quand le message <b>Mise à jour prête</b> s’affiche, cliquez sur <b>Mettre à jour</b> et l’application se recharge. Vous restez connecté. Les versions 0.1.43 et antérieures demandent une dernière installation classique.</p>`,
  },
  {
    slug: 'application-android', cat: 'applications', title: "L'application Android",
    summary: 'Installer l’APK Zouplin sur votre téléphone et utiliser les gestes mobiles.',
    keywords: ['android', 'mobile', 'téléphone', 'apk', 'installer', 'smartphone', 'gestes', 'balayer', 'verrouiller', 'code', 'empreinte', 'capture d’écran'],
    related: ['application-pc', 'mises-a-jour', 'notifications-sons'],
    body: `
<div class="dl"><a class="btn" href="https://chat.velox-panel.org/media/download/velox-0.1.17-android.apk">{{i:download}} Télécharger pour Android (0.1.17)</a></div>
${steps(
  'Sur votre téléphone, téléchargez l’APK ci-dessus.',
  'Ouvrez le fichier. Si Android le demande, autorisez votre navigateur à <b>installer des applications inconnues</b>, puis revenez en arrière et touchez <b>Installer</b>.',
  'Ouvrez Zouplin et connectez-vous. Autorisez les notifications pour être prévenu des messages.',
)}
<p>Vous choisissez quels messages vous préviennent, avec ou sans son, pour chaque serveur, salon et conversation : voir <a href="/aide/a/notifications-sons.html">Notifications et sons</a>. Depuis la version 0.1.10, ces réglages s’appliquent aussi application fermée.</p>
<p>Depuis la version 0.1.15, les notifications affichent le <b>texte des messages</b>, y compris dans les conversations chiffrées : votre téléphone les déchiffre lui-même. Après l’installation, ouvrez Zouplin une fois quelques secondes pour l’activer. Les messages d’une même conversation se regroupent dans une seule notification. Pour cacher le texte : <b>Paramètres → Notifications → Masquer le contenu des notifications</b>.</p>
<p>À partir de la version 0.1.17 :</p>
<ul>
  <li><b>Répondre</b> et <b>Marquer comme lu</b> se font directement depuis une notification, sans ouvrir Zouplin ;</li>
  <li><b>Partager vers Zouplin</b> : dans une autre application, touchez <b>Partager</b>, puis Zouplin, et choisissez une ou plusieurs conversations.</li>
  <li><b>Verrouiller Zouplin</b> : dans <b>Paramètres → Verrouillage et écran</b>, choisissez un code de 6 chiffres. L’empreinte ou le visage peut le remplacer, et les notifications n’affichent plus le texte des messages quand Zouplin est verrouillé. Code oublié ? Zouplin se déconnecte et efface ses données du téléphone ; vos messages restent sur votre compte ;</li>
  <li><b>Écran protégé</b> : au même endroit, masque Zouplin dans les applications récentes et bloque les captures d’écran.</li>
</ul>
<p>Les mises à jour suivantes se téléchargent dans Zouplin : touchez <b>Mettre à jour</b>, puis confirmez l’installation quand Android le demande.</p>
<p>Depuis la version 0.1.11, un appel continue quand vous passez à une autre application : vous vous entendez toujours, et une notification « Appel en cours » permet d’y revenir ou de raccrocher. Le zoom à deux doigts est désactivé : la taille de l’interface et du texte se règle dans <b>Paramètres → Accessibilité</b>.</p>
<h2>Widget d’écran d’accueil</h2>
<p>Depuis la version 0.1.12, Zouplin a un widget : le nombre de <b>messages privés non lus</b>, de <b>mentions</b> et de <b>flammes à entretenir aujourd’hui</b>. Pour l’ajouter, appuyez longuement sur un espace vide de l’écran d’accueil, touchez <b>Widgets</b>, puis faites glisser le widget Zouplin. Touchez-le pour ouvrir l’application. Les chiffres sont mis à jour à chaque ouverture de Zouplin (et toutes les 15 minutes tant qu’il reste ouvert) ; ils restent sur votre téléphone. Ils s’effacent à la déconnexion.</p>
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px">
${fig('mobile-menu', 'Le menu latéral : serveurs et salons.', true)}
${fig('mobile-salon', 'Un salon sur téléphone.', true)}
</div>
<h2>Gestes</h2>
<ul>
  <li>Balayez vers la <b>droite</b> pour ouvrir la liste des serveurs et des salons, vers la <b>gauche</b> pour revenir à la discussion.</li>
  <li>Glissez un message vers la gauche pour y <b>répondre</b>.</li>
  <li>Appuyez longuement sur un message pour ouvrir son menu (réagir, copier, épingler…).</li>
  <li>Appuyez longuement sur un serveur, puis glissez-le pour le déplacer ou le ranger dans un dossier.</li>
</ul>
<p>Vous préférez ne rien installer ? Ouvrez simplement <a href="/">chat.velox-panel.org</a> dans votre navigateur mobile.</p>`,
  },
  {
    slug: 'mises-a-jour', cat: 'applications', title: 'Mettre à jour Zouplin',
    summary: 'Zouplin se met à jour avec un simple rechargement, sur le site, sur PC et sur Android.',
    keywords: ['mise à jour', 'version', 'update', 'nouvelle version', 'actualiser'],
    related: ['application-pc', 'application-android'],
    body: `
${fig('mises-a-jour', 'Paramètres → Mises à jour.')}
<ul>
  <li><b>Mise à jour prête</b> : ce message s’affiche en bas de l’écran quand une nouvelle version est en ligne. Cliquez sur <b>Mettre à jour</b> : Zouplin se recharge et revient à la page où vous étiez. Le bouton <b>Plus tard</b> masque le message quelques heures.</li>
  <li><b>Pendant un appel</b> : la mise à jour attend la fin de l’appel, sauf si vous cliquez sur <b>Maintenant</b>.</li>
  <li><b>Quand l’application elle-même change</b> (rare) : sur Windows, elle s’installe et se relance toute seule. Sur Android, le téléphone vous demande de confirmer. Sous Linux, seule la version AppImage le fait toute seule ; le paquet .deb se télécharge et s’installe à la main.</li>
  <li><b>Vérifier à la main</b> : <b>Paramètres → Mises à jour → Vérifier les mises à jour</b>. La version de l’application et la date de l’interface y sont indiquées.</li>
</ul>
<p>Le détail de chaque version est dans les <a href="/aide/annonces.html">annonces et notes de version</a>.</p>`,
  },

  // ------------------------------------------------------------ Feuille de route : décembre 2026
  {
    slug: 'rappels', cat: 'serveurs-salons', title: 'Se faire rappeler un message',
    summary: 'Programmer une notification qui vous ramène à un message plus tard.',
    keywords: ['rappel', 'rappeler', 'plus tard', 'reminder', 'notification'],
    related: ['recherche-globale'],
    body: `
${steps(
  'Faites un clic droit (ou un appui long) sur un message, puis <b>Me le rappeler</b>.',
  'Choisissez un délai (20 minutes, 1 heure, demain à 9 h…) ou une date précise, et ajoutez une note si vous le souhaitez.',
  'Au moment voulu, Zouplin vous envoie une notification. Un clic vous ramène au message.',
)}
<p>Retrouvez et supprimez vos rappels dans <b>Mes rappels</b> (colonne de gauche des messages privés). Les rappels et les messages programmés ne sont pas limités (1 000 en attente au plus).</p>`,
  },
  {
    slug: 'recherche-globale', cat: 'serveurs-salons', title: 'Rechercher dans tous ses messages',
    summary: 'Une seule recherche dans tous vos serveurs, avec des filtres par auteur, salon, date et type de contenu.',
    keywords: ['recherche', 'chercher', 'trouver', 'search', 'filtre', 'ctrl maj k'],
    related: ['rappels'],
    body: `
<p>Ouvrez la recherche avec <b>Rechercher partout</b> dans la colonne de gauche, ou avec <kbd>Ctrl</kbd> <kbd>Maj</kbd> <kbd>K</kbd>. Depuis un serveur, un bouton limite la recherche à ce serveur.</p>
<h2>Filtres</h2>
<table><tr><th>Filtre</th><th>Exemple</th></tr>
<tr><td><code>de:</code></td><td><code>de:lea</code> — messages de Léa</td></tr>
<tr><td><code>dans:</code></td><td><code>dans:general</code> — dans un salon</td></tr>
<tr><td><code>avant:</code> / <code>après:</code></td><td><code>après:2026-12-01</code></td></tr>
<tr><td><code>a:</code></td><td><code>a:image</code>, <code>a:fichier</code>, <code>a:lien</code>, <code>a:video</code></td></tr></table>
<p>Vous ne voyez que les messages des salons auxquels vous avez accès. Les conversations privées sont chiffrées de bout en bout : le serveur ne peut pas les lire, donc pas les rechercher.</p>
<h2>Revenir à une date</h2>
<p>En haut d’une conversation privée, {{i:calendar-search}} <b>Aller à une date</b> ouvre un calendrier : un point indique les jours où il y a des messages. Sur téléphone, le bouton se trouve dans {{i:search}} <b>Rechercher</b>. Dans un salon de serveur, il faut d’abord l’activer dans les <a href="/aide/a/creer-des-salons.html">réglages du salon</a>.</p>`,
  },
  {
    slug: 'etiquettes-fils', cat: 'serveurs-salons', title: 'Étiquettes des fils (forum)',
    summary: 'Classer les fils d’un salon avec des étiquettes, puis les filtrer et les trier.',
    keywords: ['forum', 'étiquette', 'tag', 'fil', 'thread', 'trier', 'filtrer'],
    related: ['fils-automatiques'],
    body: `
${steps(
  'Dans <b>Modifier le salon</b>, section <b>Étiquettes des fils</b>, créez jusqu’à 20 étiquettes (avec un emoji si vous voulez).',
  'Ouvrez la liste des fils du salon : l’auteur d’un fil (ou un modérateur) clique sur l’icône d’étiquette pour en choisir jusqu’à 5.',
  'En haut de la liste, filtrez par étiquette et triez par dernière activité ou par date de création.',
)}
<p>Associé au bot <b>Fils automatiques</b>, chaque message du salon devient un sujet de forum.</p>`,
  },
  {
    slug: 'scenes', cat: 'appels', title: 'Les salons scène (conférences)',
    summary: 'Des orateurs qui parlent, un public qui écoute et lève la main pour demander la parole.',
    keywords: ['scène', 'stage', 'conférence', 'orateur', 'public', 'lever la main', 'podcast'],
    related: ['soundboard', 'appuyer-pour-parler'],
    body: `
${steps(
  'Créez un salon de type <b>Scène</b> (Créer un salon → Scène).',
  'L’équipe (permission « Gérer les salons » ou « Gérer les événements ») arrive directement sur scène. Les autres rejoignent le public, micro coupé.',
  'Dans le public, cliquez sur <b>Lever la main</b>. L’équipe voit ✋ et peut cliquer sur <b>Inviter</b> pour vous faire monter sur scène, ou <b>Public</b> pour vous y renvoyer.',
)}
<p>Le serveur bloque lui-même la voix du public : un auditeur ne peut pas être entendu, même avec une application modifiée.</p>`,
  },
  {
    slug: 'calendrier-evenements', cat: 'serveurs-salons', title: 'Le calendrier des événements',
    summary: 'Voir les événements d’un serveur en vue mois et les ajouter à votre agenda.',
    keywords: ['calendrier', 'événement', 'agenda', 'ics', 'google agenda', 'outlook'],
    related: [],
    body: `
<p>Dans le panneau <b>Événements</b> d’un serveur, passez de <b>Liste</b> à <b>Mois</b> pour voir le calendrier. Le bouton <b>.ics</b> télécharge tous les événements à venir : ouvrez le fichier avec Google Agenda, Outlook ou Calendrier (Apple) pour les ajouter à votre agenda.</p>`,
  },
  {
    slug: 'soundboard', cat: 'appels', title: 'La soundboard',
    summary: 'Jouer de courts sons dans un salon vocal.',
    keywords: ['soundboard', 'son', 'bruitage', 'sound', 'vocal'],
    related: ['scenes'],
    body: `
${steps(
  'Un modérateur ajoute des sons dans <b>Paramètres du serveur → Emojis & autocollants</b>, section Soundboard (MP3, OGG ou WAV, 1 Mo max).',
  'Pendant un appel dans le serveur, touchez l’icône de note de musique dans la barre d’appel, puis un son : tout le salon l’entend.',
)}
<p>Chaque serveur a 48 emplacements. Pour ne plus entendre les sons des autres, cochez <b>Couper les sons des autres</b> dans le panneau. Il faut pouvoir parler dans le salon pour jouer un son.</p>`,
  },
  {
    slug: 'activites-en-appel', cat: 'appels', title: 'Regarder, écouter, dessiner et jouer ensemble',
    summary: 'Les activités à lancer pendant un appel, et les annotations sur un écran partagé.',
    keywords: ['activité', 'youtube', 'vidéo', 'musique', 'tableau blanc', 'dessin', 'jeu', 'puissance 4', 'morpion', 'quiz', 'annoter', 'pointeur', 'partage d’écran'],
    related: ['soundboard', 'salons-vocaux'],
    body: `
<p>Pendant un appel, cliquez sur {{i:shapes}} <b>Activités</b> dans la barre du bas. Une seule activité à la fois : tout l’appel la voit et peut y participer.</p>
<h2>Vidéo et musique</h2>
<ul>
  <li>Collez un lien YouTube ou envoyez un fichier (150 Mo au maximum en appel privé). La file est commune.</li>
  <li>Tout le monde peut mettre en pause, avancer et passer au titre suivant. Le volume, lui, ne change que pour vous.</li>
  <li>YouTube s’affiche avec son lecteur officiel : Google voit l’adresse IP des personnes qui regardent. Certaines vidéos n’autorisent pas la lecture ailleurs que sur YouTube.</li>
  <li>Sur l’application Android, les vidéos YouTube s’ouvrent en dehors de Zouplin.</li>
</ul>
<h2>Tableau blanc</h2>
<p>Crayon, formes, flèches, texte et notes. Le tableau est effacé quand tout le monde a quitté l’appel : enregistrez-le en image ou envoyez-le dans une discussion avant de partir.</p>
<h2>Jeux</h2>
<ul>
  <li><b>Puissance 4</b> et <b>Morpion</b> : qui gagne reste, la personne suivante prend la place.</li>
  <li><b>Dessin à deviner</b> : de 2 à 12 personnes, trois manches.</li>
  <li><b>Quiz</b> : utilisez un quiz fourni ou créez les vôtres et gardez-les.</li>
  <li><b>Échecs</b>, <b>Bataille navale</b> et <b>Petit bac</b> : avec pendule, flotte à placer ou catégories à choisir.</li>
  <li><b>Loup-garou</b> : de 6 à 16 personnes. Zouplin mène la partie et coupe les micros la nuit.</li>
</ul>
<h2>Annoter un écran partagé</h2>
<p>Au départ, personne ne peut dessiner sur votre écran. Pendant votre partage, choisissez <b>Tout le monde</b> ou <b>Personnes choisies</b>. Chaque trait porte le nom de la personne et s’efface après 8 secondes ; <b>Tout effacer</b> retire tout d’un coup.</p>
${note('En appel privé, les titres, les dessins et les messages d’une activité sont chiffrés. Les coups joués dans un jeu passent par le serveur, qui fait l’arbitre.')}`,
  },
  {
    slug: 'salon-absence', cat: 'appels', title: 'Le salon d’absence',
    summary: 'Déplacer automatiquement les personnes inactives en vocal.',
    keywords: ['afk', 'absence', 'inactif', 'pause', 'vocal'],
    related: ['salons-vocaux'],
    body: `
${steps(
  'Créez un salon vocal, par exemple « Pause ».',
  'Dans <b>Paramètres du serveur → Vue d’ensemble</b>, activez <b>Salon d’absence</b>.',
  'Choisissez le salon et le délai : 5, 15, 30 ou 60 minutes.',
)}
<p>Parler, écrire, toucher l’écran ou jouer compte comme une activité. Une personne qui partage son écran ou sa caméra, ou qui participe à une activité, n’est jamais déplacée. Une fois dans le salon d’absence, votre micro est coupé et un bouton vous ramène dans le salon d’avant.</p>`,
  },
  {
    slug: 'sons-par-personne', cat: 'appels', title: 'Un son différent selon la personne',
    summary: 'Choisir la sonnerie et le son de message d’une personne.',
    keywords: ['sonnerie', 'son', 'notification', 'personnaliser'],
    related: ['soundboard'],
    body: `
${steps(
  'Faites un clic droit sur une conversation privée (appui long sur téléphone), puis <b>Sons de…</b>.',
  'Choisissez le son des appels et celui des messages, ou importez votre fichier.',
)}
<p>Vous seul entendez ces sons. <b>Ne pas déranger</b> les coupe tous. Quand l’application est fermée, le téléphone ou l’ordinateur garde son propre son de notification.</p>`,
  },
  {
    slug: 'appuyer-pour-parler', cat: 'appels', title: 'Appuyer pour parler',
    summary: 'Le micro ne s’ouvre que lorsque vous maintenez une touche.',
    keywords: ['push to talk', 'ptt', 'appuyer pour parler', 'touche', 'micro'],
    related: ['scenes'],
    body: `
${steps(
  'Ouvrez <b>Paramètres → Voix & vidéo</b> et activez <b>Appuyer pour parler</b>.',
  'Cliquez sur <b>Changer</b> puis appuyez sur la touche voulue (Espace par défaut).',
  'En appel, maintenez la touche pour parler. Sur téléphone, maintenez le bouton <b>Maintenir pour parler</b> au-dessus des commandes.',
)}
<p>La touche est ignorée pendant que vous écrivez dans un champ de texte.</p>`,
  },
  {
    slug: 'automod', cat: 'roles-permissions', title: 'AutoMod : bloquer les messages interdits',
    summary: 'Mots interdits, liens, invitations, mentions en masse et majuscules, bloqués avant publication.',
    keywords: ['automod', 'filtre', 'insulte', 'spam', 'lien', 'modération automatique'],
    related: ['dossier-moderation', 'verification-entree'],
    body: `
${steps(
  'Ouvrez <b>Paramètres du serveur → Bots</b> et activez <b>AutoMod</b>.',
  'Choisissez les règles : mots interdits (les variantes comme « 1nsult3 » sont détectées), liens (avec domaines autorisés), invitations vers d’autres serveurs, nombre maximum de mentions, messages en majuscules.',
  'Choisissez la sanction : bloquer seulement, bloquer et avertir, ou bloquer et exclure temporairement. Indiquez un salon de journal pour suivre les blocages.',
)}
<p>Les rôles et salons exemptés, les membres qui peuvent gérer les messages et le propriétaire ne sont jamais bloqués. Chaque blocage avec sanction est noté dans le dossier de modération du membre.</p>`,
  },
  {
    slug: 'verification-entree', cat: 'roles-permissions', title: 'Vérification à l’entrée',
    summary: 'Imposer des conditions avant qu’un nouveau membre puisse écrire.',
    keywords: ['vérification', 'raid', 'entrée', 'nouveau membre', 'sécurité serveur'],
    related: ['automod'],
    body: `
<p>Dans <b>Paramètres du serveur → Vue d’ensemble</b>, choisissez le <b>niveau de vérification</b> :</p>
<table><tr><th>Niveau</th><th>Pour écrire, il faut…</th></tr>
<tr><td>Aucune</td><td>rien</td></tr>
<tr><td>Faible</td><td>une adresse e-mail vérifiée</td></tr>
<tr><td>Moyenne</td><td>e-mail vérifié et compte créé il y a plus de 10 minutes</td></tr>
<tr><td>Élevée</td><td>e-mail vérifié et être membre du serveur depuis plus de 10 minutes</td></tr></table>
<p>Les membres qui ont au moins un rôle et le propriétaire ne sont jamais bloqués.</p>`,
  },
  {
    slug: 'salons-temporaires', cat: 'appels', title: 'Salons vocaux temporaires (« Créer un salon »)',
    summary: 'Un salon vocal qui en crée un nouveau pour chaque personne qui le rejoint.',
    keywords: ['salon temporaire', 'créer un salon', 'vocal', 'join to create'],
    related: ['scenes'],
    body: `
${steps(
  'Créez ou modifiez un salon vocal et activez <b>« Créer un salon »</b>.',
  'Quand quelqu’un le rejoint, Zouplin crée « Salon de [pseudo] » juste à côté et l’y place.',
  'Le créateur peut le renommer (clic droit → <b>Renommer mon salon</b>). Le salon est supprimé dès qu’il est vide.',
)}`,
  },
  {
    slug: 'modeles-serveur', cat: 'serveurs-salons', title: 'Modèles de serveur',
    summary: 'Créer un serveur prêt à l’emploi (gaming, étude, communauté).',
    keywords: ['modèle', 'template', 'créer un serveur'],
    related: ['statistiques-serveur'],
    body: `
<p>Dans <b>Créer un serveur</b>, choisissez <b>Vide</b> ou un modèle : <b>Gaming</b>, <b>Étude</b> ou <b>Communauté</b>. Chaque modèle crée des catégories, salons (dont une scène et un « Créer un salon »), rôles, un règlement et des étiquettes de forum.</p>
<p>La description du modèle choisi s’affiche sous la liste. Pour recopier un serveur Discord, utilisez <b>Importer un serveur Discord</b> en bas de la même fenêtre.</p>`,
  },
  {
    slug: 'statistiques-serveur', cat: 'serveurs-salons', title: 'Statistiques du serveur',
    summary: 'Membres actifs, messages par jour, arrivées et départs, salons les plus actifs.',
    keywords: ['statistiques', 'stats', 'activité', 'analytics', 'rétention'],
    related: ['modeles-serveur'],
    body: `
<p>Onglet <b>Statistiques</b> des paramètres du serveur (permission « Gérer le serveur » ou « Voir le journal d’audit ») : membres et membres en ligne, messages sur 30 jours, membres actifs sur 7 et 30 jours, arrivées et départs jour par jour, salons les plus actifs.</p>
<h2>Statistiques avancées</h2>
<p>Pour tous les serveurs : heures les plus actives, provenance des membres (invitation par invitation, page Découvrir) et rétention des nouveaux membres semaine par semaine.</p>`,
  },
  {
    slug: 'dossier-moderation', cat: 'roles-permissions', title: 'Dossier de modération et avertissements',
    summary: 'Avertir un membre et garder l’historique de ses sanctions et des notes de l’équipe.',
    keywords: ['avertissement', 'warn', 'dossier', 'sanction', 'historique', 'note'],
    related: ['automod'],
    body: `
<p>Ouvrez le profil d’un membre depuis le serveur : la section <b>Dossier de modération</b> (visible par ceux qui peuvent expulser ou bannir) regroupe avertissements, exclusions, expulsions, bannissements, blocages AutoMod et notes internes.</p>
${steps(
  'Écrivez la raison, puis <b>Avertir</b> (le membre reçoit une notification) ou <b>Note interne</b> (visible seulement par l’équipe).',
  'Ou tapez <code>/warn @pseudo raison</code> dans un salon.',
)}`,
  },
  {
    slug: 'notes-utilisateurs', cat: 'premiers-pas', title: 'Notes personnelles sur un utilisateur',
    summary: 'Une note privée sur le profil de quelqu’un, visible par vous seul.',
    keywords: ['note', 'mémo', 'profil', 'privé'],
    related: [],
    body: `<p>Sur le profil d’une personne, cliquez dans le champ <b>Note</b> et écrivez ce que vous voulez retenir (500 caractères). Elle est enregistrée dès que vous quittez le champ. Personne d’autre ne la voit.</p>`,
  },
  {
    slug: 'ne-pas-deranger-programme', cat: 'personnalisation', title: '« Ne pas déranger » programmé',
    summary: 'Couper automatiquement les notifications chaque nuit (ou à d’autres heures).',
    keywords: ['ne pas déranger', 'dnd', 'nuit', 'silence', 'horaire', 'notifications'],
    related: ['notifications-sons'],
    body: `<p>Dans <b>Paramètres → Notifications</b>, activez <b>Couper les notifications chaque jour</b> et choisissez la plage (par exemple 22:00 → 08:00). Pendant ces heures, aucune notification n’est envoyée sur vos appareils ; les messages vous attendent dans l’app. L’heure utilisée est celle du fuseau de votre compte.</p>`,
  },
  {
    slug: 'bots-developpeurs', cat: 'bots', title: 'Créer son propre bot (développeurs)',
    summary: 'Un compte robot avec un jeton, des commandes /slash, des boutons, des menus et des cartes.',
    keywords: ['bot', 'api', 'développeur', 'jeton', 'token', 'slash', 'commande', 'bouton', 'embed', 'carte', 'formulaire', 'applications', 'annuaire', 'vocal', 'velox.js', 'python'],
    related: ['automod'],
    body: `
${steps(
  '<b>Paramètres → Mes bots (développeurs)</b> : donnez un nom et cliquez sur <b>Créer un bot</b>. Copiez le jeton affiché.',
  'Essayez-le tout de suite avec <b>Tester mon bot</b> (serveur privé de test créé pour vous), ou ajoutez-le à votre serveur : <b>Paramètres du serveur → Bots → Applications</b>, collez son ID.',
  'Programmez-le avec l’API Zouplin, ou avec les bibliothèques officielles <b>velox.js</b> et <b>velox.py</b> : commandes /slash et commandes de clic droit, boutons, menus, formulaires, cartes (embeds), réactions, son en vocal, fichiers, sondages et messages privés.',
)}
<h2>Ce que voient les membres</h2>
<ul>
  <li><b>Clic droit → Applications</b> sur un message ou un membre : les actions proposées par les bots du serveur.</li>
  <li><b>Formulaires</b> ouverts par un bot (ticket, candidature…), et messages « Seul vous pouvez voir ce message » avec boutons, que l’on peut <b>Ignorer</b>.</li>
  <li><b>Son d’un bot en vocal</b> : une barre au-dessus de « Connecté en vocal » permet de baisser ou couper ce son pour soi ; un modérateur peut l’arrêter pour tous.</li>
  <li>Les commandes réservées (par exemple aux modérateurs) n’apparaissent qu’aux membres qui ont la permission.</li>
</ul>
<h2>Faire connaître son bot</h2>
<p>Cochez <b>Bot public</b> : il apparaît dans <b>Découvrir → Bots</b>, où les administrateurs l’ajoutent en un clic. Les bots relus par l’équipe ont un badge <b>BOT ✓</b> vert. Le bouton <b>Statistiques</b> de « Mes bots » montre l’utilisation sur 30 jours.</p>
<p>Une conversation privée avec un bot n’est pas chiffrée de bout en bout : l’application l’indique en haut de la conversation. Les menus à choix multiples s’affichent en pastilles à cocher, avec un bouton <b>Valider</b>.</p>
<div class="dl"><a class="btn" href="/docs/bots.html">{{i:book-open}} Documentation de l’API des bots</a></div>`,
  },
  {
    slug: 'galerie-themes', cat: 'personnalisation', title: 'La galerie de thèmes',
    summary: 'Installer en un clic des thèmes créés par la communauté, ou publier le vôtre.',
    keywords: ['galerie', 'thème', 'css', 'communauté', 'installer', 'publier'],
    related: ['themes-css', 'apparence'],
    body: `
<p><b>Paramètres → Galerie de thèmes</b> : parcourez les thèmes populaires ou récents, puis <b>Appliquer</b>. Pas besoin du Mode Développeur. <b>Retirer</b> revient à l’apparence normale.</p>
<p>Pour publier, cliquez sur <b>Publier un thème</b> : nom, description, couleurs d’aperçu et CSS. Chaque thème est vérifié à la publication : pas d’<code>@import</code>, de polices ou d’images externes, ni de code. Les images doivent être envoyées sur Zouplin ou intégrées (<code>data:image</code>).</p>`,
  },
  {
    slug: 'profil-par-serveur', cat: 'premiers-pas', title: 'Un profil différent par serveur',
    summary: 'Avatar, bannière et bio propres à chaque serveur.',
    keywords: ['profil serveur', 'avatar serveur', 'bio'],
    related: [],
    body: `<p>Ouvrez votre profil depuis un serveur puis <b>Profil sur ce serveur</b>. Choisissez un avatar, une bannière et une bio qui ne s’afficheront que sur ce serveur. <b>Revenir au profil principal</b> efface ces réglages.</p>`,
  },
  {
    slug: 'boutique', cat: 'premiers-pas', title: 'La boutique : cadres, autocollants, boucliers',
    summary: 'Des objets cosmétiques et des boucliers de flamme, offerts par l’équipe Zouplin.',
    keywords: ['boutique', 'shop', 'cadre', 'autocollant', 'bouclier', 'cadeau'],
    related: ['profil-par-serveur'],
    body: `
<p>Ouvrez <b>Boutique</b> dans la colonne de gauche. Le paiement n’est pas encore ouvert : pour l’instant, les objets sont <b>offerts par l’équipe Zouplin</b> (événements, concours, remerciements). Vous recevez une notification 🎁 quand on vous en offre un.</p>
<ul>
  <li><b>Cadres</b> : apparaissent dans <b>Paramètres → Mon profil</b>. Les effets de profil se gagnent avec les <a href="/aide/a/quetes-parrainage.html">quêtes</a>.</li>
  <li><b>Packs d’autocollants</b> : utilisables partout, dans le sélecteur d’autocollants.</li>
  <li><b>Boucliers de flamme</b> : sauvent automatiquement une flamme le jour où des photos sont oubliées. Un seul suffit, même si plusieurs membres ont oublié. Tout le monde en reçoit un par mois.</li>
</ul>
<p>La sécurité et la confidentialité ne sont jamais payantes : chiffrement, double authentification et protections restent gratuits pour tous.</p>`,
  },
  {
    slug: 'fichiers-lourds', cat: 'serveurs-salons', title: 'Taille des fichiers',
    summary: '500 Mo par fichier, pour tout le monde.',
    keywords: ['fichier', 'taille', 'limite', 'mo', 'envoyer', 'vidéo', 'lourd'],
    related: [],
    body: `<p>Chaque fichier peut faire jusqu’à <b>500 Mo</b>. Au-delà de 45 Mo, Zouplin envoie le fichier en morceaux : une coupure réseau courte ne fait pas tout recommencer.</p>`,
  },
  {
    slug: 'application-linux', cat: 'applications', title: 'L’application Linux',
    summary: 'Installer Zouplin sur Linux (.deb ou AppImage).',
    keywords: ['linux', 'ubuntu', 'debian', 'appimage', 'deb', 'application'],
    related: ['application-pc', 'mises-a-jour'],
    body: `
<div class="dl"><a class="btn" href="https://chat.velox-panel.org/media/download/Zouplin_0.1.48_amd64.deb">{{i:download}} Télécharger le .deb (0.1.48)</a> <a class="btn" href="https://chat.velox-panel.org/media/download/Zouplin_0.1.48_amd64.AppImage">{{i:download}} Télécharger l’AppImage (0.1.48)</a></div>
${steps(
  'Téléchargez le paquet <code>.deb</code> (Debian, Ubuntu, Mint) ou l’<code>AppImage</code> (toutes les distributions) depuis <b>Paramètres → Mises à jour</b> ou cette page.',
  'Paquet .deb : <code>sudo apt install ./*_amd64.deb</code>. AppImage : rendez le fichier exécutable (<code>chmod +x</code>) puis lancez-le.',
  'Ouvrez Zouplin et connectez-vous. L’interface se met à jour toute seule, comme sur Windows.',
)}`,
  },
  // ================================================================== Version 0.1.43
  {
    slug: 'boite-de-reception', cat: 'premiers-pas', title: 'La boîte de réception',
    summary: 'Mentions, réponses, invitations et demandes de contact au même endroit.',
    keywords: ['boîte de réception', 'inbox', 'notification', 'mention', 'réponse', 'invitation', 'demande', 'non lu'],
    related: ['amis', 'inviter-rejoindre', 'notifications-sons'],
    body: `
<p>Cliquez sur {{i:inbox}} <b>Boîte de réception</b>, en bas à gauche à côté de votre profil. Une pastille indique le nombre d’éléments non lus.</p>
<ul>
  <li><b>Filtres</b> : <b>Tout</b>, <b>Mentions</b>, <b>Réponses</b>, <b>Invitations</b> et <b>Contacts</b>.</li>
  <li><b>Voir</b> : ouvre la conversation directement sur le message concerné.</li>
  <li><b>Accepter</b> ou <b>Refuser</b> : répond à une invitation ou à une demande de contact sans quitter la boîte.</li>
  <li><b>Tout marquer comme lu</b> : remet le compteur à zéro.</li>
</ul>
<h2>Inviter un ami sur un serveur</h2>
<p>Dans le menu du serveur → <b>Inviter des membres</b>, cliquez sur <b>Inviter</b> à côté d’un ami : l’invitation arrive dans sa boîte de réception.</p>`,
  },
  {
    slug: 'traduction-vocaux', cat: 'serveurs-salons', title: 'Traduire un message et lire un vocal',
    summary: 'Afficher la traduction d’un message, traduire tout un salon et obtenir le texte d’un message vocal.',
    keywords: ['traduire', 'traduction', 'langue', 'anglais', 'vocal', 'transcription', 'texte', 'message vocal'],
    related: ['ecrire-des-messages', 'mp-chiffres'],
    body: `
<h2>Traduire un message</h2>
<p>Ouvrez le menu du message puis {{i:languages}} <b>Traduire</b>. La traduction s’affiche sous l’original, pour vous seul. <b>Masquer la traduction</b> la retire.</p>
<h2>Traduire un salon automatiquement</h2>
<p>Cliquez sur {{i:languages}} en haut du salon et activez <b>Traduire ce salon automatiquement</b>. Les messages déjà écrits dans votre langue ne sont pas traduits.</p>
<h2>Lire un message vocal</h2>
<p>Sous un message vocal, cliquez sur <b>Lire le texte</b>. Touchez une phrase pour l’écouter à cet endroit. Pour l’afficher à chaque fois, activez <b>Afficher le texte des messages vocaux sans demander</b> dans <b>Paramètres → Notifications</b>.</p>
${note('Tout est traité sur le serveur Zouplin, sans service extérieur, et rien n’est enregistré. Dans une conversation chiffrée, votre appareil doit envoyer le contenu au serveur le temps du traitement : Zouplin vous demande votre accord la première fois.')}
<p>Ces résultats sont automatiques et peuvent contenir des erreurs.</p>`,
  },
  {
    slug: 'discussions', cat: 'serveurs-salons', title: 'Les discussions (fils)',
    summary: 'Répondre à part sous un message, avec une fermeture automatique si vous le voulez.',
    keywords: ['discussion', 'fil', 'thread', 'temporaire', 'fermer', 'rouvrir', 'durée'],
    related: ['ecrire-des-messages', 'etiquettes-fils', 'fils-automatiques'],
    body: `
${steps(
  'Ouvrez le menu d’un message, puis <b>Ouvrir une discussion</b>.',
  'Donnez-lui un nom et choisissez quand la fermer si personne n’écrit : <b>1 heure</b>, <b>1 jour</b>, <b>3 jours</b>, <b>1 semaine</b> ou <b>Jamais</b>.',
  'Cliquez sur <b>Ouvrir la discussion</b>. Elle s’affiche à droite du salon sur grand écran, à sa place sur téléphone.',
)}
<p>Le nombre de réponses apparaît sous le message d’origine, et {{i:messages-square}} en haut du salon liste les discussions.</p>
<p>Dans une discussion, touchez son nom ou {{i:clock}} en haut : vous voyez son nom entier, vous changez la durée ou vous la fermez. Une discussion fermée reste lisible ; <b>Rouvrir la discussion</b>, au même endroit, permet d’y écrire de nouveau.</p>
${note('En message privé, les réponses sont chiffrées, mais pas le nom de la discussion : n’y mettez rien de privé.', true)}`,
  },
  {
    slug: 'salons-projet', cat: 'serveurs-salons', title: 'Salons de projet : suivre des tâches',
    summary: 'Un tableau Kanban avec responsables, priorités, dates limites et sous-tâches.',
    keywords: ['projet', 'tâche', 'kanban', 'tableau', 'colonne', 'responsable', 'date limite', 'priorité', 'sous-tâche'],
    related: ['creer-des-salons', 'salons-notes', 'liste-des-permissions'],
    body: `
<p>Créez un salon et choisissez le type <b>Projet</b>. Il s’ouvre sur un tableau dont les colonnes sont modifiables.</p>
<ul>
  <li><b>Nouvelle tâche</b> : ajoute une tâche au tableau.</li>
  <li><b>Déplacer</b> : faites glisser la tâche vers une autre colonne. Sur téléphone, ouvrez-la et changez sa colonne.</li>
  <li><b>Ouvrir une tâche</b> : description, <b>Responsables</b>, <b>Priorité</b>, date limite et <b>Sous-tâches</b> à cocher.</li>
  <li><b>Filtrer</b> : affichez seulement les tâches d’un responsable.</li>
</ul>
<p>Un responsable est prévenu quand une tâche lui est confiée, puis reçoit un rappel la veille de la date limite.</p>
${note('Au départ, seuls les rôles qui gèrent les salons peuvent créer et modifier des tâches ; les autres membres les consultent. Réglez les permissions « Projets » par rôle ou par salon.')}`,
  },
  {
    slug: 'salons-notes', cat: 'serveurs-salons', title: 'Salons de notes : écrire à plusieurs',
    summary: 'Des documents Markdown avec dossiers, tags, liens, commentaires et historique.',
    keywords: ['note', 'markdown', 'document', 'obsidian', 'tag', 'dossier', 'historique', 'version', 'commentaire', 'wiki'],
    related: ['creer-des-salons', 'salons-projet', 'liste-des-permissions'],
    body: `
<p>Créez un salon et choisissez le type <b>Note</b>. Les catégories du serveur servent de dossiers.</p>
<ul>
  <li><b>Écrire</b> : passez de <b>Éditer</b> à <b>Aperçu</b>, ou affichez les deux <b>Côte à côte</b>. L’enregistrement est automatique.</li>
  <li><b>Relier</b> : <code>[[Titre d’une note]]</code> crée un lien. Le panneau <b>Liens</b> montre aussi les notes qui mentionnent celle-ci.</li>
  <li><b>Retrouver</b> : l’explorateur cherche par titre, contenu ou tag, et filtre par dossier ou par auteur.</li>
  <li><b>Commentaires</b> : ils restent à part et ne modifient jamais la note.</li>
  <li><b>Historique</b> : consultez une ancienne version, puis restaurez-la si besoin.</li>
  <li><b>Importer et exporter</b> : fichiers Markdown, 200 Ko au maximum à l’import.</li>
</ul>
<p>Si quelqu’un modifie la note en même temps que vous, Zouplin vous laisse choisir quelle version garder : rien n’est écrasé sans votre accord. Les permissions « Notes » se règlent par rôle ou par salon.</p>`,
  },
  {
    slug: 'page-publique', cat: 'serveurs-salons', title: 'La page publique de votre serveur',
    summary: 'Une page lisible sans compte, à partager, avec un bouton « Rejoindre le serveur ».',
    keywords: ['page publique', 'vitrine', 'présentation', 'lien', 'adresse', 'trouver un serveur', 'boost', 'mise en avant'],
    related: ['inviter-rejoindre', 'boosts-serveur', 'candidatures', 'avis-serveur'],
    body: `
<p>La page est désactivée au départ. Tous les serveurs peuvent en avoir une, gratuitement.</p>
${steps(
  'Ouvrez <b>Paramètres du serveur → Page publique</b> et activez la page.',
  'Choisissez l’adresse, par exemple <code>/server/club-photo</code>, et écrivez une présentation.',
  'Cochez ce qui s’affiche : règles, nombre de membres, noms des salons, dernière annonce.',
  'Enregistrez, puis copiez le lien.',
)}
<p>Seuls les noms des salons visibles par tout le monde apparaissent. Les messages ne sont jamais montrés, sauf la dernière annonce si vous l’avez cochée.</p>
<h2>La vitrine</h2>
<p>La page <a href="/server">Trouver un serveur</a> réunit les serveurs qui ont activé <b>Apparaître dans la vitrine</b>. Les serveurs qui ont le plus de <a href="/aide/a/boosts-serveur.html">boosts</a> sont affichés en premier.</p>
<p>L’équipe Zouplin peut retirer un serveur de la vitrine et de Découvrir. La raison est alors affichée dans <b>Paramètres du serveur → Page publique</b>. La page, les liens et les membres ne changent pas.</p>`,
  },
  {
    slug: 'avis-serveur', cat: 'serveurs-salons', title: 'Les avis sur un serveur',
    summary: 'Donner une note et un commentaire, y répondre, ou signaler un avis.',
    keywords: ['avis', 'note', 'étoiles', 'commentaire', 'vitrine', 'découvrir', 'signaler'],
    related: ['page-publique', 'inviter-rejoindre'],
    body: `
${steps(
  'Ouvrez le menu du serveur (son nom, en haut de la liste des salons), puis <b>Avis sur le serveur</b>.',
  'Cliquez sur <b>Donner mon avis</b> et choisissez de 1 à 5 étoiles.',
  'Ajoutez un commentaire si vous voulez, puis <b>Publier</b>.',
)}
<ul>
  <li>Il faut être membre depuis au moins 7 jours. Les personnes qui gèrent le serveur ne peuvent pas donner leur avis.</li>
  <li>Un seul avis par personne. Vous pouvez le modifier ou le retirer à tout moment.</li>
  <li>Votre pseudo est affiché avec l’avis, y compris sur la page publique du serveur.</li>
  <li>La note apparaît à partir de 5 avis. Avant, le serveur porte la mention <b>Nouveau</b>.</li>
</ul>
<h2>Pour l’équipe du serveur</h2>
<p>Dans <b>Paramètres du serveur → Avis</b>, vous pouvez <b>répondre</b> à un avis ou le <b>signaler</b>. Seule l’équipe Zouplin peut en retirer un.</p>`,
  },
  {
    slug: 'sauvegarde-serveur', cat: 'serveurs-salons', title: 'Sauvegarder et restaurer un serveur',
    summary: 'Garder une copie des salons, des rôles, des permissions et des réglages.',
    keywords: ['sauvegarde', 'copie', 'restaurer', 'salon supprimé', 'rôle supprimé', 'récupérer'],
    related: ['creer-des-roles', 'page-publique'],
    body: `
<p>Réservé au propriétaire du serveur, dans <b>Paramètres du serveur → Sauvegarde</b>. Une copie est faite chaque dimanche dans la nuit ; vous pouvez couper cette option ou en faire une vous-même. Les 5 dernières sont gardées.</p>
${steps(
  'Cliquez sur <b>Restaurer</b> à côté d’une copie.',
  'Lisez ce qui va changer et décochez ce que vous ne voulez pas remettre.',
  'Cliquez sur <b>Restaurer</b>. Une copie de l’état actuel est faite avant.',
)}
<p>Rien n’est supprimé : les salons et les rôles créés depuis restent.</p>
${note('Les messages et les membres ne sont pas dans la copie. Un salon recréé est vide, et un rôle recréé est à redonner aux membres.')}`,
  },
  {
    slug: 'salon-saisonnier', cat: 'serveurs-salons', title: 'Un salon ouvert à certaines dates',
    summary: 'Par exemple un salon « noël », ouvert du 1er décembre au 2 janvier.',
    keywords: ['salon saisonnier', 'dates', 'noël', 'ouverture', 'fermeture', 'caché', 'chaque année'],
    related: ['page-publique', 'avis-serveur'],
    body: `
${steps(
  'Faites un clic droit sur le salon (appui long sur téléphone), puis <b>Dates d’ouverture…</b>.',
  'Activez <b>Salon saisonnier</b> et choisissez les deux dates.',
  'Activez <b>Revenir chaque année</b> ou <b>Annoncer l’ouverture</b> si besoin, puis enregistrez.',
)}
<p>En dehors de ces dates, les membres ne voient plus le salon. Ses messages sont gardés et reviennent avec lui. Les personnes qui gèrent les salons le voient toujours, avec sa date de retour.</p>`,
  },
  {
    slug: 'voir-comme-un-membre', cat: 'roles-permissions', title: 'Voir le serveur comme un membre',
    summary: 'Vérifier ce qu’un rôle voit et peut faire, sans changer de compte.',
    keywords: ['aperçu', 'rôle', 'permissions', 'tester', 'voir comme', 'salon privé'],
    related: ['creer-des-roles', 'roles-temporaires-automatiques'],
    body: `
${steps(
  'Ouvrez le menu du serveur, puis <b>Voir comme un membre</b>.',
  'Choisissez un rôle dans le bandeau. La liste montre seulement les salons que ce rôle voit.',
  'Le panneau de droite indique ce que le rôle peut faire. Cliquez sur <b>Quitter</b> pour revenir.',
)}
<p>Il faut pouvoir gérer les rôles ou les salons. Vous gardez vos droits ; pendant l’aperçu, vous ne pouvez ni écrire ni modifier le serveur.</p>`,
  },
  {
    slug: 'candidatures', cat: 'roles-permissions', title: 'Candidatures : entrer ou obtenir un rôle',
    summary: 'Des formulaires à remplir, que votre équipe accepte ou refuse.',
    keywords: ['candidature', 'formulaire', 'recrutement', 'modérateur', 'postuler', 'entrée', 'questions'],
    related: ['verification-entree', 'creer-des-roles', 'page-publique'],
    body: `
${steps(
  'Ouvrez <b>Paramètres du serveur → Candidatures → Formulaires</b>, puis <b>Créer un formulaire</b>.',
  'Choisissez à quoi il sert : entrer dans le serveur, ou obtenir un rôle.',
  'Ajoutez jusqu’à 10 questions : réponse longue, choix ou oui / non.',
  'Choisissez le rôle qui traite les demandes et enregistrez.',
)}
<ul>
  <li><b>Entrer</b> : la personne reste en dehors du serveur jusqu’à la réponse. Si vous fermez ce formulaire, plus personne ne peut entrer.</li>
  <li><b>Obtenir un rôle</b> : les membres ouvrent le menu du serveur, puis <b>Candidater</b>.</li>
</ul>
<p>Les demandes arrivent dans <b>À traiter</b>. Vous pouvez joindre un message à votre réponse. Après un refus, il faut attendre 7 jours pour réessayer ; ce délai se règle.</p>
${note('Personne ne peut accepter sa propre candidature, ni donner un rôle placé au-dessus du sien.')}`,
  },
  {
    slug: 'roles-temporaires-automatiques', cat: 'roles-permissions', title: 'Rôles pour une durée et rôles automatiques',
    summary: 'Donner un rôle jusqu’à une date, ou selon l’ancienneté et les jours actifs.',
    keywords: ['rôle temporaire', 'durée', 'expiration', 'rôle automatique', 'ancienneté', 'actif'],
    related: ['creer-des-roles', 'bot-niveaux', 'bot-role-arrivee'],
    body: `
<h2>Un rôle pour une durée</h2>
<p>Faites un clic droit sur un membre (appui long sur téléphone), puis <b>Donner un rôle pour une durée</b>. Le rôle est retiré tout seul, dans la minute qui suit la date choisie.</p>
<h2>Rôles automatiques</h2>
<p>Dans <b>Paramètres du serveur → Rôles automatiques</b>, ajoutez une règle :</p>
<ul>
  <li><b>Ancienneté</b> : membre depuis un certain nombre de jours.</li>
  <li><b>Jours actifs</b> : par exemple 10 jours actifs sur les 30 derniers. Un jour compte une seule fois, quel que soit le nombre de messages ou le temps passé en vocal.</li>
</ul>
<p>Pour les jours actifs, le rôle peut être retiré quand la personne n’est plus active. Les règles sont vérifiées une fois par jour. Seules les dates d’activité sont gardées, pendant 90 jours.</p>`,
  },
  {
    slug: 'salon-galerie', cat: 'serveurs-salons', title: 'Le salon galerie',
    summary: 'Un salon où chaque message est une photo ou une vidéo, affiché en mosaïque.',
    keywords: ['galerie', 'photo', 'vidéo', 'image', 'mosaïque'],
    related: ['creer-des-salons', 'discussions'],
    body: `
<p>En créant un salon, choisissez <b>Galerie</b>. Chaque message doit contenir au moins une photo ou une vidéo ; le texte sert de légende.</p>
<ul>
  <li>Filtrez les images par personne avec la liste en haut.</li>
  <li>Touchez une image pour l’agrandir, le cœur pour l’aimer.</li>
  <li>Le bouton de message ouvre une discussion pour donner son avis.</li>
  <li><b>Voir comme un salon</b> affiche la liste habituelle des messages.</li>
</ul>`,
  },
  {
    slug: 'salon-compteur', cat: 'serveurs-salons', title: 'Les bots Compteurs et Comptage',
    summary: 'Afficher un nombre en direct dans la liste des salons.',
    keywords: ['compteur', 'comptage', 'compter', 'bot', 'membres', 'en ligne', 'boosts', 'nombre'],
    related: ['creer-des-salons', 'statistiques-serveur'],
    body: `
<p>Ouvrez <b>Paramètres du serveur → Bots → Compteurs</b>, activez le bot, puis cliquez sur <b>Ajouter un compteur</b>. Choisissez ce qu’il compte : membres, membres en ligne, boosts, membres d’un rôle ou flamme du serveur. Vous pouvez changer le texte autour du nombre.</p>
<p>Un compteur ne s’ouvre pas et personne ne peut y écrire. Il se met à jour toutes les 5 minutes environ. Un serveur peut en avoir 10. Si vous coupez le bot, les compteurs disparaissent de la liste et reviennent quand vous le rallumez.</p>
<h2>Compter ensemble</h2>
<p>Le bot <b>Comptage</b>, au même endroit, sert à autre chose : dans le salon choisi, les membres écrivent 1, 2, 3… un nombre par message. En cas d’erreur, le compte repart à 1, ou bien le message est refusé, selon le réglage. La même personne ne peut pas compter deux fois de suite, sauf si vous l’autorisez.</p>`,
  },
  {
    slug: 'suivre-annonces', cat: 'serveurs-salons', title: 'Suivre un salon d’annonces et s’allier',
    summary: 'Recevoir les annonces d’un autre serveur dans un de vos salons.',
    keywords: ['suivre', 'annonce', 'allié', 'alliance', 'partenaire', 'canal des alliés'],
    related: ['creer-des-salons', 'parametres-serveur'],
    body: `
<h2>Suivre un salon d’annonces</h2>
${steps(
  'Ouvrez le salon d’annonces d’un serveur dont vous êtes membre et cliquez sur {{i:rss}} <b>Suivre</b>, à droite de son nom.',
  'Choisissez votre serveur et le salon qui recevra les annonces.',
)}
<p>Il faut pouvoir gérer ce salon. L’autre serveur doit avoir autorisé le suivi. Dans votre propre serveur, le même bouton vous propose de l’autoriser. Son équipe voit qui la suit et peut retirer un serveur.</p>
<h2>Serveurs alliés</h2>
<p>Dans <b>Paramètres du serveur → Alliés</b>, choisissez votre <b>canal des alliés</b>, puis proposez une alliance. Elle commence quand l’autre serveur accepte. Ensuite, les annonces de chaque serveur arrivent dans le canal des alliés de l’autre. L’un ou l’autre peut arrêter à tout moment.</p>
<ul>
  <li>Seules les annonces visibles par tout le monde sont envoyées aux alliés.</li>
  <li>Une annonce modifiée ou supprimée l’est aussi chez les autres.</li>
  <li>Les mentions sont retirées : une annonce reçue ne notifie personne par <code>@everyone</code>.</li>
</ul>`,
  },
  {
    slug: 'signalements-serveur', cat: 'roles-permissions', title: 'Signalements et planning de l’équipe',
    summary: 'Recevoir, traiter et partager les signalements de votre serveur.',
    keywords: ['signalement', 'file', 'cas', 'garde', 'planning', 'équipe', 'statistiques', 'modération'],
    related: ['dossier-moderation', 'sanctions-progressives'],
    body: `
<h2>Envoyer un signalement</h2>
<p>Ouvrez le menu d’un message ou d’un membre, puis <b>Signaler</b>. Choisissez qui doit regarder : l’équipe du serveur ou l’équipe Zouplin. Les cas graves vont toujours aussi à l’équipe Zouplin. Le serveur ne voit jamais votre nom.</p>
<h2>Traiter les cas</h2>
<p>Dans <b>Paramètres du serveur → Signalements</b>, plusieurs signalements du même message sont réunis dans un seul cas. Prenez-le, passez-le à quelqu’un, ajoutez une note interne ou transmettez-le à Zouplin. L’onglet Statistiques compte l’équipe ensemble, sans classement.</p>
<h2>Planning</h2>
<p>Dans <b>Paramètres du serveur → Équipe</b>, ajoutez des gardes. Pendant une garde, seules les personnes concernées sont prévenues. Sans personne de garde, ou sans réponse après 15 minutes, toute l’équipe est prévenue.</p>`,
  },
  {
    slug: 'sanctions-progressives', cat: 'roles-permissions', title: 'Sanctions progressives, quarantaine et contestation',
    summary: 'Définir ce qui arrive après plusieurs avertissements, isoler une personne et recevoir les demandes de retour.',
    keywords: ['sanction', 'avertissement', 'exclusion', 'quarantaine', 'isoler', 'contester', 'bannissement', 'appel'],
    related: ['dossier-moderation', 'signalements-serveur', 'bot-anti-raid'],
    body: `
<h2>Sanctions progressives</h2>
<p>Dans <b>Paramètres du serveur → Sanctions</b>, activez <b>Appliquer ces règles</b>. Les paliers proposés sont : 3 avertissements, exclusion d’un jour ; 4, exclusion de 7 jours ; 5, l’équipe est prévenue et décide. Vous pouvez les changer. Un avertissement ne compte plus après 90 jours. Aucun bannissement n’est automatique.</p>
<h2>Bot Quarantaine</h2>
<p>Une personne isolée ne voit plus qu’un seul salon. Isolez quelqu’un depuis son profil, ou cochez des règles : comptes récents, arrivées pendant une alerte Anti-raid, nombre d’avertissements. Ses rôles lui sont rendus à la sortie.</p>
<h2>Bot Contestation</h2>
<p>Une personne bannie peut écrire depuis la notification de son bannissement. La demande arrive dans le salon choisi, avec Accepter et Refuser. Après un refus, il faut attendre 30 jours, une durée que vous pouvez changer.</p>`,
  },
  {
    slug: 'automatisations', cat: 'bots', title: 'Automatisations sans code',
    summary: 'Quand quelque chose arrive, Zouplin agit à votre place.',
    keywords: ['automatisation', 'règle', 'déclencheur', 'condition', 'action', 'réponses', 'automatiques'],
    related: ['bot-niveaux', 'automod', 'sanctions-progressives'],
    body: `
${steps(
  'Ouvrez <b>Paramètres du serveur → Automatisations</b>, puis <b>Créer</b>.',
  'Choisissez ce qui la déclenche : une arrivée, un départ, un message, une réaction ou une entrée en vocal.',
  'Ajoutez si besoin des conditions, par exemple un compte récent ou un rôle.',
  'Choisissez les actions, puis essayez-la. L’essai n’envoie rien et ne change rien.',
)}
<p>Un serveur peut en avoir 20. Toutes les actions sont possibles, y compris bannir : relisez bien vos règles. Une automatisation ne peut jamais faire plus que la personne qui l’a enregistrée, et elle s’arrête si cette personne perd ses droits.</p>
<p>L’onglet <b>Galerie</b> propose des modèles prêts à installer. Vous choisissez vos salons et vos rôles, et l’automatisation reste éteinte jusqu’à ce que vous l’activiez. <b>Proposer la mienne</b> envoie un modèle à l’équipe Zouplin, qui le relit avant de le montrer.</p>
<p>Pour de simples réponses à certains mots, activez plutôt le bot <b>Réponses automatiques</b> dans <b>Paramètres du serveur → Bots</b>.</p>`,
  },
  {
    slug: 'economie-serveur', cat: 'bots', title: 'Le bot Économie',
    summary: 'Une monnaie fictive, une boutique de rôles et des jeux propres à votre serveur.',
    keywords: ['économie', 'pièces', 'monnaie', 'boutique', 'rôle', 'pari', 'pile', 'face', 'roue'],
    related: ['bot-niveaux', 'creer-des-roles'],
    body: `
<p>Activez-le dans <b>Paramètres du serveur → Économie</b>. Les membres gagnent des pièces avec une récompense par jour, et avec les quiz et les jeux si vous le voulez. Ils les dépensent dans <b>Boutique et jeux</b>, dans le menu du serveur.</p>
<h2>Jeux de hasard</h2>
<p>Pile ou face et la roue sont coupés au départ. Si vous les activez, vous choisissez les limites de mise et de perte.</p>
<p>Les pièces ne s’achètent pas et ne valent pas d’argent. Un rôle avec des droits d’équipe ne peut pas être vendu.</p>`,
  },
  {
    slug: 'stories', cat: 'mp-flammes', title: 'Les stories',
    summary: 'Partager une photo ou un texte pendant 24 heures.',
    keywords: ['story', 'stories', 'photo', '24', 'heures', 'amis', 'liste'],
    related: ['amis', 'listes-surnoms'],
    body: `
<p>En haut de la page <b>Amis</b>, cliquez sur le plus à côté de votre photo. Choisissez une photo ou un texte, puis tous vos amis ou une de vos listes.</p>
<ul><li>Vous voyez qui l’a regardée. Les réponses arrivent en message privé.</li><li>La story est effacée du serveur après 24 heures. Vous pouvez la supprimer avant.</li><li>Elle n’est pas chiffrée de bout en bout.</li></ul>`,
  },
  {
    slug: 'listes-surnoms', cat: 'premiers-pas', title: 'Surnoms, listes d’amis et anniversaires',
    summary: 'Ranger vos amis et ne plus oublier une date.',
    keywords: ['surnom', 'liste', 'proches', 'anniversaire', 'rappel', 'ami', 'trier'],
    related: ['amis', 'stories'],
    body: `
<h2>Surnoms et listes</h2>
<p>Ouvrez le menu d’un ami, puis <b>Surnom et listes</b>. Vous seul voyez le surnom et les listes. La page Amis peut être filtrée par liste et triée par activité.</p>
<h2>Anniversaires</h2>
<p>Ajoutez le vôtre dans <b>Paramètres → Mon profil</b> et choisissez qui est prévenu. L’année n’est pas demandée. Un serveur peut aussi activer le bot <b>Anniversaires</b>.</p>`,
  },
  {
    slug: 'quetes-parrainage', cat: 'premiers-pas', title: 'Quêtes de la semaine et parrainage',
    summary: 'Trois défis chaque lundi, un effet de profil au choix pour chaque quête finie, et un lien pour inviter vos amis.',
    keywords: ['quête', 'défi', 'xp', 'effet de profil', 'semaine', 'parrainage', 'lien', 'badge'],
    related: ['bot-niveaux', 'amis'],
    body: `
<p>La page <b>Quêtes</b> propose trois défis, les mêmes pour tout le monde, renouvelés chaque lundi. Ils donnent de l’XP et ne comptent jamais le nombre de messages.</p>
<p><b>Chaque quête finie vous offre un effet de profil au choix</b>, parmi 15. Il reste à vous pour toujours. Les quêtes finies auparavant comptent aussi. Choisissez l’effet dans la page Quêtes ou dans <b>Paramètres → Mon profil</b>.</p>
<p>Dans <b>Paramètres → Parrainage</b>, copiez votre lien. Un badge arrive dès l’inscription d’un ami, puis à 5 et 10 amis.</p>`,
  },
  {
    slug: 'mon-lapin', cat: 'personnalisation', title: 'Mon lapin et les autocollants',
    summary: 'Habiller le lapin Zouplin, l’utiliser comme photo et créer vos autocollants.',
    keywords: ['lapin', 'avatar', 'accessoire', 'chapeau', 'lunettes', 'flamme', 'autocollant', 'sticker', 'saison', 'noël'],
    related: ['boutique', 'apparence'],
    body: `
<p>Dans <b>Mon lapin</b>, choisissez sa couleur et ses accessoires, puis <b>Utiliser comme photo de profil</b>. Certains accessoires se gagnent avec les flammes, les quêtes et les saisons.</p>
<h2>Lapin des flammes</h2>
<p>Il grandit avec votre série et s’endort quand elle risque de se perdre dans la journée.</p>
<h2>Vos autocollants</h2>
<p>Dans le sélecteur d’autocollants, cliquez sur <b>Créer</b>, choisissez une photo et découpez-la. Vous pouvez en garder 30, utilisables partout.</p>
<h2>Saisons</h2>
<p>À Noël, à Halloween et en été, un petit décor et des autocollants apparaissent. <b>Couper le décor</b> suffit pour ne plus le voir.</p>`,
  },
  {
    slug: 'trouver-joueurs-date', cat: 'serveurs-salons', title: 'Trouver des joueurs ou une date',
    summary: 'Organiser une partie ou choisir le jour qui convient à tous.',
    keywords: ['joueurs', 'partie', 'coop', 'date', 'sondage', 'disponibilité', 'créneau'],
    related: ['calendrier-evenements', 'creer-des-salons'],
    body: `
<p>Dans un salon, ouvrez le menu « … » de la zone de saisie.</p>
<ul><li><b>Trouver des joueurs</b> : indiquez le jeu, l’heure et le nombre de places. Les personnes inscrites sont prévenues 10 minutes avant.</li><li><b>Trouver une date</b> : proposez plusieurs créneaux. Chacun coche ceux qui lui vont, et Zouplin montre le meilleur.</li></ul>`,
  },
  {
    slug: 'tableur-cartes', cat: 'serveurs-salons', title: 'Tableurs et cartes de révision',
    summary: 'Calculer et réviser à plusieurs dans un salon.',
    keywords: ['tableur', 'tableau', 'somme', 'moyenne', 'csv', 'cartes', 'révision', 'flashcards', 'apprendre'],
    related: ['salons-notes', 'salons-projet'],
    body: `
<h2>Salon tableur</h2>
<p>Les personnes qui peuvent écrire dans le salon modifient les cases, les autres lisent. Une case peut contenir <code>=SOMME(B1:B5)</code>, <code>=MOYENNE</code>, <code>=MIN</code> ou <code>=MAX</code>. L’historique permet de revenir en arrière. Le maximum est de 26 colonnes et 500 lignes.</p>
<h2>Salon de cartes</h2>
<p>Créez un paquet : une question d’un côté, la réponse de l’autre. Une carte ratée revient plus vite, une carte sue revient plus tard. Votre progression n’est visible que par vous.</p>`,
  },
  {
    slug: 'compte-rendu-tache', cat: 'serveurs-salons', title: 'Compte rendu d’appel et tâche depuis un message',
    summary: 'Garder une trace d’une réunion et ne plus perdre une demande.',
    keywords: ['réunion', 'compte', 'rendu', 'note', 'tâche', 'projet', 'message', 'appel'],
    related: ['salons-projet', 'salons-notes'],
    body: `
<h2>Compte rendu</h2>
<p>Dans les réglages d’un salon vocal, activez <b>Comptes rendus de réunion</b> et choisissez le salon de notes. Un bouton apparaît alors dans l’appel. Un bandeau prévient tout le monde que les présences sont notées. Aucun son n’est enregistré.</p>
<h2>Créer une tâche</h2>
<p>Ouvrez le menu d’un message, puis <b>Créer une tâche</b>, et choisissez un salon de projet.</p>`,
  },
  {
    slug: 'raccourcis-clavier', cat: 'personnalisation', title: 'Raccourcis et navigation au clavier',
    summary: 'Changer les raccourcis et tout faire sans souris.',
    keywords: ['raccourci', 'clavier', 'touche', 'ctrl', 'f6', 'navigation'],
    related: ['accessibilite', 'application-pc'],
    body: `
<p>Appuyez sur <kbd>?</kbd> hors de la zone de saisie pour voir toutes les touches.</p>
<ul><li><kbd>Tab</kbd> puis <b>Aller aux messages</b> évite les menus.</li><li><kbd>F6</kbd> passe d’une zone à l’autre.</li><li>Sur un message : <kbd>Haut</kbd> et <kbd>Bas</kbd> pour se déplacer, <kbd>R</kbd> pour répondre, <kbd>E</kbd> pour réagir, <kbd>L</kbd> pour écouter, <kbd>Échap</kbd> pour revenir à la saisie.</li></ul>
<p>Les raccourcis se changent dans <b>Paramètres → Raccourcis clavier</b>. Sur l’application PC, couper le micro et le son marche aussi pendant un jeu, tant que vous êtes en appel.</p>`,
  },
  {
    slug: 'accessibilite', cat: 'personnalisation', title: 'Lecture à voix haute, dictée et police pour la dyslexie',
    summary: 'Lire et écrire autrement dans Zouplin.',
    keywords: ['accessibilité', 'lire', 'voix', 'haute', 'dictée', 'dyslexie', 'police', 'opendyslexic'],
    related: ['raccourcis-clavier', 'apparence'],
    body: `
<p>Tout se trouve dans <b>Paramètres → Accessibilité</b>.</p>
<ul><li><b>Lire les messages à voix haute</b> ajoute un bouton sur chaque message. Zouplin utilise seulement une voix installée sur votre appareil : le texte n’est envoyé à personne.</li><li><b>Dicter un message</b> se trouve dans le menu « … » de la zone de saisie, si le serveur Zouplin sait transcrire. Le son est transcrit puis effacé. Vous relisez le texte avant de l’envoyer.</li><li><b>Police pour la dyslexie</b> utilise OpenDyslexic dans toute l’interface.</li></ul>`,
  },
  {
    slug: 'idees-bugs', cat: 'premiers-pas', title: 'Proposer une idée ou signaler un bug',
    summary: 'Participer à Zouplin.',
    keywords: ['idée', 'vote', 'feuille', 'de', 'route', 'bug', 'problème', 'erreur', 'suggestion', 'visite', 'guidée'],
    related: ['mises-a-jour'],
    body: `
<p>La <a href="/idees">boîte à idées</a> se lit sans compte. Avec un compte, vous pouvez proposer, voter et commenter. L’équipe Zouplin relit chaque idée avant de l’afficher. La feuille de route montre ce qui est prévu, en cours et fait, sans date promise.</p>
<p>Pour un problème, choisissez <b>Signaler un bug</b> dans le menu de votre compte ou dans les paramètres. Les informations de l’appareil ne sont jointes que si vous l’acceptez. Regardez votre capture avant de l’envoyer.</p>
<p><b>Refaire la visite guidée</b> se trouve dans les paramètres.</p>`,
  },
  {
    slug: 'bulles-tablette', cat: 'applications', title: 'Bulles, raccourcis d’icône et tablette (Android)',
    summary: 'Garder une conversation par-dessus les autres applications.',
    keywords: ['bulle', 'android', 'tablette', 'raccourci', 'icône', 'appui', 'long'],
    related: ['application-android', 'notifications-sons'],
    body: `
<p>Ces fonctions demandent la prochaine version Android.</p>
<ul><li><b>Bulles</b> : activez-les dans <b>Paramètres → Notifications</b>. Une conversation masquée n’ouvre jamais de bulle.</li><li><b>Appui long sur l’icône</b> : nouveau message, scanner, ou une conversation récente.</li><li><b>Tablette</b> : la liste et la conversation restent côte à côte.</li></ul>`,
  },
  {
    slug: 'connexion-qr-code', cat: 'securite', title: 'Se connecter avec un QR code et ordinateur prêté',
    summary: 'Ouvrir Zouplin sur un ordinateur avec son téléphone, sans taper son mot de passe.',
    keywords: ['qr code', 'scanner', 'connexion', 'ordinateur', 'prêté', 'emprunté', 'appareil', 'perdu', 'volé', 'effacer'],
    related: ['appareils-connexions', 'cles-d-acces'],
    body: `
<h2>Connecter un ordinateur</h2>
${steps(
  'Sur l’ordinateur, ouvrez la page de connexion de Zouplin : un QR code s’affiche.',
  'Sur votre téléphone, allez dans <b>Paramètres → Appareils &amp; connexions → Scanner un code</b>.',
  'Vérifiez que c’est bien votre ordinateur et que le code affiché est le même, puis acceptez avec votre empreinte ou votre code.',
)}
<p>Vos conversations privées s’ouvrent aussi : le téléphone envoie leur clé, chiffrée pour cet ordinateur seulement. Le code dure 2 minutes et ne sert qu’une fois.</p>
${note('Quelqu’un vous envoie un QR code à scanner ? Refusez. Un vrai code se scanne toujours sur votre propre écran.')}
<h2>Sur un ordinateur prêté</h2>
<p>Cochez <b>Ordinateur prêté</b> avant de vous connecter. Zouplin vous déconnecte après 1 heure et ne garde rien sur la machine. Les fichiers que vous avez enregistrés dans Téléchargements restent : pensez à les supprimer.</p>
<h2>Téléphone perdu ou volé</h2>
<p>Dans <b>Paramètres → Appareils &amp; connexions</b>, choisissez <b>Effacer cet appareil</b>. Il est déconnecté tout de suite, et ce que Zouplin y garde est effacé dès qu’il retrouve du réseau. S’il ne se reconnecte jamais, utilisez aussi « Localiser mon appareil » de Google.</p>`,
  },
  {
    slug: 'code-urgence', cat: 'securite', title: 'Code d’urgence (Android)',
    summary: 'Un second code à donner si quelqu’un vous oblige à ouvrir Zouplin.',
    keywords: ['code', 'urgence', 'verrouillage', 'cacher', 'contrainte', 'android'],
    related: ['connexion-qr-code', 'application-android'],
    body: `
<p>Il demande la prochaine version Android et le verrouillage par code. Réglez-le dans <b>Paramètres → Compte &amp; sécurité → Code d’urgence</b>. Il doit être différent de votre vrai code.</p>
<ul>
  <li><b>Cacher le privé</b> : les conversations privées, les groupes et les amis paraissent vides. Votre vrai code remet tout.</li>
  <li><b>Cacher et effacer</b> : supprime en plus les messages gardés sur ce téléphone.</li>
</ul>
${note('L’empreinte ouvre toujours le vrai Zouplin. Désactivez-la si vous comptez sur le code d’urgence.')}`,
  },
  {
    slug: 'capsule-repetition-relance', cat: 'serveurs-salons', title: 'Capsules, messages répétés et relances',
    summary: 'Écrire maintenant, envoyer ou ouvrir plus tard.',
    keywords: ['capsule', 'temporelle', 'répéter', 'automatique', 'relance', 'relancer', 'brouillon', 'plusieurs messages', 'comparer'],
    related: ['sondages-programmes', 'rappels'],
    body: `
<p>Les trois premières fonctions sont dans le menu « … » de la zone de saisie, ou dans le menu d’un message.</p>
<ul>
  <li><b>Capsule temporelle</b> : un texte ou une photo qui s’ouvre entre 1 heure et 5 ans plus tard. Personne ne peut l’ouvrir avant, pas même vous, mais vous pouvez la supprimer.</li>
  <li><b>Répéter un message</b> : chaque jour, chaque semaine ou chaque mois dans un salon. Il faut gérer les messages ; 10 au maximum par serveur.</li>
  <li><b>Me relancer sans réponse</b> : sur un de vos messages privés. Si la personne répond avant, le rappel disparaît. Elle n’en est pas prévenue.</li>
  <li><b>Choisir plusieurs messages</b> : pour les copier, les transférer ou les supprimer ensemble, 100 au maximum.</li>
  <li><b>Comparer avant et après</b> : avec deux images jointes, un curseur passe de l’une à l’autre.</li>
</ul>
<p>Un message commencé sur un appareil se retrouve sur les autres. En privé, ce brouillon est chiffré.</p>`,
  },
  {
    slug: 'depenses-partagees', cat: 'mp-flammes', title: 'Partager des dépenses',
    summary: 'Qui a payé, qui doit combien, dans une conversation privée.',
    keywords: ['dépense', 'argent', 'remboursement', 'partager', 'euros', 'tricount'],
    related: ['groupes', 'prets'],
    body: `
${steps(
  'Dans une conversation privée, ouvrez <b>Dépenses partagées</b> (menu « … » de la zone de saisie).',
  'Choisissez <b>Ajouter</b>, puis le montant, la personne qui a payé et les personnes concernées.',
  'La liste <b>Pour être quittes</b> montre le moins de remboursements possible.',
)}
<p>Les parts peuvent être égales ou à choisir. Les montants sont chiffrés comme vos messages.</p>
${note('Zouplin fait seulement le calcul. Aucun argent ne passe par l’application.')}`,
  },
  {
    slug: 'prets', cat: 'mp-flammes', title: 'Se souvenir de ce que l’on a prêté',
    summary: 'Une liste de vos prêts, avec un rappel avant le retour.',
    keywords: ['prêt', 'prêter', 'emprunter', 'rendre', 'objet', 'retard'],
    related: ['depenses-partagees', 'rappels'],
    body: `
<p>Ouvrez <b>Paramètres → Prêts</b>. Notez l’objet, la personne, la date du prêt et, si vous voulez, la date de retour.</p>
<p>Si la personne est dans vos amis, elle voit aussi le prêt et reçoit un rappel la veille. <b>Rappeler</b> lui envoie un message gentil, une fois par jour au maximum. Pour quelqu’un qui n’a pas Zouplin, écrivez simplement son nom.</p>`,
  },
  {
    slug: 'question-du-jour', cat: 'mp-flammes', title: 'La question du jour',
    summary: 'Une question par jour, et des réponses qui s’ouvrent ensemble.',
    keywords: ['question', 'jour', 'ami', 'groupe', 'réponse'],
    related: ['flammes', 'groupes'],
    body: `
<p>Dans une conversation privée, activez <b>Question du jour</b> dans le menu « … » de la zone de saisie. Tout le monde la reçoit et peut l’arrêter.</p>
<p>Les réponses s’ouvrent quand tout le monde a répondu. Elles sont chiffrées sur votre appareil.</p>`,
  },
  {
    slug: 'statut-heure', cat: 'personnalisation', title: 'Statuts à heure fixe et heure chez l’autre',
    summary: 'Changer de statut tout seul et savoir quelle heure il est chez vos amis.',
    keywords: ['statut', 'heure', 'fuseau', 'horaire', 'travail', 'sommeil', 'automatique'],
    related: ['ne-pas-deranger-programme', 'profil-et-statut'],
    body: `
<p>Tout est dans <b>Paramètres → Statut et heure</b>.</p>
<ul>
  <li><b>Montrer l’heure qu’il est chez moi</b> : à vos amis, ou à tous ceux à qui vous écrivez. Seule l’heure est visible, jamais la ville.</li>
  <li><b>Statut selon l’heure</b> : par exemple « Au travail », du lundi au vendredi, de 9 h à 17 h. Un statut choisi à la main passe toujours avant.</li>
</ul>
<p>Avant d’écrire à quelqu’un la nuit ou en « Ne pas déranger », Zouplin vous le signale.</p>`,
  },
  {
    slug: 'temps-de-jeu', cat: 'personnalisation', title: 'Compter son temps de jeu et répondre depuis le jeu',
    summary: 'Vos heures de jeu, visibles par vous seul au départ.',
    keywords: ['jeu', 'heures', 'temps', 'overlay', 'répondre', 'alt r'],
    related: ['application-pc', 'confidentialite-donnees'],
    body: `
<h2>Temps de jeu</h2>
<p>Il est éteint au départ et demande l’application PC. Activez-le dans <b>Paramètres → Temps de jeu</b>. Vous êtes seul à le voir, sauf si vous choisissez <b>Mes amis</b>. Un rappel peut vous prévenir après quelques heures. Tout est effacé après 12 mois, ou quand vous voulez.</p>
<h2>Répondre depuis le jeu</h2>
<p>Avec la prochaine version PC, un message privé ou une mention s’affiche 10 secondes pendant une partie. Appuyez sur <kbd>Alt</kbd> + <kbd>R</kbd> pour répondre, puis sur <kbd>Entrée</kbd>. Rien ne s’affiche pendant un partage d’écran.</p>`,
  },
  {
    slug: 'organiser-appel', cat: 'appels', title: 'Organiser un appel : tours, groupes, attente et arrière-plan',
    summary: 'Donner la parole à chacun, faire des petits groupes ou changer d’appareil.',
    keywords: ['tour', 'parole', 'groupe', 'salle', 'attente', 'flou', 'arrière-plan', 'appareil', 'priorité', 'appel'],
    related: ['salons-vocaux', 'reglages-micro', 'activites-en-appel'],
    body: `
<p>Pendant un appel, cliquez sur {{i:users}} <b>Organiser l’appel</b>.</p>
<ul>
  <li><b>Tours de parole</b> : on demande la parole et chacun parle à son tour, avec un temps réglable. Le micro peut se couper à la fin.</li>
  <li><b>Petits groupes</b> : tout le monde est réparti au hasard, puis revient ensemble. La personne qui les a créés peut passer d’un groupe à l’autre et écrire à tous.</li>
  <li><b>Autre appareil</b> : continuez l’appel sur votre téléphone ou un autre ordinateur, sans raccrocher.</li>
  <li><b>Arrière-plan</b> : flou léger, flou fort, décor ou votre propre image.</li>
</ul>
${note('L’arrière-plan est calculé sur votre appareil. La vidéo d’origine n’est jamais envoyée.')}
<h2>Voix prioritaire et salle d’attente</h2>
<p>Si vous gérez les salons, modifiez un salon vocal puis ouvrez <b>Voix prioritaire et salle d’attente</b>. Les autres voix baissent quand un rôle parle, ou chaque personne attend d’être acceptée. En attendant, elle ne voit et n’entend rien.</p>`,
  },
  {
    slug: 'tournois-defis', cat: 'serveurs-salons', title: 'Tournois et défis entre serveurs',
    summary: 'Organiser une compétition, du tirage au gagnant.',
    keywords: ['tournoi', 'compétition', 'poule', 'élimination', 'score', 'équipe', 'défi', 'allié', 'trophée'],
    related: ['activites-en-appel', 'suivre-annonces'],
    body: `
<h2>Créer un tournoi</h2>
<p>Il faut gérer les événements. Dans un salon, ouvrez le menu « … » de la zone de saisie, puis <b>Créer un tournoi</b>. Choisissez 4 à 64 places, seul ou en équipe, élimination directe ou poules puis finale.</p>
<ul>
  <li>Le tirage se fait au début, et chaque match peut avoir son fil.</li>
  <li>Les deux camps donnent le score. S’il est différent, ou si un camp ne répond pas en 24 heures, l’équipe du serveur tranche.</li>
  <li>La personne ou l’équipe gagnante peut recevoir un rôle, pour toujours ou pour quelques jours.</li>
</ul>
<h2>Défi entre serveurs</h2>
<p>Deux serveurs alliés s’affrontent pendant une semaine. Les parties gagnées et les quêtes rapportent des points, 30 au maximum par personne et par jour. Le total tient compte de la taille du serveur, et le gagnant affiche un trophée pendant un mois.</p>`,
  },
  {
    slug: 'formulaires', cat: 'serveurs-salons', title: 'Créer un formulaire',
    summary: 'Poser plusieurs questions et lire les réponses en graphiques.',
    keywords: ['formulaire', 'question', 'questionnaire', 'réponse', 'anonyme', 'csv', 'export'],
    related: ['sondages-programmes', 'candidatures'],
    body: `
${steps(
  'Ouvrez <b>Paramètres du serveur → Formulaires → Nouveau formulaire</b>.',
  'Ajoutez jusqu’à 30 questions : un seul choix, plusieurs choix, note de 1 à 5 ou texte libre.',
  'Regardez l’aperçu, puis publiez-le dans un salon.',
)}
<p>On ne répond qu’une fois. Les résultats s’exportent en CSV. Si le formulaire est anonyme, aucun nom n’est gardé avec les réponses, même dans l’export.</p>
${note('Dès qu’une personne a répondu, les questions et l’anonymat ne peuvent plus changer.')}`,
  },
  {
    slug: 'mode-calme', cat: 'roles-permissions', title: 'Calmer un serveur et outils de modération',
    summary: 'Ralentir, fermer un moment, et préparer ses sanctions.',
    keywords: ['calme', 'ralentir', 'lecture seule', 'fermer', 'raison', 'automod', 'image', 'essayer'],
    related: ['moderation', 'automod', 'sanctions-progressives'],
    body: `
<h2>Mode calme</h2>
<p>Dans le menu du serveur, choisissez <b>Calmer le serveur</b> : un message toutes les 30 secondes, lecture seule, ou tout fermer. Il s’arrête tout seul. Les réglages de chaque salon sont gardés.</p>
<h2>Trois outils pour l’équipe</h2>
<ul>
  <li><b>Raisons préparées</b> : le texte et la sanction se remplissent tout seuls. Tout reste modifiable.</li>
  <li><b>Essayer une phrase</b> : voir si AutoMod la bloquerait. Rien n’est envoyé et personne n’est sanctionné.</li>
  <li><b>Images déjà supprimées</b> : une image retirée par l’équipe est bloquée si elle revient, même réduite. Zouplin garde une empreinte, pas l’image. Les conversations privées ne sont pas concernées.</li>
</ul>`,
  },
  {
    slug: 'agenda-affiche', cat: 'serveurs-salons', title: 'Événements dans son agenda et affiche avec QR code',
    summary: 'Suivre un serveur hors de Zouplin et le faire connaître.',
    keywords: ['agenda', 'calendrier', 'google', 'ics', 'affiche', 'qr code', 'imprimer', 'story'],
    related: ['calendrier-evenements', 'inviter-rejoindre'],
    body: `
<h2>Dans votre agenda</h2>
<p>Dans les événements du serveur, choisissez <b>Mon agenda</b>. Copiez l’adresse dans Google Agenda, ou ouvrez-la directement dans l’agenda de votre appareil. Les événements se mettent à jour seuls, parfois après quelques heures.</p>
${note('Cette adresse est personnelle. Si vous l’avez partagée par erreur, changez-la : l’ancienne ne marchera plus.')}
<h2>Une affiche</h2>
<p>Dans la fenêtre d’invitation, choisissez <b>Créer une affiche avec un QR code</b> : A4, A5 ou story de téléphone, à télécharger, partager ou imprimer. Si vous supprimez l’invitation, l’affiche ne marche plus.</p>`,
  },
  {
    slug: 'mes-fichiers-mon-espace', cat: 'premiers-pas', title: 'Mes fichiers et Mon espace',
    summary: 'Faire de la place et garder des notes pour soi.',
    keywords: ['fichiers', 'place', 'stockage', 'supprimer', 'notes', 'espace', 'personnel'],
    related: ['confidentialite-donnees', 'fichiers-lourds'],
    body: `
<p><b>Paramètres → Mes fichiers</b> montre ce que vous avez envoyé, du plus gros au plus petit ou du plus ancien au plus récent. Supprimer un fichier est définitif pour tout le monde ; le message reste, avec la mention « Fichier supprimé ».</p>
<p><b>Mon espace</b>, en haut de vos conversations, est une discussion visible par vous seul pour vos notes, photos et liens.</p>`,
  },
  {
    slug: 'examen', cat: 'serveurs-salons', title: 'Préparer un examen avec les cartes de révision',
    summary: 'Zouplin répartit les cartes jusqu’à la date.',
    keywords: ['examen', 'révision', 'cartes', 'planning', 'école', 'étude'],
    related: ['tableur-cartes'],
    body: `
<p>Dans un salon de cartes de révision, choisissez <b>Préparer un examen</b>. Donnez la date, les paquets à réviser et vos jours de repos. Zouplin indique combien de cartes revoir chaque jour. Un jour raté ? Elles sont réparties sur les jours qui restent.</p>
<p>Vous seul voyez ce planning.</p>`,
  },
  {
    slug: 'couleurs-signal', cat: 'personnalisation', title: 'Couleurs adaptées et signal visuel',
    summary: 'Mieux distinguer les couleurs et voir les appels sans le son.',
    keywords: ['daltonien', 'daltonisme', 'couleur', 'forme', 'signal', 'lampe', 'sourd', 'malentendant', 'accessibilité'],
    related: ['accessibilite', 'apparence'],
    body: `
<p>Tout se trouve dans <b>Paramètres → Accessibilité</b>.</p>
<ul>
  <li><b>Adapter les couleurs</b> : trois réglages selon les couleurs que vous confondez, avec une intensité.</li>
  <li><b>Ajouter des formes</b> : un signe en plus de la couleur pour les statuts et les messages d’erreur.</li>
  <li><b>Signal visuel</b> : un cadre lumineux autour de Zouplin pour les appels, les messages privés ou les mentions. Il ne clignote jamais plus d’une fois par seconde.</li>
  <li><b>Lampe de l’appareil photo</b> : seulement quand Zouplin est ouvert. Aucune image n’est gardée.</li>
</ul>`,
  },
  {
    slug: 'ameliorer-traduction', cat: 'personnalisation', title: 'Améliorer une traduction',
    summary: 'Proposer un meilleur texte dans votre langue.',
    keywords: ['traduction', 'langue', 'traduire', 'corriger', 'proposer'],
    related: ['idees-bugs'],
    body: `
<p>Si Zouplin n’est pas en français, ouvrez <b>Améliorer une traduction</b> sous le choix de la langue, dans les paramètres. Choisissez la phrase, écrivez la vôtre et envoyez. Vous pouvez aussi voter pour une proposition.</p>
<p>L’équipe Zouplin relit avant tout changement. Une proposition acceptée s’affiche pour tout le monde sans attendre une nouvelle version, et vous recevez un badge.</p>`,
  },
];

// ================================================================== Annonces / notes de version (du plus récent au plus ancien)
export const ANNONCES = [
  {
    id: '2027-01-02-minecraft-bordures', date: '2 janvier 2027', tag: 'Web', title: 'Panneau Minecraft, bordures de carte et règles claires',
    summary: 'Votre serveur Minecraft dans Zouplin, quatre bordures animées pour votre profil et des textes légaux faciles à lire.',
    body: `<ul>
  <li><b>Panneau Minecraft</b> : <a href="/aide/a/panneau-minecraft.html">reliez un serveur Paper, Spigot ou Purpur</a> hébergé n’importe où. Joueurs, carte, chat relié, statistiques, alertes et console.</li>
  <li><b>Compte Minecraft</b> : <a href="/aide/a/compte-minecraft.html">reliez votre pseudo</a> pour écrire sous votre nom et recevoir le rôle « Joueur ».</li>
  <li><b>Bordures de carte</b> : <a href="/aide/a/profil-et-statut.html">givre, racines, courant et récif</a> entourent votre profil. Elles sont gratuites pour tout le monde.</li>
  <li><b>Textes légaux</b> : <a href="/legal/confidentialite.html">confidentialité</a>, <a href="/legal/conditions.html">conditions</a>, <a href="/legal/regles.html">règles</a> et <a href="/legal/mentions.html">mentions légales</a>. Il faut avoir 15 ans ou plus pour s’inscrire.</li>
  <li><b>Signalements</b> : la personne qui signale reçoit maintenant une réponse de l’équipe.</li>
  <li><b>Vie privée</b> : l’historique de connexion et les adresses IP sont effacés après 12 mois.</li>
</ul>`,
  },
  {
    id: '2026-12-31-tout-pour-tous', date: '31 décembre 2026', tag: 'Web, PC et Android', title: 'Zouplin+ disparaît, ses avantages sont pour tout le monde',
    summary: 'Fichiers de 500 Mo, partage en 4K et profil par serveur pour tous, des effets de profil à gagner avec les quêtes et un nouveau badge.',
    body: `<ul>
  <li><b>Fin de Zouplin+</b> : <a href="/aide/a/fichiers-lourds.html">fichiers jusqu’à 500 Mo</a>, partage d’écran jusqu’à la 4K, <a href="/aide/a/profil-par-serveur.html">profil par serveur</a>, 10 profils, cadres, rappels sans limite et bouclier de flamme mensuel pour tout le monde.</li>
  <li><b>Effets de profil</b> : <a href="/aide/a/quetes-parrainage.html">chaque quête finie en offre un au choix</a>. Vos quêtes déjà finies comptent.</li>
  <li><b>Boosts</b> : <a href="/aide/a/boosts-serveur.html">un boost gratuit par personne</a>, qui fait monter un serveur sur la page d’accueil. Flamme, effets, dégradés et lien court sont ouverts à tous les serveurs.</li>
  <li><b>Badge Testeur</b> : pour les personnes inscrites avant cette mise à jour. Merci d’avoir essayé Zouplin si tôt.</li>
  <li><b>Badge Soutien</b> : pour les personnes qui aident le projet. Il ne donne aucun avantage.</li>
  <li><b>Import Discord</b> : <a href="/aide/a/import-discord.html">un lien de modèle</a> suffit pour recopier les rôles et les salons.</li>
</ul>`,
  },
  {
    id: '2026-12-31-quarante-nouveautes', date: '31 décembre 2026', tag: 'Web, PC et Android', title: 'Tournois, tours de parole, capsules, échecs, connexion par QR code',
    summary: 'Quarante et une nouveautés pour vos appels, vos serveurs et vos amis.',
    body: `<ul>
  <li><b>Sécurité</b> : <a href="/aide/a/connexion-qr-code.html">connexion par QR code, ordinateur prêté et appareil perdu</a>, <a href="/aide/a/code-urgence.html">code d’urgence</a>.</li>
  <li><b>Messages</b> : <a href="/aide/a/capsule-repetition-relance.html">capsules, messages répétés, relances, brouillons partagés</a>, <a href="/aide/a/mes-fichiers-mon-espace.html">Mes fichiers et Mon espace</a>.</li>
  <li><b>Appels</b> : <a href="/aide/a/organiser-appel.html">tours de parole, petits groupes, salle d’attente, flou et changement d’appareil</a>, <a href="/aide/a/activites-en-appel.html">échecs, bataille navale, petit bac et loup-garou</a>.</li>
  <li><b>Serveurs</b> : <a href="/aide/a/tournois-defis.html">tournois et défis</a>, <a href="/aide/a/formulaires.html">formulaires</a>, <a href="/aide/a/mode-calme.html">mode calme et outils de modération</a>, <a href="/aide/a/agenda-affiche.html">agenda et affiche</a>.</li>
  <li><b>Amis</b> : <a href="/aide/a/depenses-partagees.html">dépenses</a>, <a href="/aide/a/prets.html">prêts</a>, <a href="/aide/a/question-du-jour.html">question du jour</a>, <a href="/aide/a/statut-heure.html">statuts à heure fixe</a>.</li>
  <li><b>Jeu et études</b> : <a href="/aide/a/temps-de-jeu.html">temps de jeu</a>, <a href="/aide/a/examen.html">planning de révision</a>.</li>
  <li><b>Bots</b> : <a href="/aide/a/automatisations.html">galerie d’automatisations</a>, <a href="/aide/a/bot-github.html">GitLab et Codeberg</a>.</li>
  <li><b>Pour tous</b> : <a href="/aide/a/couleurs-signal.html">couleurs adaptées et signal visuel</a>, <a href="/aide/a/ameliorer-traduction.html">améliorer une traduction</a>.</li>
</ul>`,
  },
  {
    id: '2026-12-27-grandes-nouveautes', date: '27 décembre 2026', tag: 'Web, PC et Android', title: 'Stories, lapin à habiller, automatisations, tableurs, allemand et portugais',
    summary: 'La fin des idées choisies : modération, amis, travail, bots, téléphone, aide et accessibilité.',
    body: `<ul>
  <li><b>Modération</b> : <a href="/aide/a/signalements-serveur.html">file de signalements et planning</a>, <a href="/aide/a/sanctions-progressives.html">sanctions progressives, quarantaine et contestation</a>.</li>
  <li><b>Amis</b> : <a href="/aide/a/stories.html">stories</a>, <a href="/aide/a/listes-surnoms.html">listes, surnoms et anniversaires</a>, <a href="/aide/a/quetes-parrainage.html">quêtes et parrainage</a>, <a href="/aide/a/trouver-joueurs-date.html">trouver des joueurs ou une date</a>.</li>
  <li><b>Lapin</b> : <a href="/aide/a/mon-lapin.html">accessoires, autocollants et saisons</a>.</li>
  <li><b>Travail</b> : <a href="/aide/a/tableur-cartes.html">tableurs et cartes de révision</a>, <a href="/aide/a/compte-rendu-tache.html">comptes rendus et tâches</a>.</li>
  <li><b>Bots</b> : <a href="/aide/a/automatisations.html">automatisations</a>, <a href="/aide/a/economie-serveur.html">économie</a>, kits Python et JavaScript, journal des webhooks.</li>
  <li><b>Pour tous</b> : <a href="/aide/a/raccourcis-clavier.html">raccourcis au choix</a>, <a href="/aide/a/accessibilite.html">lecture à voix haute, dictée et police pour la dyslexie</a>, allemand et portugais, <a href="/aide/a/idees-bugs.html">boîte à idées</a>.</li>
</ul>`,
  },
  {
    id: '2026-12-27-serveurs', date: '27 décembre 2026', tag: 'Web, PC et Android', title: 'Avis, sauvegarde du serveur, salons saisonniers et aperçu d’un rôle',
    summary: 'Cinq nouveautés pour choisir un serveur et gérer le vôtre.',
    body: `<ul>
  <li><b><a href="/aide/a/avis-serveur.html">Avis</a></b> : notez un serveur de 1 à 5 étoiles après 7 jours. La note s’affiche dans Découvrir, la vitrine et la page publique.</li>
  <li><b><a href="/aide/a/sauvegarde-serveur.html">Sauvegarde</a></b> : une copie chaque semaine, et la restauration de ce qui manque sans rien supprimer.</li>
  <li><b><a href="/aide/a/salon-saisonnier.html">Salon saisonnier</a></b> : ouvert entre deux dates, puis caché avec ses messages.</li>
  <li><b><a href="/aide/a/voir-comme-un-membre.html">Voir comme un membre</a></b> : vérifiez ce qu’un rôle voit et peut faire.</li>
  <li><b><a href="/aide/a/inviter-rejoindre.html">Statistiques des invitations</a></b> : qui a invité qui, et qui est resté.</li>
</ul>`,
  },
  {
    id: '2026-12-26-serveurs', date: '26 décembre 2026', tag: 'Web, PC et Android', title: 'Pages publiques, candidatures, galerie et serveurs alliés',
    summary: 'Huit nouveautés pour présenter votre serveur et organiser votre équipe.',
    body: `<ul>
  <li><b><a href="/aide/a/page-publique.html">Page publique</a></b> : présentez votre serveur à une adresse simple, lisible sans compte, et retrouvez les autres dans la <a href="/server">vitrine</a>.</li>
  <li><b><a href="/aide/a/candidatures.html">Candidatures</a></b> : un formulaire pour entrer ou pour obtenir un rôle.</li>
  <li><b><a href="/aide/a/salon-galerie.html">Salon galerie</a></b> : photos et vidéos en mosaïque.</li>
  <li><b><a href="/aide/a/salon-compteur.html">Bots Compteurs et Comptage</a></b> : membres, boosts ou flamme affichés dans la liste des salons, et un salon où l’on compte ensemble.</li>
  <li><b><a href="/aide/a/roles-temporaires-automatiques.html">Rôles pour une durée et rôles automatiques</a></b> : retirés à la date choisie, ou donnés selon l’ancienneté et les jours actifs.</li>
  <li><b><a href="/aide/a/suivre-annonces.html">Annonces suivies et serveurs alliés</a></b> : recevez les annonces d’autres serveurs dans vos salons.</li>
</ul>`,
  },
  {
    id: '2026-12-26-activites', date: '26 décembre 2026', tag: 'Web, PC et Android', title: 'Activités pendant un appel, écran annoté et sons par personne',
    summary: 'Regardez, écoutez, dessinez et jouez ensemble sans quitter l’appel.',
    body: `<ul>
  <li><b><a href="/aide/a/activites-en-appel.html">Activités</a></b> : vidéo ou musique en commun, tableau blanc, Puissance 4, Morpion, Dessin à deviner et Quiz.</li>
  <li><b><a href="/aide/a/activites-en-appel.html">Écran annoté</a></b> : la personne qui partage choisit qui peut dessiner dessus.</li>
  <li><b><a href="/aide/a/salon-absence.html">Salon d’absence</a></b> : les personnes inactives en vocal y sont déplacées, micro coupé.</li>
  <li><b><a href="/aide/a/sons-par-personne.html">Sons par personne</a></b> : une sonnerie et un son de message différents selon la personne.</li>
  <li><b>Affichage en jeu</b> sur PC, avec la prochaine version de l’application Windows : qui parle, affiché par-dessus votre jeu. Activé de base : pour le couper, ouvrez les options pendant l’appel.</li>
</ul>`,
  },
  {
    id: '2026-12-26-securite', date: '26 décembre 2026', tag: 'Web, PC et Android', title: 'Contacts vérifiés, discussions masquées et alerte de connexion',
    summary: 'Sept nouveautés pour mieux protéger vos messages privés et votre compte.',
    body: `<ul>
  <li><b><a href="/aide/a/mp-chiffres.html">Vérifier un contact</a></b> : comparez un code ou scannez un QR code pour être sûr que personne ne lit vos messages à votre place.</li>
  <li><b>Discussions masquées</b> : une conversation peut disparaître de la liste et ne revenir qu’avec un code.</li>
  <li><b><a href="/aide/a/appareils-connexions.html">Alerte de nouvelle connexion</a></b> : un mail et une notification, avec un bouton « Ce n’est pas moi » qui déconnecte l’appareil inconnu.</li>
  <li><b>Mot de passe déjà volé</b> : Zouplin vous prévient si celui que vous choisissez figure dans une fuite.</li>
  <li><b>Compte en pause</b> : l’équipe peut mettre un compte en pause sans rien supprimer, avec une raison et une date de retour visibles.</li>
  <li><b><a href="/aide/a/application-android.html">Android</a></b>, à partir de la version 0.1.17 : verrouillage de Zouplin par code, empreinte ou visage, et écran protégé contre les captures.</li>
</ul>`,
  },
  {
    id: '2026-12-26-photos-listes-dates', date: '26 décembre 2026', tag: 'Web, PC et Android', title: 'Photo à vue unique, retouche d’image et listes à cocher',
    summary: 'De nouvelles façons d’envoyer des photos, de s’organiser et de retrouver un ancien message.',
    body: `<ul>
  <li><b>Photo à vue unique</b> : en conversation privée ou en groupe, chaque personne ouvre la photo une seule fois, puis elle est effacée du serveur.</li>
  <li><b>Retoucher avant l’envoi</b> : recadrez, dessinez, écrivez ou floutez une zone de votre image.</li>
  <li><b>Listes à cocher</b> : une liste partagée dans la conversation, où l’on voit qui a coché quoi. Tout est expliqué dans <a href="/aide/a/ecrire-des-messages.html">Écrire des messages</a>.</li>
  <li><b>Code et formules</b> : le code s’affiche en couleurs avec un bouton Copier, et les formules s’écrivent entre <code>$$</code>.</li>
  <li><b>Aller à une date</b> : un calendrier pour revenir à un jour précis. Voir <a href="/aide/a/recherche-globale.html">Rechercher</a>.</li>
  <li><b>Serveurs</b> : les <a href="/aide/a/creer-des-salons.html">salons</a> et les étiquettes acceptent les emojis du serveur, et un <a href="/aide/a/creer-des-roles.html">rôle</a> peut avoir une image comme icône.</li>
</ul>`,
  },
  {
    id: '2026-12-26-huit-nouveautes', date: '26 décembre 2026', tag: 'Web, PC et Android', title: 'Clés d’accès, lecture hors ligne et accueil guidé',
    summary: 'Connexion par empreinte, messages lisibles sans Internet, images en spoiler et trois outils pour les serveurs.',
    body: `<ul>
  <li><b><a href="/aide/a/cles-d-acces.html">Clés d’accès</a></b> : connectez-vous avec l’empreinte, le visage ou le code de votre appareil.</li>
  <li><b><a href="/aide/a/hors-ligne.html">Lecture hors ligne</a></b> : vos derniers messages restent lisibles sans Internet, et ceux que vous écrivez partent au retour du réseau.</li>
  <li><b>Images en spoiler</b> : floutez une image ou une vidéo avant de l’envoyer. Voir <a href="/aide/a/ecrire-des-messages.html">Écrire des messages</a>.</li>
  <li><b><a href="/aide/a/accueil-guide.html">Accueil guidé</a></b> : jusqu’à 5 questions pour les nouveaux membres, qui donnent des rôles ou ouvrent des salons.</li>
  <li><b><a href="/aide/a/bot-anti-raid.html">Anti-raid</a></b> : l’équipe est prévenue quand trop de comptes arrivent d’un coup, et décide quoi faire.</li>
  <li><b><a href="/aide/a/bot-tableau-honneur.html">Tableau d’honneur</a></b> : les messages les plus aimés sont affichés dans un salon à part.</li>
  <li><b>Thèmes CSS</b> : de nouvelles variables pour ces écrans, dans le <a href="/docs/css.html">guide CSS</a>.</li>
</ul>`,
  },
  {
    id: '2026-12-26-badges', date: '26 décembre 2026', tag: 'Web, PC et Android', title: 'De nouveaux badges aux couleurs du lapin',
    summary: 'Les 30 badges de profil sont redessinés avec les formes du logo Zouplin.',
    body: `<ul>
  <li><b>Succès, Zouplin+ et équipe</b> : tous les badges ont un nouveau dessin, plus net à côté des noms. En vert, les succès ; en or, les plus difficiles ; en violet, Zouplin+.</li>
  <li><b>Deux nouveaux noms</b> : « Vétéran » (niveau 25) devient <b>Confirmé</b>, et « Oiseau de nuit » devient <b>Lapin de nuit</b>. Les conditions ne changent pas et vous gardez tous vos badges.</li>
  <li><b>Où les voir</b> : dans <b>Paramètres → Niveaux &amp; succès</b>, sur les profils et sur votre carte <a href="/aide/a/carte-de-profil.html">Zouplin Identity</a>.</li>
  <li><b>Thèmes CSS</b> : les couleurs des badges se changent avec les variables <code>--vx-badge-…</code>, décrites dans le <a href="/docs/css.html">guide CSS</a>.</li>
</ul>`,
  },
  {
    id: '2026-12-25-etat-des-services', date: '25 décembre 2026', tag: 'Web', title: 'Une page pour savoir si Zouplin fonctionne',
    summary: 'La page État des services montre en direct ce qui marche, et l’historique des pannes.',
    body: `<ul>
  <li><b><a href="/uptime/">chat.velox-panel.org/uptime</a></b> : le site, l’API, les messages en temps réel, la base de données, les fichiers et les appels vocaux sont contrôlés chaque minute.</li>
  <li><b>Historique</b> : 24 heures ou 90 jours, avec le temps de réponse et la liste des pannes. La page s’ouvre sans compte et s’actualise toute seule.</li>
</ul>`,
  },
  {
    id: '2026-12-25-emojis-feutre', date: '25 décembre 2026', tag: 'Web et Android', title: 'Émojis dessinés au feutre et mot de passe visible',
    summary: 'Les 21 émojis et autocollants Zouplin sont redessinés au feutre, et un œil permet d’afficher le mot de passe.',
    body: `<ul>
  <li><b>Émojis et autocollants</b> : ceux du serveur Zouplin et des packs « Zouplin Classiques » et « Fêtes » ont un nouveau dessin au feutre, plus lisible en petit. Si vous possédez déjà un pack, vous le gardez.</li>
  <li><b>Afficher le mot de passe</b> : un bouton en forme d’œil, à l’inscription, à la connexion et au déverrouillage, montre ou cache ce que vous tapez.</li>
  <li><b>Sur PC</b> : les nouveaux dessins apparaissent tout de suite. L’œil arrive quand vous cliquez sur « Mise à jour prête ».</li>
</ul>`,
  },
  {
    id: '2026-12-25-nouveau-logo', date: '25 décembre 2026', tag: 'PC 0.1.47 · Android 0.1.16', title: 'Nouveau logo : le lapin Zouplin',
    summary: 'Zouplin change de visage : un lapin vert citron remplace le V, avec des émojis et autocollants redessinés.',
    body: `<ul>
  <li><b>Un nouveau logo</b> : les oreilles du lapin forment le V de Zouplin, et sa tête est une bulle de message. Il remplace le V sur le site et dans les applications PC et Android.</li>
  <li><b>Émojis et autocollants</b> : ceux du serveur Zouplin et des packs « Zouplin Classiques » et « Fêtes » sont redessinés. Si vous possédez déjà un pack, vous le gardez, avec les nouveaux dessins.</li>
  <li><b>Serveur Zouplin</b> : nouvelle icône et nouvelle bannière.</li>
  <li><b>Icône sur Windows</b> : si le raccourci ou la barre des tâches montre encore le V, la version 0.1.47 corrige l’icône à son premier démarrage.</li>
</ul>`,
  },
  {
    id: '2026-12-25-velox-identity', date: '25 décembre 2026', tag: 'PC 0.1.45', title: 'Zouplin Identity : votre carte de profil',
    summary: 'Une carte à votre image avec un QR code pour s’ajouter en ami, à enregistrer en PNG ou en GIF animé et à partager partout.',
    body: `<ul>
  <li><b><a href="/aide/a/carte-de-profil.html">Votre carte</a></b> : photo, décoration, bannière et QR code, en deux styles et trois formats. Vous choisissez les couleurs et les informations montrées.</li>
  <li><b>Vos couleurs</b> : cochez « Utiliser mon CSS » et la carte reprend les couleurs de votre CSS personnalisé.</li>
  <li><b>PNG ou GIF</b> : une image fixe, ou un GIF où votre photo et votre bannière animées tournent en boucle.</li>
  <li><b>Discord et autres messageries</b> : votre lien affiche l’image de votre carte.</li>
  <li><b>Ajouter des amis</b> : scannez une carte dans <b>Amis → Scanner</b>, ou montrez un code valable 5 minutes pour vous ajouter en personne, sans demande.</li>
  <li><b>Vie privée</b> : vous pouvez désactiver la carte ou changer de QR code à tout moment. Les personnes bloquées ne peuvent pas vous ajouter avec elle.</li>
</ul>
<p>Votre carte vous attend dans <b>Paramètres → Zouplin Identity</b>. La connexion à d’autres sites avec un compte Zouplin, encore en essai privé, s’appelle maintenant <b>Zouplin Connect</b>.</p>`,
  },
  {
    id: '2026-12-24-android-0-1-15', date: '24 décembre 2026', tag: 'Android 0.1.15', title: 'Le texte des messages dans les notifications Android',
    summary: 'Les notifications Android affichent le contenu des messages, même chiffrés, et Zouplin est plus fluide sur téléphone.',
    body: `<ul>
  <li><b><a href="/aide/a/notifications-sons.html">Notifications</a></b> : le texte du message s’affiche, avec le nom et la photo de la personne. Les messages d’une même conversation se regroupent, et le nom du groupe ou du salon apparaît en titre.</li>
  <li><b><a href="/aide/a/mp-chiffres.html">Chiffrement</a></b> : rien ne change, votre téléphone déchiffre lui-même les messages et le serveur ne peut toujours pas les lire.</li>
  <li><b>Fluidité</b> : écrire, remonter dans les messages et ouvrir le menu demandent moins de travail au téléphone.</li>
  <li><b><a href="/aide/a/mises-a-jour.html">Mises à jour</a></b> : les prochaines versions Android se téléchargeront dans Zouplin ; il suffira de confirmer l’installation.</li>
</ul>
<p>Installez la <a href="/aide/a/application-android.html">version 0.1.15</a> par-dessus l’ancienne, sans la désinstaller, puis ouvrez Zouplin une fois quelques secondes. Le texte peut être caché dans <b>Paramètres → Notifications</b>.</p>`,
  },
  {
    id: '2026-12-24-mises-a-jour', date: '24 décembre 2026', tag: 'PC 0.1.44', title: 'Mises à jour sans réinstaller et thème plus doux',
    summary: 'Zouplin se met à jour avec un simple rechargement, le thème par défaut est moins sombre et l’apparence se choisit à l’inscription.',
    body: `<ul>
  <li><b><a href="/aide/a/mises-a-jour.html">Mises à jour</a></b> : quand le message « Mise à jour prête » s’affiche, un clic suffit et Zouplin se recharge. Vous restez connecté et revenez au salon où vous étiez. Pendant un appel, la mise à jour attend la fin.</li>
  <li><b><a href="/aide/a/apparence.html">Apparence</a></b> : le thème par défaut est maintenant <b>Zouplin Sombre</b>, un gris foncé. Le noir reste disponible sous le nom <b>Zouplin Nuit</b>.</li>
  <li><b>Inscription</b> : les nouveaux inscrits choisissent leur apparence juste après la création du compte.</li>
  <li><b>Corrections</b> : la soundboard n’est plus coupée en haut de l’écran, les cases de la scène ne se superposent plus, les statistiques du serveur et le badge « Officiel » s’affichent correctement.</li>
</ul>
<p>Sur PC, la <a href="/aide/a/application-pc.html">version 0.1.44</a> est la dernière installation à la main. Sous <a href="/aide/a/application-linux.html">Linux</a>, l’interface se recharge aussi ; seule la version AppImage peut réinstaller l’application toute seule.</p>`,
  },
  {
    id: '2026-12-24-communication-projets', date: '24 décembre 2026', tag: 'PC 0.1.43', title: 'Boîte de réception, traduction, texte des vocaux, sondages et projets',
    summary: 'Une boîte de réception unique, la traduction des messages, le texte des vocaux, des sondages plus complets, des salons de projet et de notes.',
    body: `<ul>
  <li><b><a href="/aide/a/boite-de-reception.html">Boîte de réception</a></b> : mentions, réponses, invitations et demandes de contact au même endroit ; invitez directement un ami sur un serveur.</li>
  <li><b><a href="/aide/a/traduction-vocaux.html">Traduction et texte des vocaux</a></b> : à la demande ou automatiquement, sur le serveur Zouplin, sans service extérieur.</li>
  <li><b><a href="/aide/a/discussions.html">Discussions</a></b> : ouvertes à droite du salon, avec une fermeture automatique au choix.</li>
  <li><b><a href="/aide/a/sondages-programmes.html">Sondages et messages programmés</a></b> : vote public ou anonyme, date de fermeture, résultats cachés jusqu’au vote ; un message programmé se modifie jusqu’à son envoi.</li>
  <li><b><a href="/aide/a/salons-projet.html">Salons de projet</a></b> : tableau de tâches avec responsables, priorités, dates limites et rappels.</li>
  <li><b><a href="/aide/a/salons-notes.html">Salons de notes</a></b> : documents Markdown à plusieurs, avec liens, commentaires et historique.</li>
  <li><b><a href="/aide/a/partage-ecran.html">Partage d’écran</a></b> : le son des streams est joué, et une nouvelle fenêtre règle la source et la qualité.</li>
  <li><b>Téléphone</b> : les emojis prennent la place du clavier, avec vos serveurs en bas ; le bouton du menu refonctionne avec un fond d’écran ; les tuiles vocales ne se chevauchent plus.</li>
  <li><b>Thèmes</b> : presque tout le design se règle en CSS, voir le <a href="/docs/css.html">guide CSS</a>.</li>
  <li><b>Sécurité</b> : sécurité et vie privée renforcées après un audit complet.</li>
</ul>
<p>Sur PC, la mise à jour est obligatoire : l’application la propose au lancement.</p>`,
  },
  {
    id: '2026-12-12-bots-avances', date: '12 décembre 2026', tag: 'Développeurs', title: 'Bots : formulaires, menus « Applications », vocal et annuaire',
    summary: 'Les bots ouvrent des formulaires, répondent au clic droit, diffusent du son en vocal ; un annuaire des bots arrive dans Découvrir.',
    body: `<ul>
  <li><b>Formulaires</b> : un bot peut vous ouvrir une fenêtre de saisie (ticket, candidature, signalement).</li>
  <li><b>Clic droit → Applications</b> : actions des bots sur un message ou un membre (traduire, signaler…).</li>
  <li><b>Messages éphémères avec boutons</b>, affichés dans le salon avec « Seul vous pouvez voir ce message ».</li>
  <li><b>Bots en vocal</b> : musique ou radio dans un salon vocal, avec un volume rien que pour vous ; un modérateur peut couper le son.</li>
  <li><b>Découvrir → Bots</b> : annuaire des bots publics, ajout en un clic ; badge <b>BOT ✓</b> pour les bots vérifiés par l’équipe.</li>
  <li>Pour les développeurs : commandes par serveur et par permission, réactions et événements par webhook, en-têtes de débit, statistiques, bouton « Tester mon bot » et <a href="/docs/bots.html#sdk">bibliothèques officielles JavaScript et Python</a>.</li>
</ul>`,
  },
  {
    id: '2026-12-12-api-bots', date: '12 décembre 2026', tag: 'Développeurs', title: 'API des bots : cartes, mises à jour au clic et messages privés',
    summary: 'Les bots peuvent afficher des cartes (embeds), modifier leur message après un clic, écrire en privé et répondre plus souvent.',
    body: `<ul>
  <li><b>Cartes (embeds)</b> : titre, description, couleur, champs, image et pied de carte, jusqu’à 3 par message.</li>
  <li><b>Réponse « update »</b> : après un clic, le bot met à jour le message du bouton (compteur de votes, boutons désactivés).</li>
  <li><b>Menus à choix multiples</b> : pastilles à cocher et bouton Valider.</li>
  <li><b>Messages privés</b> avec un bot (non chiffrés, signalé dans la conversation).</li>
  <li>Les serveurs du bot arrivent dès la connexion, l’anti-spam est adapté aux bots, et le secret de signature des interactions se copie dans « Mes bots ».</li>
  <li><a href="/docs/bots.html">Documentation de l’API</a> entièrement revue, avec un exemple complet testé.</li>
</ul>`,
  },
  {
    id: '2026-12-11-grande-mise-a-jour', date: '11 décembre 2026', tag: 'Nouveau', title: 'Grande mise à jour : scènes, AutoMod, bots, boutique…',
    summary: 'Plus de vingt nouveautés : rappels, recherche globale, scènes, soundboard, AutoMod, statistiques, API des bots, galerie de thèmes, boutique et application Linux.',
    body: `<ul>
  <li><b>Messages</b> : <a href="/aide/a/rappels.html">rappels</a>, <a href="/aide/a/recherche-globale.html">recherche dans tous ses messages</a>, <a href="/aide/a/etiquettes-fils.html">étiquettes des fils</a>, <a href="/aide/a/calendrier-evenements.html">calendrier et export .ics</a>.</li>
  <li><b>Vocal</b> : <a href="/aide/a/scenes.html">salons scène</a>, <a href="/aide/a/soundboard.html">soundboard</a>, <a href="/aide/a/appuyer-pour-parler.html">appuyer pour parler</a>, <a href="/aide/a/salons-temporaires.html">salons temporaires</a>.</li>
  <li><b>Modération</b> : <a href="/aide/a/automod.html">AutoMod</a>, <a href="/aide/a/verification-entree.html">vérification à l’entrée</a>, <a href="/aide/a/dossier-moderation.html">dossier de modération et /warn</a>.</li>
  <li><b>Serveurs</b> : <a href="/aide/a/modeles-serveur.html">modèles</a>, <a href="/aide/a/statistiques-serveur.html">statistiques</a>.</li>
  <li><b>Social</b> : <a href="/aide/a/notes-utilisateurs.html">notes sur un profil</a>, <a href="/aide/a/ne-pas-deranger-programme.html">« Ne pas déranger » programmé</a>, <a href="/aide/a/application-android.html">widget Android</a> (application 0.1.12).</li>
  <li><b>Développeurs</b> : <a href="/aide/a/bots-developpeurs.html">créez vos bots</a> avec commandes /slash, boutons et menus ; <a href="/aide/a/galerie-themes.html">galerie de thèmes</a>.</li>
  <li><b>Zouplin+</b> : <a href="/aide/a/fichiers-lourds.html">fichiers jusqu’à 500 Mo</a>, partage d’écran 1080p 60, <a href="/aide/a/profil-par-serveur.html">profil par serveur</a>, bouclier de flamme mensuel, rappels illimités.</li>
  <li><b><a href="/aide/a/boutique.html">Boutique</a></b> : cadres, effets, packs d’autocollants et boucliers, offerts par l’équipe.</li>
</ul>`,
  },
  {
    id: '2026-12-11-grades-audit', date: '11 décembre 2026', tag: 'Bots · Modération', title: 'Grades, rôle d’arrivée et nouveau journal d’audit',
    summary: '/rankup et /derank avec durée, un rôle donné à chaque nouveau membre, un journal d’audit enfin lisible et des remerciements de boost.',
    body: `<ul>
  <li><b>Bot Grades</b> : une échelle de rôles (Modérateur test → Modérateur → Administrateur…). <code>/rankup @pseudo</code> et <code>/derank @pseudo</code> font monter ou descendre d’un grade, pour toujours ou pour une durée (<code>1j</code>, <code>1d</code>, <code>12h</code>…). Voir <a href="/aide/a/bot-grades.html">Bot Grades</a>.</li>
  <li><b>Rôle d’arrivée</b> : un rôle donné automatiquement à chaque nouveau membre. Voir <a href="/aide/a/bot-role-arrivee.html">Rôle d’arrivée</a>.</li>
  <li><b>Journal d’audit</b> : entrées groupées par jour, phrases claires, rôles ajoutés et retirés, filtres et recherche. Voir <a href="/aide/a/journal-audit.html">Lire le journal d’audit</a>.</li>
  <li><b>Remerciements de boost</b> : un message de remerciement dans le salon de votre choix à chaque boost. Voir <a href="/aide/a/bot-remerciements-boost.html">Remerciements de boost</a>.</li>
  <li><b>Administration</b> : les boosts utilisés et utilisables de chaque compte.</li>
</ul>`,
  },
  {
    id: '2026-12-09-notifications-dossiers', date: '9 décembre 2026', tag: 'Android 0.1.10', title: 'Notifications au choix et dossiers de serveurs',
    summary: 'Choisissez vos notifications par serveur, salon et message privé, et rangez vos serveurs dans des dossiers.',
    body: `<ul>
  <li><b>Notifications au choix</b> : pour chaque serveur, salon et message privé, <b>Tous les messages</b>, <b>Mentions uniquement</b> ou <b>Aucune</b>, avec ou sans son. Clic droit → <b>Notifications…</b>, ou la cloche en haut d’un salon. Voir <a href="/aide/a/notifications-sons.html">Notifications et sons</a>.</li>
  <li><b>Dossiers de serveurs</b> : appui long pour déplacer un serveur, posez-le sur un autre pour créer un dossier, glissez-le hors du dossier ouvert pour l’en sortir. Voir <a href="/aide/a/dossiers-serveurs.html">Ranger ses serveurs</a>.</li>
  <li><b>Mobile</b> : le son des nouveaux messages est de retour.</li>
  <li><b>Android 0.1.10</b> : les réglages de notification s’appliquent aussi application fermée.</li>
  <li><b>Thèmes CSS</b> : le <a href="/docs/css.html#classes">guide CSS</a> liste les nouvelles classes (dossiers, cloche barrée, fenêtre Notifications) et un exemple pour les colorer.</li>
</ul>`,
  },
  {
    id: '2026-12-09-studio', date: '9 décembre 2026', tag: 'PC 0.1.24 · Android 0.1.9', title: 'Nouvelle interface Studio, galerie et tri des messages',
    summary: 'Nouveau design, non-lus bien visibles, tri des messages par type et galerie photo sur Android.',
    body: `<ul>
  <li><b>Nouvelle interface « Studio »</b> : design noir et blanc retravaillé, nouvelle police des titres, onglets des serveurs plus lisibles.</li>
  <li><b>Non-lus</b> : un salon non lu a une barre à gauche, un fond éclairci, son nom en gras et un point à droite ; une mention affiche un badge rouge <b>@n</b> (salon, onglet du serveur, messages privés). Ils s’affichent tout de suite, même dans un serveur pas encore ouvert.</li>
  <li><b>Tri des messages</b> : la loupe d’un salon propose des filtres <b>Médias, GIF, Liens, Fichiers, Vocaux, Actions, Sondages</b>, aussi dans les messages privés chiffrés.</li>
  <li><b>Android 0.1.9</b> : le bouton <b>+</b> ouvre votre galerie (accès demandé une seule fois), avec jusqu’à 10 photos ou vidéos à la fois ; <b>Envoyer un fichier</b> dans le menu <b>…</b> ; envoi d’images plus fiable.</li>
  <li><b>Correctifs</b> : réactions, noms de serveur trop longs qui cachaient la mention.</li>
</ul>`,
  },
  {
    id: '2026-12-08-centre-aide', date: '8 décembre 2026', tag: 'Nouveau', title: "Le centre d'aide Zouplin est en ligne",
    summary: 'Tutoriels pas à pas, documentation et notes de version, accessibles sans connexion.',
    body: `<p>Retrouvez ici des tutoriels illustrés pour toutes les fonctionnalités (serveurs, rôles, bots, appels, flammes, 2FA, thèmes, applications), la documentation CSS et l’historique des versions. Le centre d’aide s’ouvre depuis <b>Paramètres → Centre d’aide</b> ou le menu de votre avatar.</p>`,
  },
  {
    id: '2026-12-08-securite', date: '8 décembre 2026', tag: 'Sécurité', title: '17 correctifs de sécurité',
    summary: 'Un audit complet de Zouplin a été mené : 17 correctifs sont en ligne, sans action de votre part.',
    body: `<p>Un audit de sécurité de Zouplin a été réalisé et ses 17 correctifs sont déployés. Aucune action n’est nécessaire de votre côté. Principaux changements :</p>
<ul>
  <li><b>Double authentification</b> : une 2FA active ne peut plus être remplacée sans être désactivée (mot de passe + code), et les essais de codes sont limités par compte.</li>
  <li><b>Salons et rôles</b> : modifier un salon ou ses permissions se vérifie dans le salon lui-même ; les menus de rôles et les récompenses du bot Niveaux ne peuvent proposer que des rôles inférieurs au vôtre, jamais un rôle de modération.</li>
  <li><b>Vocal</b> : retrait automatique d’un salon vocal en cas d’expulsion, de bannissement ou de perte d’accès ; les permissions Parler et Vidéo sont appliquées ; la présence dans les salons privés n’est visible que de ceux qui les voient.</li>
  <li><b>Exclusion temporaire</b> conservée si le membre quitte puis revient sur le serveur.</li>
  <li><b>Tickets, transcriptions et signalements</b> réservés aux personnes concernées et aux membres actuels du serveur.</li>
  <li><b>Pièces jointes chiffrées</b> et couleurs de rôle mieux contrôlées ; adresse IP des connexions mieux vérifiée derrière le proxy.</li>
</ul>`,
  },
  {
    id: '2026-12-08-pc-0-1-21', date: '8 décembre 2026', tag: 'PC 0.1.21', title: 'Micro mémorisé et appels plus rapides',
    summary: 'Le micro choisi est retenu et n’est plus remplacé automatiquement ; les appels s’ouvrent instantanément.',
    body: `<ul>
  <li>Le micro choisi est retenu (par son nom si son identifiant change) et Zouplin ne bascule plus de lui-même sur un autre micro.</li>
  <li>Appels : ouverture instantanée, icône d’état de connexion, caméra plus réactive, vérification du micro en arrière-plan.</li>
  <li>Message « a commencé un appel » avec un bouton <b>Rejoindre</b>, et retour facile dans un appel en cours.</li>
  <li>Mentions de rôle (<code>@rôle</code>) : les membres du rôle sont notifiés, avec une couleur et une suggestion à la saisie.</li>
  <li>Liste des membres : les rôles passent à la ligne au lieu de déborder sur le nom.</li>
</ul>`,
  },
  {
    id: '2026-12-08-themes-fond', date: '8 décembre 2026', tag: 'Web', title: "Fonds d'écran et thèmes créés par IA",
    summary: 'Image, GIF ou vidéo en fond d’écran, et instructions pour faire écrire un thème par une IA.',
    body: `<ul>
  <li>Fond d’écran image, GIF ou vidéo (<code>--wallpaper</code>), envoyé depuis les paramètres, avec réglages d’assombrissement, de flou et d’opacité des panneaux.</li>
  <li>Les variables du CSS personnalisé remplacent celles du thème choisi.</li>
  <li>Nouvelle page <a href="/docs/ia.html">Créer un thème avec une IA</a> (Claude, ChatGPT, Gemini…).</li>
  <li>Flammes : caméra affichée immédiatement et en plein écran sur mobile.</li>
  <li>Messages : <b>Réagir</b> dans le menu {{i:ellipsis}}.</li>
</ul>`,
  },
  {
    id: '2026-12-08-0-1-16', date: '8 décembre 2026', tag: 'Android 0.1.8', title: 'Permissions par salon, répondre en glissant',
    summary: 'Permissions par salon, compteur des fils en direct, réponse par glissement sur mobile.',
    body: `<ul>
  <li><b>Permissions par salon</b> : rendre un salon privé ou ajuster un rôle dans un seul salon.</li>
  <li>Compteur des fils de discussion mis à jour en direct.</li>
  <li>Sur mobile, glissez un message vers la gauche pour y répondre.</li>
  <li>Transfert de messages et améliorations des bots.</li>
</ul>`,
  },
  {
    id: '2026-12-07-moderation', date: '7 décembre 2026', tag: 'Web', title: 'Commandes de modération et emojis',
    summary: '/ban, /kick, /timeout, /purge ; emojis de tous vos serveurs et drapeaux ; messages programmés améliorés.',
    body: `<ul>
  <li>Nouvelles commandes <code>/ban</code>, <code>/unban</code>, <code>/kick</code>, <code>/timeout</code>, <code>/untimeout</code> et <code>/purge</code>, avec exclusion temporaire appliquée par le serveur.</li>
  <li>Emojis : drapeaux et emojis de tous vos serveurs, y compris en message privé.</li>
  <li>Bouton pour rendre une action (<code>/calin</code>, <code>/bisou</code>…) ; GIF de commandes en favoris.</li>
  <li>Messages programmés : le texte chiffré est déchiffré à l’affichage.</li>
  <li>Changement rapide de compte depuis le menu de l’avatar.</li>
</ul>`,
  },
  {
    id: '2026-12-07-bots', date: '7 décembre 2026', tag: 'Nouveau', title: 'Bots intégrés : niveaux, tickets et giveaways',
    summary: 'Les serveurs peuvent activer des bots prêts à l’emploi, et le guide CSS est publié.',
    body: `<ul>
  <li>Bots <a href="/aide/a/bot-niveaux.html">Niveaux</a>, <a href="/aide/a/bot-tickets.html">Tickets</a> (avec transcriptions) et <a href="/aide/a/bot-giveaway.html">Giveaway</a>.</li>
  <li>Dossier de signalement pour l’équipe de modération.</li>
  <li>Plusieurs langues d’interface et commandes d’action (<code>/calin</code>…).</li>
  <li>Changement de @, mentions en <code>@pseudo</code>, rôles par clic droit et depuis le profil.</li>
  <li>Publication du <a href="/docs/css.html">guide CSS</a> et onglet <b>Mises à jour</b>.</li>
</ul>`,
  },
  {
    id: '2026-12-07-appels', date: '7 décembre 2026', tag: 'Web', title: 'Appels plein écran et volume par personne',
    summary: 'Appels plein écran et fenêtre flottante, volume de 0 à 400 % par personne, favoris de GIF.',
    body: `<ul>
  <li>Appels en plein écran et en fenêtre flottante, appels croisés et anti-écho.</li>
  <li>Volume réglable par personne, de 0 à 400 %.</li>
  <li>Option pour masquer le contenu des notifications.</li>
  <li>GIF favoris, y compris en conversation chiffrée (liste chiffrée pour vous seul).</li>
  <li>Profils personnalisés.</li>
</ul>`,
  },
  {
    id: '2026-12-07-lancement', date: '7 décembre 2026', tag: 'Lancement', title: 'Bienvenue sur Zouplin',
    summary: 'Lancement de Zouplin : site web, application Windows et application Android.',
    body: `<p>Zouplin ouvre ses portes : serveurs, salons, rôles, messages privés chiffrés de bout en bout, appels vocaux et vidéo, réactions, et des applications pour Windows et Android. Bienvenue !</p>`,
  },
];
