// Micro traité selon le réglage de suppression du bruit. Tout tourne sur l'appareil : aucune API externe.
//  - off     : son brut
//  - browser : suppression intégrée du navigateur / téléphone (aucun traitement en plus : délai minimal)
//  - gate    : filtre passe-haut + porte de bruit (coupe le micro pendant les silences)
import { settings, updateSettings, type Settings } from './settings';

export type NoiseMode = 'off' | 'browser' | 'gate';
export type Mic = { stream: MediaStream; stop: () => void };

/** Indique si quelqu'un d'autre parle dans l'appel (fourni par voice.ts, évite une dépendance circulaire). */
let remoteSpeaking: () => boolean = () => false;
export function setRemoteSpeakingProbe(fn: () => boolean) {
  remoteSpeaking = fn;
}

export async function openProcessedMic(): Promise<Mic> {
  const s = settings();
  const mode = s.noiseMode as NoiseMode;
  // Sur l'app Android, l'annulation d'écho matérielle (mode communication) fait déjà le travail :
  // le filtre logiciel en plus étouffait la voix au point qu'on ne nous entendait plus.
  const android = !!(window as unknown as { VeloxAndroid?: unknown }).VeloxAndroid;
  const guard = s.echoGuard === true && !android;
  const audio: MediaTrackConstraints = {
    echoCancellation: s.echoCancellation,
    noiseSuppression: mode === 'browser' || mode === 'gate',
    autoGainControl: s.autoGain,
    channelCount: 1,
    // Qualité pleine bande (celle d'Opus) et tampon de capture le plus court possible.
    sampleRate: { ideal: 48000 },
    sampleSize: { ideal: 16 },
    latency: { ideal: 0.01 },
  } as MediaTrackConstraints;
  const pick = await resolveMic(s);
  let raw: MediaStream;
  try {
    raw = await navigator.mediaDevices.getUserMedia({ audio: pick.id ? { ...audio, deviceId: { exact: pick.id } } : audio, video: false });
  } catch (e) {
    // Micro choisi indisponible (débranché, occupé) : micro par défaut, sans effacer le choix enregistré.
    if (!pick.id) throw e;
    raw = await navigator.mediaDevices.getUserMedia({ audio, video: false });
  }
  // Vérification « micro muet » en arrière-plan (ne retarde pas l'appel), seulement si l'on n'a pas choisi
  // de micro : un micro choisi n'est jamais remplacé (Voicemeeter, par exemple, envoie un silence parfait quand on se tait).
  if (!pick.explicit) void avoidSilentMic(raw, audio);
  const stopRaw = () => raw.getTracks().forEach((t) => t.stop());
  if (!guard && (mode === 'off' || mode === 'browser')) return { stream: raw, stop: stopRaw };

  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const timers: number[] = [];
  const cleanups: (() => void)[] = [];
  const src = ctx.createMediaStreamSource(raw);
  let node: AudioNode = src;

  if (mode === 'gate') {
    // Porte de bruit : coupe le micro pendant les silences.
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 90;
    const gate = ctx.createGain();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    node.connect(hp);
    hp.connect(an);
    node = hp.connect(gate);
    const buf = new Float32Array(512);
    let openUntil = 0;
    timers.push(window.setInterval(() => {
      an.getFloatTimeDomainData(buf);
      const now = performance.now();
      if (rms(buf) > settings().gateThreshold) openUntil = now + 250;
      gate.gain.setTargetAtTime(now < openUntil ? 1 : 0, ctx.currentTime, 0.015);
    }, 20));
  }

  if (guard) {
    // Anti-écho renforcé : quand l'autre parle et que notre micro ne capte qu'un son faible
    // (sa voix qui ressort de nos haut-parleurs), on baisse fortement le micro. Si l'on parle
    // vraiment (son fort et proche), le micro reste ouvert : on peut se couper la parole.
    const duck = ctx.createGain();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    node = node.connect(duck);
    const buf = new Float32Array(512);
    let holdUntil = 0;
    timers.push(window.setInterval(() => {
      an.getFloatTimeDomainData(buf);
      const now = performance.now();
      const local = rms(buf);
      if (remoteSpeaking()) holdUntil = now + 300;
      // Seuil bas : seul un son très faible (l'écho) est atténué, et jamais complètement.
      const echoLikely = now < holdUntil && local < 0.02;
      duck.gain.setTargetAtTime(echoLikely ? 0.4 : 1, ctx.currentTime, echoLikely ? 0.03 : 0.05);
    }, 20));
  }

  const out = ctx.createMediaStreamDestination();
  node.connect(out);
  timers.push(window.setInterval(() => ctx.state === 'suspended' && void ctx.resume(), 1000));
  if (ctx.state === 'suspended') void ctx.resume();
  return {
    stream: out.stream,
    stop: () => {
      timers.forEach(clearInterval);
      cleanups.forEach((f) => f());
      void ctx.close();
      stopRaw();
    },
  };
}

