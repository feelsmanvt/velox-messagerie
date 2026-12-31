// Affichage en jeu (application PC pour Windows) : qui parle, dans une petite fenêtre au-dessus du jeu.
// Réglage propre à cet appareil.
import { create } from 'zustand';
import { mediaUrl } from './api';
import { isDesktopApp } from './settings';
import { displayName, getUser, S, useStore } from './store';
import { useVoice } from './voice';

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type OverlayPrefs = { on: boolean; corner: Corner; size: 'small' | 'medium' | 'large'; talkingOnly: boolean };
export const OVERLAY_SIZES = { small: 26, medium: 34, large: 44 };
const KEY = 'velox-overlay';
/** Activé de base ; le choix de la personne est gardé. */
const DEF: OverlayPrefs = { on: true, corner: 'top-left', size: 'medium', talkingOnly: false };
const read = (): OverlayPrefs => { try { return { ...DEF, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return DEF; } };
export const useOverlay = create<OverlayPrefs & { /** Application trop ancienne pour cette fenêtre. */ old: boolean }>(() => ({ ...read(), old: false }));
export function setOverlay(p: Partial<OverlayPrefs>) {
  useOverlay.setState(p);
  const { on, corner, size, talkingOnly } = useOverlay.getState();
  try { localStorage.setItem(KEY, JSON.stringify({ on, corner, size, talkingOnly })); } catch { /* stockage refusé */ }
  last = '';
  push();
}
export const canOverlay = () => isDesktopApp() && /Windows/.test(navigator.userAgent);

const invoke = (cmd: string, args?: unknown): Promise<unknown> => (window as any).__TAURI_INTERNALS__.invoke(cmd, args);
let last = '';
let shown = false;
let sentAt = 0;

// Un ordre à la fois, et seulement le dernier voulu : un « afficher » encore en route ne peut plus
// rouvrir la fenêtre après un « cacher ».
let wanted: unknown = null;
let applied: unknown = null;
let busy = false;
async function apply(args: unknown) {
  wanted = args;
  if (busy) return;
  busy = true;
  while (applied !== wanted) {
    const now = wanted;
    applied = now;
    try {
      await invoke(now ? 'overlay_show' : 'overlay_hide', now ?? undefined);
      if (now && useOverlay.getState().old) useOverlay.setState({ old: false });
    } catch {
      if (now) { shown = false; useOverlay.setState({ old: true }); }
    }
  }
  busy = false;
}

function push() {
  const o = useOverlay.getState();
  const v = useVoice.getState();
  // Zouplin au premier plan : l'appel est déjà à l'écran.
  if (!o.on || !v.channelId || document.hasFocus()) {
    if (shown) { shown = false; last = ''; void apply(null); }
    return;
  }
  const size = OVERLAY_SIZES[o.size];
  const people = (S().voiceStates[v.channelId] ?? [])
    .map((p) => {
      const u = getUser(p.user_id);
      const avatar = u?.avatar_url ? new URL(mediaUrl(u.avatar_url), location.href).href : '';
      return { name: displayName(u), hue: (p.user_id * 47) % 360, avatar, on: !!v.speaking[p.user_id], muted: !!p.state?.muted };
    })
    .filter((p) => !o.talkingOnly || p.on)
    .slice(0, 12);
  const args = { corner: o.corner, width: 260, height: Math.max(1, people.length) * (size + 6) + 10, state: { people, size, right: o.corner.endsWith('right') } };
  const key = JSON.stringify(args);
  if (key === last && Date.now() - sentAt < 3000) return;
  last = key;
  sentAt = Date.now();
  shown = true;
  void apply(args);
}

let started = false;
export function startOverlay() {
  if (started || !canOverlay()) return;
  started = true;
  useVoice.subscribe(push);
  useStore.subscribe((s, p) => s.voiceStates !== p.voiceStates && push());
  window.addEventListener('focus', push);
  window.addEventListener('blur', push);
  // Rappel régulier : la fenêtre s'efface seule si Zouplin ne répond plus.
  window.setInterval(push, 3000);
}
