// Lecture hors ligne : les 100 derniers messages des 30 conversations les plus récentes sont gardés
// sur l'appareil, et les messages écrits sans réseau partent à son retour.
//
// Les messages privés sont gardés tels que le serveur les donne : chiffrés. Ils s'ouvrent avec la clé
// de l'appareil. Un message privé en attente est chiffré pour soi seul, puis rechiffré pour ses
// destinataires au moment de l'envoi. Tout est effacé à la déconnexion du compte.
import { api, clientKind, getToken, mediaUrl } from './api';
import { savedAccounts } from './accounts';
import { borrowedUntil } from './borrow';
import { decoy } from './decoy';
import { decryptPayload, encryptPayload } from './crypto';
import { cacheUsers, setS, useStore, type Message } from './store';

const S = () => useStore.getState();
const CHANNELS = 30;
const PER_CHANNEL = 100;
const IMG_CACHE = 'velox-offline-img';
const SHELL_CACHE = 'velox-shell';
const IMG_MAX = 200 * 1024 * 1024;

export type OfflinePrefs = { on: boolean; images: boolean };
export function offlinePrefs(): OfflinePrefs {
  // Ordinateur prêté : rien n'est gardé.
  if (borrowedUntil()) return { on: false, images: false };
  try {
    const v = JSON.parse(localStorage.getItem('velox.offline') ?? '{}');
    return { on: v.on !== false, images: v.images === true };
  } catch {
    return { on: true, images: false };
  }
}

/** Sur Android, l'application garde elle-même les images et l'interface (OfflineImages.kt). */
type Native = { offlineKeep(path: string): void; offlineBytes(): string; offlineClear(): void };
const native = (): Native | null => {
  const b = (window as any).VeloxAndroid;
  return typeof b?.offlineKeep === 'function' ? b : null;
};
/** Site : images et ouverture sans réseau par le service worker. L'application PC a déjà son interface. */
const workerSupported = () => clientKind() === 'web' && 'serviceWorker' in navigator && window.isSecureContext && 'caches' in window;

export const imagesSupported = () => !!native() || workerSupported();

// ------------------------------------------------------------------ Base locale

type Saved = { uid: number; id: number; at: number; last: number; list: Message[] };
export type Queued = { uid: number; nonce: string; channel: number; at: number; /** Texte, ou enveloppe chiffrée pour soi. */ body: string; encrypted: boolean; reply?: any; expires?: number | null };

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((ok, no) => {
    const r = indexedDB.open('velox-offline', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('state');
      r.result.createObjectStore('messages', { keyPath: ['uid', 'id'] });
      r.result.createObjectStore('queue', { keyPath: 'nonce' });
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { dbp = null; no(r.error); };
  }));
}
async function run<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode);
    const r = f(t.objectStore(store));
    t.oncomplete = () => ok(r?.result as T);
    t.onerror = t.onabort = () => no(t.error);
  });
}
const range = (uid: number) => IDBKeyRange.bound([uid, 0], [uid, Number.MAX_SAFE_INTEGER]);
const allSaved = (uid: number) => run<Saved[]>('messages', 'readonly', (s) => s.getAll(range(uid))).catch(() => [] as Saved[]);

/** Compte de la session en cours, connu même sans réseau. */
const currentUid = () => S().me?.id ?? savedAccounts().find((a) => a.token === getToken())?.id ?? 0;

// ------------------------------------------------------------------ Enregistrer

/** Rien d'éphémère ni d'envoi en cours ne reste sur l'appareil. */
const keepable = (m: Message) => m.id > 0 && !m.expires_at && !m.pending && !m.failed && !(m as any).ephemeral_id;

async function saveChannel(uid: number, id: number, list: Message[]) {
  const keep = list.filter(keepable).slice(-PER_CHANNEL);
  await run('messages', 'readwrite', (s) => { s.put({ uid, id, at: Date.now(), last: keep[keep.length - 1]?.id ?? 0, list: keep } satisfies Saved); });
  void saveImages(keep);
}

