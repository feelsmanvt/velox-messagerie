// Capsules temporelles : un message ou une photo qui ne s'ouvre qu'à la date choisie.
import { useEffect, useRef, useState } from 'react';
import { loc } from '../lib/i18n';
import { sendCapsule, type OutFile } from '../lib/send';
import { closeModal, type Message, toast, useStore } from '../lib/store';
import { BlobImg } from './Chat';
import { Ic } from './Icon';
import { fmtBytes, Modal, Toggle } from './ui';

const two = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const years = (n: number) => { const d = new Date(); d.setFullYear(d.getFullYear() + n); return d; };

export function CapsuleModal({ channelId, text: initial, files: given, onSent }: { channelId: number; text?: string; files?: OutFile[]; onSent?: () => void }) {
  const [text, setText] = useState(initial ?? '');
  const [files, setFiles] = useState<OutFile[]>(given ?? []);
  const [day, setDay] = useState(() => dayOf(years(1)));
  const [hour, setHour] = useState('20:00');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const maxMb = useStore((s) => (s.me?.plus || s.me?.is_owner ? 500 : (s.config?.max_upload_mb ?? 50)));
  const add = async (list: File[]) => {
    const out: OutFile[] = [];
    for (const f of list) {
      if (f.size > maxMb * 1024 * 1024) { toast(`« ${f.name} » dépasse ${maxMb} Mo`, 'error'); continue; }
      const bmp = f.type.startsWith('image/') ? await createImageBitmap(f).catch(() => null) : null;
      out.push({ blob: f, name: f.name, mime: f.type || 'application/octet-stream', width: bmp?.width, height: bmp?.height });
      bmp?.close();
    }
    setFiles((l) => [...l, ...out].slice(0, 10));
  };
  const at = new Date(`${day}T${hour}`);
  const send = async () => {
    if (!(at.getTime() >= Date.now() + 3600_000) || at > years(5)) return toast("Une capsule s'ouvre entre 1 heure et 5 ans plus tard", 'error');
    setBusy(true);
    try {
      await sendCapsule(channelId, text.trim(), files, at, notify);
      onSent?.();
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  const photo = files.find((f) => f.mime.startsWith('image/'));
  return (
    <Modal title="Capsule temporelle" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || (!text.trim() && !files.length)} onClick={() => void send()}>{busy ? 'Envoi…' : 'Envoyer la capsule'}</button></>}>
      <div className="capsule-form">
        <button type="button" className="capsule-photo" onClick={() => pick.current?.click()} aria-label="Ajouter une photo ou un fichier">
          {photo ? <BlobImg blob={photo.blob} /> : <><Ic n="image" /><small>Ajouter une photo ou un fichier</small></>}
        </button>
        <input ref={pick} type="file" multiple hidden onChange={(e) => { void add(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        <div>
          <label>Message<textarea autoFocus rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <div className="vx-two">
            <label>S'ouvre le<input type="date" value={day} min={dayOf(new Date())} max={dayOf(years(5))} onChange={(e) => setDay(e.target.value)} /></label>
            <label>À<input type="time" value={hour} onChange={(e) => setHour(e.target.value)} /></label>
          </div>
          <Toggle checked={notify} onChange={setNotify} label="Prévenir à l'ouverture" />
        </div>
      </div>
      {files.map((f, i) => (
        <div key={i} className="vx-line"><Ic n={f.mime.startsWith('image/') ? 'image' : f.mime.startsWith('video/') ? 'video' : 'file'} /><span><b translate="no">{f.name}</b><small>{fmtBytes(f.blob.size)}</small></span>
          <button className="icon-btn" aria-label={`Retirer ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Ic n="x" /></button></div>
      ))}
      <small className="hint">De 1 heure à 5 ans. Personne ne peut l'ouvrir avant, même vous. Vous pouvez la supprimer. En privé, le contenu est chiffré et le serveur garde seulement la date et une moitié de la clé.</small>
    </Modal>
  );
}

const DAY = 86_400_000;
/** « dans 365 jours », « dans 3 heures ». */
function until(ms: number) {
  if (ms <= 0) return 'dans un instant';
  const h = Math.ceil(ms / 3600_000);
  if (h < 48) return h > 1 ? `dans ${h} heures` : "dans moins d'une heure";
  return `dans ${Math.round(ms / DAY)} jours`;
}
function ago(ms: number) {
  const d = Math.floor(ms / DAY);
  if (d < 1) return "écrite aujourd'hui";
  if (d < 60) return d > 1 ? `écrite il y a ${d} jours` : 'écrite hier';
  if (d < 365) return `écrite il y a ${Math.floor(d / 30)} mois`;
  const y = Math.floor(d / 365);
  return y > 1 ? `écrite il y a ${y} ans` : 'écrite il y a 1 an';
}

/** En-tête de la carte ; une fois ouverte, le contenu du message s'affiche dessous. */
export function CapsuleHead({ m }: { m: Message }) {
  const c = m.capsule!;
  const [, tick] = useState(0);
  useEffect(() => {
    if (c.opened_at) return;
    const t = setInterval(() => tick((x) => x + 1), 60_000);
    return () => clearInterval(t);
  }, [c.opened_at]);
  const at = new Date(c.open_at);
  if (!c.opened_at) {
    const when = `${at.toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' })} à ${at.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })}`;
    return <div className="capsule closed"><Ic n="lock" /><span><b>Capsule fermée</b><small>{`S'ouvre le ${when}`} · {until(at.getTime() - Date.now())}</small></span><Ic n="hourglass" /></div>;
  }
  const o = new Date(c.opened_at);
  const today = o.toDateString() === new Date().toDateString();
  return <div className="capsule open"><Ic n="unlock" /><b>{today ? "Capsule ouverte aujourd'hui" : `Capsule ouverte le ${o.toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' })}`}</b><small>{ago(o.getTime() - new Date(m.created_at).getTime())}</small></div>;
}

export const CAPSULE_OPEN = /^\[\[capsule-open:(\d{1,18})\]\]$/;
/** Message du système : une capsule vient de s'ouvrir plus haut dans la conversation. */
export function CapsuleNotice({ channelId, id }: { channelId: number; id: number }) {
  return <div className="vx-line capsule-notice"><Ic n="hourglass" /><span><b>Une capsule temporelle vient de s'ouvrir</b></span><button onClick={() => window.dispatchEvent(new CustomEvent('velox:jump', { detail: { channelId, messageId: id } }))}>Voir</button></div>;
}
