// Bots de développeurs côté application : messages éphémères (avec boutons), fenêtres de saisie,
// commandes de menu (« Applications » au clic droit) et sons diffusés par un bot en vocal.
import { api, mediaUrl } from './api';
import { getUser, Message, openModal, S, setS, toast } from './store';
import { uiConfirm } from './dialog';
import { useVoice } from './voice';

// ------------------------------------------------------------------ Messages éphémères

/** Identifiant local (négatif) d'un message éphémère : il ne se mélange jamais aux vrais messages. */
const ephId = (eid: number) => -(1_000_000_000 + eid);

/** Message visible par la seule personne : affiché dans le salon jusqu'au rechargement (ou « Ignorer »). */
export function showEphemeral(d: { id?: number; channel_id: number; bot_id: number; content: string; components?: any[]; update?: boolean }) {
  const list = S().messages[d.channel_id];
  if (!list) {
    // Salon pas ouvert : simple notification.
    if (!d.update) toast(d.content || 'Réponse du bot', 'ok', { ms: 8000 });
    return;
  }
  const eid = d.id ?? Math.floor(Math.random() * 1e8);
  const id = ephId(eid);
  const existing = list.find((m) => m.id === id);
  const msg: Message = {
    ...(existing ?? {
      id, channel_id: d.channel_id, author_id: d.bot_id, author: getUser(d.bot_id) ?? null, encrypted: false, kind: 'default', attachments: [], mentions: [],
      pinned: false, created_at: new Date().toISOString(), reactions: [],
    }),
    content: d.content,
    ...({ components: d.components?.length ? d.components : null, ephemeral_id: eid } as any),
    edited_at: existing && d.update ? new Date().toISOString() : null,
  };
  setS({ messages: { ...S().messages, [d.channel_id]: existing ? list.map((m) => (m.id === id ? msg : m)) : [...list, msg] } });
}

export function dismissEphemeral(m: Message) {
  const list = S().messages[m.channel_id];
  if (list) setS({ messages: { ...S().messages, [m.channel_id]: list.filter((x) => x.id !== m.id) } });
}

// ------------------------------------------------------------------ Commandes de menu

/** Commandes « Applications » d'un serveur pour un message ou un membre. */
export function appCommands(serverId: number | null | undefined, kind: 'message' | 'user'): any[] {
  if (!serverId) return [];
  return (S().appCmds[serverId] ?? []).filter((c) => c.type === kind);
}

/** Charge les commandes d'un serveur si elles ne le sont pas encore (menu ouvert hors d'un salon). */
export function loadAppCommands(serverId: number) {
  if (S().appCmds[serverId]) return;
  void api<any[]>(`/servers/${serverId}/commands`).then((list) => setS({ appCmds: { ...S().appCmds, [serverId]: list } })).catch(() => {});
}

export async function runAppCommand(channelId: number, cmd: any, targetId: number) {
  try {
    const r: any = await api(`/channels/${channelId}/interactions`, { body: { bot_id: cmd.bot_id, command: cmd.name, type: cmd.type, target_id: targetId } });
    if (!r.delivered) toast(`${cmd.bot?.username ?? 'Le bot'} est hors ligne`, 'error');
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

// ------------------------------------------------------------------ Fenêtres de saisie

export function showModal(d: { modal_token: string; bot_id: number; modal: any }) {
  openModal('botModal', { token: d.modal_token, botId: d.bot_id, modal: d.modal });
}

// ------------------------------------------------------------------ Son diffusé par un bot en vocal

type BotAudio = { channel_id: number; bot: any; url: string; title: string; volume: number; loop: boolean; live: boolean; started_at: number };
let audio: HTMLAudioElement | null = null;
let current: BotAudio | null = null;
const listeners = new Set<() => void>();
const LOCAL_VOL = 'velox.botAudioVolume';

export function botAudioState(): BotAudio | null {
  return current;
}
export function onBotAudio(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}
const notify = () => listeners.forEach((f) => f());

export function localBotVolume(): number {
  const v = Number(localStorage.getItem(LOCAL_VOL));
  return Number.isFinite(v) && localStorage.getItem(LOCAL_VOL) !== null ? Math.max(0, Math.min(1, v)) : 0.8;
}
export function setLocalBotVolume(v: number) {
  localStorage.setItem(LOCAL_VOL, String(v));
  if (audio && current) audio.volume = current.volume * v;
  notify();
}

/** Son hébergé hors de Zouplin : son hôte verrait l'adresse IP de l'auditeur, on demande donc avant
 *  (une fois par site, choix gardé sur cet appareil). */
const HOSTS = 'velox:bot-audio-hosts';
async function audioAllowed(url: string, bot: string): Promise<boolean> {
  if (url.startsWith('/media/')) return true;
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    return false;
  }
  const list: Record<string, boolean> = JSON.parse(localStorage.getItem(HOSTS) || '{}');
  if (list[host]) return true;
  const ok = await uiConfirm(`${bot} diffuse un son hébergé sur ${host}. Ce site verra votre adresse IP. Écouter ?`, { danger: false });
  if (ok) localStorage.setItem(HOSTS, JSON.stringify({ ...list, [host]: true }));
  return ok;
}

export async function playBotAudio(d: BotAudio) {
  if (useVoice.getState().channelId !== d.channel_id) return;
  asked = d.started_at;
  if (!(await audioAllowed(d.url, d.bot?.username ?? 'Un bot'))) return;
  // Pendant la question : salon quitté, son arrêté ou remplacé.
  if (asked !== d.started_at || useVoice.getState().channelId !== d.channel_id) return;
  watchVoice();
  stopBotAudio(false);
  current = d;
  const a = new Audio(d.url.startsWith('/media/') ? mediaUrl(d.url) : d.url);
  a.crossOrigin = 'anonymous';
  a.loop = d.loop;
  a.volume = d.volume * localBotVolume();
  a.muted = useVoice.getState().deafened;
  if (!d.live) {
    // Reprendre au bon endroit pour qui arrive en cours de diffusion.
    a.addEventListener('loadedmetadata', () => {
      const elapsed = (Date.now() - d.started_at) / 1000;
      if (Number.isFinite(a.duration) && a.duration > 0) {
        if (elapsed < a.duration) a.currentTime = elapsed;
        else if (d.loop) a.currentTime = elapsed % a.duration;
        else return stopBotAudio();
      }
    }, { once: true });
  }
  a.onended = () => { if (!d.loop) stopBotAudio(); };
  audio = a;
  void a.play().catch(() => toast(`Cliquez dans la page pour entendre ${d.bot?.username ?? 'le bot'}`, 'ok'));
  notify();
}

let asked = 0;

export function stopBotAudio(n = true) {
  if (n) asked = 0;
  if (audio) {
    audio.pause();
    audio.src = '';
  }
  audio = null;
  current = null;
  if (n) notify();
}

/** Sourdine du casque : le son du bot suit ; quitter le salon l'arrête (abonnement posé au premier son). */
let watching = false;
function watchVoice() {
  if (watching) return;
  watching = true;
  useVoice.subscribe((s, prev) => {
    if (audio && s.deafened !== prev.deafened) audio.muted = s.deafened;
    if (current && s.channelId !== current.channel_id) stopBotAudio();
  });
}

export async function stopBotAudioForAll(channelId: number) {
  try {
    await api(`/channels/${channelId}/audio`, { method: 'DELETE' });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}
