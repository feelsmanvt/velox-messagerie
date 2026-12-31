// Appels et salons vocaux : WebRTC avec « perfect negotiation ».
// Deux modes, choisis par le serveur dans VOICE_JOINED :
//  * "mesh" : une connexion par participant (DM et groupes, chiffrés de bout en bout) ;
//  * "sfu"  : une seule connexion vers le serveur (pair 0) qui relaie les flux des
//    autres participants (salons vocaux de serveurs, sans limite pratique de taille).
// Les flux relayés par le SFU portent l'identifiant `u<id utilisateur>~<flux d'origine>`.
// La signalisation passe par la passerelle WebSocket (VOICE_SIGNAL).

import { create } from 'zustand';
import { gatewayOpen, gatewaySend } from './gateway';
import { navigate, S, toast } from './store';
import { onSilentMic, openProcessedMic, setRemoteSpeakingProbe, setSessionMic, type Mic } from './noise';
import { settings, updateSettings } from './settings';
import { onFloor, resetFloor, useFloor } from './floor';
import { dressCamera, savedBg, saveBg, type Bg, type Dressed } from './blur';
import { clientKind } from './api';

// `sid` : identifiant de cette connexion. S'il change chez l'autre (il a quitté puis rejoint, ou sa
// page s'est reconnectée), l'ancienne connexion est jetée et une neuve est créée des deux côtés :
// réutiliser l'ancienne laissait l'appel muet (« on ne s'entend plus »).
type Peer = {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  polite: boolean;
  streams: MediaStream[];
  sid: string;
  remoteSid?: string;
  offerAt: number;
  badSince: number;
  lastRestart: number;
  timer: number;
};

type VoiceUI = {
  channelId: number | null;
  muted: boolean;
  deafened: boolean;
  video: boolean;
  screen: boolean;
  localStream: MediaStream | null;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  remote: Record<number, MediaStream[]>;
  speaking: Record<number, boolean>;
  rev: number;
  /** État de la connexion à l'appel, affiché par une petite icône :
   *  connecting = en cours, connected = relié aux autres, waiting = seul dans l'appel, lost = coupé (reconnexion). */
  conn: 'connecting' | 'connected' | 'waiting' | 'lost';
  /** La connexion n'aboutit pas depuis plus de 15 secondes. */
  stuck: boolean;
  /** Caméra demandée, en cours de démarrage (le bouton réagit tout de suite). */
  camPending: boolean;
  /** Caméra utilisée : avant (user, image en miroir) ou arrière (environment). */
  facing: 'user' | 'environment';
  /** Nombre de caméras de l'appareil : le bouton « retourner » n'apparaît qu'à partir de deux. */
  camCount: number;
  /** Changement de caméra en cours. */
  flipping: boolean;
  /** Affichage de l'appel (session) : seulement les vidéos, montrer ma tuile. */
  onlyVideo: boolean;
  showSelf: boolean;
  /** Fenêtre « Partager votre écran » ouverte. */
  screenPicker: boolean;
  /** Réglages du partage d'écran en cours. */
  screenOpts: ScreenOptions | null;
  /** Son des partages d'écran coupé chez moi, par flux (clé : identifiant du flux). */
  streamMuted: Record<string, boolean>;
};

export const useVoice = create<VoiceUI>(() => ({
  channelId: null,
  muted: false,
  deafened: false,
  video: false,
  screen: false,
  localStream: null,
  cameraStream: null,
  screenStream: null,
  remote: {},
  speaking: {},
  rev: 0,
  conn: 'connecting',
  stuck: false,
  camPending: false,
  facing: 'user',
  camCount: 0,
  flipping: false,
  onlyVideo: false,
  showSelf: true,
  screenPicker: false,
  screenOpts: null,
  streamMuted: {},
}));

const peers = new Map<number, Peer>();
/** Pair 0 = SFU du serveur. */
const SFU = 0;
let mode: 'mesh' | 'sfu' = 'mesh';
/** Flux reçus du SFU, regroupés par utilisateur d'origine. */
const sfuStreams = new Map<number, MediaStream[]>();
let iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
let analyserTimer: number | undefined;
const analysers = new Map<string, { uid: number; stream: MediaStream; an: AnalyserNode }>();
let audioCtx: AudioContext | null = null;

function bump() {
  const remote: Record<number, MediaStream[]> = {};
  if (mode === 'sfu') sfuStreams.forEach((list, id) => (remote[id] = list));
  else peers.forEach((p, id) => (remote[id] = p.streams));
  useVoice.setState({ remote, rev: useVoice.getState().rev + 1 });
}

/**
 * Mesure du volume d'un flux audio, pour l'indicateur « parle ». Une entrée par flux : le son d'un
 * partage d'écran (flux qui porte aussi une vidéo) ne doit ni remplacer la mesure du micro ni
 * faire passer la personne pour « en train de parler ».
 */
