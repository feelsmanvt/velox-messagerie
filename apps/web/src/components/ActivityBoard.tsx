// Dessin à plusieurs : tableau blanc et « Dessin à deviner ». Espace de 1600 × 900, comme une feuille.
import { useEffect, useRef, useState } from 'react';
import { clearBoard, delEls, newId, putEl, sendLive, useAct, type Drawn, type El } from '../lib/callActivity';
import { displayName, getUser, S } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { hue } from './ui';

const W = 1600, H = 900;
type Tool = 'move' | 'pen' | 'marker' | 'line' | 'rect' | 'ellipse' | 'text' | 'note' | 'eraser';
const TOOLS: { id: Tool; icon: IconName; label: string }[] = [
  { id: 'move', icon: 'pointer', label: 'Se déplacer' }, { id: 'pen', icon: 'edit', label: 'Crayon' }, { id: 'marker', icon: 'highlighter', label: 'Surligneur' },
  { id: 'line', icon: 'minus', label: 'Trait droit' }, { id: 'rect', icon: 'stop', label: 'Rectangle' }, { id: 'ellipse', icon: 'circle', label: 'Ovale' },
  { id: 'text', icon: 'textTool', label: 'Texte' }, { id: 'note', icon: 'note', label: 'Note' }, { id: 'eraser', icon: 'eraser', label: 'Gomme' },
];
const DARK = ['#fafafa', '#ef4444', '#f59e0b', '#22c55e', '#3b82f6'];
const LIGHT = ['#18181b', '#ef4444', '#f59e0b', '#22c55e', '#3b82f6'];
const SIZES = [3, 6, 12];

const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const path = (p: number[]) => {
  if (p.length < 4) return `M${p[0]} ${p[1]}h.1`;
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 2; i < p.length - 2; i += 2) d += `Q${p[i]} ${p[i + 1]} ${(p[i] + p[i + 2]) / 2} ${(p[i + 1] + p[i + 3]) / 2}`;
  return d + `L${p[p.length - 2]} ${p[p.length - 1]}`;
};
const lines = (s: string, n: number) => {
  const out: string[] = [];
  for (const raw of s.split('\n')) {
    let l = '';
    for (const w of raw.split(' ')) {
      if (l && (l + ' ' + w).length > n) { out.push(l); l = w; } else l = l ? l + ' ' + w : w;
    }
    out.push(l);
  }
  return out.slice(0, 12);
};

