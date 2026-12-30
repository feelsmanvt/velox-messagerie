// Visionneuse d'images et de vidéos : zoom (molette, boutons, double-clic, pincement, clavier),
// déplacement de l'image zoomée en la faisant glisser, et plein écran.
import { useCallback, useEffect, useRef, useState } from 'react';
import { downloadFile } from '../lib/download';
import { closeModal } from '../lib/store';
import { Ic } from './Icon';

const MIN = 1;
const MAX = 6;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function MediaViewer({ url, name, kind = 'image', time = 0, onClose = closeModal }: { url: string; name?: string; kind?: 'image' | 'video'; time?: number; onClose?: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLImageElement & HTMLVideoElement>(null);
  const [z, setZ] = useState({ s: 1, x: 0, y: 0 });
  const [full, setFull] = useState(false);
  const drag = useRef<{ id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; s: number } | null>(null);

  /** Zoom vers le facteur `s`, en gardant fixe le point (cx, cy) de l'écran. */
  const zoomTo = useCallback((s: number, cx?: number, cy?: number) => {
    setZ((cur) => {
      const ns = clamp(s, MIN, MAX);
      if (ns === 1) return { s: 1, x: 0, y: 0 };
      const r = stage.current?.getBoundingClientRect();
      const px = (cx ?? (r ? r.left + r.width / 2 : 0)) - (r ? r.left + r.width / 2 : 0);
      const py = (cy ?? (r ? r.top + r.height / 2 : 0)) - (r ? r.top + r.height / 2 : 0);
      const k = ns / cur.s;
      return { s: ns, x: px - (px - cur.x) * k, y: py - (py - cur.y) * k };
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Échap : quitte d'abord le plein écran (géré par le navigateur), sinon ferme la visionneuse.
      if (e.key === 'Escape') {
        if (!document.fullscreenElement) {
          e.stopPropagation();
          onClose();
        }
      } else if (e.key === '+' || e.key === '=') zoomTo(z.s * 1.25);
      else if (e.key === '-') zoomTo(z.s / 1.25);
      else if (e.key === '0') zoomTo(1);
      else if (e.key === 'f' || e.key === 'F') void toggleFull();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === stage.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  // Molette : écouteur natif non passif pour empêcher le défilement de la page.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0015);
      setZ((cur) => {
        const ns = clamp(cur.s * f, MIN, MAX);
        if (ns === 1) return { s: 1, x: 0, y: 0 };
        const r = el.getBoundingClientRect();
        const px = e.clientX - (r.left + r.width / 2);
        const py = e.clientY - (r.top + r.height / 2);
        const k = ns / cur.s;
        return { s: ns, x: px - (px - cur.x) * k, y: py - (py - cur.y) * k };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (kind === 'video' && media.current && time > 0) media.current.currentTime = time;
  }, [kind, time]);

  async function toggleFull() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stage.current?.requestFullscreen();
    } catch {
      /* plein écran refusé : la visionneuse reste en grand */
    }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.current.size === 2) {
      const [a, b] = [...pts.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), s: z.s };
      drag.current = null;
      return;
    }
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: z.x, oy: z.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId)) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pts.current.size === 2) {
      const [a, b] = [...pts.current.values()];
      zoomTo((pinch.current.s * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.current.d, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId || z.s <= 1) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    // Petit mouvement : c'est un clic (commandes de la vidéo), pas un déplacement.
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    if (!d.moved) {
      d.moved = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    setZ((cur) => ({ ...cur, x: d.ox + dx, y: d.oy + dy }));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pts.current.delete(e.pointerId);
    if (pts.current.size < 2) pinch.current = null;
    if (drag.current?.id === e.pointerId) drag.current = null;
  };

  const style = { transform: `translate(${z.x}px, ${z.y}px) scale(${z.s})` };
  const fileName = name || (kind === 'video' ? 'video.mp4' : 'image' + (/\.(png|jpe?g|gif|webp|avif)(\?|$)/i.exec(url)?.[0].replace('?', '') ?? '.png'));

  return (
    <div className="lightbox media-viewer" onClick={onClose}>
      <div
        ref={stage}
        className={`mv-stage ${z.s > 1 ? 'zoomed' : ''} ${full ? 'full' : ''}`}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => kind === 'image' && zoomTo(z.s > 1 ? 1 : 2.5, e.clientX, e.clientY)}
      >
        {kind === 'video'
          ? <video ref={media} src={url} controls autoPlay playsInline style={style} draggable={false} />
          : <img ref={media} src={url} alt={name ?? ''} style={style} draggable={false} />}
      </div>
      <div className="lightbox-bar mv-bar" onClick={(e) => e.stopPropagation()}>
        <span translate="no" className="mv-name">{name}</span>
        <button className="icon-btn" title="Dézoomer (−)" disabled={z.s <= MIN} onClick={() => zoomTo(z.s / 1.25)}><Ic n="zoomOut" /></button>
        <button className="mv-pct" title="Taille réelle (0)" onClick={() => zoomTo(1)}>{Math.round(z.s * 100)} %</button>
        <button className="icon-btn" title="Zoomer (+)" disabled={z.s >= MAX} onClick={() => zoomTo(z.s * 1.25)}><Ic n="zoomIn" /></button>
        <button className="icon-btn" title={full ? 'Quitter le plein écran (F)' : 'Plein écran (F)'} onClick={() => void toggleFull()}><Ic n={full ? 'shrink' : 'fullscreen'} /></button>
        <button title="Télécharger" onClick={() => void downloadFile(url, fileName)}><Ic n="download" /> Télécharger</button>
        <button className="icon-btn" title="Fermer (Échap)" onClick={onClose}><Ic n="x" /></button>
      </div>
    </div>
  );
}
