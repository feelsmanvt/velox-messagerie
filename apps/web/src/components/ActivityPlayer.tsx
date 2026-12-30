// Lecteur de « Regarder ensemble » et « Écouter ensemble ».
// Monté une seule fois pour toute l'application : la lecture continue quand on change de page. Il se
// pose sur l'emplacement prévu dans l'écran d'appel, sinon il devient une petite fenêtre.
// YouTube : lecteur officiel, sans rien par-dessus ; il est commandé par messages, sans script extérieur.
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { mediaUrl } from '../lib/api';
import { applySink } from '../lib/audioOut';
import { act, expectedPos, trackImage, useAct, type Track } from '../lib/callActivity';
import { decryptFileUrl } from '../lib/crypto';
import { S } from '../lib/store';
import { useVoice } from '../lib/voice';
import { Ic } from './Icon';
import { goToCall } from './VoiceRoom';

const VOL = 'velox-activity-volume';
const startVol = () => { try { const v = Number(localStorage.getItem(VOL) ?? 0.6); return v >= 0 && v <= 1 ? v : 0.6; } catch { return 0.6; } };
/** Ce que le lecteur montre aux commandes : position, durée, volume (chez soi seulement). */
export const usePlayer = create<{ pos: number; dur: number; vol: number; error: boolean; slot: HTMLElement | null }>(() => ({ pos: 0, dur: 0, vol: startVol(), error: false, slot: null }));
export function setVolume(vol: number) {
  usePlayer.setState({ vol });
  try { localStorage.setItem(VOL, String(vol)); } catch { /* stockage refusé */ }
}

const YT = 'https://www.youtube-nocookie.com';
/** L'application Android n'accepte pas de lecteur extérieur : la vidéo s'ouvre dans YouTube. */
export const noEmbed = () => !!(window as any).VeloxAndroid;

type Ctl = { play(): void; pause(): void; seek(s: number): void; volume(v: number): void; pos(): number };

export function ActivityPlayer() {
  const a = useAct((s) => s.act);
  const track = useAct((s) => s.tracks.find((t) => t.id === s.act?.data.current));
  if (!a || (a.kind !== 'watch' && a.kind !== 'listen') || !track || track.t === 'bad') return null;
  if (track.t === 'yt' && noEmbed()) return null;
  return <Player key={track.id} track={track} listen={a.kind === 'listen'} />;
}

