// Application Android : bulles de discussion et raccourcis de l'icône. Tout reste sur le téléphone.
import { create } from 'zustand';
import { api } from './api';
import { isMasked, withoutMasked } from './masked';
import { openChannel } from './open';
import { settings } from './settings';
import { displayName, openModal, S, setS, useStore } from './store';
import { joinVoice, useVoice } from './voice';

const bridge = () => (window as any).VeloxAndroid;
export const canBubble = () => bridge()?.bubblesSupported?.() === true;
/** Conversation affichée dans une bulle (0 : application entière). */
export const bubbleId = Number(new URLSearchParams(location.search).get('bulle')) || 0;

export type BubblePrefs = { on: boolean; who: 'close' | 'friends' | 'chosen'; list: number; chosen: number[] };
const KEY = 'velox-bulles';
const DEF: BubblePrefs = { on: false, who: 'friends', list: 0, chosen: [] };
const read = (): BubblePrefs => { try { return { ...DEF, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return DEF; } };
export const useBubbles = create<BubblePrefs>(read);
export function setBubbles(p: Partial<BubblePrefs>) {
  useBubbles.setState(p);
  try { localStorage.setItem(KEY, JSON.stringify(useBubbles.getState())); } catch { /* stockage refusé */ }
  void send();
}

/** Amis, relus au plus toutes les 10 minutes. */
let friends = new Set<number>();
let friendsAt = 0;
export async function loadFriends(): Promise<number> {
  if (Date.now() - friendsAt > 600_000) {
    friendsAt = Date.now();
    await api<any[]>('/me/relationships').then((l) => { friends = new Set(l.filter((r) => r.status === 'friend').map((r) => r.user.id)); }, () => { friendsAt = 0; });
  }
  return friends.size;
}

/** Conversations qui peuvent ouvrir une bulle. Une discussion masquée n'en fait jamais partie. */
function allowed(): number[] {
  const b = useBubbles.getState();
  if (!b.on) return [];
  const list = S().friendLists.find((l) => l.id === b.list)?.members ?? [];
  return withoutMasked(S().privateChannels).filter((c: any) => {
    if (isMasked(c.id) || c.kind === 'self') return false;
    if (b.who === 'chosen') return b.chosen.includes(c.id);
    const o = other(c);
    return !!o && (b.who === 'friends' ? friends.has(o) : list.includes(o));
  }).map((c: any) => c.id);
}
const other = (c: any) => (c.kind === 'dm' ? c.members?.find((u: any) => u.id !== S().me?.id)?.id : undefined);

const VOICE = 'velox-dernier-vocal';
let last = '';
async function send() {
  if (canBubble() && useBubbles.getState().on && useBubbles.getState().who === 'friends') await loadFriends();
  const a = bridge();
  if (!a || bubbleId || !S().me) return;
  if (a.setBubbles) {
    const ids = allowed();
    const json = JSON.stringify(ids);
    if (json !== last) { last = json; a.setBubbles(json); }
  }
  if (!a.setShortcuts) return;
  // Mode confidentialité : ni nom ni salon sur l'écran d'accueil. (Le verrouillage est vérifié par l'application.)
  const out: any[] = [];
  if (!settings().privacyMode) {
    const dm = withoutMasked(S().privateChannels).filter((c: any) => c.kind === 'dm' && c.last_message_id).sort((x: any, y: any) => y.last_message_id - x.last_message_id)[0];
    const u = dm?.members?.find((x: any) => x.id !== S().me?.id);
    if (u) out.push({ kind: 'chat', channel: dm.id, server: 0, name: displayName(u), avatar: u.avatar_url ?? '' });
    try {
      const v = JSON.parse(localStorage.getItem(VOICE) ?? 'null');
      const c: any = v && S().servers[v.server]?.channels.find((x: any) => x.id === v.channel);
      if (c) out.push({ kind: 'voice', channel: c.id, server: v.server, name: c.name });
    } catch { /* rien de gardé */ }
  }
  const s = JSON.stringify(out);
  if (s !== lastShort) { lastShort = s; a.setShortcuts(s); }
}
let lastShort = '';

let timer: number | undefined;
export function startPhone() {
  const a = bridge();
  if (!a || timer) return;
  const soon = () => { clearTimeout(timer); timer = window.setTimeout(() => void send(), 1200); };
  timer = 1;
  (window as any).__veloxAction = (name: string, channel: number, server: number) => {
    if (name === 'new') openModal('goto');
    else if (name === 'scan') openModal('cardScan');
    else if (name === 'voice') void openChannel(channel, server).then(() => joinVoice(channel));
  };
  useStore.subscribe((s, p) => { if (s.privateChannels !== p.privateChannels || s.friendLists !== p.friendLists || s.servers !== p.servers || s.me !== p.me) soon(); });
  useVoice.subscribe((v) => {
    const sv = v.channelId && Object.values(S().servers).find((x: any) => x.channels.some((c: any) => c.id === v.channelId));
    if (sv) { localStorage.setItem(VOICE, JSON.stringify({ channel: v.channelId, server: (sv as any).server.id })); soon(); }
  });
  soon();
}

/** Page ouverte dans une bulle : une seule conversation, sans menu. */
export function startBubble() {
  if (!bubbleId) return;
  document.documentElement.classList.add('bubble');
  setS({ route: { view: 'home', channelId: bubbleId } as any });
}
export const openFull = (channel: number) => bridge()?.openFull?.(channel);
