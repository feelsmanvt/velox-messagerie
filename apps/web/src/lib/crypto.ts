// Chiffrement de bout en bout (E2EE) de Zouplin.
//
// - Chaque compte possède une paire ECDH P-256. La clé publique est publiée ; la clé privée est
//   chiffrée côté client (PBKDF2-SHA256 310 000 itérations + AES-256-GCM, à partir du mot de passe)
//   avant d'être sauvegardée sur le serveur, qui ne peut donc jamais la lire.
// - Sur l'appareil, la clé privée est conservée dans IndexedDB sous forme de CryptoKey NON extractible.
// - Chaque message reçoit une clé AES-256-GCM aléatoire, enveloppée pour chaque destinataire avec
//   une clé dérivée de ECDH(expéditeur, destinataire).
// - Les fichiers sont chiffrés avec leur propre clé, transmise à l'intérieur du message chiffré.

import { api, API_BASE } from './api';
import { vaultForget, vaultSave } from './qr';

const subtle = crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

// ------------------------------------------------------------------ IndexedDB

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('velox-keys', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = db.transaction('keys').objectStore('keys').get(key);
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
}
async function idbSet(key: string, value: unknown) {
  const db = await idb();
  return new Promise<void>((resolve, reject) => {
    const t = db.transaction('keys', 'readwrite');
    t.objectStore('keys').put(value, key);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
/**
 * Oublie la clé d'un seul compte (déconnexion d'un compte enregistré).
 * `keepOwn` : l'appareil a une clé d'accès pour ce compte, sa clé privée (non exportable) reste en place.
 */
export async function forgetAccountKeys(userId: number, keepOwn = false) {
  if (!keepOwn) vaultForget(userId);
  const db = await idb();
  await new Promise<void>((resolve) => {
    const t = db.transaction('keys', 'readwrite');
    const store = t.objectStore('keys');
    if (!keepOwn) store.delete(`identity:${userId}`);
    store.delete(`jwks:${userId}`);
    const cur = store.get('identity');
    cur.onsuccess = () => {
      if (cur.result?.userId === userId) store.delete('identity');
    };
    t.oncomplete = () => resolve();
    t.onerror = () => resolve();
  });
}
/** Efface toutes les clés de l'appareil, sauf celles des comptes `keep` (clé d'accès sur cet appareil). */
export async function clearLocalKeys(keep: number[] = []) {
  const db = await idb();
  const kept = new Set(keep.map((id) => `identity:${id}`));
  await new Promise<void>((resolve) => {
    const t = db.transaction('keys', 'readwrite');
    const store = t.objectStore('keys');
    const all = store.getAllKeys();
    all.onsuccess = () => all.result.forEach((k) => { if (!kept.has(String(k))) store.delete(k); });
    t.oncomplete = () => resolve();
  });
  state.privateKey = null;
  state.publicJwk = null;
  sharedCache.clear();
  changed.clear();
}

// ------------------------------------------------------------------ État

const state: { userId: number | null; privateKey: CryptoKey | null; publicJwk: string | null } = {
  userId: null,
  privateKey: null,
  publicJwk: null,
};
const publicKeys = new Map<number, CryptoKey | null>();
const sharedCache = new Map<number, CryptoKey>();
/** Empreinte de chaque clé publique connue. */
const prints = new Map<number, string>();

export const e2eeReady = () => !!state.privateKey;

async function passwordKey(password: string, salt: Uint8Array) {
  const base = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: 310_000 }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function wrapPrivate(pkcs8: ArrayBuffer, password: string) {
  const salt = rand(16);
  const iv = rand(12);
  const key = await passwordKey(password, salt);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, pkcs8);
  return JSON.stringify({ v: 1, kdf: 'pbkdf2-sha256-310000', salt: b64(salt), iv: b64(iv), ct: b64(ct) });
}

async function unwrapPrivate(blob: string, password: string): Promise<ArrayBuffer> {
  const o = JSON.parse(blob);
  const key = await passwordKey(password, unb64(o.salt));
  return subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) as BufferSource }, key, unb64(o.ct) as BufferSource);
}
const importPrivate = (pkcs8: ArrayBuffer) => subtle.importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);