function watchLevel(userId: number, stream: MediaStream) {
  if (!stream.getAudioTracks().length) return;
  const key = `${userId}:${stream.id}`;
  if (analysers.has(key)) return;
  audioCtx ??= new AudioContext();
  const src = audioCtx.createMediaStreamSource(stream);
  const an = audioCtx.createAnalyser();
  an.fftSize = 512;
  src.connect(an);
  analysers.set(key, { uid: userId, stream, an });
  if (!analyserTimer) {
    const buf = new Uint8Array(512);
    analyserTimer = window.setInterval(() => {
      if (audioCtx?.state === 'suspended') void audioCtx.resume();
      const speaking: Record<number, boolean> = {};
      analysers.forEach((a, k) => {
        const audio = a.stream.getAudioTracks();
        // Micro remplacé ou flux terminé : la mesure est retirée.
        if (!audio.length || audio.every((t) => t.readyState === 'ended')) return void analysers.delete(k);
        // Flux avec image = partage d'écran : son ignoré pour l'indicateur.
        if (a.stream.getVideoTracks().length) return;
        // Volume réel (RMS du signal) : fiable quel que soit le timbre de la voix.
        a.an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        speaking[a.uid] ||= Math.sqrt(sum / buf.length) > 0.04;
      });
      const me = S().me?.id;
      if (me && useVoice.getState().muted) speaking[me] = false;
      useVoice.setState({ speaking });
    }, 150);
  }
}

/** Retire les mesures de volume d'une personne (départ de l'appel). */
function dropLevels(userId: number) {
  for (const [k, a] of analysers) if (a.uid === userId) analysers.delete(k);
}

/** Pistes audio de partage d'écran (musique, jeux) : envoyées à 128 kb/s. */
const musicTracks = new Set<string>();

/** Voix : Opus à haut débit et priorité réseau haute (le navigateur l'envoie sinon vers 32 kb/s). */
function tuneAudio(sender: RTCRtpSender) {
  if (sender.track?.kind !== 'audio') return;
  try {
    const p = sender.getParameters();
    if (!p.encodings?.length) p.encodings = [{}];
    const e = p.encodings[0] as RTCRtpEncodingParameters & { networkPriority?: string };
    const target = musicTracks.has(sender.track.id) ? 128000 : 96000;
    if (e.maxBitrate === target) return;
    e.maxBitrate = target;
    e.priority = 'high';
    e.networkPriority = 'high';
    void sender.setParameters(p).catch(() => {});
  } catch {
    /* navigateur sans réglage d'envoi : on garde ses valeurs par défaut */
  }
}

function makePeer(userId: number): Peer {
  const existing = peers.get(userId);
  if (existing) return existing;
  const myId = S().me!.id;
  const pc = new RTCPeerConnection({ iceServers });
  // Face au SFU, le client est toujours le pair « courtois ».
  const peer: Peer = {
    pc, makingOffer: false, ignoreOffer: false, polite: userId === SFU || myId < userId, streams: [],
    sid: Math.random().toString(36).slice(2, 10), offerAt: 0, badSince: 0, lastRestart: 0, timer: 0,
  };
  peers.set(userId, peer);
  const v = useVoice.getState();
  for (const s of [v.localStream, v.cameraStream, v.screenStream]) s?.getTracks().forEach((t) => tuneAudio(pc.addTrack(t, s)));

  pc.onnegotiationneeded = async () => {
    try {
      peer.makingOffer = true;
      await pc.setLocalDescription();
      pc.getSenders().forEach(tuneAudio);
      peer.offerAt = Date.now();
      signal(userId, { description: pc.localDescription });
    } catch (e) {
      console.warn('négociation WebRTC', e);
    } finally {
      peer.makingOffer = false;
    }
  };
  pc.onicecandidate = (e) => e.candidate && signal(userId, { candidate: e.candidate });
  pc.ontrack = (e) => {
    const stream = e.streams[0] ?? new MediaStream([e.track]);
    if (userId === SFU) return onSfuTrack(e.track, stream);
    if (!peer.streams.includes(stream)) peer.streams.push(stream);
    if (e.track.kind === 'audio') watchLevel(userId, stream);
    stream.onremovetrack = () => {
      if (!stream.getTracks().length) peer.streams = peer.streams.filter((s) => s !== stream);
      bump();
    };
    e.track.onended = bump;
    bump();
  };
  pc.onconnectionstatechange = () => {
    updateConn();
    if (pc.connectionState === 'failed') restart(peer);
  };
  // Surveillance : offre restée sans réponse (signal perdu) ou réseau coupé trop longtemps.
  peer.timer = window.setInterval(() => {
    if (pc.signalingState === 'closed') return clearInterval(peer.timer);
    const now = Date.now();
    if (pc.signalingState === 'have-local-offer' && peer.offerAt && now - peer.offerAt > 6000 && pc.localDescription) {
      peer.offerAt = now;
      signal(userId, { description: pc.localDescription });
    }
    const st = pc.iceConnectionState;
    if (st === 'disconnected' || st === 'failed') {
      peer.badSince ||= now;
      if (now - peer.badSince > 5000) restart(peer);
    } else peer.badSince = 0;
  }, 2000);
  return peer;
}

