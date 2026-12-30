// Partage depuis une autre application Android : « Envoyer vers… ».
import { useEffect, useMemo, useState } from 'react';
import { useDests } from '../lib/dests';
import { sendMessage, type OutFile } from '../lib/send';
import { toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, fmtBytes } from './ui';

type Item = { name: string; mime: string; size: number };
type Shared = { id: string; text: string; files: Item[] };
type Bridge = { sharedItems?: () => string; clearShared?: () => void };
const bridge = () => (window as unknown as { VeloxAndroid?: Bridge }).VeloxAndroid;

const pick = (): Shared | null => {
  try {
    const s = bridge()?.sharedItems?.();
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

function count(files: Item[]) {
  const n = files.length;
  const all = (k: string) => files.every((f) => f.mime.startsWith(k));
  const s = n > 1 ? 's' : '';
  return all('image/') ? `${n} photo${s}` : all('video/') ? `${n} vidéo${s}` : `${n} fichier${s}`;
}

export default function ShareSheet() {
  const [shared, setShared] = useState<Shared | null>(null);
  useEffect(() => {
    const show = () => setShared(pick());
    (window as any).__veloxShare = show;
    show();
    return () => { delete (window as any).__veloxShare; };
  }, []);
  if (!shared) return null;
  return <Sheet key={shared.id} shared={shared} onClose={() => { bridge()?.clearShared?.(); setShared(null); }} />;
}

function Sheet({ shared, onClose }: { shared: Shared; onClose: () => void }) {
  const dests = useDests();
  const maxMb = useStore((s) => (s.me?.plus || s.me?.is_owner ? 500 : (s.config?.max_upload_mb ?? 50)));
  const [sel, setSel] = useState<number[]>([]);
  const [q, setQ] = useState('');
  const [text, setText] = useState(shared.text);
  const [spoiler, setSpoiler] = useState(false);
  const [busy, setBusy] = useState(false);
  const hasImage = shared.files.some((f) => f.mime.startsWith('image/'));
  const size = shared.files.reduce((n, f) => n + f.size, 0);
  const url = (i: number) => `/__share/${shared.id}/${i}`;
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const sorted = [...dests].sort((a, b) => b.last - a.last);
    return t ? sorted.filter((d) => `${d.label} ${d.sub}`.toLowerCase().includes(t)) : sorted.slice(0, 30);
  }, [dests, q]);

  const send = async () => {
    setBusy(true);
    try {
      const files: OutFile[] = [];
      for (let i = 0; i < shared.files.length; i++) {
        const f = shared.files[i];
        const res = await fetch(url(i));
        if (!res.ok) throw new Error(`Impossible de lire « ${f.name} ». Partagez-le à nouveau.`);
        const blob = new Blob([await res.arrayBuffer()], { type: f.mime });
        if (blob.size > maxMb * 1024 * 1024) throw new Error(`« ${f.name} » dépasse ${maxMb} Mo`);
        const bmp = f.mime.startsWith('image/') ? await createImageBitmap(blob).catch(() => null) : null;
        files.push({ blob, name: f.name, mime: f.mime, width: bmp?.width, height: bmp?.height, ...(spoiler && f.mime.startsWith('image/') ? { spoiler: true } : {}) });
        bmp?.close();
      }
      const left: number[] = [];
      let why = '';
      for (const id of sel) {
        try {
          await sendMessage(id, { text: text.trim(), files });
        } catch (e: any) {
          left.push(id);
          why = e.message;
        }
      }
      // Déjà envoyé à certains : seuls les autres restent cochés, pour ne rien envoyer deux fois.
      if (left.length) {
        setSel(left);
        throw new Error(`Non envoyé à ${left.length} conversation${left.length > 1 ? 's' : ''} : ${why}`);
      }
      toast(sel.length > 1 ? `Envoyé à ${sel.length} conversations` : 'Envoyé');
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };

  return (
    <div className="share-sheet" role="dialog" aria-modal="true" aria-label="Envoyer vers">
      <div className="share-top"><button className="icon-btn" aria-label="Annuler" disabled={busy} onClick={onClose}><Ic n="x" /></button><b>Envoyer vers…</b></div>
      {!!shared.files.length && (
        <div className="share-preview">
          {hasImage ? <span className={spoiler ? 'blur' : ''}><img src={url(shared.files.findIndex((f) => f.mime.startsWith('image/')))} alt="" /></span> : <span className="share-file"><Ic n="file" /></span>}
          <div>
            <b>{count(shared.files)}</b>
            <small className="muted">{shared.files.length === 1 ? shared.files[0].name : 'Depuis une autre application'}{size ? ` · ${fmtBytes(size)}` : ''}</small>
            {hasImage && <button className={spoiler ? 'active' : ''} aria-pressed={spoiler} onClick={() => setSpoiler(!spoiler)}><Ic n="eyeOff" /> {spoiler ? 'En spoiler' : 'Spoiler'}</button>}
          </div>
        </div>
      )}
      <label className="share-search"><Ic n="search" /><input placeholder="Rechercher un ami ou un salon" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <div className="share-list">
        <div className="side-title">{q.trim() ? 'Résultats' : 'Récents'}</div>
        {!list.length && <p className="hint">Aucune conversation où vous pouvez écrire.</p>}
        {list.map((d) => {
          const on = sel.includes(d.id);
          return (
            <button key={d.id} className="share-row" role="checkbox" aria-checked={on} disabled={busy} onClick={() => setSel(on ? sel.filter((x) => x !== d.id) : sel.length >= 10 ? sel : [...sel, d.id])}>
              {d.avatar ? <Avatar user={d.avatar} size={42} /> : <span className="forward-icon"><Ic n={d.icon} /></span>}
              <span><b translate="no">{d.label}</b><small className="muted">{d.sub}{d.e2ee ? ' chiffré' : ''}</small></span>
              <i className={on ? 'on' : ''}>{on && <Ic n="check" />}</i>
            </button>
          );
        })}
      </div>
      <div className="share-foot">
        <input placeholder="Ajouter un message" value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} />
        <button className="primary big" disabled={busy || !sel.length || (!shared.files.length && !text.trim())} onClick={() => void send()}>
          {busy ? 'Envoi…' : sel.length > 1 ? `Envoyer à ${sel.length} conversations` : 'Envoyer'}
        </button>
      </div>
    </div>
  );
}