async function keepIdentity(userId: number, priv: CryptoKey, publicJwk: string) {
  state.privateKey = priv;
  state.publicJwk = publicJwk;
  await idbSet('identity', { userId, privateKey: priv, publicJwk });
  await idbSet(`identity:${userId}`, { userId, privateKey: priv, publicJwk });
  announceKeys();
}

/** Clé des messages privés ouverte avec le mot de passe, pour connecter un ordinateur. `null` : aucune clé. */
export async function exportWithPassword(password: string): Promise<ArrayBuffer | null> {
  const remote = await api<{ encrypted_private_key: string | null }>('/me/keys');
  if (!remote.encrypted_private_key) return null;
  try { return await unwrapPrivate(remote.encrypted_private_key, password); } catch { throw new Error('Mot de passe incorrect'); }
}

/** Clé reçue d'un téléphone (QR code) : gardée seulement si c'est bien celle du compte. */
export async function adoptKey(userId: number, pkcs8: ArrayBuffer): Promise<boolean> {
  state.userId = userId;
  const remote = await api<{ public_key: string | null }>('/me/keys');
  if (!remote.public_key) return false;
  state.privateKey = await importPrivate(pkcs8);
  state.publicJwk = remote.public_key;
  if (!(await ownKeyMatches())) {
    state.privateKey = null;
    return false;
  }
  await keepIdentity(userId, state.privateKey, remote.public_key);
  return true;
}

/** Restaure la clé depuis IndexedDB (rechargement de page). */
export async function loadLocalKeys(userId: number): Promise<boolean> {
  state.userId = userId;
  state.privateKey = null;
  let saved = await idbGet<{ userId: number; privateKey: CryptoKey; publicJwk: string }>('identity');
  // Changement rapide de compte : chaque compte garde sa propre clé sur cet appareil.
  if (!saved || saved.userId !== userId) {
    saved = await idbGet(`identity:${userId}`);
    if (saved) await idbSet('identity', saved);
  }
  if (saved && saved.userId === userId) {
    void idbSet(`identity:${userId}`, saved).catch(() => {});
    state.privateKey = saved.privateKey;
    state.publicJwk = saved.publicJwk;
    return true;
  }
  return false;
}

/** Clé gardée après une déconnexion : oubliée si le compte en a changé depuis (mot de passe réinitialisé). */
export async function dropStaleKeys(userId: number): Promise<void> {
  const saved = await idbGet<{ publicJwk: string }>(`identity:${userId}`);
  if (!saved) return;
  const remote = await api<{ public_key: string | null }>('/me/keys');
  if (remote.public_key !== saved.publicJwk) await forgetAccountKeys(userId);
}

/**
 * À la connexion : déchiffre la clé privée sauvegardée, ou crée une nouvelle identité.
 * `password` n'est jamais envoyé ailleurs qu'au serveur d'authentification.
 */
export async function setupKeys(userId: number, password: string, unlockOnly = false): Promise<void> {
  state.userId = userId;
  const remote = await api<{ public_key: string | null; encrypted_private_key: string | null }>('/me/keys');
  if (remote.public_key && remote.encrypted_private_key) {
    try {
      const pkcs8 = await unwrapPrivate(remote.encrypted_private_key, password);
      vaultSave(userId, pkcs8);
      await keepIdentity(userId, await importPrivate(pkcs8), remote.public_key);
      return;
    } catch {
      if (unlockOnly) throw new Error('Mot de passe incorrect');
      console.warn('Clé E2EE illisible avec ce mot de passe : génération d\'une nouvelle identité');
    }
  }
  const pair = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey'])) as CryptoKeyPair;
  const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey);
  const jwk = JSON.stringify(await subtle.exportKey('jwk', pair.publicKey));
  const wrapped = await wrapPrivate(pkcs8, password);
  await api('/me/keys', { method: 'PUT', body: { public_key: jwk, encrypted_private_key: wrapped, password } });
  vaultSave(userId, pkcs8);
  await keepIdentity(userId, await importPrivate(pkcs8), jwk);
}

