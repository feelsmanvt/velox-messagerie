// Message vocal : onde, vitesse, et texte du message (transcrit sur le serveur Zouplin).
import { useEffect, useRef, useState } from 'react';
import { allowPrivate, transcribeAudio, type Transcript } from '../lib/ai';
import { settings, useSettings } from '../lib/settings';
import { toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { fmtDuration, useSeen } from './ui';

const BARS = 40;
const peaksCache = new Map<string, number[]>();

/** Hauteur de chaque barre d'après le son ; barres plates si l'audio ne peut pas être lu. */
async function readPeaks(url: string): Promise<number[]> {
  const hit = peaksCache.get(url);
  if (hit) return hit;
  const data = await (await fetch(url)).arrayBuffer();
  if (data.byteLength > 5_000_000) throw new Error('trop long');
  const pcm = (await new OfflineAudioContext(1, 1, 8000).decodeAudioData(data)).getChannelData(0);
  const step = Math.max(1, Math.floor(pcm.length / BARS));
  const raw = Array.from({ length: BARS }, (_, b) => {
    let max = 0;
    for (let i = b * step; i < Math.min(pcm.length, (b + 1) * step); i++) max = Math.max(max, Math.abs(pcm[i]));
    return max;
  });
  const top = Math.max(...raw, 0.01);
  const out = raw.map((v) => v / top);
  peaksCache.set(url, out);
  if (peaksCache.size > 200) peaksCache.delete(peaksCache.keys().next().value as string);
  return out;
}

type Props = { url: string; duration?: number; mime?: string; /** Conversation chiffrée. */ priv?: boolean; /** Pré-écoute avant envoi : pas de texte. */ preview?: boolean };

export function VoicePlayer({ url, duration: initial, mime, priv, preview }: Props) {
  const audio = useRef<HTMLAudioElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(initial ?? 0);
  const [rate, setRate] = useState(1);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [tr, setTr] = useState<Transcript | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const can = useStore((s) => !!s.config?.features?.transcribe) && !preview;
  const auto = useSettings().autoTranscribe;
  const seen = useSeen(box, true);

  useEffect(() => {
    const a = audio.current!;
    const upd = () => setTime(a.currentTime);
    const meta = () => isFinite(a.duration) && setDuration(a.duration);
    const on = () => setPlaying(true);
    const off = () => setPlaying(false);
    const evs: [string, () => void][] = [['timeupdate', upd], ['loadedmetadata', meta], ['durationchange', meta], ['play', on], ['pause', off], ['ended', off]];
    for (const [e, f] of evs) a.addEventListener(e, f);
    return () => { for (const [e, f] of evs) a.removeEventListener(e, f); };
  }, []);

  useEffect(() => {
    if (!seen) return;
    let alive = true;
    readPeaks(url).then((p) => alive && setPeaks(p)).catch(() => {});
    return () => { alive = false; };
  }, [seen, url]);

  const load = async (quiet: boolean) => {
    if (!quiet && priv && !(await allowPrivate())) return;
    setOpen(true);
    if (tr) return;
    setBusy(true);
    try {
      setTr(await transcribeAudio(url, mime));
    } catch (e: any) {
      setOpen(false);
      if (!quiet) toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  // Réglage « sans demander » ; en conversation chiffrée, seulement après un premier accord.
  useEffect(() => {
    if (can && auto && seen && !tr && !busy && (!priv || settings().aiPrivateOk)) void load(true);
  }, [can, auto, seen]);

  const seekTo = (s: number, play = false) => {
    const a = audio.current!;
    a.currentTime = s;
    if (play) void a.play().catch(() => {});
  };
  const cycleRate = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    audio.current!.playbackRate = next;
    setRate(next);
  };
  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (duration) seekTo(((e.clientX - r.left) / r.width) * duration);
  };
  const pct = duration ? time / duration : 0;
  const phrases = tr?.segments.length ? tr.segments : tr?.text ? [{ start: 0, end: Infinity, text: tr.text }] : [];
  return (
    <div className="voice-player" ref={box} data-open={open || undefined}>
      <audio ref={audio} src={url} preload="metadata" />
      <div className="vp-main">
        <button className="vp-play" onClick={() => (playing ? audio.current!.pause() : void audio.current!.play().catch(() => {}))} aria-label={playing ? 'Mettre en pause' : 'Écouter'}><Ic n={playing ? 'pause' : 'play'} /></button>
        <div className="vp-track" onClick={seek}>
          <div className="vp-wave" aria-hidden="true">
            {Array.from({ length: BARS }, (_, i) => <span key={i} className={i / BARS < pct ? 'done' : ''} style={{ height: `${Math.round(12 + (peaks?.[i] ?? 0.1) * 88)}%` }} />)}
          </div>
        </div>
        <span className="vp-time">{fmtDuration(playing || time ? time : duration)}</span>
        <button className="vp-rate" onClick={cycleRate} title="Vitesse de lecture">x{String(rate).replace('.', ',')}</button>
      </div>
      {open && busy && <div className="vp-busy" role="status">Transcription en cours…<i /></div>}
      {open && tr && (
        <div className="vp-transcript">
          {phrases.length ? <small>Texte du message (touchez une phrase pour l'écouter)</small> : <small>Aucune parole détectée</small>}
          {phrases.map((p, i) => (
            <button translate="no" key={i} className={`vp-phrase ${time > 0 && time >= p.start && time < (phrases[i + 1]?.start ?? Infinity) ? 'on' : ''}`} onClick={() => seekTo(p.start, true)}>{p.text}</button>
          ))}
        </div>
      )}
      {can && !busy && <button className="vp-text" aria-expanded={open} onClick={() => (open ? setOpen(false) : void load(false))}><Ic n="alignLeft" /> {open ? 'Masquer le texte' : 'Lire le texte'}</button>}
    </div>
  );
}
