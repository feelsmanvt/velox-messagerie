// Activités pendant un appel (regarder, écouter, dessiner, jouer) et annotations d'un écran partagé.
// Le serveur garde l'état et le renvoie à chacun ; ici : réception, envoi et chiffrement.
// Appel privé : la file de lecture, les dessins, la discussion et les annotations sont chiffrés avec
// une clé tirée au hasard, elle-même chiffrée pour chaque membre de la conversation.

import { create } from 'zustand';
import { api, mediaUrl, uploadFile } from './api';
import { decryptPayload, encryptFile, encryptPayload } from './crypto';
import { gatewaySend } from './gateway';
import { channelInfo } from './send';
import { isDesktopApp, settings } from './settings';
import { S, toast } from './store';
import { startOverlay } from './overlay';
import { joinVoice, toggleMute, useVoice } from './voice';

export type ActKind = 'watch' | 'listen' | 'board' | 'connect4' | 'tictactoe' | 'battleship' | 'chess' | 'draw' | 'bac' | 'werewolf' | 'quiz';
export type Act = { channel_id: number; kind: ActKind; by: number; key: string | null; now: number; data: any };
/** Élément d'un dessin : points à la suite (x, y, x, y…) dans un espace de 1600 × 900. */
export type El = { t: 'pen' | 'marker' | 'line' | 'rect' | 'ellipse' | 'text' | 'note'; c: string; w: number; p: number[]; s?: string };
export type Drawn = { id: string; by: number; el: El };
export type Track = { id: number; by: number; t: 'yt' | 'file' | 'bad'; title: string; v?: string; img?: string; url?: string; mime?: string; key?: string; iv?: string };
export type Stroke = { id: number; from: number; p: number[]; at: number; live?: boolean };
export type AnnotPolicy = { who: 'all' | number[]; key: string | null; stream?: string };

type State = {
  act: Act | null;
  tracks: Track[];
  items: Drawn[];
  /** Trait en cours et curseur des autres personnes. */
  live: Record<number, { el?: El; x: number; y: number; at: number }>;
  chat: { id: number; by: number; t: string }[];
  /** Heure du serveur moins celle de l'appareil, en ms. */
  skew: number;
  menu: boolean;
  /** Montrer les personnes (caméras, écrans) à la place de l'activité en cours. */
  people: boolean;
  /** Partages d'écran ouverts aux annotations, par personne qui partage. */
  annot: Record<number, AnnotPolicy>;
  strokes: Record<number, Stroke[]>;
  /** Déplacement dans le salon d'absence : d'où l'on vient. */
  absent: { to: number; from: number; from_name: string; name: string; minutes: number } | null;
};
const EMPTY = { act: null, tracks: [], items: [], live: {}, chat: [], menu: false, people: false, annot: {}, strokes: {} };
export const useAct = create<State>(() => ({ ...EMPTY, skew: 0, absent: null }));

export const ACTIVITIES: { kind: ActKind; label: string; hint: string; icon: 'tv' | 'music' | 'board' | 'game' | 'grid' | 'palette' | 'checklist' | 'target' | 'crown' | 'edit' | 'moon' }[] = [
  { kind: 'watch', label: 'Regarder ensemble', hint: 'Une vidéo, au même moment pour tous', icon: 'tv' },
  { kind: 'listen', label: 'Écouter ensemble', hint: 'Une file de musique commune', icon: 'music' },
  { kind: 'board', label: 'Tableau blanc', hint: 'Dessiner à plusieurs', icon: 'board' },
  { kind: 'connect4', label: 'Puissance 4', hint: '2 joueurs', icon: 'game' },
  { kind: 'tictactoe', label: 'Morpion', hint: '2 joueurs', icon: 'grid' },
  { kind: 'battleship', label: 'Bataille navale', hint: '2 joueurs', icon: 'target' },
  { kind: 'chess', label: 'Échecs', hint: '2 joueurs', icon: 'crown' },
  { kind: 'draw', label: 'Dessin à deviner', hint: '2 à 12 joueurs', icon: 'palette' },
  { kind: 'bac', label: 'Petit bac', hint: '2 à 12 joueurs', icon: 'edit' },
  { kind: 'werewolf', label: 'Loup-garou', hint: '6 à 16 joueurs', icon: 'moon' },
  { kind: 'quiz', label: 'Quiz', hint: '2 joueurs ou plus', icon: 'checklist' },
];