/** Ré-chiffre la clé privée avec un nouveau mot de passe (changement de mot de passe). */
export async function rewrapForNewPassword(oldPassword: string, newPassword: string): Promise<string | null> {
  const remote = await api<{ encrypted_private_key: string | null }>('/me/keys');
  if (!remote.encrypted_private_key) return null;
  const o = JSON.parse(remote.encrypted_private_key);
  const key = await passwordKey(oldPassword, unb64(o.salt));
  const pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) as BufferSource }, key, unb64(o.ct) as BufferSource);
  return wrapPrivate(pkcs8, newPassword);
}

// ------------------------------------------------------------------ Clés mémorisées
//
// La première clé vue pour chaque contact est gardée sur l'appareil. Si le serveur en annonce une
// autre, l'envoi s'arrête jusqu'à ce que la personne confirme : une clé glissée par un tiers ne
// passe plus inaperçue.

const changed = new Map<number, string>();
let askKeyChange: ((list: { id: number; print: string }[]) => Promise<boolean>) | null = null;
/** Enregistre la question posée quand la clé d'un contact a changé. */
export function onKeyChange(f: typeof askKeyChange) {
  askKeyChange = f;
}
/** La clé annoncée pour ce contact diffère de celle déjà connue, et n'a pas encore été confirmée. */
export const keyChanged = (id?: number | null) => id != null && changed.has(id);
const pinsKey = () => `pins:${state.userId}`;

/** Empreinte lisible d'une clé publique, à comparer de vive voix avec son contact. */
async function fingerprint(jwk: string): Promise<string> {
  const k = JSON.parse(jwk);
  const h = new Uint8Array(await subtle.digest('SHA-256', enc.encode(`${k.x}.${k.y}`)));
  return Array.from(h.slice(0, 10), (b) => b.toString(16).padStart(2, '0')).join('').replace(/(.{4})(?=.)/g, '$1 ');
}

/** Coordonnées de chaque clé publique connue, pour le code de sécurité. */
const points = new Map<number, string>();
const pointOf = (jwk: string) => { const k = JSON.parse(jwk); return `${k.x}.${k.y}`; };

/** La clé publique gardée ici est-elle bien celle de ma clé privée ? (elle a pu être annoncée par le serveur) */
async function ownKeyMatches(): Promise<boolean> {
  if (!state.privateKey || !state.publicJwk) return false;
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  const pub = await subtle.importKey('jwk', JSON.parse(state.publicJwk), alg, false, []);
  const tmp = (await subtle.generateKey(alg, false, ['deriveKey'])) as CryptoKeyPair;
  const aes = { name: 'AES-GCM', length: 256 };
  const a = await subtle.deriveKey({ name: 'ECDH', public: pub }, tmp.privateKey, aes, false, ['encrypt']);
  const b = await subtle.deriveKey({ name: 'ECDH', public: tmp.publicKey }, state.privateKey, aes, false, ['decrypt']);
  const iv = rand(12);
  return subtle.decrypt({ name: 'AES-GCM', iv }, b, await subtle.encrypt({ name: 'AES-GCM', iv }, a, rand(16))).then(() => true, () => false);
}

/**
 * Code de sécurité d'une conversation à deux : 60 chiffres, identiques sur les deux appareils tant que
 * chacun utilise bien la clé de l'autre. Calculé ici, jamais par le serveur.
 */
