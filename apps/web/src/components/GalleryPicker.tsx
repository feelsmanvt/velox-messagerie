import { useEffect, useRef, useState } from 'react';
import { Ic } from './Icon';

/** Galerie intégrée (application Android) : photos et vidéos de l'appareil, sélection multiple. */
type Item = { key: string; kind: 'image' | 'video'; mime: string; name: string; size: number; w: number; h: number; duration: number };
type Bridge = { galleryStatus(): string; requestGallery(): void; galleryList(offset: number, limit: number): string };

const bridge = (): Bridge | null => {
  const b = (window as any).VeloxAndroid;
  return b && typeof b.galleryList === 'function' ? b : null;
};

/** Vrai dans l'application Android qui sait afficher la galerie intégrée. */
export const hasGallery = () => bridge() !== null;

const PAGE = 90;
const MAX = 10;

export function GalleryPicker({ onPick, onFiles, onClose }: { onPick: (files: File[]) => void; onFiles: () => void; onClose: () => void }) {
  const [status, setStatus] = useState(() => bridge()?.galleryStatus() ?? 'denied');
  const [items, setItems] = useState<Item[]>([]);
  const [done, setDone] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);

  const load = (offset: number) => {
    const b = bridge();
    if (!b) return;
    let page: Item[] = [];
    try { page = JSON.parse(b.galleryList(offset, PAGE)); } catch { /* liste illisible */ }
    setItems((prev) => (offset === 0 ? page : [...prev, ...page]));
    setDone(page.length < PAGE);
  };

  // L'autorisation Android n'est demandée qu'une fois : ensuite la galerie s'ouvre directement.
  useEffect(() => {
    (window as any).__veloxGallery = (st: string) => { setStatus(st); if (st !== 'denied') load(0); };
    const b = bridge();
    if (status === 'denied' && b && !asked.current) { asked.current = true; b.requestGallery(); }
    else if (status !== 'denied') load(0);
    return () => { delete (window as any).__veloxGallery; };
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const toggle = (k: string) => setSel((s) => (s.includes(k) ? s.filter((x) => x !== k) : s.length >= MAX ? s : [...s, k]));

  const send = async () => {
    setBusy(true);
    const out: File[] = [];
    for (const k of sel) {
      const it = items.find((x) => x.key === k);
      if (!it) continue;
      try {
        const blob = await (await fetch(`/__gallery/file/${k}`)).blob();
        out.push(new File([blob], it.name, { type: it.mime || blob.type }));
      } catch { /* fichier devenu illisible : ignoré */ }
    }
    setBusy(false);
    onPick(out);
    onClose();
  };

  return (
    <div className="gallery-sheet" role="dialog" aria-label="Galerie">
      <div className="gallery-head">
        <button className="icon-btn" title="Fermer" onClick={onClose}><Ic n="x" /></button>
        <b>Galerie</b>
        <button className="gallery-files" onClick={() => { onClose(); onFiles(); }}><Ic n="file" /> Fichiers</button>
        <button className="btn primary" disabled={!sel.length || busy} onClick={() => void send()}>
          {busy ? 'Ajout…' : sel.length ? `Ajouter (${sel.length})` : 'Ajouter'}
        </button>
      </div>
      {status === 'denied' ? (
        <div className="gallery-empty">
          <p>Zouplin n'a pas accès à vos photos.</p>
          <button className="btn" onClick={() => bridge()?.requestGallery()}>Autoriser l'accès</button>
          <button className="btn" onClick={() => { onClose(); onFiles(); }}>Choisir un fichier</button>
        </div>
      ) : (
        <div className="gallery-grid" onScroll={(e) => {
          const el = e.currentTarget;
          if (!done && el.scrollTop + el.clientHeight > el.scrollHeight - 400) { setDone(true); load(items.length); }
        }}>
          {status === 'partial' && (
            <button className="gallery-more" onClick={() => bridge()?.requestGallery()}>Accès limité : choisir d'autres photos</button>
          )}
          {items.map((it) => {
            const n = sel.indexOf(it.key);
            return (
              <div key={it.key} role="button" tabIndex={0} className={`gallery-cell ${n >= 0 ? 'on' : ''}`} onClick={() => toggle(it.key)}>
                <div className="gallery-box">
                  <img src={`/__gallery/thumb/${it.key}`} alt="" loading="lazy" decoding="async" />
                  {it.kind === 'video' && <span className="gallery-dur">{fmt(it.duration)}</span>}
                  <span className="gallery-num">{n >= 0 ? n + 1 : ''}</span>
                </div>
              </div>
            );
          })}
          {!items.length && <p className="gallery-none">Aucune photo trouvée.</p>}
        </div>
      )}
    </div>
  );
}

const fmt = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