/** Flux relayé par le SFU : on retrouve l'auteur grâce au préfixe `u<id>~`. */
function onSfuTrack(track: MediaStreamTrack, stream: MediaStream) {
  const m = /^u(\d+)~/.exec(stream.id);
  if (!m) return;
  const uid = Number(m[1]);
  const list = sfuStreams.get(uid) ?? [];
  if (!list.includes(stream)) list.push(stream);
  sfuStreams.set(uid, list);
  if (track.kind === 'audio') watchLevel(uid, stream);
  const drop = () => {
    if (stream.getTracks().every((t) => t.readyState === 'ended') || !stream.getTracks().length) {
      const l = (sfuStreams.get(uid) ?? []).filter((s) => s !== stream);
      if (l.length) sfuStreams.set(uid, l);
      else sfuStreams.delete(uid);
    }
    bump();
  };
  stream.onremovetrack = drop;
  track.onended = drop;
  track.onmute = bump;
  track.onunmute = bump;
  bump();
}

/** Redémarrage ICE (nouveau chemin réseau), au plus une fois toutes les 10 s. */
function restart(peer: Peer) {
  const now = Date.now();
  if (now - peer.lastRestart < 10000) return;
  peer.lastRestart = now;
  try {
    peer.pc.restartIce();
  } catch {
    /* connexion fermée */
  }
}

function signal(to: number, data: any) {
  const sid = peers.get(to)?.sid;
  gatewaySend('VOICE_SIGNAL', { to, data: { ...JSON.parse(JSON.stringify(data)), ...(sid ? { sid } : {}) } });
}

// ------------------------------------------------------------------ État de connexion (icône)

let joined = false;
let connTimer: number | undefined;
/** Début de la tentative en cours, pour ne pas laisser « Connexion… » tourner sans fin. */
let tryingSince = 0;
const STUCK_AFTER = 15_000;
/** Relais du serveur : connexion refaite toute seule si elle n'aboutit pas, deux fois au plus. */
const REDO_AFTER = 7_000;
let redone = 0;
let redoAt = 0;

function computeConn(): VoiceUI['conn'] {
  if (!gatewayOpen()) return 'lost';
  if (!joined) return 'connecting';
  const list = [...peers.values()];
  if (!list.length) return mode === 'sfu' ? 'connecting' : 'waiting';
  const states = list.map((p) => p.pc.connectionState);
  if (states.includes('connected')) return 'connected';
  if (states.every((s) => s === 'failed' || s === 'disconnected' || s === 'closed')) return 'lost';
  return 'connecting';
}

function updateConn() {
  const v = useVoice.getState();
  // En salle d'attente : rien à connecter, et rien à refaire.
  if (!v.channelId || useFloor.getState().waiting) return;
  const c = computeConn();
  tryingSince = c === 'connecting' ? tryingSince || Date.now() : 0;
  if (c === 'connected') redone = redoAt = 0;
  else if (mode === 'sfu' && joined && c !== 'waiting') {
    redoAt ||= Date.now();
    if (redone < 2 && Date.now() - redoAt > REDO_AFTER) {
      redone++;
      redoAt = 0;
      gatewaySend('VOICE_LEAVE', {});
      gatewaySend('VOICE_JOIN', { channel_id: v.channelId, video: v.video, client: clientKind() });
      pushState();
      return;
    }
  } else redoAt = 0;
  const stuck = !!tryingSince && Date.now() - tryingSince > STUCK_AFTER;
  if (c !== v.conn || stuck !== v.stuck) useVoice.setState({ conn: c, stuck });
}

function startConnWatch() {
  clearInterval(connTimer);
  connTimer = window.setInterval(updateConn, 700);
}

function closePeer(userId: number) {
  const p = peers.get(userId);
  if (!p) return;
  clearInterval(p.timer);
  p.pc.close();
  peers.delete(userId);
  dropLevels(userId);
  bump();
}

// ------------------------------------------------------------------ Événements passerelle

export async function onVoiceSignal(d: { from: number; data: any }) {
  if (!useVoice.getState().channelId) return;
  const rsid: string | undefined = d.data?.sid;
  const old = peers.get(d.from);
  if (rsid && old?.remoteSid && old.remoteSid !== rsid) {
    // Candidat réseau d'une connexion déjà remplacée : sans objet.
    if (!d.data.description) return;
    // L'autre a recréé sa connexion : on repart d'une connexion neuve nous aussi.
    closePeer(d.from);
  }
  const peer = makePeer(d.from);
  if (rsid && !peer.remoteSid) peer.remoteSid = rsid;
  const { pc } = peer;
  try {
    if (d.data.description) {
      const desc = d.data.description as RTCSessionDescriptionInit;
      const collision = desc.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
      peer.ignoreOffer = !peer.polite && collision;
      if (peer.ignoreOffer) return;
      await pc.setRemoteDescription(desc);
      if (desc.type === 'offer') {
        await pc.setLocalDescription();
        pc.getSenders().forEach(tuneAudio);
        signal(d.from, { description: pc.localDescription });
      }
    } else if (d.data.candidate) {
      try {
        await pc.addIceCandidate(d.data.candidate);
      } catch (e) {
        if (!peer.ignoreOffer) throw e;
      }
    }
  } catch (e) {
    console.warn('signal WebRTC', e);
  }
}

