# Passerelle temps réel Zouplin (WebSocket)

Point d'entrée : `wss://<domaine>/api/ws` (en développement `ws://localhost:5173/api/ws` via le proxy Vite).

## Trames

| Sens | Format |
|---|---|
| Client → serveur | `{ "op": "NOM", "d": { … } }` |
| Serveur → client | `{ "t": "NOM", "d": { … } }` |

## Authentification

1. Le client ouvre la connexion **sans aucun jeton dans l'URL**.
2. Première trame obligatoire (dans les 10 s) :
   `{ "op": "IDENTIFY", "d": { "token": "<jeton de session>" } }`
3. Le serveur répond `READY` :
   `{ user, session_id, presences, voice_states, maintenance }`
4. Un jeton invalide, révoqué ou un compte banni ferme la connexion (`INVALID_SESSION`).

### Connexion d'arrière-plan (Android)

`{ "op": "IDENTIFY", "d": { "token": "…", "background": true } }` ouvre une connexion légère utilisée
par le service Android quand l'application est fermée :

* elle ne compte pas comme « en ligne » (présence, nombre de connectés) et ne quitte pas le vocal ;
* `READY` ne contient que `{ user, session_id, background: true }` ;
* seul `PING` est accepté ;
* elle ne reçoit que `NOTIFICATION`, `CALL_RING`, `CALL_DECLINED`, `SETTINGS_UPDATE`, `INVALID_SESSION`,
  les `MESSAGE_CREATE` privés (sans `server_id`, d'un autre auteur) et `PRESENCE_UPDATE` de soi-même.

Le client envoie `PING` toutes les 25 s ; le serveur répond `PONG` (mesure de latence).
Reconnexion : backoff exponentiel plafonné à 30 s.

## Opérations client → serveur

| op | d | Rôle |
|---|---|---|
| `IDENTIFY` | `{ token }` | Authentification |
| `PING` | `{}` | Maintien de connexion |
| `PRESENCE` | `{ status: online\|idle\|dnd\|invisible }` | Statut de présence |
| `TYPING` | `{ channel_id }` | Indicateur d'écriture |
| `VOICE_JOIN` | `{ channel_id, video? }` | Rejoindre un salon vocal / démarrer un appel privé |
| `VOICE_LEAVE` | `{}` | Quitter le vocal |
| `VOICE_STATE` | `{ muted, deafened, video, screen }` | État micro / caméra / écran |
| `VOICE_SIGNAL` | `{ to, data }` | Signalisation WebRTC (SDP / ICE) : relayée à un pair du même salon, ou adressée au SFU si `to = 0` |
| `CALL_DECLINE` | `{ channel_id }` | Refuser un appel entrant |

## Événements serveur → client

| t | Contenu |
|---|---|
| `READY` | Session prête (voir ci-dessus) |
| `MESSAGE_CREATE` / `MESSAGE_UPDATE` | Message hydraté (auteur, pièces jointes, réactions…) |
| `MESSAGE_DELETE` | `{ channel_id, id }` |
| `REACTION_ADD` / `REACTION_REMOVE` | `{ channel_id, message_id, emoji, user_id }` |
| `POLL_UPDATE` | Sondage mis à jour |
| `TYPING_START` | `{ channel_id, user_id }` |
| `READ_RECEIPT` | `{ channel_id, user_id, message_id }` |
| `PRESENCE_UPDATE` | `{ user_id, status }` |
| `USER_UPDATE`, `USER_KEY_UPDATE`, `SETTINGS_UPDATE`, `LEVEL_UP` | Profil, clé publique E2EE, paramètres synchronisés, niveau |
| `SERVER_CREATE` / `SERVER_UPDATE` / `SERVER_DELETE` | Serveurs |
| `MEMBER_JOIN` / `MEMBER_LEAVE` / `MEMBER_UPDATE` | Membres |
| `CHANNEL_CREATE` / `CHANNEL_UPDATE` / `CHANNEL_DELETE`, `THREAD_CREATE` | Salons et fils |
| `FLAME_UPDATE` | État d'une flamme (compteur, membres, échéance, gel) |
| `NOTIFICATION` | Notification persistante |
| `VOICE_JOINED` | `{ channel_id, participants, ice_servers, mode: "mesh"\|"sfu" }` |
| `VOICE_STATE_UPDATE` | `{ channel_id, user_id, state, joined }` |
| `VOICE_SIGNAL` | `{ from, channel_id, data }` |
| `VOICE_ERROR` | `{ message }` |
| `CALL_RING` / `CALL_DECLINED` | Appel privé entrant / refusé |
| `ANNOUNCEMENT` / `ANNOUNCEMENT_END` | Annonces globales de l'Owner |
| `MAINTENANCE` | `{ enabled, message }` |
| `VERSIONS_UPDATE` | Versions minimales des clients |
| `RELATIONSHIP_UPDATE` | Amis / demandes / blocages modifiés |
| `EVENT_UPDATE` | Événement de serveur |
| `ADMIN_REPORT` | (Owner uniquement) nouveau signalement |

## Vocal : maillage ou SFU

* **`mesh`** (DM et groupes) : une `RTCPeerConnection` par participant, « perfect negotiation »
  (le pair d'identifiant le plus petit est courtois). Le média ne passe jamais par le serveur.
* **`sfu`** (salons vocaux de serveurs) : une seule connexion vers le serveur, pair `0`.
  Le client est toujours courtois, le serveur impoli. Le client publie ses pistes (micro,
  caméra, écran) ; le serveur renégocie pour lui ajouter / retirer les pistes des autres.
  Chaque flux relayé a pour identifiant `u<id utilisateur>~<flux d'origine>`. Le serveur
  demande une image clé (PLI) toutes les 3 s et relaie les PLI/FIR des abonnés.
  Transport : un seul port UDP multiplexé (`SFU_UDP_PORT`, 50000 par défaut).

`ice_servers` contient les STUN configurés et, si `TURN_URLS` / `TURN_SECRET` sont définis,
des identifiants TURN temporaires (12 h) au format « TURN REST API » :
`username = "<expiration>:<id utilisateur>"`, `credential = base64(HMAC-SHA1(TURN_SECRET, username))`.

## Notifications Web Push

| Méthode | Route | Rôle |
|---|---|---|
| `GET` | `/api/push/vapid-key` | `{ public_key }` (clé VAPID P-256, base64url) |
| `POST` | `/api/me/push` | `{ endpoint, keys: { p256dh, auth } }` — abonne ce navigateur à la session courante |
| `DELETE` | `/api/me/push` | `{ endpoint }` — désabonne |
| `POST` | `/api/me/push/test` | Notification de test vers tous les navigateurs abonnés, même avec un onglet ouvert → `{ sent, removed, errors }` |

Le serveur ne pousse qu'aux utilisateurs **sans aucune connexion de premier plan** (chiffrement
RFC 8291 `aes128gcm`, VAPID RFC 8292). Charge utile : `{ title, body, kind, channel_id, server_id, tag }`.
Le contenu chiffré de bout en bout n'est jamais envoyé ; l'aperçu n'est inclus que si l'utilisateur
a activé « Aperçu du contenu ». Seuls les services de push connus sont acceptés (anti-SSRF) ;
un abonnement expiré (404 / 410) est supprimé. Une session révoquée ne reçoit plus aucune notification.

## Chiffrement de bout en bout (DM et groupes)

Le serveur ne reçoit que des enveloppes opaques :

```json
{ "v": 1, "alg": "ECDH-P256+AES-256-GCM", "sender": 42, "iv": "…", "ct": "…",
  "keys": { "42": { "iv": "…", "k": "…" }, "57": { "iv": "…", "k": "…" } } }
```

* Une clé AES-256 aléatoire par message, enveloppée pour chaque destinataire via ECDH P-256.
* La clé privée de l'utilisateur est chiffrée côté client (PBKDF2-SHA256, 310 000 itérations, puis AES-GCM) avant stockage serveur ; sur l'appareil, elle est conservée dans IndexedDB comme `CryptoKey` non extractible.
* Les fichiers sont chiffrés séparément (clé et IV propres, transmis dans l'enveloppe).
* Les mentions sont fournies en clair par le client (liste d'identifiants) pour permettre les notifications, sans révéler le texte.