/** Aperçu du compte : serveurs, conversations et personnes, pour rouvrir Zouplin sans réseau. */
async function saveState(uid: number) {
  const st = S();
  if (decoy || !st.me || st.me.id !== uid || !Object.keys(st.servers).length && !st.privateChannels.length) return;
  const users = Object.fromEntries(Object.entries(st.users).slice(-1500));
  await run('state', 'readwrite', (s) => {
    s.put({ at: Date.now(), me: st.me, config: st.config, servers: st.servers, serverList: st.serverList, privateChannels: st.privateChannels, users }, uid);
  });
}

const dirty = new Set<number>();
let timer = 0;
function schedule() {
  if (timer) return;
  timer = window.setTimeout(() => {
    timer = 0;
    const uid = S().me?.id;
    if (!uid || !offlinePrefs().on || S().offline) return dirty.clear();
    const ids = [...dirty];
    dirty.clear();
    void (async () => {
      for (const id of ids) {
        // Compte changé entre-temps : ses messages ne sont pas rangés sous un autre compte.
        if (S().me?.id !== uid) return;
        const list = S().past[id] ? null : S().messages[id]; // ancienne date affichée : pas les derniers messages
        if (list) await saveChannel(uid, id, list);
      }
      if (S().me?.id === uid) await saveState(uid);
      await prune(uid);
    })().catch(() => {});
  }, 3000);
}

/** Garde les 30 conversations les plus récentes, et oublie celles qu'on ne peut plus voir. */
async function prune(uid: number) {
  const all = await allSaved(uid);
  const st = S();
  if (st.me?.id !== uid || st.offline) return;
  // Serveurs pas encore tous chargés : on ne juge pas de l'accès.
  const ready = st.serverList.length > 0 && st.serverList.every((s) => st.servers[s.id]);
  if (decoy) return;
  const visible = new Set<number>([...st.privateChannels.map((c) => c.id), ...Object.values(st.servers).flatMap((s) => s.channels.map((c) => c.id))]);
  const mine = all.filter((x) => !ready || visible.has(x.id) || !!st.threadInfo[x.id]).sort((a, b) => b.last - a.last);
  const keep = new Set(mine.slice(0, CHANNELS).map((x) => x.id));
  const drop = all.filter((x) => !keep.has(x.id));
  if (drop.length) await run('messages', 'readwrite', (s) => { for (const x of drop) s.delete([uid, x.id]); });
}