export function onVoiceJoined(d: { channel_id: number; participants: { user_id: number; state?: any }[]; ice_servers: RTCIceServer[]; mode?: 'mesh' | 'sfu' }) {
  if (d.ice_servers?.length) iceServers = d.ice_servers;
  // Salon « Créer un salon » : le serveur nous a placés dans un salon temporaire.
  const prev = useVoice.getState().channelId;
  if (prev !== d.channel_id) {
    useVoice.setState({ channelId: d.channel_id });
    const r = S().route;
    if (r.view === 'server' && r.channelId === prev) navigate({ view: 'server', serverId: r.serverId, channelId: d.channel_id });
  }
  applyStageMute(d.participants.find((p) => p.user_id === S().me?.id)?.state);
  applyPtt();
  mode = d.mode === 'sfu' ? 'sfu' : 'mesh';
  joined = true;
  useFloor.setState({ waiting: null });
  queueMicrotask(updateConn);
  if (mode === 'sfu') {
    // Une seule connexion : le client publie ses pistes, le serveur relaie celles des autres.
    // Le serveur vient d'en créer une neuve : celle d'avant une coupure ne pourrait plus aboutir.
    closePeer(SFU);
    sfuStreams.clear();
    makePeer(SFU);
    return;
  }
  const me = S().me!.id;
  // (Re)connexion à l'appel : connexions neuves vers chacun. Celles d'avant une coupure réseau
  // ne sont plus valables de l'autre côté. Le nouvel arrivant initie la connexion.
  for (const id of [...peers.keys()]) closePeer(id);
  for (const p of d.participants) if (p.user_id !== me) makePeer(p.user_id);
}

export function onVoiceStateUpdate(d: { channel_id: number; user_id: number; joined: boolean; state?: any }) {
  if (d.channel_id === useVoice.getState().channelId && d.user_id === S().me?.id && d.joined) applyStageMute(d.state);
  if (d.channel_id !== useVoice.getState().channelId || d.user_id === S().me?.id) return;
  if (d.joined) return;
  if (mode === 'sfu') {
    sfuStreams.delete(d.user_id);
    dropLevels(d.user_id);
    bump();
  } else closePeer(d.user_id);
}

// ------------------------------------------------------------------ Actions

export async function joinVoice(channelId: number, withVideo = false) {
  if (useVoice.getState().channelId === channelId) return;
  if (S().preview) return toast("Quittez l'aperçu du rôle pour rejoindre un appel", 'error');
  await leaveVoice();
  // L'écran d'appel s'ouvre tout de suite (icône « connexion… ») ; le micro s'ouvre pendant ce temps.
  joined = false;
  useVoice.setState({ channelId, localStream: null, muted: false, deafened: false, video: false, screen: false, conn: 'connecting', stuck: false });
  startConnWatch();
  let localStream: MediaStream;
  // Android : passer en mode « communication » AVANT d'ouvrir le micro. Changer de mode audio
  // pendant une capture déjà lancée rend le micro muet sur certains téléphones.
  if (isAndroidApp()) {
    androidCall(true);
    await new Promise((r) => setTimeout(r, 120));
  }
  try {
    localStream = await openMic();
  } catch {
    androidCall(false);
    clearInterval(connTimer);
    if (useVoice.getState().channelId === channelId) useVoice.setState({ channelId: null });
    toast('Micro inaccessible : vérifiez les autorisations', 'error');
    return;
  }
  // Raccroché (ou autre appel lancé) pendant l'ouverture du micro.
  if (useVoice.getState().channelId !== channelId) {
    localStream.getTracks().forEach((t) => t.stop());
    return;
  }
  useVoice.setState({ localStream });
  androidCall(true);
  const me = S().me;
  if (me) watchLevel(me.id, localStream);
  gatewaySend('VOICE_JOIN', { channel_id: channelId, video: withVideo, client: clientKind() });
  if (withVideo) await toggleVideo();
}

// ------------------------------------------------------------------ Micro et suppression de bruit

let mic: Mic | null = null;
// Micro muet (souvent un micro virtuel choisi « par défaut » par Windows) : on retient celui qui capte.
onSilentMic((from, to, deviceId) => {
  if (deviceId) {
    toast(`« ${from || 'Micro par défaut'} » ne capte aucun son : Zouplin utilise « ${to} » pour cette session. Choisissez votre micro dans Paramètres → Voix & vidéo pour qu'il soit retenu.`, 'ok', { top: true, ms: 8000 });
    // Bascule en direct, pour cette session seulement : le réglage enregistré n'est jamais modifié ici.
    setSessionMic(deviceId);
    void reloadMic();
  } else toast("Votre micro ne capte aucun son : vérifiez qu'il est branché et non coupé, ou choisissez-en un autre dans Paramètres → Voix & vidéo.", 'error', { top: true, ms: 7000 });
});
setRemoteSpeakingProbe(() => {
  const me = S().me?.id;
  const v = useVoice.getState();
  return !v.deafened && Object.entries(v.speaking).some(([id, on]) => on && Number(id) !== me);
});

/** Ouvre le micro selon les réglages « Voix & vidéo » (voir noise.ts). */
async function openMic(): Promise<MediaStream> {
  const m = await openProcessedMic();
  mic?.stop();
  mic = m;
  return m.stream;
}

