// Retouche d'une image avant l'envoi : recadrer, dessiner, écrire, flouter. Tout se passe sur
// l'appareil ; l'image envoyée est refaite, donc rien de ce qui est flouté ou coupé ne part avec.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { useNarrow } from './ui';

type Pt = [number, number];
type Rect = { x: number; y: number; w: number; h: number };
type Op =
  | { t: 'draw'; pts: Pt[]; color: string; w: number }
  | { t: 'text'; at: Pt; text: string; color: string; size: number }
  | { t: 'blur'; r: Rect; force: number }
  | { t: 'crop'; r: Rect };
type Tool = Op['t'];

const COLORS = [['#fafafa', 'Blanc'], ['#0a0a0a', 'Noir'], ['#ef4444', 'Rouge'], ['#f59e0b', 'Orange'], ['#22c55e', 'Vert'], ['#3b82f6', 'Bleu']];
const TOOLS: [Tool, IconName, string][] = [['crop', 'crop', 'Recadrer'], ['draw', 'edit', 'Dessiner'], ['text', 'textTool', 'Écrire'], ['blur', 'blur', 'Flouter']];
const MAX_SIDE = 4096;

const canvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const norm = (a: Pt, b: Pt): Rect => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) });
const clip = (r: Rect, c: { width: number; height: number }): Rect => {
  const x = Math.max(0, Math.round(r.x)), y = Math.max(0, Math.round(r.y));
  return { x, y, w: Math.min(c.width, Math.round(r.x + r.w)) - x, h: Math.min(c.height, Math.round(r.y + r.h)) - y };
};

/** Flou irréversible : la zone est réduite à quelques pixels (les détails sont perdus), puis agrandie. */
function blur(ctx: CanvasRenderingContext2D, zone: Rect, force: number) {
  const r = clip(zone, ctx.canvas);
  if (r.w < 2 || r.h < 2) return;
  const cells = Math.max(2, Math.round(10 - force * 0.8));
  const step = Math.max(12, Math.min(r.w, r.h) / cells);
  let cur = canvas(r.w, r.h);
  cur.getContext('2d')!.drawImage(ctx.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  const tw = Math.max(1, Math.round(r.w / step)), th = Math.max(1, Math.round(r.h / step));
  while (cur.width > tw || cur.height > th) {
    const nx = canvas(Math.max(tw, cur.width / 2), Math.max(th, cur.height / 2));
    const c = nx.getContext('2d')!;
    c.imageSmoothingQuality = 'high';
    c.drawImage(cur, 0, 0, nx.width, nx.height);
    if (nx.width === cur.width && nx.height === cur.height) break;
    cur = nx;
  }
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, cur.width, cur.height, r.x, r.y, r.w, r.h);
  ctx.restore();
}

function stroke(ctx: CanvasRenderingContext2D, o: { pts: Pt[]; color: string; w: number }) {
  ctx.strokeStyle = ctx.fillStyle = o.color;
  ctx.lineWidth = o.w;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  if (o.pts.length === 1) { ctx.arc(o.pts[0][0], o.pts[0][1], o.w / 2, 0, 7); ctx.fill(); return; }
  ctx.moveTo(...o.pts[0]);
  for (let i = 1; i < o.pts.length - 1; i++) {
    const [x, y] = o.pts[i], [nx, ny] = o.pts[i + 1];
    ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  }
  ctx.lineTo(...o.pts[o.pts.length - 1]);
  ctx.stroke();
}

const FONT = (px: number) => `600 ${px}px Inter, "Segoe UI", system-ui, sans-serif`;