/** Micro de remplacement pour cette session seulement (le micro par défaut ne captait rien). Jamais enregistré. */
let sessionMic: string | null = null;
export function setSessionMic(id: string | null) {
  sessionMic = id;
}

/** Micro à ouvrir : celui choisi dans les réglages (par identifiant, sinon par nom), ou celui de la session. */
async function resolveMic(s: Settings): Promise<{ id: string | null; explicit: boolean }> {
  if (!s.micDeviceId && !s.micLabel) return { id: sessionMic, explicit: false };
  let list: MediaDeviceInfo[] = [];
  try {
    list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  } catch {
    /* liste indisponible : on tente l'identifiant enregistré */
  }
  if (!list.length || list.some((d) => d.deviceId === s.micDeviceId)) return { id: s.micDeviceId || null, explicit: true };
  const byLabel = s.micLabel ? list.find((d) => d.label === s.micLabel) : undefined;
  if (byLabel) {
    // Même micro, nouvel identifiant : on le met à jour pour la prochaine fois.
    void updateSettings({ micDeviceId: byLabel.deviceId });
    return { id: byLabel.deviceId, explicit: true };
  }
  // Micro choisi absent (débranché) : micro par défaut pour cette fois, le choix reste enregistré.
  return { id: null, explicit: true };
}

/** Vrai si le flux ne contient que des zéros exacts (micro virtuel, débranché ou coupé par le système).
 *  Un vrai micro a toujours un léger souffle, même dans une pièce silencieuse. */
async function isDeadSilent(stream: MediaStream, ms = 900): Promise<boolean> {
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    if (ctx.state !== 'running') return false; // impossible de mesurer : on ne conclut rien
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(2048);
    const end = performance.now() + ms;
    while (performance.now() < end) {
      await new Promise((r) => setTimeout(r, 100));
      an.getFloatTimeDomainData(buf);
      for (let i = 0; i < buf.length; i++) if (buf[i] !== 0) return false;
    }
    return true;
  } finally {
    void ctx.close();
  }
}

const VIRTUAL = /steam|voicemeeter|vb-audio|virtual|cable|stereo mix|mixage st/i;

/** Si le micro ouvert ne capte rien, cherche un autre micro qui capte (vrais micros d'abord) et le signale :
 *  l'appelant bascule alors dessus. Ne touche pas au micro en cours d'utilisation. */
async function avoidSilentMic(raw: MediaStream, audio: MediaTrackConstraints): Promise<void> {
  const current = raw.getAudioTracks()[0];
  if (!current || !(await isDeadSilent(raw))) return;
  // Micro fermé pendant la mesure (appel quitté, test arrêté) : un flux arrêté est muet, ce n'est pas une panne.
  if (current.readyState !== 'live') return;
  const curId = current.getSettings().deviceId;
  const curLabel = current.label ?? '';
  const devices = (await navigator.mediaDevices.enumerateDevices())
    .filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications' && d.deviceId !== curId)
    .sort((a, b) => Number(VIRTUAL.test(a.label)) - Number(VIRTUAL.test(b.label)));
  for (const d of devices) {
    let s: MediaStream | null = null;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: d.deviceId } }, video: false });
      if (!(await isDeadSilent(s, 700))) {
        s.getTracks().forEach((t) => t.stop());
        if (current.readyState === 'live') silentSwitch?.(curLabel, d.label || 'un autre micro', d.deviceId);
        return;
      }
    } catch {
      /* micro occupé ou indisponible */
    }
    s?.getTracks().forEach((t) => t.stop());
  }
  if (current.readyState === 'live') silentSwitch?.(curLabel, '', '');
}

/** Prévenu quand le micro choisi est muet (et du micro de remplacement, s'il y en a un). */
let silentSwitch: ((from: string, to: string, deviceId: string) => void) | null = null;
export function onSilentMic(fn: (from: string, to: string, deviceId: string) => void) {
  silentSwitch = fn;
}

function rms(buf: Float32Array) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}