/** Nouvel essai demandé par la personne. */
export async function retryVoice() {
  const id = useVoice.getState().channelId;
  if (!id) return;
  await leaveVoice();
  await joinVoice(id);
}

/** `quiet` : l'appel continue sur un autre appareil, le serveur ne doit pas nous en retirer. */
export async function leaveVoice(quiet = false) {
  const v = useVoice.getState();
  if (!v.channelId) return;
  if (useFloor.getState().waiting) gatewaySend('VOICE_UNWAIT', {});
  else if (!quiet) gatewaySend('VOICE_LEAVE', {});
  resetFloor();
  joined = false;
  tryingSince = redone = redoAt = 0;
  clearInterval(connTimer);
  peers.forEach((_, id) => closePeer(id));
  sfuStreams.clear();
  mode = 'mesh';
  for (const s of [v.localStream, v.cameraStream, v.screenStream]) s?.getTracks().forEach((t) => t.stop());
  undress();
  mic?.stop();
  mic = null;
  analysers.clear();
  clearInterval(analyserTimer);
  analyserTimer = undefined;
  camRequest++;
  useVoice.setState({ channelId: null, screenPicker: false, screenOpts: null, localStream: null, cameraStream: null, screenStream: null, remote: {}, speaking: {}, video: false, screen: false, camPending: false, flipping: false, facing: 'user' });
  androidCall(false);
}

function isAndroidApp(): boolean {
  return !!(window as unknown as { VeloxAndroid?: unknown }).VeloxAndroid;
}

// Bouton « Raccrocher » de la notification « Appel en cours » (application Android).
(window as unknown as { __veloxHangup?: () => void }).__veloxHangup = () => void leaveVoice();

/** Signale l'appel à l'application Android (fenêtre flottante quand on quitte l'app). */
function androidCall(on: boolean) {
  try {
    (window as unknown as { VeloxAndroid?: { setInCall?: (b: boolean) => void } }).VeloxAndroid?.setInCall?.(on);
  } catch {
    /* ancienne version de l'app */
  }
}

/** Réapplique les réglages du micro en plein appel (suppression de bruit, périphérique). */
export async function reloadMic() {
  const v = useVoice.getState();
  if (!v.channelId || !v.localStream) return;
  const old = v.localStream;
  const oldMic = mic;
  mic = null; // openMic ne doit pas couper l'ancien micro avant le remplacement des pistes
  let next: MediaStream;
  try {
    next = await openMic();
  } catch {
    mic = oldMic;
    toast('Micro inaccessible : vérifiez les autorisations', 'error');
    return;
  }
  const track = next.getAudioTracks()[0];
  if (track) track.enabled = !(v.muted || v.deafened);
  const oldIds = new Set(old.getAudioTracks().map((t) => t.id));
  for (const p of peers.values()) {
    for (const snd of p.pc.getSenders()) if (snd.track && oldIds.has(snd.track.id) && track) { await snd.replaceTrack(track).catch(() => {}); tuneAudio(snd); }
  }
  oldMic?.stop();
  if (old !== oldMic?.stream) old.getTracks().forEach((t) => t.stop());
  useVoice.setState({ localStream: next });
  const me = S().me;
  if (me) watchLevel(me.id, next);
}

function pushState() {
  const v = useVoice.getState();
  gatewaySend('VOICE_STATE', { muted: v.muted, deafened: v.deafened, video: v.video, screen: v.screen });
}

// ------------------------------------------------------------------ Scène : auditeurs muets

/** Auditeur d'une scène : micro coupé tant que l'équipe ne l'invite pas à parler. */
let stageListener = false;
function applyStageMute(state?: any) {
  const was = stageListener;
  stageListener = !!state?.stage && !state?.speaker;
  const v = useVoice.getState();
  if (stageListener) {
    v.localStream?.getAudioTracks().forEach((t) => (t.enabled = false));
    if (!v.muted) useVoice.setState({ muted: true });
  } else if (was && state?.speaker) toast('Vous pouvez parler sur la scène : activez votre micro');
}
export const isStageListener = () => stageListener;
export const stageHand = (raised: boolean) => gatewaySend('STAGE_HAND', { raised });
export const stageSpeaker = (userId: number, speaker: boolean) => gatewaySend('STAGE_SPEAKER', { user_id: userId, speaker });

// ------------------------------------------------------------------ Appuyer pour parler

let pttDown = false;
function pttKey() {
  return (settings().pttKey || 'Space').toLowerCase();
}
function pttActive() {
  return !!settings().pushToTalk && !!useVoice.getState().channelId;
}
function setPttTalking(on: boolean) {
  pttDown = on;
  const v = useVoice.getState();
  if (v.deafened || stageListener) return;
  v.localStream?.getAudioTracks().forEach((t) => (t.enabled = on));
  useVoice.setState({ muted: !on });
  pushState();
}
/** (Ré)applique le mode « appuyer pour parler » : micro coupé hors appui sur la touche. */
export function applyPtt() {
  if (!pttActive()) return;
  setPttTalking(false);
}
function typingTarget(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}
window.addEventListener('keydown', (e) => {
  if (!pttActive() || pttDown || e.repeat || e.code.toLowerCase() !== pttKey() || typingTarget(e)) return;
  e.preventDefault();
  setPttTalking(true);
});
window.addEventListener('keyup', (e) => {
  if (!pttActive() || !pttDown || e.code.toLowerCase() !== pttKey()) return;
  setPttTalking(false);
});
window.addEventListener('blur', () => { if (pttActive() && pttDown) setPttTalking(false); });
/** Bouton « maintenir pour parler » (téléphone, ou sans clavier). */
export const pttPress = (on: boolean) => { if (pttActive()) setPttTalking(on); };

