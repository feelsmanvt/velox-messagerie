import { MeetingBar } from './Meeting';
import { Ic } from './Icon';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { displayName, getUser, navigate, S, setS, toast, useStore, EMPTY_ARR } from '../lib/store';
import { settings, updateSettings, useSettings } from '../lib/settings';
import { PttButton, SoundboardPanel, StagePanel } from './Voice2';
import { ScreenSharePicker } from './ScreenShare';
import { flipCamera, joinVoice, retryVoice, leaveVoice, reloadMic, toggleDeafen, toggleMute, toggleScreen, toggleVideo, useVoice } from '../lib/voice';
import { Avatar } from './ui';
import { applySink, trackCtx } from '../lib/audioOut';
import { create } from 'zustand';
import { useAct } from '../lib/callActivity';
import { canOverlay, setOverlay, useOverlay } from '../lib/overlay';
import { ActivityMenu, ActivityStage } from './Activities';
import { AnnotBar, AnnotLayer } from './Annotate';
import { FloorMenu, GroupsPanel, TurnPanel, WaitersPanel, WaitingScreen } from './Floor';
import { duck, sameGroup, useFloor } from '../lib/floor';

/** L'appel en grand est-il à l'écran ? Sinon (discussion affichée en dessous, autre page), la mini-fenêtre prend le relais. */
const useStageVisible = create<{ visible: boolean }>(() => ({ visible: false }));

function StreamVideo({ stream, muted, mirror }: { stream: MediaStream; muted?: boolean; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
    void applySink(ref.current);
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={`remote-video ${mirror ? 'mirror' : ''}`} onDoubleClick={(e) => void (e.currentTarget as HTMLVideoElement).requestFullscreen?.()} />;
}

let sinkCtx: AudioContext | null = null;
function audioOut(): AudioContext {
  if (!sinkCtx) {
    sinkCtx = new AudioContext();
    trackCtx(sinkCtx);
  }
  if (sinkCtx.state === 'suspended') void sinkCtx.resume();
  return sinkCtx;
}
if (typeof window !== 'undefined') window.addEventListener('pointerdown', () => sinkCtx?.state === 'suspended' && void sinkCtx.resume(), true);

/** Volume choisi pour une personne (0 à 4, soit 0 à 400 %). */
export function userVolume(userId: number): number {
  const v = settings().userVolumes?.[userId];
  return typeof v === 'number' && v >= 0 && v <= 4 ? v : 1;
}

let volSave: number | undefined;
export function setUserVolume(userId: number, v: number) {
  const vols = { ...(settings().userVolumes ?? {}) };
  if (Math.abs(v - 1) < 0.001) delete vols[userId];
  else vols[userId] = Math.round(v * 100) / 100;
  // affichage immédiat, enregistrement sur le compte une fois le curseur relâché
  const me = S().me;
  if (me) setS({ me: { ...me, settings: { ...me.settings, userVolumes: vols } } });
  clearTimeout(volSave);
  volSave = window.setTimeout(() => void updateSettings({ userVolumes: vols }), 600);
}

/**
 * Lecture d'un flux audio distant. Jusqu'à 100 % : élément audio classique (volume 0 à 1).
 * Au-delà : amplification Web Audio (GainNode), l'élément restant muet mais attaché
 * (Chrome n'alimente Web Audio en son WebRTC que si le flux est lu par un élément).
 */
function AudioSink({ stream, userId, off }: { stream: MediaStream; userId: number; off?: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  const deafened = useVoice((v) => v.deafened) || !!off;
  // Voix prioritaire : les autres baissent quand elle parle.
  const prio = useFloor((s) => s.priority);
  const ducked = useVoice((v) => duck(prio, v.speaking, userId));
  const vol = (useSettings().userVolumes?.[userId] ?? 1) * ducked;
  const boost = vol > 1 && !deafened;
  const gain = useRef<GainNode | null>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
    void applySink(ref.current);
  }, [stream]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.muted = deafened || boost;
    el.volume = Math.min(1, Math.max(0, vol));
    void el.play().catch(() => {});
  }, [deafened, boost, vol]);
  useEffect(() => {
    if (!boost) return;
    const ctx = audioOut();
    const src = ctx.createMediaStreamSource(stream);
    const g = ctx.createGain();
    g.gain.value = vol;
    src.connect(g).connect(ctx.destination);
    gain.current = g;
    return () => {
      src.disconnect();
      g.disconnect();
      gain.current = null;
    };
  }, [boost, stream]);
  useEffect(() => {
    if (gain.current) gain.current.gain.value = vol;
  }, [vol]);
  return <audio ref={ref} autoPlay className="remote-audio" />;
}

