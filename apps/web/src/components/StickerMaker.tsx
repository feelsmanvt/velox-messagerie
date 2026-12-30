// Créer un autocollant à partir d'une photo. La découpe se fait entièrement sur l'appareil.
import { useEffect, useRef, useState } from 'react';
import { api, uploadFile } from '../lib/api';
import { closeModal, hasPerm, PERMS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Modal, Toggle } from './ui';

type Pt = [number, number];
type Op = { t: 'lasso'; pts: Pt[] } | { t: 'erase'; pts: Pt[] };
const SIZE = 512;
const canvas = (w = SIZE, h = SIZE) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

function path(x: CanvasRenderingContext2D, pts: Pt[]) {
  x.beginPath();
  pts.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b)));
}

/** Image découpée (sans contour) : le dernier tracé entouré, moins ce qui est gommé. */
function cut(img: ImageBitmap, ops: Op[]): HTMLCanvasElement {
  const c = canvas(), x = c.getContext('2d')!;
  const k = Math.min(SIZE / img.width, SIZE / img.height);
  x.drawImage(img, (SIZE - img.width * k) / 2, (SIZE - img.height * k) / 2, img.width * k, img.height * k);
  for (const o of ops) {
    if (o.t === 'lasso') {
      x.globalCompositeOperation = 'destination-in';
      path(x, o.pts);
      x.closePath();
      x.fill();
    } else {
      x.globalCompositeOperation = 'destination-out';
      x.lineWidth = 34;
      x.lineCap = x.lineJoin = 'round';
      path(x, o.pts.length > 1 ? o.pts : [o.pts[0], [o.pts[0][0] + 0.1, o.pts[0][1]]]);
      x.stroke();
    }
  }
  x.globalCompositeOperation = 'source-over';
  return c;
}

function outlined(src: HTMLCanvasElement, width: number): HTMLCanvasElement {
  if (!width) return src;
  const shape = canvas(), s = shape.getContext('2d')!;
  s.drawImage(src, 0, 0);
  s.globalCompositeOperation = 'source-in';
  s.fillStyle = '#fff';
  s.fillRect(0, 0, SIZE, SIZE);
  const out = canvas(), x = out.getContext('2d')!;
  for (let a = 0; a < 32; a++) x.drawImage(shape, Math.cos((a / 16) * Math.PI) * width, Math.sin((a / 16) * Math.PI) * width);
  x.drawImage(src, 0, 0);
  return out;
}

/** Recadre autour du dessin et réduit à 320 px. */
async function finish(c: HTMLCanvasElement): Promise<Blob> {
  const d = c.getContext('2d')!.getImageData(0, 0, SIZE, SIZE).data;
  let l = SIZE, t = SIZE, r = -1, b = -1;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (d[(y * SIZE + x) * 4 + 3] > 8) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
  if (r - l < 12 || b - t < 12) throw new Error("Il ne reste presque rien de l'image : annulez le dernier trait");
  const w = r - l + 1, h = b - t + 1, k = Math.min(1, 320 / Math.max(w, h));
  const o = canvas(Math.round(w * k), Math.round(h * k));
  o.getContext('2d')!.drawImage(c, l, t, w, h, 0, 0, o.width, o.height);
  return new Promise((ok, ko) => o.toBlob((x) => (x ? ok(x) : ko(new Error('Image impossible à créer'))), 'image/png'));
}