export function toggleMute() {
  const v = useVoice.getState();
  if (stageListener) {
    toast("Vous écoutez la scène : levez la main pour demander la parole", 'error');
    return;
  }
  const muted = !v.muted;
  v.localStream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  useVoice.setState({ muted });
  pushState();
}

export function toggleDeafen() {
  const v = useVoice.getState();
  const deafened = !v.deafened;
  document.querySelectorAll<HTMLMediaElement>('audio.remote-audio, video.remote-video').forEach((el) => (el.muted = deafened));
  useVoice.setState({ deafened, muted: deafened ? true : v.muted });
  v.localStream?.getAudioTracks().forEach((t) => (t.enabled = !(deafened || v.muted)));
  pushState();
}

function addStream(stream: MediaStream) {
  peers.forEach((p) => stream.getTracks().forEach((t) => tuneAudio(p.pc.addTrack(t, stream))));
}
function removeStream(stream: MediaStream | null) {
  if (!stream) return;
  const ids = new Set(stream.getTracks().map((t) => t.id));
  peers.forEach((p) => p.pc.getSenders().forEach((s) => s.track && ids.has(s.track.id) && p.pc.removeTrack(s)));
  stream.getTracks().forEach((t) => t.stop());
}

let camRequest = 0;

// ------------------------------------------------------------------ Arrière-plan de la caméra

/** Caméra d'origine quand l'image envoyée est retouchée : elle seule tient le matériel. */
let raw: MediaStream | null = null;
let dressed: Dressed | null = null;
function undress() {
  dressed?.stop();
  raw?.getTracks().forEach((t) => t.stop());
  dressed = raw = null;
}
/** Image à envoyer : la caméra, ou la caméra avec l'arrière-plan choisi. */
async function dress(cam: MediaStream): Promise<MediaStream> {
  const bg = savedBg();
  dressed?.stop();
  dressed = null;
  raw = cam;
  if (bg === 'none') return cam;
  try {
    const d = await dressCamera(cam, bg, () => toast('Votre appareil ralentit : flou léger activé'));
    if (raw !== cam) { d.stop(); return cam; }
    dressed = d;
    return d.stream;
  } catch (e: any) {
    // Mieux vaut ne rien envoyer que montrer une pièce que la personne voulait cacher.
    cam.getTracks().forEach((t) => t.stop());
    raw = null;
    throw Object.assign(new Error(e?.message ?? 'arrière-plan'), { name: 'BackgroundError' });
  }
}
/** Change l'arrière-plan, caméra allumée ou non, sans renégocier l'appel. */
export async function setBackground(bg: Bg) {
  saveBg(bg);
  const old = useVoice.getState().cameraStream;
  if (!old || !raw) return;
  if (dressed && bg !== 'none') return dressed.set(bg);
  const cam = raw;
  const next = await dress(cam).catch((e) => { saveBg('none'); toast(e.message, 'error'); return null; });
  if (!next || useVoice.getState().cameraStream !== old) { if (!next && useVoice.getState().cameraStream === old) await toggleVideo(); return; }
  await swapVideo(old.getVideoTracks()[0]?.id, next.getVideoTracks()[0]);
  if (old !== cam) old.getTracks().forEach((t) => t.stop());
  useVoice.setState({ cameraStream: next });
}
/** Remplace une piste dans les envois en cours. */
const swapVideo = (id: string | undefined, track: MediaStreamTrack) =>
  Promise.all([...peers.values()].flatMap((p) => p.pc.getSenders().filter((s) => s.track?.id === id).map((s) => s.replaceTrack(track).catch(() => {}))));

// ------------------------------------------------------------------ Salle d'attente, appareils

/** Événements de `floor.ts`, avec ce qu'ils font à l'appel. */
export function onFloorEvent(t: string, d: any) {
  const ch = useVoice.getState().channelId;
  if (t === 'VOICE_TAKEN') {
    if (ch !== d.channel_id) return;
    void leaveVoice(true);
    return toast(d.client === 'android' ? 'Appel repris sur votre téléphone' : "Appel repris sur un autre appareil");
  }
  onFloor(t, d, ch === d.channel_id, {
    rejoin: () => gatewaySend('VOICE_JOIN', { channel_id: ch, video: useVoice.getState().video, client: clientKind() }),
    leave: () => void leaveVoice(),
    mute: () => { if (!useVoice.getState().muted) toggleMute(); },
  });
}
/** Reprend ici un appel commencé sur un autre appareil. */
export async function takeCall(d: { channel_id: number }, micOn: boolean, video: boolean) {
  await joinVoice(d.channel_id, video);
  if (!micOn && useVoice.getState().channelId === d.channel_id && !useVoice.getState().muted) toggleMute();
}