/** Réglage du volume d'une personne : 0 à 400 %. */
export function VolumeSlider({ userId }: { userId: number }) {
  const vol = useSettings().userVolumes?.[userId] ?? 1;
  const pct = Math.round(vol * 100);
  return (
    <div className="vol-slider" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <div className="vol-head">
        <Ic n={vol === 0 ? 'mute' : 'volume'} /> <b>Volume</b> <span className={pct > 100 ? 'vol-boost' : ''}>{pct} %</span>
      </div>
      <input type="range" min={0} max={400} step={5} value={pct} onChange={(e) => setUserVolume(userId, Number(e.target.value) / 100)} />
      <div className="vol-marks"><span>0 %</span><button type="button" className="small" onClick={() => setUserVolume(userId, 1)}>100 %</button><span>400 %</span></div>
    </div>
  );
}

/**
 * Son d'un partage d'écran : le flux porte l'image ET le son, et la vidéo est toujours lue en muet.
 * On lit donc ses pistes audio à part, dans un flux qui ne contient qu'elles.
 */
function StreamAudioSink({ stream, userId }: { stream: MediaStream; userId: number }) {
  const off = useVoice((v) => !!v.streamMuted[stream.id]);
  const ids = stream.getAudioTracks().map((t) => t.id).join(',');
  const audioOnly = useMemo(() => new MediaStream(stream.getAudioTracks()), [stream, ids]);
  return <AudioSink stream={audioOnly} userId={userId} off={off} />;
}

/** Lecture audio des participants distants, montée en permanence (même hors de la vue vocale). */
export function RemoteAudio() {
  const remote = useVoice((v) => v.remote);
  useVoice((v) => v.rev);
  return (
    <div style={{ display: 'none' }}>
      {Object.entries(remote).flatMap(([uid, streams]) =>
        streams
          .filter((s) => s.getAudioTracks().length)
          .map((s) =>
            s.getVideoTracks().length ? <StreamAudioSink key={uid + s.id + ':s'} stream={s} userId={Number(uid)} /> : <AudioSink key={uid + s.id} stream={s} userId={Number(uid)} />,
          ),
      )}
    </div>
  );
}

/** Couper / remettre le son d'un partage d'écran reçu (chez moi seulement). */
function StreamMuteButton({ stream }: { stream: MediaStream }) {
  const off = useVoice((v) => !!v.streamMuted[stream.id]);
  return (
    <button
      className={`vtile-stream-mute ${off ? 'changed' : ''}`}
      title={off ? 'Remettre le son du partage' : 'Couper le son du partage'}
      aria-label={off ? 'Remettre le son du partage' : 'Couper le son du partage'}
      onClick={(e) => {
        e.stopPropagation();
        useVoice.setState((v) => ({ streamMuted: { ...v.streamMuted, [stream.id]: !off } }));
      }}
    >
      <Ic n={off ? 'mute' : 'speaker'} />
    </button>
  );
}

