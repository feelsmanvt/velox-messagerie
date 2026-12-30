// Photo à vue unique : une carte dans la conversation, et la photo en plein écran, une seule fois.
// Le fichier est chiffré ; le serveur l'efface quand tout le monde l'a ouvert, ou après 7 jours.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { decryptBytes, type PlainPayload } from '../lib/crypto';
import { closeModal, displayName, getUser, type Message, openModal, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar } from './ui';
import { loc } from '../lib/i18n';

const hour = (iso: string) => {
  const d = new Date(iso);
  const h = d.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `à ${h}` : `le ${d.toLocaleDateString(loc(), { day: 'numeric', month: 'long' })} à ${h}`;
};

export function ViewOnce({ m, secret }: { m: Message; secret?: PlainPayload['view_once'] }) {
  const me = useStore((s) => s.me);
  const [busy, setBusy] = useState(false);
  const v = m.view_once ?? {};
  const views: { user_id: number; at: string }[] = v.views ?? [];
  const card = (icon: 'timer' | 'check' | 'imageOff', title: string, sub: string, off: boolean, onClick?: () => void) => {
    const body = <><span className="vo-icon"><Ic n={icon} /></span><span className="vo-text"><b>{title}</b><small>{sub}</small></span></>;
    return onClick
      ? <button type="button" className="view-once" disabled={busy} onClick={onClick}>{body}</button>
      : <div className={`view-once ${off ? 'off' : 'sent'}`}>{body}</div>;
  };
  if (m.author_id === me?.id) {
    if (!views.length) return v.erased_at ? card('imageOff', 'Photo effacée', 'Personne ne l’a ouverte à temps', true) : card('timer', 'Photo à vue unique', 'Envoyée · pas encore ouverte', false);
    const last = views[views.length - 1];
    const names = views.map((x) => displayName(getUser(x.user_id)));
    const sub = (v.total ?? 1) > 1
      ? `Vue par ${views.length} sur ${v.total} : ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`
      : `${names[0]} l’a vue ${hour(last.at)}`;
    return card('check', 'Photo ouverte', sub, views.length >= (v.total ?? 1));
  }
  if (v.opened_at) return card('check', 'Photo ouverte', `Vous l’avez vue ${hour(v.opened_at)}`, true);
  if (v.erased_at) return card('imageOff', 'Photo effacée', 'Elle n’a pas été ouverte dans les 7 jours', true);
  const open = async () => {
    if (!secret) return toast('Cette photo ne peut pas être déchiffrée sur cet appareil', 'error');
    setBusy(true);
    try {
      const res = await api<Response>(`/channels/${m.channel_id}/messages/${m.id}/open`, { method: 'POST', raw: true });
      const url = await decryptBytes(await res.arrayBuffer(), secret.key, secret.iv, secret.mime);
      openModal('viewOnce', { url, author: m.author ?? getUser(m.author_id ?? 0), at: m.created_at });
    } catch (e: any) {
      toast(e?.status === 404 ? 'Cette photo a été effacée' : e?.status === 403 ? 'Cette photo a déjà été ouverte' : 'Ouverture impossible', 'error');
    } finally {
      setBusy(false);
    }
  };
  return card('timer', 'Photo à vue unique', 'Appuyer pour ouvrir, une seule fois', false, () => void open());
}

export function ViewOnceViewer({ url, author, at }: { url: string; author: any; at: string }) {
  const box = useRef<HTMLDivElement>(null);
  const close = () => { closeModal(); URL.revokeObjectURL(url); };
  useEffect(() => {
    box.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return (
    <div className="modal-backdrop vo-view" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Photo à vue unique" onContextMenu={(e) => e.preventDefault()}>
      <header>
        <Avatar user={author} size={36} noFrame />
        <span><b translate="no">{displayName(author)}</b><small>{new Date(at).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })}</small></span>
        <button className="icon-btn" aria-label="Fermer" onClick={close}><Ic n="x" /></button>
      </header>
      <div className="vo-photo"><img src={url} alt="Photo à vue unique" draggable={false} /></div>
      <footer><Ic n="timer" /> Cette photo disparaîtra quand vous la fermerez.</footer>
    </div>
  );
}