// ------------------------------------------------------------------ Clé de l'activité

const b64 = (a: Uint8Array) => { let s = ''; for (const x of a) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aes = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** Enveloppe chiffrée → clé. Une clé illisible n'est demandée qu'une fois. */
const keys = new Map<string, Promise<CryptoKey | null>>();
function openKey(envelope: string, by: number, channel: number): Promise<CryptoKey | null> {
  let k = keys.get(envelope);
  if (!k) {
    k = decryptPayload(envelope, { author: by, channel }).then((p) => aes(unb64(p.text))).catch(() => null);
    keys.set(envelope, k);
    if (keys.size > 20) keys.delete(keys.keys().next().value as string);
  }
  return k;
}

/** Nouvelle clé pour un appel privé (rien dans un salon de serveur). */
async function newKey(channel: number): Promise<string | undefined> {
  const info = channelInfo(channel);
  if (info.serverId) return undefined;
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const env = await encryptPayload({ text: b64(raw) }, info.recipients, channel);
  keys.set(env, aes(raw));
  return env;
}

async function seal(v: unknown, key: string | null, by: number, channel: number): Promise<string> {
  const text = JSON.stringify(v);
  if (!key) return text;
  const k = await openKey(key, by, channel);
  if (!k) throw new Error("Vos clés de chiffrement ne permettent pas de lire cette activité");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(text)));
  const all = new Uint8Array(12 + ct.length);
  all.set(iv);
  all.set(ct, 12);
  return b64(all);
}

async function unseal(d: string, key: string | null, by: number, channel: number): Promise<any> {
  try {
    if (!key) return JSON.parse(d);
    const k = await openKey(key, by, channel);
    if (!k) return null;
    const all = unb64(d);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, k, all.slice(12))));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ Contenu reçu : vérifié avant affichage

const KINDS = ['pen', 'marker', 'line', 'rect', 'ellipse', 'text', 'note'];
const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
function cleanEl(e: any): El | null {
  if (!e || !KINDS.includes(e.t) || !Array.isArray(e.p) || e.p.length < 2 || !e.p.every(num)) return null;
  const c = /^#[0-9a-f]{6}$/i.test(e.c) ? e.c : '#ffffff';
  return { t: e.t, c, w: num(e.w) ? Math.min(60, Math.max(1, e.w)) : 4, p: e.p, ...(typeof e.s === 'string' ? { s: e.s.slice(0, 500) } : {}) };
}

function cleanTrack(id: number, by: number, v: any): Track {
  const title = typeof v?.title === 'string' ? v.title.slice(0, 200) : '';
  if (v?.t === 'yt' && /^[\w-]{11}$/.test(v.v)) {
    return { id, by, t: 'yt', v: v.v, title: title || 'Vidéo YouTube', img: typeof v.img === 'string' && v.img.startsWith('/api/embed/') ? v.img : undefined };
  }
  if (v?.t === 'file' && /^\/media\/[\w.-]+$/.test(v.url) && /^(audio|video)\//.test(v.mime ?? '')) {
    return { id, by, t: 'file', url: v.url, mime: v.mime, title: title || 'Fichier', ...(typeof v.key === 'string' && typeof v.iv === 'string' ? { key: v.key, iv: v.iv } : {}) };
  }
  return { id, by, t: 'bad', title: 'Titre illisible' };
}

// ------------------------------------------------------------------ Réception

/** Traite les messages un par un : le déchiffrement ne doit pas changer leur ordre. */
let queue: Promise<void> = Promise.resolve();
const inOrder = (f: () => Promise<void> | void) => { queue = queue.then(f).catch((e) => console.warn('activité', e)); };
const here = (ch: number) => useVoice.getState().channelId === ch;