function Tile({ userId, streams, local }: { userId: number; streams: MediaStream[]; local?: boolean }) {
  const camPending = useVoice((v) => v.camPending);
  const user = useStore((s) => s.users[userId]) ?? getUser(userId);
  const speaking = useVoice((v) => v.speaking[userId]);
  const vs = useStore((s) => Object.values(s.voiceStates).flat().find((p) => p.user_id === userId)?.state);
  const videos = streams.filter((s) => s.getVideoTracks().some((t) => t.readyState === 'live'));
  const [volOpen, setVolOpen] = useState(false);
  const vol = useSettings().userVolumes?.[userId] ?? 1;
  return (
    <div className={`vtile ${speaking ? 'speaking' : ''} ${videos.length ? 'has-video' : ''}`}>
      {!local && (
        <button className={`vtile-vol ${vol !== 1 ? 'changed' : ''}`} title="Volume de cette personne" onClick={(e) => { e.stopPropagation(); setVolOpen(!volOpen); }}>
          <Ic n={vol === 0 ? 'mute' : 'volume'} />{vol !== 1 && <small>{Math.round(vol * 100)} %</small>}
        </button>
      )}
      {volOpen && !local && <div className="vtile-vol-pop"><VolumeSlider userId={userId} /></div>}
      {!local && videos.filter((s) => s.getAudioTracks().length).slice(0, 1).map((s) => <StreamMuteButton key={s.id} stream={s} />)}
      {videos.length ? (
        videos.map((s) => (
          <div key={s.id} className="vstream">
            <StreamVideo stream={s} muted mirror={local && s === useVoice.getState().cameraStream && useVoice.getState().facing === 'user'} />
            <AnnotLayer sharer={userId} stream={s} />
          </div>
        ))
      ) : (
        <Avatar user={user} size={84} />
      )}
      {local && camPending && !videos.length && <div className="vtile-cam-wait"><span className="spin"><Ic n="loader" /></span> Caméra…</div>}
      <div className="vtile-name">
        {displayName(user)} {local && '(vous)'} {vs?.muted && <Ic n="micOff" />} {vs?.deafened && <Ic n="headphones" />} {vs?.screen && <Ic n="screen" />}
      </div>
    </div>
  );
}

/** Nom du salon d'appel (salon vocal de serveur ou MP). */
function useCallName(channelId: number | null) {
  return useStore((s) => {
    if (!channelId) return '';
    for (const sp of Object.values(s.servers)) {
      const c = sp.channels.find((x) => x.id === channelId);
      if (c) return c.name;
    }
    const dm = s.privateChannels.find((c: { id: number }) => c.id === channelId) as { name?: string | null; members?: { id: number }[] } | undefined;
    if (dm?.name) return dm.name;
    const other = dm?.members?.find((r) => r.id !== s.me?.id);
    return other ? displayName(getUser(other.id)) : 'Appel';
  });
}

/** Serveur qui contient le salon d'appel (null : MP). */
function serverOf(channelId: number): number | null {
  for (const [sid, sp] of Object.entries(S().servers)) if (sp.channels.some((c) => c.id === channelId)) return Number(sid);
  return null;
}

export function goToCall() {
  const id = useVoice.getState().channelId;
  if (!id) return;
  const sid = serverOf(id);
  navigate(sid ? { view: 'server', serverId: sid, channelId: id } : { view: 'home', channelId: id });
  setTimeout(() => document.querySelector('.call-wrap')?.scrollTo({ top: 0, behavior: 'smooth' }), 50);
}

/** Fenêtre flottante du navigateur (Picture-in-Picture) sur la première vidéo de l'appel. */
async function browserPip() {
  const vids = [...document.querySelectorAll<HTMLVideoElement>('.call-stage video, .call-mini video')];
  const target = vids.find((v) => !v.classList.contains('mirror')) ?? vids[0];
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (target) await target.requestPictureInPicture();
  } catch {
    toast("Fenêtre flottante indisponible sur ce navigateur", 'error');
  }
}

const NOISE: { id: 'browser' | 'gate' | 'off'; label: string; hint: string }[] = [
  { id: 'browser', label: 'Standard', hint: "Suppression intégrée de l'appareil, sans délai" },
  { id: 'gate', label: 'Porte de bruit', hint: 'Coupe le micro pendant les silences' },
  { id: 'off', label: 'Aucune', hint: 'Son brut du micro' },
];

