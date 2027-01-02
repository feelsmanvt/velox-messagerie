import type { FriendList, StoryGroup } from './social';
import { create } from 'zustand';
import { api } from './api';
import { readSaved, withQueue } from './offline';

export type User = {
  id: number;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
  banner_url?: string | null;
  bio?: string;
  accent_color?: string | null;
  frame?: string;
  profile_effect?: string;
  card_border?: string;
  style?: { name?: { colors: string[]; angle?: number }; bg?: { colors: string[]; angle?: number }; font?: string; glow?: boolean };
  custom_status_text?: string | null;
  custom_status_emoji?: string | null;
  activity?: any;
  xp?: number;
  level?: number;
  title?: string;
  is_owner?: boolean;
  achievements?: string[];
  presence?: string;
  created_at?: string;
  [k: string]: any;
};
export type Message = {
  id: number;
  channel_id: number;
  author_id: number | null;
  author?: User | null;
  content: string;
  encrypted: boolean;
  kind: string;
  reply_to_id?: number | null;
  reply_to?: any;
  attachments: any[];
  mentions: number[];
  poll?: any;
  checklist?: any;
  view_once?: any;
  /** Capsule temporelle : `key` n'arrive qu'à l'ouverture. */
  capsule?: { open_at: string; opened_at: string | null; key?: string | null; files: number } | null;
  sticker?: any;
  thread?: any;
  pinned: boolean;
  edited_at?: string | null;
  expires_at?: string | null;
  created_at: string;
  reactions: { emoji: string; count: number; me: boolean }[];
  webhook?: { id: number; name: string; avatar_url?: string | null; source?: string; server_id?: number; also?: string[]; github?: any; /** Jeu relié : sorte de ligne, joueur. */ mc?: { kind: string; uuid?: string; player?: string } } | null;
  bookmarked?: boolean;
  nonce?: string | null;
  pending?: boolean;
  failed?: string;
  /** Écrit sans réseau, envoyé à son retour. */
  queued?: boolean;
};
export type Channel = { id: number; kind: string; name: string; topic?: string; server_id?: number | null; category_id?: number | null; position?: number; [k: string]: any };
export type ServerFlame = { count: number; best: number; today: string; lit_today: boolean; posters_today: number; threshold: number; shields_left: number; shields_per_month: number };
export type ServerPayload = { server: any; categories: any[]; channels: Channel[]; roles: any[]; emojis: any[]; me: any; permissions: number; read_states: Record<string, number>; flame?: ServerFlame | null; applications?: { forms: { id: number; title: string }[]; review: boolean; pending: number } | null; quarantine?: { channel_id: number | null; reason: string; since: string; actor: any } | null; calm?: { mode: 'slow' | 'read' | 'closed'; except: number[]; message: string; by: number | null; until: string } | null; trophies?: { against: string; until: string }[]; duel?: boolean };
/** Salons sans messages : une note, un projet, un tableur, des cartes ou un panneau Minecraft. */
export const NO_CHAT = ['note', 'project', 'sheet', 'cards', 'minecraft'];

export type Route =
  | { view: 'home'; channelId?: number; /** Équipe : discussion avec un compte en pause. */ pause?: number; /** Page de l'accueil autre que « Amis ». */ page?: 'quests' | 'hare' }
  | { view: 'server'; serverId: number; channelId?: number; /** Tournoi ou défi ouvert à la place du salon. */ page?: 'tournament' | 'duel'; pageId?: number }
  | { view: 'discover' }
  | { view: 'admin' };
export type Notif = { id: number; kind: string; data: any; read: boolean; created_at: string; actor?: User | null };
export type VoiceParticipant = { user_id: number; state: { muted: boolean; deafened: boolean; video: boolean; screen: boolean } };