export async function safetyCode(other: number): Promise<string> {
  const me = state.userId;
  if (!me || !state.privateKey || !state.publicJwk) throw new Error('Déverrouillez vos messages privés pour vérifier ce contact');
  await fetchPublicKeys([other]);
  const theirs = points.get(other);
  if (!publicKeys.get(other) || !theirs) throw new Error("Cette personne n'a pas encore de clé de chiffrement");
  if (!(await ownKeyMatches())) throw new Error('La clé de cet appareil ne correspond pas à votre compte. Déconnectez-vous puis reconnectez-vous.');
  const parts = [[me, pointOf(state.publicJwk)], [other, theirs]].sort((a, b) => (a[0] as number) - (b[0] as number)).map((x) => x.join(':'));
  const h = new Uint8Array(await subtle.digest('SHA-512', enc.encode(`velox-verify-1|${parts.join('|')}`)));
  let out = '';
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = n * 256 + h[i * 5 + j];
    out += String(n % 100000).padStart(5, '0');
  }
  return out;
}

let verifiedCheck: ((ids: number[]) => Promise<void>) | null = null;
/** Contrôle des contacts vérifiés avant chaque envoi : lève une erreur si l'envoi doit attendre. */
export function onVerifiedCheck(f: typeof verifiedCheck) {
  verifiedCheck = f;
}

/** Accepte la clé actuelle de ces contacts (vérifiés, ou envoi confirmé). */
export async function acceptKeys(ids: number[]) {
  const pins = (await idbGet<Record<string, string>>(pinsKey()).catch(() => undefined)) ?? {};
  for (const id of ids) {
    if (prints.has(id)) pins[id] = prints.get(id)!;
    changed.delete(id);
  }
  await idbSet(pinsKey(), pins).catch(() => {});
  announceKeys();
}

async function checkPins(seen: Record<number, string>) {
  const pins = (await idbGet<Record<string, string>>(pinsKey()).catch(() => undefined)) ?? {};
  let added = false;
  for (const [id, print] of Object.entries(seen)) {
    if (!pins[id]) {
      pins[id] = print;
      added = true;
    } else if (pins[id] !== print) changed.set(Number(id), print);
    else changed.delete(Number(id));
  }
  if (added) await idbSet(pinsKey(), pins).catch(() => {});
}

async function confirmChanges(ids: number[]) {
  const list = ids.filter((id) => changed.has(id)).map((id) => ({ id, print: changed.get(id)! }));
  if (!list.length || !askKeyChange) return;
  if (!(await askKeyChange(list))) throw new Error('Envoi annulé : clé de chiffrement non confirmée');
  const pins = (await idbGet<Record<string, string>>(pinsKey()).catch(() => undefined)) ?? {};
  for (const { id, print } of list) {
    pins[id] = print;
    changed.delete(id);
  }
  await idbSet(pinsKey(), pins).catch(() => {});
  announceKeys();
}

export function invalidatePublicKey(userId: number) {
  publicKeys.delete(userId);
  sharedCache.delete(userId);
  announceKeys();
}

const jwksKey = () => `jwks:${state.userId}`;
let offlineKeys = false;
let savingKeys: Promise<void> = Promise.resolve();
function savePublicKeys(res: Record<string, string | null>) {
  const key = jwksKey();
  return (savingKeys = savingKeys.then(async () => {
    const all = (await idbGet<Record<string, string>>(key)) ?? {};
    for (const [id, jwk] of Object.entries(res)) if (jwk) all[id] = jwk;
    await idbSet(key, all);
  }).catch(() => {}));
}
/** Réseau revenu : les clés relues sur l'appareil sont redemandées avant tout envoi. */
export function refreshKeysOnline() {
  if (!offlineKeys) return;
  offlineKeys = false;
  publicKeys.clear();
  sharedCache.clear();
}