function Player({ track, listen }: { track: Track; listen: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const ctl = useRef<Ctl | null>(null);
  const data = useAct((s) => s.act!.data) as { playing: boolean; pos: number; at: number };
  const [ready, setReady] = useState(false);
  const { vol, slot } = usePlayer();
  const deafened = useVoice((v) => v.deafened);
  const me = S().me?.id;
  // « Écouter ensemble » : la musique baisse pendant que quelqu'un d'autre parle.
  const talking = useVoice((v) => Object.entries(v.speaking).some(([u, on]) => on && Number(u) !== me));
  const target = deafened ? 0 : listen && talking ? vol * 0.3 : vol;
  const sound = listen && track.t === 'file' && !track.mime?.startsWith('video/');
  /** Dernière commande reçue du groupe : un changement du lecteur juste après n'est pas un geste de la personne. */
  const quiet = useRef(0);

  useEffect(() => { usePlayer.setState({ pos: 0, dur: 0, error: false }); }, []);
  useEffect(() => { if (ready) ctl.current?.volume(target); }, [target, ready]);

  // Suit la lecture du groupe : au changement, puis correction d'un décalage de plus de 1,5 s.
  useEffect(() => {
    if (!ready) return;
    const sync = (force: boolean) => {
      const c = ctl.current;
      if (!c) return;
      const want = expectedPos(data);
      const off = Math.abs(c.pos() - want);
      if (off > (force ? 0.6 : 1.5)) { quiet.current = Date.now(); c.seek(want); }
      if (force) { quiet.current = Date.now(); if (data.playing) c.play(); else c.pause(); }
    };
    sync(true);
    const t = window.setInterval(() => sync(false), 3000);
    return () => clearInterval(t);
  }, [data.playing, data.pos, data.at, ready]);

  // Position posée sur l'emplacement de l'écran d'appel, tant qu'il est visible en grande partie.
  const [mini, setMini] = useState(true);
  useEffect(() => {
    let raf = 0;
    const place = () => {
      raf = requestAnimationFrame(place);
      const el = box.current;
      if (!el || document.fullscreenElement === el) return;
      const r = slot?.isConnected ? slot.getBoundingClientRect() : null;
      const seen = r && r.width > 0 ? Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) : 0;
      const fit = !!r && seen > r.height * 0.6;
      setMini(!fit);
      const css = fit ? `left:${r!.left}px;top:${r!.top}px;width:${r!.width}px;height:${r!.height}px` : '';
      if (el.dataset.css !== css) { el.dataset.css = css; el.style.cssText = css; }
    };
    place();
    return () => cancelAnimationFrame(raf);
  }, [slot]);

  const onEnd = () => act('ended', { id: track.id });
  const shared = { track, ctl, onReady: () => setReady(true), onEnd };
  return (
    <div ref={box} className={`act-player ${mini ? 'mini' : ''} ${sound ? 'sound' : ''}`} data-activity-player>
      {track.t === 'yt' ? <YouTube {...shared} quiet={quiet} playing={data.playing} /> : <FilePlayer {...shared} />}
      {mini && !sound && <button className="act-player-back" onClick={goToCall}><Ic n="expand" /> Revenir à l'appel</button>}
    </div>
  );
}

type Shared = { track: Track; ctl: React.RefObject<Ctl | null>; onReady: () => void; onEnd: () => void };

function FilePlayer({ track, ctl, onReady, onEnd }: Shared) {
  const ref = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState('');
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    let off = false;
    if (!track.key) setSrc(mediaUrl(track.url!));
    else decryptFileUrl(mediaUrl(track.url!), track.key, track.iv!, track.mime!).then((u) => !off && setSrc(u), () => !off && usePlayer.setState({ error: true }));
    return () => { off = true; };
  }, []);
  useEffect(() => {
    void applySink(ref.current);
    const el = ref.current!;
    ctl.current = {
      play: () => void el.play().then(() => setBlocked(false), (e) => e?.name === 'NotAllowedError' && setBlocked(true)),
      pause: () => el.pause(),
      seek: (s) => { el.currentTime = el.duration ? Math.min(s, el.duration) : s; },
      volume: (v) => { el.volume = v; },
      pos: () => el.currentTime,
    };
    return () => { ctl.current = null; };
  }, []);
  return (
    <>
      <video
        ref={ref}
        src={src || undefined}
        playsInline
        preload="auto"
        onLoadedMetadata={(e) => { usePlayer.setState({ dur: Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0 }); onReady(); }}
        onTimeUpdate={(e) => usePlayer.setState({ pos: e.currentTarget.currentTime })}
        onSeeked={(e) => usePlayer.setState({ pos: e.currentTarget.currentTime })}
        onEnded={onEnd}
        onError={() => src && usePlayer.setState({ error: true })}
      />
      {blocked && <button className="primary act-player-go" onClick={() => ctl.current?.play()}><Ic n="play" /> Activer la lecture</button>}
    </>
  );
}