/** Barre de commandes de l'appel : glisser vers le haut (ou toucher la poignée) pour les réglages. */
function CallDock({ compact }: { compact?: boolean }) {
  const v = useVoice();
  const [open, setOpen] = useState(false);
  const [board, setBoard] = useState(false);
  const menu = useAct((s) => s.menu);
  const floor = useFloor((s) => s.menu);
  const floorOn = useFloor((s) => !!s.turn || !!s.groups);
  const activity = useAct((s) => s.act?.kind);
  const overlay = useOverlay((o) => o.on);
  const inServer = useStore((s) => !!v.channelId && Object.values(s.servers).some((sp) => sp.channels.some((c) => c.id === v.channelId)));
  const [noise, setNoise] = useState(settings().noiseMode);
  const [echoGuard, setEchoGuard] = useState(settings().echoGuard === true);
  const startY = useRef<number | null>(null);
  const setNoiseMode = async (m: 'browser' | 'gate' | 'off') => {
    setNoise(m);
    await updateSettings({ noiseMode: m });
    await reloadMic();
  };
  return (
    <div
      className={`call-dock ${open ? 'open' : ''}`}
      onTouchStart={(e) => (startY.current = e.touches[0].clientY)}
      onTouchEnd={(e) => {
        if (startY.current == null) return;
        const dy = e.changedTouches[0].clientY - startY.current;
        startY.current = null;
        if (dy < -40) setOpen(true);
        else if (dy > 40) setOpen(false);
      }}
    >
      <button className="call-handle" onClick={() => setOpen(!open)} aria-label={open ? 'Fermer les réglages' : "Réglages de l'appel"} />
      <ConnBadge />
      {board && v.channelId && <SoundboardPanel channelId={v.channelId} onClose={() => setBoard(false)} />}
      {menu && <ActivityMenu onClose={() => useAct.setState({ menu: false })} />}
      {floor && <FloorMenu onClose={() => useFloor.setState({ menu: false })} />}
      <PttButton />
      <div className="call-btns">
        <button className={v.video ? 'on' : ''} onClick={() => void toggleVideo()} title={v.camPending ? 'Démarrage de la caméra…' : 'Caméra'}>{v.camPending ? <span className="spin"><Ic n="loader" /></span> : <Ic n={v.video ? 'video' : 'videoOff'} />}</button>
        {v.cameraStream && v.camCount > 1 && (
          <button onClick={() => void flipCamera()} disabled={v.flipping} title="Retourner la caméra" aria-label="Retourner la caméra">
            {v.flipping ? <span className="spin"><Ic n="loader" /></span> : <Ic n="flipCam" />}
          </button>
        )}
        <button className={v.muted ? 'off' : ''} onClick={toggleMute} title="Micro"><Ic n={v.muted ? 'micOff' : 'mic'} /></button>
        <button className={v.screen ? 'on' : ''} onClick={() => void toggleScreen()} title={v.screen ? "Réglages ou arrêt du partage d'écran" : "Partager votre écran"}><Ic n={v.screen ? 'screen' : 'screenOff'} /></button>
        <button className={v.deafened ? 'off' : ''} onClick={toggleDeafen} title="Son"><Ic n={v.deafened ? 'deafened' : 'headphones'} /></button>
        <button data-activities className={activity ? 'on' : ''} onClick={() => useAct.setState({ menu: !menu })} title={activity ? 'Activité en cours' : 'Activités'} aria-label={activity ? 'Activité en cours' : 'Activités'}><Ic n="shapes" /></button>
        {inServer && <button className={board ? 'on' : ''} onClick={() => setBoard(!board)} title="Soundboard"><Ic n="music" /></button>}
        <button data-floor className={floorOn ? 'on' : ''} onClick={() => useFloor.setState({ menu: !floor })} title="Organiser l'appel" aria-label="Organiser l'appel"><Ic n="users" /></button>
        <button className="hang" onClick={() => void leaveVoice()} title="Raccrocher"><Ic n="hangup" /></button>
      </div>
      <div className="call-sheet">
        <h4>Voix et vidéo</h4>
        <div className="call-card">
          <label className="call-row">
            <Ic n="mute" /><span><b>Mettre en sourdine</b><small>Coupe tous les sons de l'appel</small></span>
            <input type="checkbox" className="switch" checked={v.deafened} onChange={toggleDeafen} />
          </label>
          <label className="call-row">
            <Ic n="video" /><span><b>Afficher seulement les vidéos</b><small>Masque les participants sans caméra</small></span>
            <input type="checkbox" className="switch" checked={v.onlyVideo} onChange={(e) => useVoice.setState({ onlyVideo: e.target.checked })} />
          </label>
          <label className="call-row">
            <Ic n="user" /><span><b>Afficher ma tuile</b><small>Votre caméra ou votre avatar dans la grille</small></span>
            <input type="checkbox" className="switch" checked={v.showSelf} onChange={(e) => useVoice.setState({ showSelf: e.target.checked })} />
          </label>
          <label className="call-row">
            <Ic n="waves" /><span><b>Anti-écho renforcé</b><small>Baisse votre micro quand l'autre parle</small></span>
            <input type="checkbox" className="switch" checked={echoGuard} onChange={async (e) => { setEchoGuard(e.target.checked); await updateSettings({ echoGuard: e.target.checked }); await reloadMic(); }} />
          </label>
          {canOverlay() && (
            <label className="call-row">
              <Ic n="game" /><span><b>Affichage en jeu</b><small>Montre qui parle au-dessus de votre jeu</small></span>
              <input type="checkbox" className="switch" checked={overlay} onChange={(e) => setOverlay({ on: e.target.checked })} />
            </label>
          )}
          <button className="call-row" onClick={() => void browserPip()}>
            <Ic n="pip" /><span><b>Fenêtre flottante</b><small>Garder la vidéo au premier plan</small></span><Ic n="right" />
          </button>
          {compact && (
            <button className="call-row" onClick={(e) => { setOpen(false); (e.currentTarget.closest('.call-wrap') as HTMLElement | null)?.scrollTo({ top: 1e6, behavior: 'smooth' }); }}>
              <Ic n="message" /><span><b>Afficher la discussion</b></span><Ic n="right" />
            </button>
          )}
        </div>
        <h4>Suppression du bruit</h4>
        <div className="call-card">
          {NOISE.map((n) => (
            <label key={n.id} className="call-row">
              <Ic n="waves" /><span><b>{n.label}</b><small>{n.hint}</small></span>
              <input type="radio" name="call-noise" checked={noise === n.id} onChange={() => void setNoiseMode(n.id)} />
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Vue d'appel plein écran : barre du haut, grille, barre de commandes. */
function CallStage({ channelId, compact }: { channelId: number; compact?: boolean }) {
  const v = useVoice();
  const me = useStore((s) => s.me);
  const participants = useStore((s) => s.voiceStates[channelId] ?? EMPTY_ARR);
  const name = useCallName(channelId);
  const groups = useFloor((s) => s.groups);
  const panel = useFloor((s) => s.panel);
  const hasTurn = useFloor((s) => !!s.turn);
  const myStreams = [v.cameraStream, v.screenStream].filter(Boolean) as MediaStream[];
  const hasVideo = (streams: MediaStream[]) => streams.some((s) => s.getVideoTracks().some((t) => t.readyState === 'live'));
  const others = participants.filter((p) => p.user_id !== me?.id && sameGroup(groups, p.user_id)).filter((p) => !v.onlyVideo || hasVideo(v.remote[p.user_id] ?? []));
  const showMe = me && v.showSelf && (!v.onlyVideo || myStreams.length > 0);
  const toChat = (e: React.MouseEvent) => (e.currentTarget.closest('.call-wrap') as HTMLElement | null)?.scrollTo({ top: 1e6, behavior: 'smooth' });
  const minimize = () => {
    if (compact) return navigate({ view: 'home' });
    const sid = serverOf(channelId);
    const text = sid ? S().servers[sid]?.channels.find((c) => c.kind !== 'voice' && c.kind !== 'category') : undefined;
    navigate(sid && text ? { view: 'server', serverId: sid, channelId: text.id } : { view: 'home' });
  };
  const count = (showMe ? 1 : 0) + others.length;
  const playing = useAct((s) => !!s.act && !s.people);
  const absent = useAct((s) => s.absent);
  const meetingServer = useStore((s) => Object.values(s.servers).find((sp) => sp.channels.some((c) => c.id === channelId))?.server.id ?? 0);
  const isStage = useStore((s) => Object.values(s.servers).some((sp) => sp.channels.some((c) => c.id === channelId && c.kind === 'stage')));
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => useStageVisible.setState({ visible: e.intersectionRatio > 0.35 }), { threshold: [0, 0.35, 0.6, 1] });
    io.observe(el);
    return () => {
      io.disconnect();
      useStageVisible.setState({ visible: false });
    };
  }, []);
  return (
    <div className="call-stage" ref={stageRef}>
      <div className="call-top">
        <button className="icon-btn" onClick={minimize} title="Réduire l'appel"><Ic n="down" /></button>
        <div className="call-title"><Ic n={compact ? 'phone' : 'volume'} /> <span translate="no">{name}</span></div>
        <button className="icon-btn" onClick={() => void browserPip()} title="Fenêtre flottante"><Ic n="pip" /></button>
        {compact && <button className="icon-btn" onClick={toChat} title="Discussion"><Ic n="message" /></button>}
      </div>
      {isStage && <StagePanel channelId={channelId} />}
      {!compact && meetingServer && <MeetingBar channelId={channelId} serverId={meetingServer} />}
      {absent?.to === channelId && (
        <div className="call-absent" role="status">
          <Ic n="moon" /><span><b>Aucune activité depuis {absent.minutes} min : vous êtes dans {absent.name}.</b><small>Votre micro est coupé.</small></span>
          <button className="primary" onClick={() => void joinVoice(absent.from)}>Revenir dans {absent.from_name}</button>
        </div>
      )}
      <AnnotBar channelId={channelId} />
      <WaitersPanel />
      {playing && !panel && <ActivityStage />}
      {(hasTurn || groups) && <div className="floor-tabs">
        {hasTurn && <button className={`small ${panel === 'turn' ? 'primary' : ''}`} aria-pressed={panel === 'turn'} onClick={() => useFloor.setState({ panel: panel === 'turn' ? null : 'turn' })}><Ic n="timer" /> Tour de parole</button>}
        {groups && <button className={`small ${panel === 'groups' ? 'primary' : ''}`} aria-pressed={panel === 'groups'} onClick={() => useFloor.setState({ panel: panel === 'groups' ? null : 'groups' })}><Ic n="users" /> Petits groupes</button>}
      </div>}
      {panel === 'turn' && <TurnPanel channelId={channelId} />}
      {panel === 'groups' && <GroupsPanel channelId={channelId} />}
      <div className={`call-grid n${Math.min(count, 4)}`} hidden={playing || !!panel || (isStage && !count)}>
        {showMe && <Tile userId={me.id} streams={myStreams} local />}
        {others.map((p) => <Tile key={p.user_id} userId={p.user_id} streams={v.remote[p.user_id] ?? []} />)}
        {!count && <p className="hint">Aucun participant avec la caméra.</p>}
      </div>
      {participants.length <= 1 && !playing && <div className="call-alone"><Ic n="userPlus" /><span><b>Vous êtes seul dans l'appel</b><small>L'appel reste ouvert, sans limite de temps.</small></span></div>}
      <CallDock compact={compact} />
      <ScreenSharePicker />
    </div>
  );
}

/** Mini-fenêtre flottante de l'appel quand on navigue ailleurs (et plein écran en mode PiP Android). */
export function CallMini() {
  const v = useVoice();
  const me = useStore((s) => s.me);
  const participants = useStore((s) => (v.channelId ? s.voiceStates[v.channelId] ?? EMPTY_ARR : EMPTY_ARR));
  const name = useCallName(v.channelId);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ dx: number; dy: number; moved: boolean } | null>(null);
  const stageVisible = useStageVisible((x) => x.visible);
  if (!v.channelId) return null;
  const inView = stageVisible;
  // Vidéo à montrer : celle d'un participant d'abord, sinon la mienne.
  const remoteVid = Object.values(v.remote).flat().find((s) => s.getVideoTracks().some((t) => t.readyState === 'live'));
  const mine = v.screenStream ?? v.cameraStream;
  const vid = remoteVid ?? mine ?? null;
  const speaker = participants.find((p) => v.speaking[p.user_id] && p.user_id !== me?.id) ?? participants.find((p) => p.user_id !== me?.id);
  const face = getUser(speaker?.user_id ?? me?.id ?? 0);
  return (
    <div
      className={`call-mini ${inView ? 'in-view' : ''}`}
      style={pos ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined}
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const x = Math.max(4, Math.min(window.innerWidth - e.currentTarget.offsetWidth - 4, e.clientX - d.dx));
        const y = Math.max(4, Math.min(window.innerHeight - e.currentTarget.offsetHeight - 4, e.clientY - d.dy));
        if (!d.moved && pos && Math.hypot(x - pos.x, y - pos.y) < 6) return;
        d.moved = true;
        setPos({ x, y });
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d?.moved && !(e.target as HTMLElement).closest('button')) goToCall();
      }}
    >
      <div className="call-mini-view">
        {vid ? <StreamVideo stream={vid} muted mirror={vid === v.cameraStream && v.facing === 'user'} /> : <Avatar user={face} size={56} />}
        {speaker && v.speaking[speaker.user_id] && <span className="call-mini-live" />}
      </div>
      <div className="call-mini-bar">
        <span translate="no" className="call-mini-name">{name}</span>
        <button className={v.muted ? 'off' : ''} onClick={toggleMute} title="Micro"><Ic n={v.muted ? 'micOff' : 'mic'} /></button>
        <button className="hang" onClick={() => void leaveVoice()} title="Raccrocher"><Ic n="hangup" /></button>
      </div>
    </div>
  );
}