async function fetchPublicKeys(ids: number[]) {
  const missing = ids.filter((id) => !publicKeys.has(id));
  if (!missing.length) return;
  // Soi-même : la clé de l'appareil suffit, sans demander au serveur.
  const ask = missing.filter((id) => !(id === state.userId && state.publicJwk));
  let res: Record<string, string | null> = {};
  if (ask.length) {
    try {
      res = await api<Record<string, string | null>>('/users/keys', { body: { ids: ask } });
      void savePublicKeys(res);
    } catch (e: any) {
      // Sans réseau : clés publiques déjà vues, pour relire les messages gardés sur l'appareil.
      const known = e?.status === 0 ? await idbGet<Record<string, string>>(jwksKey()).catch(() => undefined) : undefined;
      if (!known || ask.some((id) => !known[id])) throw e;
      res = known;
      offlineKeys = true;
    }
  }
  const seen: Record<number, string> = {};
  for (const id of missing) {
    // Pour soi-même : la clé de cet appareil, pas celle que le serveur annonce.
    const jwk = id === state.userId && state.publicJwk ? state.publicJwk : res[String(id)];
    if (jwk) { prints.set(id, await fingerprint(jwk)); points.set(id, pointOf(jwk)); }
    if (jwk && id !== state.userId) seen[id] = prints.get(id)!;
    publicKeys.set(id, jwk ? await subtle.importKey('jwk', JSON.parse(jwk), { name: 'ECDH', namedCurve: 'P-256' }, false, []) : null);
  }
  await checkPins(seen);
}

/** Les clés de cet appareil viennent d'être déverrouillées ou remplacées. */
const announceKeys = () => window.dispatchEvent(new CustomEvent('velox:keys'));

/**
 * Clés de lecture par contact, confiées à l'application Android pour qu'elle affiche le contenu des
 * messages dans ses notifications. La clé privée, elle, reste non extractible dans le navigateur.
 * Un contact dont la clé a changé sans confirmation est laissé de côté.
 */