function Shape({ el }: { el: El }) {
  const [x, y, x2 = x, y2 = y] = el.p;
  const st = { fill: 'none', stroke: el.c, strokeWidth: el.w, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (el.t) {
    case 'pen': return <path d={path(el.p)} {...st} />;
    case 'marker': return <path d={path(el.p)} {...st} strokeWidth={el.w * 4} opacity={0.35} />;
    case 'line': return <path d={`M${x} ${y}L${x2} ${y2}`} {...st} />;
    case 'rect': return <rect x={Math.min(x, x2)} y={Math.min(y, y2)} width={Math.abs(x2 - x)} height={Math.abs(y2 - y)} rx={8} {...st} />;
    case 'ellipse': return <ellipse cx={(x + x2) / 2} cy={(y + y2) / 2} rx={Math.abs(x2 - x) / 2} ry={Math.abs(y2 - y) / 2} {...st} />;
    case 'text': {
      const s = 22 + el.w * 3;
      return <text x={x} y={y} fill={el.c} fontSize={s} fontFamily="Inter, system-ui, sans-serif">{lines(el.s ?? '', 48).map((l, i) => <tspan key={i} x={x} dy={i ? s * 1.25 : 0}>{l}</tspan>)}</text>;
    }
    default: {
      const l = lines(el.s ?? '', 20);
      const h = Math.max(130, 44 + l.length * 28);
      return (
        <g>
          <rect x={x} y={y} width={230} height={h} rx={10} fill={el.c} />
          <text x={x + 16} y={y + 38} fill={el.c === '#18181b' || el.c === '#3b82f6' ? '#ffffff' : '#18181b'} fontSize={21} fontFamily="Inter, system-ui, sans-serif">{l.map((t, i) => <tspan key={i} x={x + 16} dy={i ? 28 : 0}>{t}</tspan>)}</text>
        </g>
      );
    }
  }
}

function segDist(px: number, py: number, x: number, y: number, x2: number, y2: number) {
  const dx = x2 - x, dy = y2 - y;
  const t = dx || dy ? clamp(((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy), 0, 1) : 0;
  return Math.hypot(px - x - t * dx, py - y - t * dy);
}
function touches(el: El, x: number, y: number, r: number): boolean {
  const p = el.p;
  if (el.t === 'pen' || el.t === 'marker' || el.t === 'line') {
    const m = r + (el.t === 'marker' ? el.w * 2 : el.w / 2);
    if (p.length < 4) return Math.hypot(p[0] - x, p[1] - y) < m;
    for (let i = 0; i + 3 < p.length; i += 2) if (segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) < m) return true;
    return false;
  }
  if (el.t === 'text') return x > p[0] - r && x < p[0] + (el.s ?? '').length * 16 + r && y > p[1] - 40 - r && y < p[1] + 20 + r;
  if (el.t === 'note') return x > p[0] && x < p[0] + 230 && y > p[1] && y < p[1] + 130;
  const [l, t, rr, b] = [Math.min(p[0], p[2]), Math.min(p[1], p[3]), Math.max(p[0], p[2]), Math.max(p[1], p[3])];
  return x > l - r && x < rr + r && y > t - r && y < b + r && !(x > l + r * 2 && x < rr - r * 2 && y > t + r * 2 && y < b - r * 2);
}

/** Dessin en image PNG (pour l'enregistrer ou l'envoyer). */
export async function boardImage(svg: SVGSVGElement): Promise<Blob> {
  const c = svg.cloneNode(true) as SVGSVGElement;
  c.querySelectorAll('[data-live]').forEach((n) => n.remove());
  c.setAttribute('viewBox', `0 0 ${W} ${H}`);
  c.setAttribute('width', String(W));
  c.setAttribute('height', String(H));
  c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(c)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise((ok, ko) => { img.onload = ok; img.onerror = () => ko(new Error("Impossible de créer l'image")); img.src = url; });
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d')!;
    g.fillStyle = '#141416';
    g.fillRect(0, 0, W, H);
    g.drawImage(img, 0, 0, W, H);
    return await new Promise((ok, ko) => cv.toBlob((b) => (b ? ok(b) : ko(new Error("Impossible de créer l'image"))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Step = { add: Drawn[]; del: Drawn[] };

export function Canvas({ light, readOnly, svgRef }: { light?: boolean; readOnly?: boolean; svgRef?: React.RefObject<SVGSVGElement | null> }) {
  const items = useAct((s) => s.items);
  const live = useAct((s) => s.live);
  const own = useRef<SVGSVGElement>(null);
  const svg = svgRef ?? own;
  const colors = light ? LIGHT : DARK;
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState(colors[0]);
  const [size, setSize] = useState(6);
  const [draft, setDraft] = useState<El | null>(null);
  const [typing, setTyping] = useState<{ x: number; y: number; left: number; top: number; t: 'text' | 'note' } | null>(null);
  const [hist, setHist] = useState<{ back: Step[]; next: Step[] }>({ back: [], next: [] });
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const [, tick] = useState(0);
  const gone = useRef<Drawn[]>([]);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ x: number; y: number; view: typeof view; dist: number } | null>(null);

  // Les curseurs immobiles depuis 4 s disparaissent.
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 2000); return () => clearInterval(t); }, []);

  const pt = (cx: number, cy: number) => {
    const m = svg.current!.getScreenCTM()!.inverse();
    return [Math.round(clamp(m.a * cx + m.e, 0, W)), Math.round(clamp(m.d * cy + m.f, 0, H))] as const;
  };
  const did = (s: Step) => setHist((h) => ({ back: [...h.back.slice(-99), s], next: [] }));
  const apply = (s: Step, undo: boolean) => {
    const [put, del] = undo ? [s.del, s.add] : [s.add, s.del];
    delEls(del.map((d) => d.id));
    put.forEach((d) => putEl(d.id, d.el));
  };
  const undo = () => { const s = hist.back[hist.back.length - 1]; if (s) { apply(s, true); setHist({ back: hist.back.slice(0, -1), next: [...hist.next, s] }); } };
  const redo = () => { const s = hist.next[hist.next.length - 1]; if (s) { apply(s, false); setHist({ back: [...hist.back, s], next: hist.next.slice(0, -1) }); } };
  const add = (el: El) => { const id = newId(); putEl(id, el); did({ add: [{ id, by: S().me?.id ?? 0, el }], del: [] }); };
  const zoom = (z: number, cx: number, cy: number, from = view) => {
    const nz = clamp(z, 1, 6), r = svg.current!.getBoundingClientRect();
    const fx = (cx - r.left) / r.width, fy = (cy - r.top) / r.height;
    setView({ z: nz, x: clamp(from.x + (fx * W) / from.z - (fx * W) / nz, 0, W - W / nz), y: clamp(from.y + (fy * H) / from.z - (fy * H) / nz, 0, H - H / nz) });
  };
  const pan = (dx: number, dy: number, from: typeof view) => {
    const r = svg.current!.getBoundingClientRect();
    const k = Math.max(W / r.width, H / r.height) / from.z;
    setView({ ...from, x: clamp(from.x - dx * k, 0, W - W / from.z), y: clamp(from.y - dy * k, 0, H - H / from.z) });
  };
  const rub = (x: number, y: number) => {
    const hit = useAct.getState().items.filter((i) => touches(i.el, x, y, 14));
    if (hit.length) { gone.current.push(...hit); delEls(hit.map((h) => h.id)); }
  };

  const down = (e: React.PointerEvent) => {
    if (e.button || typing) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const f = [...fingers.current.values()];
    if (f.length === 2) {
      setDraft(null);
      start.current = { x: (f[0].x + f[1].x) / 2, y: (f[0].y + f[1].y) / 2, view, dist: Math.hypot(f[0].x - f[1].x, f[0].y - f[1].y) };
      return;
    }
    if (readOnly || tool === 'move') { start.current = { x: e.clientX, y: e.clientY, view, dist: 0 }; return; }
    const [x, y] = pt(e.clientX, e.clientY);
    if (tool === 'text' || tool === 'note') {
      e.preventDefault();
      const r = svg.current!.parentElement!.getBoundingClientRect();
      setTyping({ x, y, left: clamp(e.clientX - r.left, 8, r.width - 240), top: clamp(e.clientY - r.top, 8, r.height - 130), t: tool });
    } else if (tool === 'eraser') { gone.current = []; rub(x, y); }
    else setDraft({ t: tool, c: color, w: size, p: tool === 'pen' || tool === 'marker' ? [x, y] : [x, y, x, y] });
  };
  const move = (e: React.PointerEvent) => {
    const [x, y] = pt(e.clientX, e.clientY);
    if (!readOnly && !light) sendLive(x, y, draft ?? undefined);
    else if (draft) sendLive(x, y, draft);
    if (!fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const f = [...fingers.current.values()], s = start.current;
    if (f.length === 2 && s?.dist) return zoom((s.view.z * Math.hypot(f[0].x - f[1].x, f[0].y - f[1].y)) / s.dist, s.x, s.y, s.view);
    if (s && !s.dist && f.length === 1) return pan(e.clientX - s.x, e.clientY - s.y, s.view);
    if (tool === 'eraser' && !readOnly && !s) return rub(x, y);
    setDraft((d) => {
      if (!d) return d;
      if (d.t !== 'pen' && d.t !== 'marker') return { ...d, p: [d.p[0], d.p[1], x, y] };
      const n = d.p.length;
      return n > 3000 || Math.hypot(d.p[n - 2] - x, d.p[n - 1] - y) < 3 ? d : { ...d, p: [...d.p, x, y] };
    });
  };
  const up = (e: React.PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (!fingers.current.size) start.current = null;
    if (gone.current.length) { did({ add: [], del: gone.current }); gone.current = []; }
    if (draft) {
      const p = draft.p;
      if (draft.t === 'pen' || draft.t === 'marker' || Math.hypot(p[0] - p[2], p[1] - p[3]) > 6) add(draft);
      setDraft(null);
    }
  };
  const write = (s: string) => {
    if (typing && s.trim()) add({ t: typing.t, c: color, w: size, p: [typing.x, typing.y], s: s.trim() });
    setTyping(null);
  };

  const now = Date.now();
  const others = Object.entries(live).filter(([, l]) => now - l.at < 4000);
  return (
    <div className={`board ${light ? 'light' : ''}`}>
      <svg
        ref={svg}
        viewBox={`${view.x} ${view.y} ${W / view.z} ${H / view.z}`}
        style={{ cursor: readOnly || tool === 'move' ? 'grab' : 'crosshair' }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onWheel={(e) => zoom(view.z * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY)}
        role="img" aria-label="Dessin partagé"
      >
        {!light && <rect data-live x={0} y={0} width={W} height={H} rx={12} className="board-page" />}
        {items.map((i) => <Shape key={i.id} el={i.el} />)}
        {draft && <Shape el={draft} />}
        <g data-live>
          {others.map(([u, l]) => l.el && <Shape key={u} el={l.el} />)}
          {!light && others.map(([u, l]) => {
            const n = displayName(getUser(Number(u)));
            return (
              <g key={u} transform={`translate(${l.x} ${l.y}) scale(${1 / view.z})`} pointerEvents="none">
                <path d="M0 0l9 26 5-11 11-5z" fill={`hsl(${hue(Number(u))} 70% 60%)`} />
                <rect x={18} y={24} width={n.length * 13 + 20} height={32} rx={8} fill={`hsl(${hue(Number(u))} 55% 34%)`} />
                <text x={28} y={47} fill="#fff" fontSize={21} fontWeight={600} fontFamily="Inter, system-ui, sans-serif">{n}</text>
              </g>
            );
          })}
        </g>
      </svg>
      {typing && (
        <textarea
          autoFocus className="board-input" style={{ left: typing.left, top: typing.top }} maxLength={300} placeholder={typing.t === 'note' ? 'Votre note' : 'Votre texte'}
          onBlur={(e) => write(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setTyping(null); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); write(e.currentTarget.value); } }}
        />
      )}
      {!readOnly && (
        <div className="board-tools" role="toolbar" aria-label="Outils de dessin">
          {TOOLS.map((t) => <button key={t.id} className={tool === t.id ? 'on' : ''} title={t.label} aria-label={t.label} aria-pressed={tool === t.id} onClick={() => setTool(t.id)}><Ic n={t.icon} /></button>)}
          <i />
          <button title="Annuler" aria-label="Annuler" disabled={!hist.back.length} onClick={undo}><Ic n="undo" /></button>
          <button title="Rétablir" aria-label="Rétablir" disabled={!hist.next.length} onClick={redo}><Ic n="redo" /></button>
          <button title="Tout effacer" aria-label="Tout effacer" disabled={!items.length} onClick={() => { did({ add: [], del: items }); clearBoard(); }}><Ic n="trash" /></button>
          <i />
          <button title="Épaisseur" aria-label="Épaisseur" onClick={() => setSize(SIZES[(SIZES.indexOf(size) + 1) % SIZES.length])}><span className="board-size" style={{ width: 5 + size, height: 5 + size }} /></button>
          {colors.map((c) => <button key={c} className={`color ${color === c ? 'sel' : ''}`} aria-label={`Couleur ${c}`} aria-pressed={color === c} onClick={() => setColor(c)}><span style={{ background: c }} /></button>)}
        </div>
      )}
      {view.z > 1.01 && <button className="small board-fit" onClick={() => setView({ x: 0, y: 0, z: 1 })}><Ic n="shrink" /> Tout voir</button>}
    </div>
  );
}
