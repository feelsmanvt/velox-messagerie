// Sortie son choisie dans Paramètres → Voix & vidéo (haut-parleurs, casque…).
// Chrome, Edge et l'application Windows savent changer de sortie (setSinkId) ; ailleurs, sortie par défaut.

import { settings } from './settings';

export const canPickOutput = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

let resolved: string | null = null;
let resolvedFor = '';

/** Identifiant de la sortie choisie ('' = par défaut), retrouvée par son nom si l'identifiant a changé. */
export async function speakerId(): Promise<string> {
  const s = settings();
  if (!s.speakerDeviceId && !s.speakerLabel) return '';
  const key = s.speakerDeviceId + '|' + s.speakerLabel;
  if (resolved !== null && resolvedFor === key) return resolved;
  let id = s.speakerDeviceId;
  try {
    const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
    if (outs.length && !outs.some((d) => d.deviceId === id)) id = outs.find((d) => d.label && d.label === s.speakerLabel)?.deviceId ?? '';
  } catch {
    /* liste indisponible : on garde l'identifiant enregistré */
  }
  resolved = id;
  resolvedFor = key;
  return id;
}

/** Envoie un élément audio / vidéo vers la sortie choisie. */
export async function applySink(el: HTMLMediaElement | null) {
  if (!el || !canPickOutput) return;
  const id = await speakerId();
  const cur = (el as HTMLMediaElement & { sinkId?: string }).sinkId ?? '';
  if (cur === id) return;
  await (el as HTMLMediaElement & { setSinkId: (id: string) => Promise<void> }).setSinkId(id).catch(() => {});
}

/** Même chose pour un AudioContext (sons de notification, amplification au-delà de 100 %). */
export async function applyCtxSink(ctx: AudioContext | null) {
  const c = ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void>; sinkId?: string }) | null;
  if (!c?.setSinkId) return;
  const id = await speakerId();
  if ((c.sinkId ?? '') === id) return;
  await c.setSinkId(id).catch(() => {});
}

/** Réapplique la sortie à tous les éléments de la page (changement en plein appel). */
export function reapplySinks() {
  resolved = null;
  document.querySelectorAll('audio, video').forEach((el) => void applySink(el as HTMLMediaElement));
  for (const ctx of ctxs) void applyCtxSink(ctx);
}

const ctxs = new Set<AudioContext>();
export function trackCtx(ctx: AudioContext) {
  ctxs.add(ctx);
  void applyCtxSink(ctx);
}