export function StickerMaker({ serverId }: { serverId?: number | null }) {
  const [img, setImg] = useState<ImageBitmap | null>(null);
  const [ops, setOps] = useState<Op[]>([]);
  const [tool, setTool] = useState<'lasso' | 'erase'>('lasso');
  const [line, setLine] = useState(9);
  const [name, setName] = useState('');
  const [info, setInfo] = useState<{ n: number; max: number }>({ n: 0, max: 30 });
  const [mine, setMine] = useState(true);
  const [too, setToo] = useState(false);
  const [busy, setBusy] = useState(false);
  const server = useStore((s) => (serverId ? s.servers[serverId]?.server : null));
  const canServer = !!serverId && hasPerm(serverId, PERMS.MANAGE_EMOJIS);
  const view = useRef<HTMLCanvasElement>(null), draw = useRef<Pt[] | null>(null), file = useRef<HTMLInputElement>(null);
  useEffect(() => void api('/me/stickers').then((d) => setInfo({ n: d.mine.length, max: d.max })).catch(() => {}), []);
  const paint = (live?: Pt[]) => {
    const x = view.current?.getContext('2d');
    if (!x || !img) return;
    x.clearRect(0, 0, SIZE, SIZE);
    const all = live && tool === 'erase' ? [...ops, { t: 'erase', pts: live } as Op] : ops;
    x.drawImage(outlined(cut(img, all), live ? 0 : line), 0, 0);
    if (live && tool === 'lasso') {
      path(x, live);
      x.lineWidth = 5; x.strokeStyle = '#000'; x.stroke();
      x.lineWidth = 3; x.setLineDash([10, 7]); x.strokeStyle = '#fff'; x.stroke(); x.setLineDash([]);
    }
  };
  useEffect(() => paint(), [img, ops, line]);
  const at = (e: React.PointerEvent): Pt => { const r = view.current!.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * SIZE, ((e.clientY - r.top) / r.height) * SIZE]; };
  const up = () => {
    const pts = draw.current;
    draw.current = null;
    if (pts && (tool === 'erase' || pts.length > 8)) setOps([...ops, { t: tool, pts }]);
    else paint();
  };
  const load = async (f?: File) => {
    if (!f) return;
    const b = await createImageBitmap(f, { imageOrientation: 'from-image' }).catch(() => null);
    if (!b) return toast('Cette image est illisible', 'error');
    setImg(b);
    setOps([]);
    if (!name) setName(f.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 24));
  };
  const add = async () => {
    setBusy(true);
    try {
      const png = await finish(outlined(cut(img!, ops), line));
      const { url } = await uploadFile(png, 'autocollant.png');
      if (mine) await api('/me/stickers', { body: { name, url } });
      if (too && canServer) await api(`/servers/${serverId}/emojis`, { body: { name: name.replace(/\s+/g, '_'), url, kind: 'sticker' } });
      closeModal();
      toast('Autocollant ajouté');
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Créer un autocollant" wide footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={!img || !name.trim() || busy || (!mine && !too)} onClick={() => void add()}>{busy ? 'Ajout…' : 'Ajouter'}</button></>}>
      <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { void load(e.target.files?.[0]); e.target.value = ''; }} />
      <div className="sticker-maker">
        <div className="sticker-canvas">
          {!img && <button className="primary" onClick={() => file.current?.click()}><Ic n="image" /> Choisir une photo</button>}
          <canvas ref={view} width={SIZE} height={SIZE} hidden={!img} aria-label="Photo à découper"
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); draw.current = [at(e)]; paint(draw.current); }}
            onPointerMove={(e) => { if (draw.current) { draw.current.push(at(e)); paint(draw.current); } }} onPointerUp={up} onPointerCancel={() => { draw.current = null; paint(); }} />
        </div>
        <div className="col">
          <button className={tool === 'lasso' ? 'primary' : ''} aria-pressed={tool === 'lasso'} disabled={!img} onClick={() => setTool('lasso')}><Ic n="crop" /> Entourer à la main</button>
          <button className={tool === 'erase' ? 'primary' : ''} aria-pressed={tool === 'erase'} disabled={!img} onClick={() => setTool('erase')}><Ic n="eraser" /> Gommer</button>
          <button disabled={!ops.length} onClick={() => setOps(ops.slice(0, -1))}><Ic n="undo" /> Annuler le trait</button>
          {img && <button onClick={() => file.current?.click()}><Ic n="image" /> Changer de photo</button>}
          <label>Contour<select value={line} onChange={(e) => setLine(Number(e.target.value))}><option value={9}>Blanc, épais</option><option value={4}>Blanc, fin</option><option value={0}>Aucun</option></select></label>
          <label>Nom<input maxLength={32} value={name} onChange={(e) => setName(e.target.value)} /></label>
        </div>
      </div>
      <div className="vx-line"><Ic n="star" /><Toggle checked={mine} onChange={setMine} label="Mes autocollants" hint={`${info.n} sur ${info.max}, utilisables partout`} /></div>
      {canServer && <div className="vx-line"><Ic n="users" /><Toggle checked={too} onChange={setToo} label={`Ajouter aussi à ${server?.name}`} hint="Vous gérez les emojis de ce serveur" /></div>}
      <small className="hint">La découpe se fait sur votre appareil. {img ? (tool === 'lasso' ? "Entourez ce que vous voulez garder." : 'Passez sur ce que vous voulez enlever.') : ''}</small>
    </Modal>
  );
}