export async function toggleVideo() {
  const v = useVoice.getState();
  if (v.cameraStream || v.camPending) {
    camRequest++; // annule un démarrage en cours
    removeStream(v.cameraStream);
    undress();
    useVoice.setState({ cameraStream: null, video: false, camPending: false, flipping: false });
    pushState();
    return;
  }
  // Retour immédiat : le bouton s'allume et les autres voient « caméra » pendant que le matériel démarre.
  const req = ++camRequest;
  useVoice.setState({ video: true, camPending: true });
  pushState();
  try {
    const rawCam = await navigator.mediaDevices.getUserMedia({ video: camConstraints({ facingMode: { ideal: 'user' } }) });
    const cam = await dress(rawCam);
    if (req !== camRequest || !useVoice.getState().channelId) {
      [rawCam, cam].forEach((s) => s.getTracks().forEach((t) => t.stop()));
      if (raw === rawCam) undress();
      return;
    }
    addStream(cam);
    useVoice.setState({ cameraStream: cam, video: true, camPending: false, facing: facingOf(rawCam.getVideoTracks()[0], 'user') });
    void countCameras();
  } catch (e: any) {
    if (req !== camRequest) return;
    useVoice.setState({ video: false, camPending: false });
    pushState();
    toast(e?.name === 'BackgroundError' ? e.message : e?.name === 'NotAllowedError' ? "Accès à la caméra refusé" : e?.name === 'NotFoundError' ? 'Aucune caméra détectée' : e?.name === 'NotReadableError' ? 'La caméra est utilisée par une autre application' : 'Caméra inaccessible', 'error');
  }
}

const camConstraints = (extra: MediaTrackConstraints): MediaTrackConstraints => ({
  width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...extra,
});

/** Côté de la caméra d'une piste : donné par le navigateur s'il le connaît, sinon celui demandé. */
function facingOf(track: MediaStreamTrack | undefined, asked: 'user' | 'environment'): 'user' | 'environment' {
  const f = track?.getSettings().facingMode;
  return f === 'environment' || f === 'user' ? f : asked;
}

async function countCameras() {
  try {
    const n = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length;
    useVoice.setState({ camCount: n });
  } catch {
    /* liste des appareils indisponible : pas de bouton « retourner » */
  }
}

/** Ouvre l'autre caméra : arrière par facingMode (téléphones), sinon la caméra suivante de la liste. */
async function openOtherCamera(current: MediaStreamTrack | undefined, next: 'user' | 'environment'): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: camConstraints({ facingMode: { exact: next } }) });
  } catch (e: any) {
    if (e?.name !== 'OverconstrainedError' && e?.name !== 'NotFoundError') throw e;
  }
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const curId = current?.getSettings().deviceId;
  const i = cams.findIndex((d) => d.deviceId === curId);
  const other = cams[(i + 1) % cams.length];
  if (!other || cams.length < 2) throw Object.assign(new Error('une seule caméra'), { name: 'NotFoundError' });
  return navigator.mediaDevices.getUserMedia({ video: camConstraints({ deviceId: { exact: other.deviceId } }) });
}

/**
 * Retourne la caméra (avant ↔ arrière) sans couper l'appel : la nouvelle image remplace l'ancienne
 * dans les envois existants (replaceTrack), donc aucune renégociation pour les autres participants.
 */
export async function flipCamera() {
  const v = useVoice.getState();
  const old = v.cameraStream;
  if (!old || v.flipping) return;
  const oldTrack = old.getVideoTracks()[0];
  const lens = raw?.getVideoTracks()[0] ?? oldTrack;
  const next = v.facing === 'user' ? 'environment' : 'user';
  useVoice.setState({ flipping: true });
  // Beaucoup de téléphones n'ouvrent pas deux caméras à la fois : l'ancienne est libérée d'abord.
  lens?.stop();
  let cam: MediaStream;
  let side: 'user' | 'environment' = next;
  try {
    cam = await openOtherCamera(lens, next);
  } catch (e: any) {
    // Échec : on rouvre la caméra d'origine pour ne pas laisser l'image figée.
    try {
      cam = await navigator.mediaDevices.getUserMedia({ video: camConstraints({ facingMode: { ideal: v.facing } }) });
      side = v.facing;
    } catch {
      if (useVoice.getState().cameraStream !== old) return void useVoice.setState({ flipping: false });
      removeStream(old);
      useVoice.setState({ cameraStream: null, video: false, flipping: false });
      pushState();
      toast('Caméra inaccessible', 'error');
      return;
    }
    toast(e?.name === 'NotFoundError' ? "Pas d'autre caméra sur cet appareil" : 'Impossible de changer de caméra', 'error');
  }
  if (useVoice.getState().cameraStream !== old) {
    // Caméra coupée ou appel quitté pendant le changement.
    cam.getTracks().forEach((t) => t.stop());
    useVoice.setState({ flipping: false });
    return;
  }
  const side2 = facingOf(cam.getVideoTracks()[0], side);
  try {
    cam = await dress(cam);
  } catch (e: any) {
    removeStream(old);
    useVoice.setState({ cameraStream: null, video: false, flipping: false });
    pushState();
    return toast(e.message, 'error');
  }
  const track = cam.getVideoTracks()[0];
  // La piste arrêtée reste attachée à son envoi : on la retrouve par son identifiant.
  await swapVideo(oldTrack?.id, track);
  useVoice.setState({ cameraStream: cam, facing: side2, flipping: false });
}

