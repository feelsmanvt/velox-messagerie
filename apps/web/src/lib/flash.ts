// Signal visuel : une lueur autour de Zouplin pour les appels et les messages, et la lampe du téléphone.
// Jamais plus d'un signal par seconde ; sans mouvement si les animations sont réduites.
import { create } from 'zustand';
import { settings } from './settings';

export type FlashSettings = { on: boolean; calls: boolean; mentions: boolean; dms: boolean; color: string; torch: boolean };
export const FLASH_OFF: FlashSettings = { on: false, calls: true, mentions: true, dms: true, color: '#ffffff', torch: false };
export const flashSettings = (): FlashSettings => ({ ...FLASH_OFF, ...(settings().flash ?? {}) });
export const calm = () => settings().reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches;

/** `n` : numéro du signal, 0 si rien n'est affiché. */
export const useFlash = create<{ n: number; hold: boolean }>(() => ({ n: 0, hold: false }));
let last = 0;
let off: number | undefined;
let loop: number | undefined;

function glow(ms = 1600) {
  const now = Date.now();
  if (now - last < 1000) return;
  last = now;
  useFlash.setState((s) => ({ n: s.n + 1 }));
  clearTimeout(off);
  if (!useFlash.getState().hold) off = window.setTimeout(() => useFlash.setState({ n: 0 }), ms);
}

export function flash(kind: 'mentions' | 'dms') {
  const f = flashSettings();
  if (!f.on || !f[kind]) return;
  glow();
  if (f.torch) void torch(1);
}

/** Appel : le signal revient jusqu'à la réponse. */
export function flashCall(ringing: boolean) {
  clearInterval(loop);
  loop = undefined;
  const f = flashSettings();
  if (!ringing || !f.on || !f.calls) {
    if (useFlash.getState().hold) useFlash.setState({ n: 0, hold: false });
    return void stopTorch();
  }
  useFlash.setState({ hold: true });
  glow();
  if (!calm()) loop = window.setInterval(glow, 2000);
  if (f.torch) void torch(30);
}

export const tryFlash = () => { glow(); if (flashSettings().torch) void torch(1); };

// ------------------------------------------------------------------ Lampe

let light: MediaStreamTrack | null = null;
let run = 0;
function stopTorch() {
  run++;
  light?.stop();
  light = null;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Allume la lampe par la caméra arrière, sans rien enregistrer. Silencieux si l'appareil n'en a pas. */
async function torch(times: number) {
  stopTorch();
  const mine = run;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: 'environment' } } });
    const track = s.getVideoTracks()[0];
    if (mine !== run) return track.stop();
    light = track;
    if (!(track.getCapabilities?.() as any)?.torch) return stopTorch();
    for (let i = 0; i < times && mine === run; i++) {
      await track.applyConstraints({ advanced: [{ torch: true } as any] });
      await wait(700);
      await track.applyConstraints({ advanced: [{ torch: false } as any] });
      await wait(1300);
    }
  } catch { /* pas de lampe, ou accès refusé */ }
  if (mine === run) stopTorch();
}