type Store = {
  me: User | null;
  config: any;
  route: Route;
  threadId: number | null;
  servers: Record<number, ServerPayload>;
  serverList: any[];
  privateChannels: any[];
  messages: Record<number, Message[]>;
  hasMore: Record<number, boolean>;
  /** Conversations affichées à une ancienne date : il manque les messages les plus récents. */
  past: Record<number, boolean>;
  users: Record<number, User>;
  presences: Record<number, string>;
  typing: Record<number, Record<number, number>>;
  voiceStates: Record<number, VoiceParticipant[]>;
  flames: Record<number, any>;
  notifications: Notif[];
  /** Mentions reçues par salon de serveur (identifiants de messages), pour le badge « @n ». */
  pings: Record<number, number[]>;
  announcements: any[];
  members: Record<number, any[]>;
  maintenance: { enabled: boolean; message: string } | null;
  e2eeLocked: boolean;
  /** Serveur injoignable depuis `at` : on lit ce qui est gardé sur l'appareil. */
  offline: { at: number } | null;
  /** Conversations relues depuis l'appareil : date de leur enregistrement. */
  savedAt: Record<number, number>;
  /** Aperçu d'un serveur avec un seul rôle (« Voir comme un membre »). */
  preview: { serverId: number; roleId: number } | null;
  modal: { type: string; props?: any } | null;
  toast: { text: string; kind?: 'error' | 'ok'; top?: boolean } | null;
  rightPanel: 'members' | 'pins' | 'threads' | 'search' | 'events' | 'flame' | null;
  readReceipts: Record<number, Record<string, number>>;
  incomingCall: any | null;
  /** Discussions masquées affichées : leur code vient d'être tapé. */
  maskedOpen: boolean;
  /** Compte mis en pause par l'équipe Zouplin. */
  paused: { reason: string; until: string | null; contact?: string | null } | null;
  /** Équipe Zouplin : discussions ouvertes avec des comptes en pause. */
  pauseChats: any[];
  /** Listes d'amis et surnoms privés : connus de moi seul. */
  friendLists: FriendList[];
  privateNames: Record<string, string>;
  /** Stories encore visibles, la mienne d'abord, et amis dont c'est l'anniversaire. */
  stories: StoryGroup[];
  birthdays: number[];
  threadInfo: Record<number, any>;
  /** Commandes des bots par serveur (slash, message, user), pour l'autocomplétion et les menus « Applications ». */
  appCmds: Record<number, any[]>;
  set: (p: Partial<Store>) => void;
};

// Valeurs vides stables : un sélecteur Zustand ne doit jamais renvoyer un nouvel objet à chaque appel
// (sinon React re-rend en boucle : « Maximum update depth exceeded »).
export const EMPTY_ARR: any[] = [];
export const EMPTY_OBJ: Record<string, any> = {};

export const useStore = create<Store>((set) => ({
  me: null,
  config: null,
  route: { view: 'home' },
  maskedOpen: false,
  paused: null,
  pauseChats: [],
  friendLists: [],
  privateNames: {},
  stories: [],
  birthdays: [],
  threadId: null,
  servers: {},
  serverList: [],
  privateChannels: [],
  messages: {},
  hasMore: {},
  past: {},
  users: {},
  presences: {},
  typing: {},
  voiceStates: {},
  flames: {},
  notifications: [],
  pings: {},
  announcements: [],
  members: {},
  maintenance: null,
  e2eeLocked: false,
  offline: null,
  savedAt: {},
  preview: null,
  modal: null,
  toast: null,
  rightPanel: 'members',
  readReceipts: {},
  incomingCall: null,
  threadInfo: {},
  appCmds: {},
  set: (p) => set(p),
}));

export const S = () => useStore.getState();
export const setS = (p: Partial<Store>) => useStore.setState(p);

let toastTimer: number | undefined;
/** `top` : affiché en haut de l'écran (pour ne pas cacher les boutons d'un appel en bas). */
export function toast(text: string, kind: 'error' | 'ok' = 'ok', opts: { top?: boolean; ms?: number } = {}) {
  setS({ toast: { text, kind, top: opts.top } });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => setS({ toast: null }), opts.ms ?? 4000);
}
export const openModal = (type: string, props?: any) => setS({ modal: { type, props } });
export const closeModal = () => setS({ modal: null });

export function navigate(route: Route) {
  setS({ route, threadId: null });
}

// ------------------------------------------------------------------ Utilisateurs