export function onActivity(d: any) {
  inOrder(async () => {
    if (!here(d.channel_id)) return;
    const prev = useAct.getState().act;
    if (!d.kind) {
      useAct.setState({ act: null, tracks: [], items: [], live: {}, chat: [] });
      return;
    }
    const act = d as Act;
    const fresh = !prev || prev.kind !== act.kind || prev.key !== act.key || prev.channel_id !== act.channel_id;
    const patch: Partial<State> = { act, skew: act.now - Date.now() };
    if (fresh) Object.assign(patch, { items: [], live: {}, chat: [], menu: false, people: false });
    if (act.kind === 'watch' || act.kind === 'listen') {
      const old = new Map(useAct.getState().tracks.map((t) => [t.id, t]));
      patch.tracks = await Promise.all((act.data.items as any[]).map(async (i) => (!fresh && old.get(i.id)) || cleanTrack(i.id, i.by, await unseal(i.d, act.key, act.by, act.channel_id))));
    }
    // Dessins : la liste complète n'est relue qu'à l'arrivée ou à un nouveau tour ; ensuite, trait par trait.
    const turn = (a: Act | null) => (a?.kind === 'draw' ? `${a.data.phase}:${a.data.round}:${a.data.drawer}` : '');
    if (Array.isArray(act.data.items) && (act.kind === 'board' ? fresh : act.kind === 'draw' && (fresh || turn(prev) !== turn(act)))) {
      const all = await Promise.all((act.data.items as any[]).map(async (i) => ({ id: i.id, by: i.by, el: cleanEl(await unseal(i.d, act.key, act.by, act.channel_id)) })));
      patch.items = all.filter((x): x is Drawn => !!x.el);
      patch.live = {};
    }
    useAct.setState(patch);
  });
}

let chatId = 0;
export function onActOp(d: any) {
  inOrder(async () => {
    const act = useAct.getState().act;
    if (!act || act.channel_id !== d.channel_id) return;
    const me = S().me?.id;
    if (d.a === 'chat') {
      const t = act.key ? await unseal(d.d, act.key, act.by, act.channel_id) : d.d;
      if (typeof t === 'string') useAct.setState((s) => ({ chat: [...s.chat.slice(-99), { id: ++chatId, by: d.by, t: t.slice(0, 300) }] }));
      return;
    }
    if (d.a === 'put') {
      const el = cleanEl(await unseal(d.d, act.key, act.by, act.channel_id));
      if (!el) return;
      useAct.setState((s) => {
        const i = s.items.findIndex((x) => x.id === d.id);
        const items = i < 0 ? [...s.items, { id: d.id, by: d.by, el }] : s.items.map((x, n) => (n === i ? { ...x, el } : x));
        const l = s.live[d.by];
        return { items, live: l ? { ...s.live, [d.by]: { ...l, el: undefined } } : s.live };
      });
    } else if (d.a === 'del') useAct.setState((s) => ({ items: s.items.filter((x) => !d.ids.includes(x.id)) }));
    else if (d.a === 'clear') useAct.setState({ items: [], live: {} });
    else if (d.a === 'live' && d.by !== me) {
      const v = await unseal(d.d, act.key, act.by, act.channel_id);
      if (!v || !num(v.x) || !num(v.y)) return;
      const el = v.el ? cleanEl(v.el) ?? undefined : undefined;
      useAct.setState((s) => ({ live: { ...s.live, [d.by]: { x: v.x, y: v.y, el, at: Date.now() } } }));
    }
  });
}

// ------------------------------------------------------------------ Envoi

const send = (a: string, d: Record<string, unknown> = {}) => gatewaySend('VOICE_ACT', { a, ...d });
/** Actions simples : pause, resume, seek, next, prev, play, remove, ended, join, leave, move, again, begin, answer, guess. */
export const act = send;