export async function contactKeys(ids: number[]): Promise<{ user: number; keys: Record<string, string>; prints: Record<string, string> } | null> {
  const { privateKey, userId } = state;
  if (!privateKey || !userId) return null;
  const others = ids.filter((id) => id !== userId);
  // Soi-même aussi : une réponse écrite dans la notification doit rester lisible dans Zouplin.
  await fetchPublicKeys([...others, userId]);
  const keys: Record<string, string> = {};
  const seen: Record<string, string> = {};
  for (const id of [...others, userId]) {
    const pub = publicKeys.get(id);
    if (!pub || changed.has(id)) continue;
    const k = await subtle.deriveKey({ name: 'ECDH', public: pub }, privateKey, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
    keys[String(id)] = b64(await subtle.exportKey('raw', k));
    if (prints.has(id)) seen[String(id)] = prints.get(id)!;
  }
  return state.userId === userId ? { user: userId, keys, prints: seen } : null;
}

async function sharedKey(userId: number): Promise<CryptoKey> {
  const cached = sharedCache.get(userId);
  if (cached) return cached;
  if (!state.privateKey) throw new Error('Clé de chiffrement non déverrouillée');
  await fetchPublicKeys([userId]);
  const pub = publicKeys.get(userId);
  if (!pub) throw new Error(`L'utilisateur ${userId} n'a pas encore de clé de chiffrement`);
  const k = await subtle.deriveKey({ name: 'ECDH', public: pub }, state.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  sharedCache.set(userId, k);
  return k;
}

// ------------------------------------------------------------------ Messages

/** Sondage d'une conversation chiffrée : le serveur ne voit ni la question ni les réponses. */
export type SealedCapsule = { half: string; iv: string; ct: string };
export type SecretPoll = { question: string; options: string[] };
export type SecretList = { title: string; items: string[] };
export type PlainPayload = { text: string; poll?: SecretPoll; list?: SecretList; /** Photo à vue unique : clé du fichier, rangé hors de /media. */ view_once?: { key: string; iv: string; mime: string; width?: number; height?: number }; /** Capsule temporelle : contenu, et la moitié de sa clé. */ capsule?: SealedCapsule; /** Dépense partagée (lib/expenses.ts). */ money?: unknown; attachments?: EncAttachment[]; mentions?: number[]; /** Conversation visée, chiffrée avec le message. */ ch?: number };
export type EncAttachment = { url: string; name: string; mime: string; size: number; key: string; iv: string; width?: number; height?: number; duration?: number; source?: string; spoiler?: boolean; compare?: boolean };

/** Chiffre une charge utile pour une liste de destinataires (l'expéditeur est inclus automatiquement). */
export async function encryptPayload(payload: PlainPayload, recipients: number[], channel?: number): Promise<string> {
  if (!state.privateKey || !state.userId) throw new Error('Chiffrement indisponible : déverrouillez vos clés');
  const ids = Array.from(new Set([...recipients, state.userId]));
  await fetchPublicKeys(ids);
  const others = ids.filter((id) => id !== state.userId);
  if (others.length) await verifiedCheck?.(others);
  await confirmChanges(ids);
  // Conversation écrite dans la partie chiffrée : le message ne peut pas être déplacé ailleurs.
  if (channel) payload = { ...payload, ch: channel };
  const msgKeyRaw = rand(32);
  const msgKey = await subtle.importKey('raw', msgKeyRaw, 'AES-GCM', false, ['encrypt']);
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, msgKey, enc.encode(JSON.stringify(payload)));
  const keys: Record<string, { iv: string; k: string }> = {};
  for (const id of ids) {
    if (!publicKeys.get(id)) continue; // destinataire sans clé : ne pourra pas lire
    const wiv = rand(12);
    const wk = await subtle.encrypt({ name: 'AES-GCM', iv: wiv }, await sharedKey(id), msgKeyRaw);
    keys[String(id)] = { iv: b64(wiv), k: b64(wk) };
  }
  return JSON.stringify({ v: 1, alg: 'ecdh-p256+aes-256-gcm', sender: state.userId, iv: b64(iv), ct: b64(ct), keys });
}

const decryptCache = new Map<string, PlainPayload>();

/**
 * Déchiffre un message. `expect` = auteur et conversation annoncés par le serveur : un message
 * attribué à quelqu'un d'autre ou déplacé d'une autre conversation est refusé.
 */
export async function decryptPayload(envelope: string, expect?: { author?: number | null; channel?: number }): Promise<PlainPayload> {
  const p = await decryptRaw(envelope);
  if (expect?.author && JSON.parse(envelope).sender !== expect.author) throw new Error("L'auteur affiché n'est pas celui qui a chiffré ce message");
  if (expect?.channel && p.ch && p.ch !== expect.channel) throw new Error('Ce message vient d\'une autre conversation');
  return p;
}

async function decryptRaw(envelope: string): Promise<PlainPayload> {
  const hit = decryptCache.get(envelope);
  if (hit) return hit;
  if (!state.privateKey || !state.userId) throw new Error('verrouillé');
  const e = JSON.parse(envelope);
  const mine = e.keys?.[String(state.userId)];
  if (!mine) throw new Error('Ce message n\'a pas été chiffré pour cet appareil');
  const shared = await sharedKey(e.sender);
  const raw = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(mine.iv) as BufferSource }, shared, unb64(mine.k) as BufferSource);
  const msgKey = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.iv) as BufferSource }, msgKey, unb64(e.ct) as BufferSource);
  const raw2 = JSON.parse(dec.decode(pt));
  // Contenu reçu d'un autre client ou d'une ancienne version : on garantit un texte en chaîne.
  const payload: PlainPayload = raw2 && typeof raw2 === 'object' ? raw2 : { text: String(raw2 ?? '') };
  if (typeof payload.text !== 'string') payload.text = payload.text == null ? '' : typeof payload.text === 'object' ? JSON.stringify(payload.text) : String(payload.text);
  const l = payload.list as any;
  if (l && !(typeof l === 'object' && typeof l.title === 'string' && Array.isArray(l.items) && l.items.every((o: unknown) => typeof o === 'string'))) delete payload.list;
  const v = payload.view_once as any;
  if (v && !(typeof v === 'object' && [v.key, v.iv, v.mime].every((x) => typeof x === 'string'))) delete payload.view_once;
  const q = payload.poll as any;
  if (q && !(typeof q === 'object' && typeof q.question === 'string' && Array.isArray(q.options) && q.options.every((o: unknown) => typeof o === 'string'))) delete payload.poll;
  decryptCache.set(envelope, payload);
  if (decryptCache.size > 3000) decryptCache.delete(decryptCache.keys().next().value as string);
  return payload;
}