const pendingUsers = new Map<number, Promise<User | null>>();
export function cacheUsers(list: (User | null | undefined)[]) {
  const users = { ...S().users };
  let changed = false;
  for (const u of list) {
    if (u && u.id) {
      users[u.id] = { ...users[u.id], ...u };
      changed = true;
    }
  }
  if (changed) setS({ users });
}
export function getUser(id: number): User | undefined {
  const u = S().users[id];
  if (!u && id > 0 && !pendingUsers.has(id)) {
    const p = api<User>('/users/' + id)
      .then((u) => {
        cacheUsers([u]);
        return u;
      })
      .catch(() => null);
    pendingUsers.set(id, p);
  }
  return u;
}
/** Nom affiché : le surnom privé donné par la personne connectée passe avant tout. */
export const displayName = (u?: User | null) => (u ? S().privateNames[u.id] || u.display_name || u.username || 'Utilisateur' : 'Utilisateur inconnu');

// ------------------------------------------------------------------ Salons

export function findChannel(id: number): Channel | undefined {
  const st = S();
  for (const sp of Object.values(st.servers)) {
    const c = sp.channels.find((c) => c.id === id);
    if (c) return c;
  }
  return st.privateChannels.find((c) => c.id === id);
}

export function currentChannelId(): number | undefined {
  const st = S();
  if (st.threadId) return st.threadId;
  const r = st.route;
  return r.view === 'server' || r.view === 'home' ? r.channelId : undefined;
}

/** Écran assez large pour afficher une discussion à côté de son salon. */
export const SIDE_THREAD = '(min-width: 1100px)';

/** Ce salon (ou cette discussion) est-il affiché en ce moment ? */
export function isViewing(id: number): boolean {
  const st = S();
  if (st.threadId === id) return true;
  const r = st.route;
  return (r.view === 'server' || r.view === 'home') && !r.page && r.channelId === id && (!st.threadId || window.matchMedia(SIDE_THREAD).matches);
}

export function upsertMessage(m: Message) {
  const all = S().messages;
  const list = all[m.channel_id];
  if (!list) return;
  const idx = list.findIndex((x) => x.id === m.id || (m.nonce && x.nonce === m.nonce));
  const next = [...list];
  if (idx >= 0) next[idx] = { ...next[idx], ...m, pending: false, queued: !!m.queued };
  else if (S().past[m.channel_id]) return; // ancienne date affichée : il arrivera avec les messages récents
  else next.push(m);
  setS({ messages: { ...all, [m.channel_id]: next } });
}

export function patchMessage(channelId: number, id: number, patch: Partial<Message> | ((m: Message) => Partial<Message>)) {
  const all = S().messages;
  const list = all[channelId];
  if (!list) return;
  setS({
    messages: {
      ...all,
      [channelId]: list.map((m) => (m.id === id ? { ...m, ...(typeof patch === 'function' ? patch(m) : patch) } : m)),
    },
  });
}

export function removeMessage(channelId: number, id: number) {
  const all = S().messages;
  const list = all[channelId];
  if (!list) return;
  setS({ messages: { ...all, [channelId]: list.filter((m) => m.id !== id) } });
}

export async function loadMessages(channelId: number, before?: number) {
  const q = before ? `?before=${before}&limit=50` : '?limit=50';
  let list: Message[];
  try {
    list = await api<Message[]>(`/channels/${channelId}/messages${q}`);
  } catch (e: any) {
    // Sans réseau : les derniers messages gardés sur l'appareil.
    const saved = e?.status === 0 && !before && !S().messages[channelId]?.length ? await readSaved(channelId) : null;
    if (!saved) throw e;
    setS({ messages: { ...S().messages, [channelId]: withQueue(channelId, saved.list) }, hasMore: { ...S().hasMore, [channelId]: false }, savedAt: { ...S().savedAt, [channelId]: saved.at } });
    return;
  }
  cacheUsers(list.map((m) => m.author));
  const all = S().messages;
  const prev = before ? all[channelId] ?? [] : [];
  setS({
    messages: { ...all, [channelId]: withQueue(channelId, [...list, ...prev]) },
    hasMore: { ...S().hasMore, [channelId]: list.length === 50 },
    ...(before ? {} : { past: { ...S().past, [channelId]: false } }),
  });
}