function YouTube({ track, ctl, onReady, onEnd, quiet, playing }: Shared & { quiet: React.RefObject<number>; playing: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const want = useRef(playing);
  want.current = playing;
  const at = useRef({ pos: 0, t: 0, state: -1 });
  useEffect(() => {
    const post = (m: unknown) => ref.current?.contentWindow?.postMessage(JSON.stringify(m), YT);
    const cmd = (func: string, ...args: unknown[]) => post({ event: 'command', func, args, id: 1, channel: 'widget' });
    ctl.current = {
      play: () => cmd('playVideo'),
      pause: () => cmd('pauseVideo'),
      seek: (s) => { at.current = { ...at.current, pos: s, t: Date.now() }; cmd('seekTo', s, true); },
      volume: (v) => { cmd('setVolume', Math.round(v * 100)); cmd(v ? 'unMute' : 'mute'); },
      pos: () => at.current.pos + (at.current.state === 1 ? (Date.now() - at.current.t) / 1000 : 0),
    };
    let on = false;
    // Le lecteur répond dès qu'il est prêt : on se présente jusque-là.
    const hello = window.setInterval(() => (on ? clearInterval(hello) : post({ event: 'listening', id: 1, channel: 'widget' })), 400);
    const heard = (e: MessageEvent) => {
      if (e.origin !== YT || e.source !== ref.current?.contentWindow || typeof e.data !== 'string') return;
      let m: any;
      try { m = JSON.parse(e.data); } catch { return; }
      if (!on) { on = true; cmd('addEventListener', 'onError'); cmd('addEventListener', 'onStateChange'); onReady(); }
      if (m.event === 'onError') usePlayer.setState({ error: true });
      const i = m.info;
      if (!i || typeof i !== 'object') return;
      if (typeof i.duration === 'number' && i.duration > 0) usePlayer.setState({ dur: i.duration });
      if (typeof i.currentTime === 'number') {
        at.current = { ...at.current, pos: i.currentTime, t: Date.now() };
        usePlayer.setState({ pos: i.currentTime });
      }
      if (typeof i.playerState === 'number' && i.playerState !== at.current.state) {
        at.current.state = i.playerState;
        // Clic dans la vidéo : la pause ou la reprise vaut pour tout le monde.
        const own = Date.now() - quiet.current > 2000 && document.visibilityState === 'visible' && document.activeElement === ref.current;
        if (i.playerState === 0) onEnd();
        else if (own && i.playerState === 2 && want.current) act('pause');
        else if (own && i.playerState === 1 && !want.current) act('resume');
      }
    };
    window.addEventListener('message', heard);
    return () => { clearInterval(hello); window.removeEventListener('message', heard); ctl.current = null; };
  }, []);
  return (
    <iframe
      ref={ref}
      src={`${YT}/embed/${track.v}?enablejsapi=1&autoplay=1&controls=0&disablekb=1&playsinline=1&rel=0&fs=0&origin=${encodeURIComponent(location.origin)}`}
      title={track.title}
      allow="autoplay; encrypted-media; picture-in-picture"
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
}

/** Emplacement du lecteur dans l'écran d'appel. */
export function PlayerSlot({ track }: { track?: Track }) {
  const set = (el: HTMLElement | null) => { if (el) usePlayer.setState({ slot: el }); };
  useEffect(() => () => usePlayer.setState({ slot: null }), []);
  const error = usePlayer((s) => s.error);
  if (track?.t === 'yt' && noEmbed()) {
    return (
      <div className="act-slot act-empty">
        {track.img && <img src={trackImage(track)} alt="" />}
        <b translate="no">{track.title}</b>
        <small className="muted">Sur Android, les vidéos YouTube s'ouvrent dans YouTube. Les fichiers se lisent ici.</small>
        <button className="primary" onClick={() => (window as any).VeloxAndroid.openUrl?.(`https://www.youtube.com/watch?v=${track.v}&t=${Math.floor(expectedPos(useAct.getState().act!.data))}s`)}><Ic n="play" /> Ouvrir dans YouTube</button>
      </div>
    );
  }
  if (!track || track.t === 'bad' || error) {
    return (
      <div className="act-slot act-empty">
        <Ic n={error ? 'alert' : 'tv'} />
        <b>{error ? 'Cette vidéo ne peut pas être lue ici' : track ? 'Titre illisible' : 'La file est vide'}</b>
        <small className="muted">{error ? "Son auteur ou son format l'interdit. Passez au titre suivant." : 'Ajoutez un lien YouTube ou un fichier.'}</small>
      </div>
    );
  }
  return <div className="act-slot" ref={set} />;
}

export function playerFullscreen() {
  if (document.fullscreenElement) return void document.exitFullscreen();
  void document.querySelector<HTMLElement>('[data-activity-player]')?.requestFullscreen?.().catch(() => {});
}
