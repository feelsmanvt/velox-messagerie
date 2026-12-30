// Annoter un écran partagé : traits signés, par-dessus la vidéo, effacés seuls après 8 secondes.
import { useEffect, useRef, useState } from 'react';
import { clearAnnotations, mayAnnotate, openAnnotations, sendStroke, STROKE_MS, useAct } from '../lib/callActivity';
import { displayName, EMPTY_ARR, getUser, S, useStore } from '../lib/store';
import { useVoice } from '../lib/voice';
import { Ic } from './Icon';
import { Avatar, hue, useOutsideClose } from './ui';

/** Calque posé sur une vidéo. Coordonnées entre 0 et 1 : le même endroit de l'image pour chacun. */
export function AnnotLayer({ sharer, stream }: { sharer: number; stream: MediaStream }) {
  const policy = useAct((s) => s.annot[sharer]);
  const strokes = useAct((s) => s.strokes[sharer]) ?? EMPTY_ARR;
  const me = useStore((s) => s.me?.id) ?? 0;
  const svg = useRef<SVGSVGElement>(null);
  const [dim, setDim] = useState([16, 9]);
  const [on, setOn] = useState(false);
  const [, tick] = useState(0);
  const cur = useRef<number[] | null>(null);
  const sent = useRef(0);
  // Une personne peut montrer sa caméra et son écran : seul l'écran s'annote.
  const target = !!policy && (!policy.stream || stream.id.endsWith(policy.stream));
  useEffect(() => {
    if (!target) return;
    const v = svg.current?.parentElement?.querySelector('video');
    const f = () => v?.videoWidth && setDim([v.videoWidth, v.videoHeight]);
    f();
    v?.addEventListener('resize', f);
    v?.addEventListener('loadedmetadata', f);
    return () => { v?.removeEventListener('resize', f); v?.removeEventListener('loadedmetadata', f); };
  }, [target]);
  useEffect(() => {
    if (!strokes.length) return;
    const t = window.setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(t);
  }, [strokes.length]);
  if (!target) return null;
  const can = mayAnnotate(sharer, me, policy);
  const [w, h] = dim;
  const now = Date.now();
  const at = (e: React.PointerEvent) => {
    const m = svg.current!.getScreenCTM()!.inverse();
    const r = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
    return [r((m.a * e.clientX + m.e) / w), r((m.d * e.clientY + m.f) / h)];
  };
  const k = Math.max(w, h) / 1000;
  return (
    <>
      <svg
        ref={svg} className={`annot ${on && can ? 'on' : ''}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true"
        onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); cur.current = at(e); }}
        onPointerMove={(e) => {
          const p = cur.current;
          if (!p) return;
          const [x, y] = at(e);
          if (p.length > 1200 || Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) < 0.003) return;
          p.push(x, y);
          if (Date.now() - sent.current > 100) { sent.current = Date.now(); sendStroke(sharer, [...p], true); }
        }}
        onPointerUp={() => { if (cur.current) sendStroke(sharer, cur.current, false); cur.current = null; }}
        onPointerCancel={() => { cur.current = null; }}
      >
        {strokes.filter((s) => now - s.at < STROKE_MS).map((s) => {
          const c = `hsl(${hue(s.from)} 75% 50%)`;
          const pts: number[][] = [];
          for (let i = 0; i + 1 < s.p.length; i += 2) pts.push([s.p[i] * w, s.p[i + 1] * h]);
          const [ex, ey] = pts[pts.length - 1];
          const n = displayName(getUser(s.from));
          const tw = (n.length * 13 + 20) * k;
          const tx = Math.min(ex + 10 * k, w - tw), ty = Math.min(ey + 10 * k, h - 32 * k);
          return (
            <g key={s.id} opacity={Math.min(1, (STROKE_MS - (now - s.at)) / 1500)}>
              {pts.length === 1 ? <circle cx={ex} cy={ey} r={12 * k} fill={c} /> : <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke={c} strokeWidth={6 * k} strokeLinecap="round" strokeLinejoin="round" />}
              <rect x={tx} y={ty} width={tw} height={30 * k} rx={7 * k} fill={`hsl(${hue(s.from)} 55% 32%)`} />
              <text x={tx + 10 * k} y={ty + 21 * k} fill="#fff" fontSize={20 * k} fontWeight={600} fontFamily="Inter, system-ui, sans-serif">{n}</text>
            </g>
          );
        })}
      </svg>
      {can && sharer !== me && <button className={`small annot-btn ${on ? 'active' : ''}`} aria-pressed={on} onClick={(e) => { e.stopPropagation(); setOn(!on); }}><Ic n="edit" /> {on ? 'Terminer' : 'Annoter'}</button>}
    </>
  );
}

/** Barre de la personne qui partage : qui peut annoter, et tout effacer. */
export function AnnotBar({ channelId }: { channelId: number }) {
  const me = useStore((s) => s.me?.id) ?? 0;
  const screen = useVoice((v) => v.screen);
  const policy = useAct((s) => s.annot[me]);
  const people = useStore((s) => s.voiceStates[channelId] ?? EMPTY_ARR).map((p) => p.user_id).filter((u) => u !== me);
  const [open, setOpen] = useState(false);
  const [some, setSome] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClose(ref, open, () => setOpen(false));
  if (!screen || !S().me) return null;
  const chosen = Array.isArray(policy?.who) ? policy.who : [];
  const mode = policy ? (policy.who === 'all' ? 'all' : 'some') : some ? 'some' : 'none';
  const pick = (m: 'none' | 'all' | 'some') => { setSome(m === 'some'); void openAnnotations(m === 'some' ? [] : m); };
  return (
    <div className="annot-bar act-head">
      <Ic n="screen" /><b>Vous partagez votre écran</b><span className="sp" />
      <div className="annot-who" ref={ref}>
        <button className={`small ${policy ? 'active' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><Ic n="edit" /> Annotations</button>
        {open && (
          <div className="annot-pop" role="dialog" aria-label="Qui peut annoter ?">
            <b>Qui peut annoter ?</b>
            {([['none', 'Personne'], ['all', 'Tout le monde'], ['some', 'Personnes choisies']] as const).map(([m, l]) => <label key={m}><input type="radio" name="annot-who" checked={mode === m} onChange={() => pick(m)} />{l}</label>)}
            {mode === 'some' && (
              <div className="annot-people">
                {people.map((u) => <label key={u}><Avatar user={getUser(u)} size={26} /><span translate="no">{displayName(getUser(u))}</span><input type="checkbox" className="switch" checked={chosen.includes(u)} onChange={(e) => void openAnnotations(e.target.checked ? [...chosen, u] : chosen.filter((x) => x !== u))} /></label>)}
                {!people.length && <small className="muted">Personne d'autre dans l'appel.</small>}
              </div>
            )}
            <small className="muted">Les traits s'effacent seuls après 8 secondes.</small>
          </div>
        )}
      </div>
      {policy && <button className="small" onClick={clearAnnotations}><Ic n="eraser" /> Tout effacer</button>}
    </div>
  );
}