/** Ouvre le salon puis va au message, même ancien. */
export async function goToMessage(channelId: number, messageId: number) {
  const server = Object.values(S().servers).find((x: any) => x.channels.some((c: any) => c.id === channelId)) as any;
  if (!server) return toast('Ce message n’est plus accessible', 'error');
  navigate({ view: 'server', serverId: server.server.id, channelId });
  await new Promise((r) => setTimeout(r, 400));
  window.dispatchEvent(new CustomEvent('velox:jump', { detail: { channelId, messageId } }));
}

/** « Aller à une date » : affiche les messages à partir de cet instant (secondes). Renvoie la date du
 *  message trouvé, ou null s'il n'y en a pas. */
export async function jumpToDate(channelId: number, ts: number): Promise<string | null> {
  const at = await api<{ id: number; created_at: string } | null>(`/channels/${channelId}/at?ts=${ts}`);
  if (!at) return null;
  const list = await api<Message[]>(`/channels/${channelId}/messages?around=${at.id}&limit=50`);
  cacheUsers(list.map((m) => m.author));
  const after = list.filter((m) => m.id > at.id).length;
  const past = after === 25;
  setS({
    messages: { ...S().messages, [channelId]: past ? list : withQueue(channelId, list) },
    hasMore: { ...S().hasMore, [channelId]: list.length - after === 25 },
    past: { ...S().past, [channelId]: past },
  });
  window.dispatchEvent(new CustomEvent('velox:jump', { detail: { channelId, messageId: at.id, top: true } }));
  return at.created_at;
}

/** Ancienne date affichée : charge la suite, jusqu'à rejoindre les messages récents. */
export async function loadNewer(channelId: number) {
  const last = (S().messages[channelId] ?? []).filter((m) => m.id > 0).at(-1);
  if (!last || !S().past[channelId]) return;
  const list = await api<Message[]>(`/channels/${channelId}/messages?after=${last.id}&limit=50`);
  if (!S().past[channelId]) return; // revenu aux messages récents entre-temps
  cacheUsers(list.map((m) => m.author));
  const cur = S().messages[channelId] ?? [];
  const known = new Set(cur.map((m) => m.id));
  const next = [...cur, ...list.filter((m) => !known.has(m.id))];
  const past = list.length === 50;
  setS({ messages: { ...S().messages, [channelId]: past ? next : withQueue(channelId, next) }, past: { ...S().past, [channelId]: past } });
}

/** Rouvre un salon déjà chargé : récupère les derniers messages (ceux reçus sans événement
 *  temps réel, par exemple après une coupure) et les fusionne avec ceux déjà affichés. */
export async function refreshLatestMessages(channelId: number) {
  if (S().past[channelId]) return;
  const list = await api<Message[]>(`/channels/${channelId}/messages?limit=50`);
  if (!list.length) return;
  cacheUsers(list.map((m) => m.author));
  const cur = S().messages[channelId] ?? [];
  const first = list[0].id;
  const older = cur.filter((m) => m.id > 0 && m.id < first);
  const pending = cur.filter((m) => m.id < 0);
  setS({ messages: { ...S().messages, [channelId]: [...older, ...list, ...pending] } });
}

export async function refreshServer(id: number) {
  try {
    const p = await api<ServerPayload>('/servers/' + id);
    setS({ servers: { ...S().servers, [id]: p } });
  } catch {
    /* plus membre */
  }
}

export async function refreshPrivateChannels() {
  const list = await api<any[]>('/channels');
  cacheUsers(list.flatMap((c) => c.members ?? []));
  setS({ privateChannels: list });
}

export async function refreshServerList() {
  const list = await api<any[]>('/servers');
  setS({ serverList: list });
}

export async function loadMembers(serverId: number) {
  const list = await api<any[]>(`/servers/${serverId}/members`);
  cacheUsers(list);
  setS({ members: { ...S().members, [serverId]: list } });
}

/** Droits du rôle prévisualisé, à la place des siens (branché par lib/preview). */
let permView: ((serverId: number, channelId?: number) => number) | null = null;
export const setPermView = (f: typeof permView) => { permView = f; };