/** Une fois connecté : complète les 30 conversations les plus récentes, doucement. */
async function prefetch() {
  const uid = S().me?.id;
  if (!uid || !offlinePrefs().on || (navigator as any).connection?.saveData) return;
  const st = S();
  const list = [...st.privateChannels, ...Object.values(st.servers).flatMap((s) => s.channels.filter((c) => c.kind === 'text' || c.kind === 'announcement'))]
    .filter((c: any) => c.last_message_id)
    .sort((a: any, b: any) => b.last_message_id - a.last_message_id)
    .slice(0, CHANNELS);
  const have = new Map((await allSaved(uid)).map((x) => [x.id, x]));
  for (const c of list as any[]) {
    const old = have.get(c.id);
    // Déjà à jour, et vérifié il y a moins de 6 h (un ancien message a pu être supprimé depuis).
    if (old && old.last >= c.last_message_id && old.list.length >= Math.min(PER_CHANNEL, 50) && Date.now() - old.at < 6 * 3600_000) continue;
    if (S().me?.id !== uid || S().offline || !offlinePrefs().on) return;
    try {
      await saveChannel(uid, c.id, await api<Message[]>(`/channels/${c.id}/messages?limit=${PER_CHANNEL}`));
    } catch (e: any) {
      if (e?.status === 0 || e?.status === 429) return;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  if (S().me?.id !== uid) return;
  await saveState(uid);
  await prune(uid);
}

/** Message supprimé : il part aussi de l'appareil. */
export async function forgetMessage(channel: number, id: number) {
  const uid = S().me?.id;
  if (!uid) return;
  const s = await run<Saved | undefined>('messages', 'readonly', (x) => x.get([uid, channel])).catch(() => undefined);
  if (s?.list.some((m) => m.id === id)) await run('messages', 'readwrite', (x) => { x.put({ ...s, list: s.list.filter((m) => m.id !== id) }); });
}

// ------------------------------------------------------------------ Images et interface

async function saveImages(list: Message[]) {
  if (!offlinePrefs().images) return;
  const own = native();
  if (own) {
    for (const m of list.slice(-30)) for (const a of m.attachments ?? []) if (String(a.url).startsWith('/media/') && (a.encrypted || String(a.mime).startsWith('image/'))) own.offlineKeep(a.url);
    return;
  }
  if (!workerSupported()) return;
  const net = (navigator as any).connection;
  // « Seulement en Wi-Fi » : réseau mobile connu ou économie de données → rien n'est téléchargé.
  if (net && (net.saveData || net.type === 'cellular')) return;
  const c = await caches.open(IMG_CACHE);
  let used = await imageBytes();
  for (const m of list.slice(-30).reverse()) {
    for (const a of m.attachments ?? []) {
      const size = Number(a.size) || 0;
      if (!String(a.url).startsWith('/media/') || !(a.encrypted || String(a.mime).startsWith('image/')) || !size || size > 8 * 1024 * 1024) continue;
      const url = mediaUrl(a.url);
      if (await c.match(url)) continue;
      if (used + size > IMG_MAX) return;
      const res = await fetch(url).catch(() => null);
      if (res?.ok) {
        await c.put(url, res);
        used += size;
      }
    }
  }
}

async function imageBytes() {
  const own = native();
  if (own) return Number(own.offlineBytes()) || 0;
  if (!('caches' in window) || !(await caches.has(IMG_CACHE))) return 0;
  const c = await caches.open(IMG_CACHE);
  let n = 0;
  for (const k of await c.keys()) n += Number((await c.match(k))?.headers.get('content-length')) || 0;
  return n;
}

/** Garde la page et ses fichiers, pour que Zouplin s'ouvre sans réseau. */
async function saveShell() {
  if (!workerSupported() || import.meta.env.DEV) return;
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  const res = await fetch('/', { cache: 'no-cache' });
  const html = await res.clone().text();
  if (!res.ok || !html.includes('/assets/')) return;
  const c = await caches.open(SHELL_CACHE);
  const want = new Set<string>(['/logo.svg', '/favicon.svg', ...[...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1])]);
  for (const e of performance.getEntriesByType('resource')) {
    const u = new URL(e.name);
    if (u.origin === location.origin && u.pathname.startsWith('/assets/')) want.add(u.pathname);
  }
  for (const p of want) {
    if (await c.match(p)) continue;
    const r = await fetch(p).catch(() => null);
    if (r?.ok && !(r.headers.get('content-type') ?? '').includes('text/html')) await c.put(p, r);
    else if (!p.endsWith('.svg')) return; // interface incomplète : on garde la précédente
  }
  await c.put('/', res);
  for (const k of await c.keys()) {
    const p = new URL(k.url).pathname;
    if (p !== '/' && !want.has(p)) await c.delete(k);
  }
}

// ------------------------------------------------------------------ Relire

/** Rouvre le compte depuis l'appareil. `false` si rien n'a été gardé. */
export async function restore(): Promise<boolean> {
  const uid = currentUid();
  if (!uid || !offlinePrefs().on) return false;
  const s = await run<any>('state', 'readonly', (x) => x.get(uid)).catch(() => null);
  if (!s?.me) return false;
  setS({ me: s.me, config: s.config, servers: s.servers, serverList: s.serverList, privateChannels: decoy ? [] : s.privateChannels, users: s.users, offline: { at: s.at } });
  return true;
}

/** Messages gardés d'une conversation, quand le serveur ne répond pas. */
export async function readSaved(channel: number): Promise<{ list: Message[]; at: number } | null> {
  const uid = currentUid();
  if (!uid || !offlinePrefs().on) return null;
  const s = await run<Saved | undefined>('messages', 'readonly', (x) => x.get([uid, channel])).catch(() => undefined);
  if (!s) return null;
  cacheUsers(s.list.map((m) => m.author));
  return { list: s.list, at: s.at };
}

// ------------------------------------------------------------------ Messages en attente

let queue: Queued[] = [];
let queueUid = 0;
const shown = new Map<string, Message>();

async function loadQueue() {
  const uid = S().me?.id ?? 0;
  if (queueUid === uid) return;
  queueUid = uid;
  queue = [];
  shown.clear();
  const all = await run<Queued[]>('queue', 'readonly', (s) => s.getAll()).catch(() => [] as Queued[]);
  if (queueUid !== uid) return;
  queue = all.filter((q) => q.uid === uid).sort((a, b) => a.at - b.at);
  for (const q of queue) {
    const text = q.encrypted ? (await decryptPayload(q.body).catch(() => null))?.text ?? 'Message chiffré' : q.body;
    shown.set(q.nonce, {
      id: -q.at, channel_id: q.channel, author_id: uid, author: S().me, content: text, encrypted: false, kind: 'default', attachments: [], mentions: [],
      pinned: false, created_at: new Date(q.at).toISOString(), reactions: [], nonce: q.nonce, queued: true, reply_to: q.reply ?? null,
    });
  }
}

/** Ajoute à une liste les messages qui attendent le réseau. */
export function withQueue(channel: number, list: Message[]): Message[] {
  const wait = queue.filter((q) => q.channel === channel && !list.some((m) => m.nonce === q.nonce)).map((q) => shown.get(q.nonce)!).filter(Boolean);
  return wait.length ? [...list, ...wait] : list;
}

/** Met un message texte en attente. `false` si ce n'est pas possible sur cet appareil. */
export async function enqueue(m: Message, e2ee: boolean, expires?: number | null): Promise<boolean> {
  const uid = S().me?.id;
  if (!uid || !offlinePrefs().on || !m.nonce) return false;
  await loadQueue();
  if (queue.length >= 200) return false;
  try {
    const body = e2ee ? await encryptPayload({ text: m.content }, [], m.channel_id) : m.content;
    const reply = m.reply_to ? { id: m.reply_to.id, author: m.reply_to.author, content: m.reply_to.content, encrypted: m.reply_to.encrypted } : undefined;
    const q: Queued = { uid, nonce: m.nonce, channel: m.channel_id, at: Date.now(), body, encrypted: e2ee, reply, expires };
    await run('queue', 'readwrite', (s) => { s.put(q); });
    queue.push(q);
    shown.set(q.nonce, { ...m, pending: false, queued: true });
    return true;
  } catch {
    return false;
  }
}

async function unqueue(nonce: string) {
  queue = queue.filter((q) => q.nonce !== nonce);
  shown.delete(nonce);
  await run('queue', 'readwrite', (s) => { s.delete(nonce); }).catch(() => {});
}

export async function cancelQueued(m: Message) {
  if (!m.nonce || sending === m.nonce) return;
  await unqueue(m.nonce);
  const list = S().messages[m.channel_id];
  if (list) setS({ messages: { ...S().messages, [m.channel_id]: list.filter((x) => x.nonce !== m.nonce) } });
}

let sending = '';
let flushing = false;
type Sender = (channel: number, o: { text: string; replyTo?: any; expiresIn?: number | null; nonce: string }) => Promise<any>;
let send: Sender | null = null;
export const bindSender = (f: Sender) => { send = f; };

/** Réseau revenu : les messages partent dans l'ordre où ils ont été écrits. */
async function flush() {
  if (flushing || !send) return;
  flushing = true;
  try {
    await loadQueue();
    const uid = queueUid;
    const used = new Set<number>();
    const latest = new Map<number, Message[]>();
    for (const q of [...queue]) {
      if (S().me?.id !== uid || S().offline) return;
      if (!queue.includes(q)) continue; // annulé entre-temps
      sending = q.nonce;
      const text = q.encrypted ? (await decryptPayload(q.body).catch(() => null))?.text : q.body;
      if (text == null) continue; // clé pas encore déverrouillée : au prochain passage
      try {
        // Coupure pendant l'envoi : le message est peut-être déjà arrivé, on ne l'envoie pas deux fois.
        if (!latest.has(q.channel)) latest.set(q.channel, await api<Message[]>(`/channels/${q.channel}/messages?limit=30`));
        let twin: Message | undefined;
        for (const m of latest.get(q.channel)!) {
          const d = Date.parse(m.created_at) - q.at;
          if (m.author_id !== uid || used.has(m.id) || d < -30_000 || d > 60_000) continue;
          const t = m.encrypted ? (await decryptPayload(m.content).catch(() => null))?.text : m.content;
          if (t === text) { twin = m; break; }
        }
        if (!twin) twin = await send(q.channel, { text, replyTo: q.reply, expiresIn: q.expires, nonce: q.nonce });
        else {
          const list = S().messages[q.channel];
          if (list) setS({ messages: { ...S().messages, [q.channel]: list.filter((x) => x.nonce !== q.nonce) } });
        }
        if (twin?.id) used.add(twin.id);
        await unqueue(q.nonce);
      } catch (e: any) {
        if (e?.status === 0 || e?.status === 429 || e?.status >= 500) {
          window.setTimeout(() => void flush(), 15_000);
          return;
        }
        // Refusé (salon fermé, exclusion…) : le message reste affiché avec la raison, et n'est plus renvoyé.
        await unqueue(q.nonce);
      } finally {
        sending = '';
      }
    }
  } finally {
    flushing = false;
  }
}

// ------------------------------------------------------------------ Branchement

let bound = false;
/** Suit les conversations ouvertes. Appelé une fois le compte ouvert (avec ou sans réseau). */
export async function startOffline() {
  await loadQueue();
  if (bound) return;
  bound = true;
  let prev = S().messages;
  useStore.subscribe((s) => {
    if (s.messages === prev) return;
    for (const [k, v] of Object.entries(s.messages)) if (prev[Number(k)] !== v) dirty.add(Number(k));
    prev = s.messages;
    if (dirty.size && offlinePrefs().on) schedule();
  });
  window.addEventListener('velox:keys', () => { if (!S().offline) void flush(); });
}

/** Connexion temps réel ouverte. */
export function backOnline() {
  window.setTimeout(() => void flush(), 500);
  if (offlinePrefs().on) window.setTimeout(() => { void prefetch().catch(() => {}); void saveShell().catch(() => {}); }, 8000);
}

// ------------------------------------------------------------------ Réglages

export async function offlineUsage(): Promise<{ bytes: number; channels: number; at: number }> {
  const uid = currentUid();
  const all = await allSaved(uid);
  const text = new Blob(all.map((x) => JSON.stringify(x.list))).size;
  return { bytes: text + (await imageBytes().catch(() => 0)), channels: all.length, at: Math.max(0, ...all.map((x) => x.at)) };
}

/** Efface ce qui est gardé pour un compte. `queueToo` : aussi les messages en attente (déconnexion). */
export async function clearOffline(uid: number, queueToo = false) {
  dirty.clear();
  await run('messages', 'readwrite', (s) => { s.delete(range(uid)); }).catch(() => {});
  await run('state', 'readwrite', (s) => { s.delete(uid); }).catch(() => {});
  if (queueToo) {
    const all = await run<Queued[]>('queue', 'readonly', (s) => s.getAll()).catch(() => [] as Queued[]);
    await run('queue', 'readwrite', (s) => { for (const q of all) if (q.uid === uid) s.delete(q.nonce); }).catch(() => {});
    queue = [];
    shown.clear();
    queueUid = 0;
  }
  // Les images ne sont pas rangées par compte : elles partent toutes.
  native()?.offlineClear();
  if ('caches' in window) await caches.delete(IMG_CACHE).catch(() => {});
}

export async function setOfflinePrefs(p: OfflinePrefs) {
  localStorage.setItem('velox.offline', JSON.stringify(p));
  if (!p.on) {
    await clearOffline(currentUid());
    if ('caches' in window) await caches.delete(SHELL_CACHE).catch(() => {});
  } else {
    if (!p.images) native()?.offlineClear();
    if (!p.images && 'caches' in window) await caches.delete(IMG_CACHE).catch(() => {});
    for (const k of Object.keys(S().messages)) dirty.add(Number(k));
    schedule();
    void prefetch().catch(() => {});
    void saveShell().catch(() => {});
  }
}