/** Applique une retouche ; un recadrage renvoie une nouvelle image. */
function apply(c: HTMLCanvasElement, o: Op): HTMLCanvasElement {
  const ctx = c.getContext('2d')!;
  if (o.t === 'crop') {
    const r = clip(o.r, c);
    const n = canvas(r.w, r.h);
    n.getContext('2d')!.drawImage(c, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    return n;
  }
  if (o.t === 'draw') stroke(ctx, o);
  else if (o.t === 'blur') blur(ctx, o.r, o.force);
  else {
    ctx.font = FONT(o.size);
    ctx.textBaseline = 'top';
    ctx.fillStyle = o.color;
    // Contour léger : le texte reste lisible sur une zone de la même couleur.
    ctx.strokeStyle = o.color === '#0a0a0a' ? 'rgb(255 255 255 / .55)' : 'rgb(0 0 0 / .45)';
    ctx.lineWidth = o.size / 10;
    ctx.lineJoin = 'round';
    o.text.split('\n').forEach((l, i) => { const y = o.at[1] + (i * 1.2 + 0.1) * o.size; ctx.strokeText(l, o.at[0], y); ctx.fillText(l, o.at[0], y); });
  }
  return c;
}

export function ImageEditor({ blob, name, onDone, onClose }: { blob: Blob; name: string; onDone: (f: { blob: Blob; name: string; width: number; height: number }) => void; onClose: () => void }) {
  const phone = useNarrow();
  const stage = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLCanvasElement>(null);
  const source = useRef<HTMLCanvasElement | null>(null);
  const base = useRef<HTMLCanvasElement | null>(null);
  const [ops, setOps] = useState<Op[]>([]);
  const [redo, setRedo] = useState<Op[]>([]);
  const [tool, setTool] = useState<Tool>('draw');
  const [color, setColor] = useState('#ef4444');
  const [width, setWidth] = useState(4);
  const [force, setForce] = useState(8);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [typing, setTyping] = useState<{ at: Pt; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0, k: 1 });
  const live = useRef<{ op: Op | null; from: Pt; mode: 'new' | 'move' | 'resize'; start?: Rect } | null>(null);
  const frame = useRef(0);

  // Taille de l'image à l'écran : elle tient entière dans la zone.
  const fit = () => {
    const s = stage.current, b = base.current;
    if (!s || !b) return;
    const k = Math.min(s.clientWidth / b.width, s.clientHeight / b.height, 1.5);
    setBox({ w: Math.round(b.width * k), h: Math.round(b.height * k), k });
  };
  /** Épaisseur et taille de texte suivent la taille de l'image, pas celle de l'écran. */
  const unit = () => Math.max(base.current?.width ?? 1000, base.current?.height ?? 1000) / 1000;

  const paint = () => {
    const v = view.current, b = base.current;
    if (!v || !b || !box.w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (v.width !== Math.round(box.w * dpr)) v.width = Math.round(box.w * dpr);
    if (v.height !== Math.round(box.h * dpr)) v.height = Math.round(box.h * dpr);
    const ctx = v.getContext('2d')!;
    const k = v.width / b.width;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, b.width, b.height);
    ctx.drawImage(b, 0, 0);
    const op = live.current?.op;
    if (op?.t === 'draw') stroke(ctx, op);
    if (op?.t === 'blur') {
      ctx.fillStyle = 'rgb(255 255 255 / .25)';
      ctx.fillRect(op.r.x, op.r.y, op.r.w, op.r.h);
      ctx.setLineDash([8 / k, 6 / k]);
      ctx.lineWidth = 2 / k;
      ctx.strokeStyle = '#fff';
      ctx.strokeRect(op.r.x, op.r.y, op.r.w, op.r.h);
      ctx.setLineDash([]);
    }
  };
  const repaint = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(paint); };

  useEffect(() => {
    let alive = true;
    createImageBitmap(blob).then((bmp) => {
      if (!alive) return;
      const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
      const c = canvas(bmp.width * k, bmp.height * k);
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      source.current = c;
      rebuild([]);
    }).catch(() => { toast('Cette image ne peut pas être retouchée', 'error'); onClose(); });
    const ro = new ResizeObserver(fit);
    if (stage.current) ro.observe(stage.current);
    return () => { alive = false; ro.disconnect(); cancelAnimationFrame(frame.current); };
  }, []);
  useLayoutEffect(paint, [box]);

  /** Refait l'image depuis l'original avec ces retouches. */
  const rebuild = (list: Op[]) => {
    if (!source.current) return;
    let c = canvas(source.current.width, source.current.height);
    c.getContext('2d')!.drawImage(source.current, 0, 0);
    for (const o of list) c = apply(c, o);
    base.current = c;
    setOps(list);
    setCrop(null);
    fit();
    repaint();
  };
  const push = (o: Op) => {
    if (!base.current) return;
    base.current = apply(base.current, o);
    setOps((l) => [...l, o]);
    setRedo([]);
    if (o.t === 'crop') { setCrop(null); fit(); }
    repaint();
  };
  const undo = () => { if (ops.length) { setRedo([...redo, ops[ops.length - 1]]); rebuild(ops.slice(0, -1)); } };
  const again = () => { if (redo.length) { const o = redo[redo.length - 1]; setRedo(redo.slice(0, -1)); rebuild([...ops, o]); } };
  const placeText = () => {
    if (typing?.text.trim()) push({ t: 'text', at: typing.at, text: typing.text.trim(), color, size: textSize() });
    setTyping(null);
  };
  const textSize = () => (18 + width * 7) * unit();
  const pick = (t: Tool) => { placeText(); setCrop(null); setTool(t); };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); if (typing) setTyping(null); else if (crop) setCrop(null); else onClose(); }
      else if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) again(); else undo(); }
      else if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === 'y') { e.preventDefault(); again(); }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  });

  const point = (e: React.PointerEvent): Pt => {
    const r = view.current!.getBoundingClientRect();
    const b = base.current!;
    return [Math.min(b.width, Math.max(0, ((e.clientX - r.left) / r.width) * b.width)), Math.min(b.height, Math.max(0, ((e.clientY - r.top) / r.height) * b.height))];
  };
  const down = (e: React.PointerEvent) => {
    if (!base.current || e.button > 0 || live.current) return;
    e.preventDefault();
    const p = point(e);
    if (tool === 'text') { placeText(); if (!typing) setTyping({ at: p, text: '' }); return; }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (tool === 'crop') {
      const near = 22 / box.k;
      if (crop) {
        // Près d'un coin : on le déplace (le coin opposé reste fixe). À l'intérieur : tout le cadre bouge.
        const corners: [Pt, Pt][] = [
          [[crop.x, crop.y], [crop.x + crop.w, crop.y + crop.h]], [[crop.x + crop.w, crop.y], [crop.x, crop.y + crop.h]],
          [[crop.x, crop.y + crop.h], [crop.x + crop.w, crop.y]], [[crop.x + crop.w, crop.y + crop.h], [crop.x, crop.y]],
        ];
        const hit = corners.find(([c]) => Math.hypot(c[0] - p[0], c[1] - p[1]) < near);
        if (hit) { live.current = { op: null, from: hit[1], mode: 'resize' }; return; }
        if (p[0] > crop.x && p[0] < crop.x + crop.w && p[1] > crop.y && p[1] < crop.y + crop.h) { live.current = { op: null, from: p, mode: 'move', start: crop }; return; }
      }
      live.current = { op: null, from: p, mode: 'new' };
      return;
    }
    live.current = { from: p, mode: 'new', op: tool === 'draw' ? { t: 'draw', pts: [p], color, w: width * 2 * unit() } : { t: 'blur', r: { x: p[0], y: p[1], w: 0, h: 0 }, force } };
    repaint();
  };
  const move = (e: React.PointerEvent) => {
    const l = live.current;
    if (!l || !base.current) return;
    const p = point(e);
    if (tool === 'crop') {
      if (l.mode === 'move' && l.start) {
        const b = base.current;
        setCrop({ ...l.start, x: Math.min(b.width - l.start.w, Math.max(0, l.start.x + p[0] - l.from[0])), y: Math.min(b.height - l.start.h, Math.max(0, l.start.y + p[1] - l.from[1])) });
      } else setCrop(norm(l.from, p));
      return;
    }
    if (l.op?.t === 'draw') l.op.pts.push(p);
    else if (l.op?.t === 'blur') l.op.r = norm(l.from, p);
    repaint();
  };
  const up = () => {
    const l = live.current;
    live.current = null;
    if (!l) return;
    if (tool === 'crop') { setCrop((c) => (c && c.w > 12 && c.h > 12 ? c : null)); return; }
    if (l.op?.t === 'draw' || (l.op?.t === 'blur' && l.op.r.w > 6 && l.op.r.h > 6)) push(l.op);
    else repaint();
  };

  const done = async () => {
    setBusy(true);
    let c = base.current!;
    // Texte ou recadrage en cours : pris en compte sans devoir valider deux fois.
    if (typing?.text.trim()) c = apply(c, { t: 'text', at: typing.at, text: typing.text.trim(), color, size: textSize() });
    if (crop) c = apply(c, { t: 'crop', r: crop });
    const type = /jpe?g/.test(blob.type) ? 'image/jpeg' : 'image/png';
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, type, 0.92));
    setBusy(false);
    if (!out) return toast('Image trop grande pour être retouchée', 'error');
    onDone({ blob: out, name: name.replace(/\.[a-z0-9]{1,5}$/i, '') + (type === 'image/jpeg' ? '.jpg' : '.png'), width: c.width, height: c.height });
  };

  const tools = <div className="ie-tools">{TOOLS.map(([t, icon, label]) => <button key={t} className={tool === t ? 'on' : ''} aria-pressed={tool === t} onClick={() => pick(t)}><Ic n={icon} /> {label}</button>)}</div>;
  const options = (
    <div className="ie-options">
      {(tool === 'draw' || tool === 'text') && (
        <>
          <div className="ie-colors">{COLORS.map(([c, l]) => <button key={c} className={color === c ? 'on' : ''} style={{ background: c }} title={l} aria-label={l} aria-pressed={color === c} onClick={() => setColor(c)} />)}</div>
          <label>{tool === 'draw' ? 'Épaisseur' : 'Taille'}<input type="range" min={1} max={12} step={0.5} value={width} onChange={(e) => setWidth(Number(e.target.value))} /></label>
        </>
      )}
      {tool === 'text' && <small className="hint">Touchez l’image à l’endroit du texte, puis écrivez.</small>}
      {tool === 'blur' && (
        <>
          <small className="hint">Tracez un rectangle sur la zone à cacher : un visage, une plaque, une adresse…</small>
          <label>Force<input type="range" min={1} max={10} value={force} onChange={(e) => setForce(Number(e.target.value))} /></label>
          <small className="hint">Le flou est inscrit dans l’image envoyée : personne ne peut le retirer.</small>
        </>
      )}
      {tool === 'crop' && (
        <>
          <small className="hint">Tracez la partie à garder, puis ajustez-la avec les coins.</small>
          {crop && <button className="primary" onClick={() => push({ t: 'crop', r: crop })}><Ic n="check" /> Recadrer</button>}
        </>
      )}
    </div>
  );
  const history = (
    <div className="ie-history">
      <button className="icon-btn" title="Annuler la dernière retouche" aria-label="Annuler la dernière retouche" disabled={!ops.length} onClick={undo}><Ic n="undo" /></button>
      <button className="icon-btn" title="Rétablir" aria-label="Rétablir" disabled={!redo.length} onClick={again}><Ic n="redo" /></button>
    </div>
  );
  const pc = (v: number) => `${v * box.k}px`;
  return (
    <div className="modal-backdrop ie-backdrop">
      <div className={`modal image-editor ${phone ? 'phone' : ''}`} role="dialog" aria-modal="true" aria-label="Retoucher l'image">
        <div className="modal-head">
          {phone && <button className="icon-btn" aria-label="Fermer" onClick={onClose}><Ic n="x" /></button>}
          <h2>{phone ? 'Retoucher' : 'Retoucher l’image'}</h2>
          {history}
          {phone ? <button className="primary" disabled={busy || !box.w} onClick={() => void done()}>Valider</button> : <button className="icon-btn" aria-label="Fermer" onClick={onClose}><Ic n="x" /></button>}
        </div>
        <div className="ie-body">
          <div className="ie-stage" ref={stage}>
            <div className="ie-canvas" style={{ width: box.w, height: box.h, cursor: tool === 'text' ? 'text' : 'crosshair' }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
              <canvas ref={view} style={{ width: box.w, height: box.h }} />
              {crop && <div className="ie-crop" style={{ left: pc(crop.x), top: pc(crop.y), width: pc(crop.w), height: pc(crop.h) }}><i /><i /><i /><i /></div>}
              {typing && (
                <textarea autoFocus className="ie-text" rows={typing.text.split('\n').length} value={typing.text} placeholder="Votre texte" aria-label="Texte à écrire sur l'image"
                  style={{ left: pc(typing.at[0]), top: pc(typing.at[1]), color, font: FONT(textSize() * box.k), lineHeight: 1.2, maxWidth: `calc(100% - ${pc(typing.at[0])})` }}
                  onPointerDown={(e) => e.stopPropagation()} onChange={(e) => setTyping({ ...typing, text: e.target.value.slice(0, 200) })}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); placeText(); } }} />
              )}
            </div>
          </div>
          {phone ? <>{options}{tools}</> : (
            <aside>
              {tools}
              {options}
              <button className="ie-reset" disabled={!ops.length} onClick={() => { setRedo([]); setTyping(null); rebuild([]); }}><Ic n="retry" /> Revenir à l’original</button>
            </aside>
          )}
        </div>
        {!phone && <div className="modal-foot"><button onClick={onClose}>Annuler</button><button className="primary" disabled={busy || !box.w} onClick={() => void done()}>Valider</button></div>}
      </div>
    </div>
  );
}