export function hasPerm(serverId: number | null | undefined, flag: number, channelId?: number | null): boolean {
  if (!serverId) return true;
  const sp = S().servers[serverId];
  if (permView && sp && S().preview?.serverId === serverId) return (permView(serverId, channelId ? S().threadInfo[channelId]?.parent ?? channelId : undefined) & flag) === flag;
  // Permissions propres au salon (dérogations) ; un fil suit son salon parent.
  if (channelId && sp) {
    const parent = S().threadInfo[channelId]?.parent ?? channelId;
    const ch: any = sp.channels.find((c: any) => c.id === parent) ?? sp.channels.find((c: any) => c.id === channelId);
    if (typeof ch?.permissions === 'number') return (ch.permissions & flag) === flag;
  }
  return !!sp && (sp.permissions & flag) === flag;
}

export const PERMS = {
  VIEW_CHANNELS: 1 << 0,
  SEND_MESSAGES: 1 << 1,
  MANAGE_MESSAGES: 1 << 2,
  MANAGE_CHANNELS: 1 << 3,
  MANAGE_ROLES: 1 << 4,
  KICK_MEMBERS: 1 << 5,
  BAN_MEMBERS: 1 << 6,
  ADMINISTRATOR: 1 << 7,
  MENTION_EVERYONE: 1 << 8,
  ATTACH_FILES: 1 << 9,
  CONNECT: 1 << 10,
  SPEAK: 1 << 11,
  VIDEO: 1 << 12,
  MANAGE_SERVER: 1 << 13,
  VIEW_AUDIT_LOG: 1 << 14,
  MANAGE_EVENTS: 1 << 15,
  MANAGE_EMOJIS: 1 << 16,
  ADD_REACTIONS: 1 << 17,
  CREATE_THREADS: 1 << 18,
  PIN_MESSAGES: 1 << 19,
  CREATE_INVITES: 1 << 20,
  MANAGE_NICKNAMES: 1 << 21,
  CREATE_NOTES: 1 << 22,
  EDIT_NOTES: 1 << 23,
  COMMENT_NOTES: 1 << 24,
  DELETE_NOTES: 1 << 25,
  MANAGE_NOTES: 1 << 26,
  CREATE_TASKS: 1 << 27,
  EDIT_TASKS: 1 << 28,
  MANAGE_PROJECTS: 1 << 29,
};
export const PERM_LABELS: [keyof typeof PERMS, string][] = [
  ['ADMINISTRATOR', 'Administrateur (toutes les permissions)'],
  ['VIEW_CHANNELS', 'Voir les salons'],
  ['SEND_MESSAGES', 'Envoyer des messages'],
  ['ATTACH_FILES', 'Joindre des fichiers'],
  ['ADD_REACTIONS', 'Ajouter des réactions'],
  ['CREATE_THREADS', 'Créer des fils'],
  ['MENTION_EVERYONE', 'Mentionner @everyone'],
  ['CONNECT', 'Se connecter aux salons vocaux'],
  ['SPEAK', 'Parler'],
  ['VIDEO', 'Caméra et partage d\'écran'],
  ['CREATE_INVITES', 'Créer des invitations'],
  ['MANAGE_MESSAGES', 'Gérer les messages'],
  ['PIN_MESSAGES', 'Épingler des messages'],
  ['MANAGE_NICKNAMES', 'Gérer les pseudos'],
  ['KICK_MEMBERS', 'Expulser des membres'],
  ['BAN_MEMBERS', 'Bannir des membres'],
  ['MANAGE_CHANNELS', 'Gérer les salons'],
  ['MANAGE_ROLES', 'Gérer les rôles'],
  ['MANAGE_EMOJIS', 'Gérer emojis et autocollants'],
  ['MANAGE_EVENTS', 'Gérer les événements'],
  ['VIEW_AUDIT_LOG', 'Voir le journal d\'audit'],
  ['MANAGE_SERVER', 'Gérer le serveur'],
  ['CREATE_NOTES', 'Notes : créer'],
  ['EDIT_NOTES', 'Notes : modifier'],
  ['COMMENT_NOTES', 'Notes : commenter'],
  ['DELETE_NOTES', 'Notes : supprimer'],
  ['MANAGE_NOTES', 'Notes : gérer (tags, dossiers, commentaires)'],
  ['CREATE_TASKS', 'Projets : créer des tâches'],
  ['EDIT_TASKS', 'Projets : modifier toutes les tâches'],
  ['MANAGE_PROJECTS', 'Projets : gérer (colonnes, suppression des tâches)'],
];
