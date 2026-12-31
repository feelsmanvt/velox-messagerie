import { mediaUrl } from './api';
import { flashCall } from './flash';
import { settings } from './settings';
import { applySink, trackCtx } from './audioOut';

// Sons synthétisés (aucun fichier externe) + sons personnalisés envoyés par l'utilisateur.
export const SOUNDS: Record<string, string> = {
  ping: 'Ping',
  pop: 'Pop',
  chime: 'Carillon',
  soft: 'Doux',
  ring: 'Sonnerie',
  custom: 'Personnalisé',
  none: 'Aucun',
};

let ctx: AudioContext | null = null;
const newCtx = () => {
  const c = new AudioContext();
  trackCtx(c);
  return c;
};
// Sur mobile, le moteur audio démarre en pause (créé hors d'un geste) ou s'y remet après un passage
// en arrière-plan : on le relance à chaque son et au premier geste, sinon plus aucun son ne sort.
function wake(c: AudioContext) {
  if (c.state !== 'running') void c.resume().catch(() => {});
}
const ac = () => {
  ctx ??= newCtx();
  wake(ctx);
  return ctx;
};
for (const ev of ['pointerdown', 'touchstart', 'keydown']) {
  window.addEventListener(ev, () => wake((ctx ??= newCtx())), { capture: true, passive: true });
}
document.addEventListener('visibilitychange', () => {
  if (ctx && document.visibilityState === 'visible') wake(ctx);
});

function tone(freqs: number[], dur: number, type: OscillatorType, vol: number, gap = 0) {
  const c = ac();
  freqs.forEach((f, i) => {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.value = f;
    const t = c.currentTime + i * (dur + gap);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  });
}

let ringAudio: HTMLAudioElement | null = null;
let ringTimer: number | undefined;

export function playSound(name: string, customUrl?: string) {
  const vol = settings().soundVolume;
  if (vol <= 0) return;
  try {
    switch (name) {
      case 'ping': return tone([880, 1320], 0.12, 'sine', 0.25 * vol);
      case 'pop': return tone([520], 0.08, 'triangle', 0.35 * vol);
      case 'chime': return tone([660, 880, 1100], 0.18, 'sine', 0.2 * vol, 0.02);
      case 'soft': return tone([440, 550], 0.25, 'sine', 0.15 * vol);
      case 'ring': return tone([620, 780, 620, 780], 0.22, 'sine', 0.25 * vol, 0.05);
      case 'custom':
        if (customUrl) {
          const a = new Audio(mediaUrl(customUrl));
          a.volume = vol;
          void applySink(a).finally(() => void a.play());
        }
        return;
    }
  } catch {
    /* audio bloqué par le navigateur avant interaction */
  }
}

/** Sons choisis pour une personne ; absent : les sons habituels. */
export type PersonSound = { call?: string; callUrl?: string; callName?: string; msg?: string; msgUrl?: string; msgName?: string };

export function playNotify(userId?: number) {
  const s = settings();
  const p = userId ? s.personSounds?.[userId] : undefined;
  if (p?.msg) return playSound(p.msg, p.msgUrl);
  playSound(s.notifySound, s.customNotifyUrl);
}

export function startRinging(userId?: number) {
  stopRinging();
  flashCall(true);
  const s = settings();
  const p = userId ? s.personSounds?.[userId] : undefined;
  const ring = () => (p?.call ? playSound(p.call, p.callUrl) : playSound(s.callSound, s.customCallUrl));
  ring();
  ringTimer = window.setInterval(ring, 2500);
}
export function stopRinging() {
  flashCall(false);
  clearInterval(ringTimer);
  ringAudio?.pause();
  ringAudio = null;
}