export default function VoiceRoom({ channelId, compact }: { channelId: number; compact?: boolean }) {
  const inside = useVoice((v) => v.channelId === channelId);
  const participants = useStore((s) => s.voiceStates[channelId] ?? EMPTY_ARR);
  const channelName = useCallName(channelId);

  const waiting = useFloor((s) => s.waiting?.channel_id === channelId);

  if (compact && !inside) return null;
  if (inside && waiting) return <div className="voice-room"><WaitingScreen channelId={channelId} /></div>;
  if (inside) return <div className={`voice-room ${compact ? 'compact' : ''}`}><CallStage channelId={channelId} compact={compact} /></div>;

  return (
    <div className="voice-room">
      <header className="chat-head">
        <b><Ic n="volume" /> {channelName}</b>
        <small>{participants.length} participant(s)</small>
      </header>
      <div className="voice-lobby">
        <div className="vgrid small">
          {participants.map((p) => {
            const u = getUser(p.user_id);
            return <div key={p.user_id} className="vtile"><Avatar user={u} size={56} /><div translate="no" className="vtile-name">{displayName(u)}</div></div>;
          })}
        </div>
        {!participants.length && <p className="hint">Personne n'est connecté pour le moment.</p>}
        <div className="row center">
          <button className="primary big" onClick={() => void joinVoice(channelId)}><Ic n="mic" /> Rejoindre le vocal</button>
          <button className="big" onClick={() => void joinVoice(channelId, true)}><Ic n="video" /> Rejoindre avec la caméra</button>
        </div>
        <p className="hint">Audio et vidéo chiffrés en transit (DTLS-SRTP), relayés par le serveur Zouplin. Les appels privés, eux, sont en pair-à-pair.</p>
      </div>
    </div>
  );
}

const CONN_LABEL = { connecting: 'Connexion…', connected: 'Connecté', waiting: 'En attente des autres', lost: 'Connexion perdue, reconnexion…' } as const;

/** Petite icône d'état de la connexion à l'appel. */
export function ConnBadge({ withText = true }: { withText?: boolean }) {
  const conn = useVoice((v) => v.conn);
  const stuck = useVoice((v) => v.stuck);
  if (stuck && withText) return (
    <span className="conn-badge stuck" role="alert">
      <Ic n="wifiOff" /><span>L'appel ne se connecte pas</span>
      <button className="small" onClick={() => void retryVoice()}>Réessayer</button>
    </span>
  );
  const icon = conn === 'connecting' ? 'loader' : conn === 'lost' ? 'wifiOff' : 'wifi';
  return (
    <span className={`conn-badge ${conn}`} title={CONN_LABEL[conn]} role="status" aria-label={CONN_LABEL[conn]}>
      <span className={conn === 'connecting' ? 'spin' : ''}><Ic n={icon} /></span>
      {withText && <span>{CONN_LABEL[conn]}</span>}
    </span>
  );
}