// ------------------------------------------------------------------ Capsules

/**
 * Ferme une capsule : clé = moitié envoyée aux participants XOR moitié gardée par le serveur jusqu'à la date.
 * Les participants ne peuvent pas l'ouvrir avant, et le serveur seul ne peut jamais la lire.
 */
export async function sealCapsule(inner: { text: string; attachments: EncAttachment[] }): Promise<{ sealed: SealedCapsule; key: string }> {
  const half = rand(32), other = rand(32), iv = rand(12);
  const key = await subtle.importKey('raw', half.map((b, i) => b ^ other[i]), 'AES-GCM', false, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(inner)));
  return { sealed: { half: b64(half), iv: b64(iv), ct: b64(ct) }, key: b64(other) };
}

export async function openCapsule(c: SealedCapsule, other: string): Promise<{ text: string; attachments: EncAttachment[] }> {
  const a = unb64(c.half), b = unb64(other);
  if (a.length !== 32 || b.length !== 32) throw new Error('Capsule illisible');
  const key = await subtle.importKey('raw', a.map((x, i) => x ^ b[i]), 'AES-GCM', false, ['decrypt']);
  const v = JSON.parse(dec.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(c.iv) as BufferSource }, key, unb64(c.ct) as BufferSource)));
  return { text: typeof v?.text === 'string' ? v.text : '', attachments: Array.isArray(v?.attachments) ? v.attachments : [] };
}

// ------------------------------------------------------------------ Fichiers

export async function encryptFile(file: Blob): Promise<{ blob: Blob; key: string; iv: string }> {
  const raw = rand(32);
  const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, await file.arrayBuffer());
  return { blob: new Blob([ct], { type: 'application/octet-stream' }), key: b64(raw), iv: b64(iv) };
}

const fileCache = new Map<string, string>();

/** Type MIME sûr pour un fichier déchiffré : le type vient de l'expéditeur, et un blob HTML ou SVG
 *  ouvert dans un onglet s'exécuterait sur l'origine de Zouplin. Tout le reste devient binaire. */
function safeBlobType(mime: string): string {
  const m = (mime || '').toLowerCase().split(';')[0].trim();
  if (/^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(m)) return m;
  if (/^(video|audio)\/[a-z0-9.+-]+$/.test(m)) return m;
  return 'application/octet-stream';
}

/** Les pièces jointes chiffrées sont toujours hébergées sur Zouplin (/media/) : pas d'URL externe
 *  choisie par l'expéditeur (elle révélerait l'adresse IP du destinataire). */
function isOwnMedia(url: string): boolean {
  try {
    const u = new URL(url, window.location.href);
    const own = new Set([window.location.origin, API_BASE ? new URL(API_BASE).origin : window.location.origin]);
    return own.has(u.origin) && u.pathname.startsWith('/media/');
  } catch {
    return false;
  }
}

/** Déchiffre un fichier déjà reçu (photo à vue unique) : rien n'est gardé en mémoire ici. */
export async function decryptBytes(data: ArrayBuffer, keyB64: string, ivB64: string, mime: string): Promise<string> {
  const key = await subtle.importKey('raw', unb64(keyB64) as BufferSource, 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) as BufferSource }, key, data);
  return URL.createObjectURL(new Blob([pt], { type: safeBlobType(mime) }));
}

export async function decryptFileUrl(url: string, keyB64: string, ivB64: string, mime: string): Promise<string> {
  const hit = fileCache.get(url);
  if (hit) return hit;
  if (!isOwnMedia(url)) throw new Error('Pièce jointe invalide');
  const res = await fetch(url);
  if (!res.ok) throw new Error('Téléchargement impossible');
  const key = await subtle.importKey('raw', unb64(keyB64) as BufferSource, 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) as BufferSource }, key, await res.arrayBuffer());
  const obj = URL.createObjectURL(new Blob([pt], { type: safeBlobType(mime) }));
  fileCache.set(url, obj);
  return obj;
}