/** Réglages du partage d'écran, choisis dans la fenêtre « Partager votre écran ». */
export type ScreenOptions = {
  /** Ce que l'on veut partager : une application (fenêtre), un écran entier ou un onglet. */
  surface: 'window' | 'monitor' | 'browser';
  /** Hauteur de l'image (720, 1080, 1440) ; 0 = taille réelle de la source. */
  height: number;
  fps: 15 | 30 | 60;
  /** Fluidité (jeux, vidéo) ou netteté (texte, code). */
  hint: 'motion' | 'detail';
  audio: boolean;
};

/** Qualités autorisées : Zouplin+ jusqu'à 1440p (ou la source) en 60 i/s ; gratuit : 720p 30 i/s. */
export function screenLimits() {
  const plus = !!(S().me as any)?.plus || !!S().me?.is_owner;
  return { plus, maxHeight: plus ? 0 : 720, maxFps: plus ? 60 : 30 };
}

/** Bouton « Partage d'écran » : fenêtre de choix, ou réglages et arrêt pendant un partage. */
export async function toggleScreen() {
  if (useVoice.getState().channelId) useVoice.setState({ screenPicker: true });
}

export function stopScreen() {
  const v = useVoice.getState();
  if (!v.screenStream) return;
  removeStream(v.screenStream);
  useVoice.setState({ screenStream: null, screen: false });
  pushState();
}

function screenVideo(o: ScreenOptions): MediaTrackConstraints {
  const lim = screenLimits();
  const fps = Math.min(o.fps, lim.maxFps);
  let h = o.height;
  if (lim.maxHeight && (!h || h > lim.maxHeight)) h = lim.maxHeight;
  const size = h ? { height: { ideal: h, max: h }, width: { ideal: Math.round((h * 16) / 9), max: Math.round((h * 16) / 9) } } : { width: { max: 3840 }, height: { max: 2160 } };
  return { frameRate: { ideal: fps, max: fps }, ...size, displaySurface: o.surface } as MediaTrackConstraints;
}

/** Lance le partage avec les réglages choisis. Renvoie false si la personne a annulé. */
export async function startScreen(o: ScreenOptions): Promise<boolean> {
  if (!useVoice.getState().channelId || useVoice.getState().screenStream) return false;
  // Son du partage : brut (pas de suppression d'écho ni de bruit, qui abîment la musique et les jeux).
  const audio: MediaTrackConstraints | false = o.audio ? ({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } as MediaTrackConstraints) : false;
  const opts: any = {
    video: screenVideo(o),
    audio,
    // Son du système proposé (écran entier) ; fenêtre de Zouplin elle-même exclue de la liste.
    systemAudio: o.audio ? 'include' : 'exclude',
    windowAudio: o.audio ? 'window' : 'exclude',
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    monitorTypeSurfaces: 'include',
  };
  let scr: MediaStream;
  try {
    scr = await navigator.mediaDevices.getDisplayMedia(opts);
  } catch (e: any) {
    if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError') toast("Partage d'écran indisponible sur cet appareil", 'error');
    return false;
  }
  if (!useVoice.getState().channelId) {
    scr.getTracks().forEach((t) => t.stop());
    return false;
  }
  scr.getVideoTracks().forEach((t) => { (t as any).contentHint = o.hint; });
  scr.getAudioTracks().forEach((t) => { (t as any).contentHint = 'music'; });
  if (o.audio && !scr.getAudioTracks().length) {
    toast("Son non partagé : sous Windows, le son n'est capté qu'avec un écran entier ou un onglet (case « Partager le son » cochée).", 'ok', { ms: 7000 });
  }
  scr.getVideoTracks()[0].onended = () => {
    if (useVoice.getState().screenStream === scr) stopScreen();
  };
  // Son du partage : débit musique (128 kb/s) au lieu du débit voix.
  scr.getAudioTracks().forEach((t) => musicTracks.add(t.id));
  addStream(scr);
  useVoice.setState({ screenStream: scr, screen: true, screenOpts: o });
  pushState();
  return true;
}

/** Change la qualité d'un partage en cours, sans le couper (résolution, images par seconde). */
export async function updateScreen(o: ScreenOptions) {
  const scr = useVoice.getState().screenStream;
  const t = scr?.getVideoTracks()[0];
  if (!t) return;
  const { displaySurface: _d, ...c } = screenVideo(o) as any;
  try {
    await t.applyConstraints(c);
  } catch {
    /* source qui refuse ce réglage : on garde l'actuel */
  }
  (t as any).contentHint = o.hint;
  useVoice.setState({ screenOpts: o });
}

// Fermeture réelle de la page (pas une mise en veille) : on quitte l'appel tout de suite, au lieu
// d'attendre le délai de grâce du serveur prévu pour les coupures réseau.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted && useVoice.getState().channelId) gatewaySend('VOICE_LEAVE', {});
  });
}