export async function startActivity(kind: ActKind, quiz?: number | string) {
  const ch = useVoice.getState().channelId;
  if (!ch) return;
  useAct.setState({ menu: false });
  try {
    send('start', { kind, key: await newKey(ch), ...(quiz != null ? { quiz } : {}) });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

export function stopActivity() {
  const a = useAct.getState().act;
  if (a) send('stop', { kind: a.kind });
}

async function sealed(v: unknown): Promise<string | null> {
  const a = useAct.getState().act;
  if (!a) return null;
  try {
    return await seal(v, a.key, a.by, a.channel_id);
  } catch (e: any) {
    toast(e.message, 'error');
    return null;
  }
}

export async function sendChat(t: string) {
  const a = useAct.getState().act;
  const d = a?.key ? await sealed(t) : t;
  if (d) send('chat', { d });
}

// Les traits partent dans l'ordre où ils ont été faits, même si le chiffrement prend du temps.
let out: Promise<void> = Promise.resolve();
const ordered = (f: () => Promise<void>) => { out = out.then(f).catch(() => {}); };
export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export function putEl(id: string, el: El) {
  // Affiché tout de suite chez soi.
  const me = S().me?.id ?? 0;
  useAct.setState((s) => ({ items: s.items.some((x) => x.id === id) ? s.items.map((x) => (x.id === id ? { ...x, el } : x)) : [...s.items, { id, by: me, el }] }));
  ordered(async () => { const d = await sealed(el); if (d) send('put', { id, d }); });
}
export function delEls(ids: string[]) {
  if (!ids.length) return;
  useAct.setState((s) => ({ items: s.items.filter((x) => !ids.includes(x.id)) }));
  ordered(async () => send('del', { ids }));
}
export function clearBoard() {
  useAct.setState({ items: [] });
  ordered(async () => send('clear'));
}
let liveAt = 0;
export function sendLive(x: number, y: number, el?: El) {
  if (Date.now() - liveAt < 90) return;
  liveAt = Date.now();
  ordered(async () => { const d = await sealed({ x, y, el }); if (d && d.length < 48_000) send('live', { d }); });
}

// ------------------------------------------------------------------ File de lecture

/** Identifiant d'une vidéo YouTube ou YouTube Music. */
export function youtubeId(link: string): string | null {
  try {
    const u = new URL(/^https?:\/\//.test(link.trim()) ? link.trim() : 'https://' + link.trim());
    const h = u.hostname.replace(/^(www|m|music)\./, '');
    const id = h === 'youtu.be' ? u.pathname.slice(1) : h === 'youtube.com' || h === 'youtube-nocookie.com' ? u.searchParams.get('v') ?? /^\/(?:shorts|live|embed)\/([\w-]+)/.exec(u.pathname)?.[1] : null;
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export async function addLink(link: string): Promise<boolean> {
  const v = youtubeId(link);
  if (!v) {
    toast('Collez le lien d’une vidéo YouTube ou YouTube Music', 'error');
    return false;
  }
  // Titre et image : comme les aperçus de liens, et seulement s'ils sont activés.
  const e = settings().linkPreviews !== false ? await api(`/embed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + v)}`).catch(() => null) : null;
  const d = await sealed({ t: 'yt', v, title: e?.title ?? '', img: e?.image ?? '' });
  if (d) send('add', { d });
  return !!d;
}

const PRIVATE_MAX = 150 * 1024 * 1024;
export async function addFile(f: File, onProgress?: (p: number) => void) {
  const a = useAct.getState().act;
  if (!a) return;
  if (!/^(audio|video)\//.test(f.type)) return toast('Choisissez un fichier audio ou vidéo', 'error');
  const title = f.name.slice(0, 200);
  const prog = (s: number, t: number) => onProgress?.(s / t);
  try {
    let d: string | null;
    let url: string;
    if (a.key) {
      if (f.size > PRIVATE_MAX) return toast('150 Mo au maximum en appel privé : le fichier est chiffré sur votre appareil', 'error');
      const enc = await encryptFile(f);
      url = (await uploadFile(enc.blob, 'chiffre.bin', prog)).url;
      d = await sealed({ t: 'file', url, title, mime: f.type, key: enc.key, iv: enc.iv });
    } else {
      const up = await uploadFile(f, f.name, prog);
      url = up.url;
      d = await sealed({ t: 'file', url, title, mime: up.mime });
    }
    // L'activité a pu s'arrêter pendant l'envoi.
    if (useAct.getState().act?.kind !== a.kind) return toast("L'activité est terminée", 'error');
    if (d) send('add', { d, file: url });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

export const trackImage = (t?: Track) => (t?.img ? mediaUrl(t.img) : '');
/** Position attendue maintenant, en secondes. */
export function expectedPos(m: { playing: boolean; pos: number; at: number }): number {
  return m.playing ? Math.max(0, m.pos + (Date.now() + useAct.getState().skew - m.at) / 1000) : m.pos;
}

// ------------------------------------------------------------------ Annotations d'un écran partagé

export const STROKE_MS = 8000;
let strokeId = 0;
export function onAnnot(d: any) {
  inOrder(async () => {
    if (!here(d.channel_id)) return;
    const to = d.to as number;
    if (d.clear) return useAct.setState((s) => ({ strokes: { ...s.strokes, [to]: [] } }));
    if (d.who !== undefined) {
      useAct.setState((s) => {
        const annot = { ...s.annot };
        if (d.who === 'none') delete annot[to];
        else annot[to] = { who: d.who, key: d.key ?? null, stream: d.stream ?? undefined };
        return { annot };
      });
      return;
    }
    const pol = useAct.getState().annot[to];
    if (!pol) return;
    const v = await unseal(d.d, pol.key, to, d.channel_id);
    if (!Array.isArray(v?.p) || v.p.length < 2 || v.p.length > 2000 || !v.p.every(num)) return;
    addStroke(to, d.from, v.p, !!v.live);
  });
}

/** Ajoute un trait (ou remplace le trait en cours de la même personne). */
function addStroke(to: number, from: number, p: number[], live: boolean) {
  const now = Date.now();
  useAct.setState((s) => ({
    strokes: { ...s.strokes, [to]: [...(s.strokes[to] ?? []).filter((x) => now - x.at < STROKE_MS && !(x.live && x.from === from)).slice(-60), { id: ++strokeId, from, p, at: now, live }] },
  }));
}

export const mayAnnotate = (sharer: number, me: number, p?: AnnotPolicy) => !!p && (sharer === me || p.who === 'all' || p.who.includes(me));

export async function openAnnotations(who: 'all' | 'none' | number[]) {
  const v = useVoice.getState();
  const me = S().me?.id;
  if (!v.channelId || !me) return;
  try {
    const key = who === 'none' ? undefined : useAct.getState().annot[me]?.key ?? (await newKey(v.channelId));
    gatewaySend('VOICE_ANNOT', { a: 'open', who, key, stream: v.screenStream?.id });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}
export const clearAnnotations = () => gatewaySend('VOICE_ANNOT', { a: 'clear' });
export function sendStroke(to: number, p: number[], live: boolean) {
  const ch = useVoice.getState().channelId;
  const pol = useAct.getState().annot[to];
  const me = S().me?.id;
  if (!ch || !pol || !me) return;
  addStroke(to, me, p, live);
  ordered(async () => gatewaySend('VOICE_ANNOT', { a: 'draw', to, d: await seal({ p, live }, pol.key, to, ch) }));
}

// ------------------------------------------------------------------ Salon d'absence

/** Signe d'activité, une fois par minute au plus : la personne ne sera pas déplacée. */
let aliveAt = 0;
export function alive(force = false) {
  if (!useVoice.getState().channelId || (!force && Date.now() - aliveAt < 60_000)) return;
  aliveAt = Date.now();
  gatewaySend('VOICE_ALIVE', {});
}

/** Déplacement demandé par le serveur : même geste que rejoindre un salon, micro coupé. */
export async function onAbsent(d: { channel_id: number; name: string; from: number; from_name: string; minutes: number }) {
  if (!here(d.from)) return;
  await joinVoice(d.channel_id);
  if (!here(d.channel_id)) return;
  if (!useVoice.getState().muted) toggleMute();
  useAct.setState({ absent: { to: d.channel_id, from: d.from, from_name: d.from_name, name: d.name, minutes: d.minutes } });
}

/** Branchements, une seule fois (appelé à l'ouverture de la connexion au serveur). */
let wired = false;
export function initCallActivity() {
  if (wired) return;
  wired = true;
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, () => alive(), { passive: true, capture: true });
  // Appel quitté ou changé : rien ne reste de l'activité. Et parler compte comme une activité.
  useVoice.subscribe((v, old) => {
    if (v.channelId !== old.channelId) {
      keys.clear();
      useAct.setState({ ...EMPTY });
      if (v.channelId && useAct.getState().absent && v.channelId !== useAct.getState().absent!.to) useAct.setState({ absent: null });
    }
    const me = S().me?.id;
    if (me && v.speaking[me] && !old.speaking[me]) alive();
  });
  startOverlay();
  // Application PC : jouer compte aussi, sans parler ni toucher Zouplin. Rien n'est envoyé d'autre que « actif ».
  if (isDesktopApp()) {
    window.setInterval(async () => {
      if (!useVoice.getState().channelId) return;
      const g = await (window as any).__TAURI_INTERNALS__.invoke('detect_activity').catch(() => null);
      if (g?.type === 'playing') alive();
    }, 60_000);
  }
}
