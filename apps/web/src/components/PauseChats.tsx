// Discussion entre un compte en pause et l'équipe Zouplin : page de la personne, et côté équipe une conversation
// « Pause : pseudo » qu'une seule personne prend en charge.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { can } from '../lib/staff';
import { closeModal, displayName, navigate, openModal, S, setS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, Empty, fmtTime, Spinner } from './ui';

type Msg = { id: number; team: boolean; content: string; at: string; author: any };

export async function loadPauseChats() {
  if (!can('pause_chat')) return setS({ pauseChats: [] });
  await api('/pause-chats').then((l) => setS({ pauseChats: l })).catch(() => {});
}

function Thread({ list, mine, empty }: { list: Msg[]; mine: (m: Msg) => boolean; empty: string }) {
  const end = useRef<HTMLDivElement>(null);
  const last = list[list.length - 1]?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [last]);
  return (
    <div className="pause-thread" role="log" aria-live="polite">
      {!list.length && <p className="hint">{empty}</p>}
      {list.map((m) => (
        <div key={m.id} className={`pause-msg ${mine(m) ? 'own' : ''}`}>
          <small>{mine(m) ? 'Vous' : m.team ? `${typeof m.author === 'string' ? m.author : displayName(m.author)}, équipe Zouplin` : displayName(m.author)} · {fmtTime(m.at)}</small>
          <p translate="no">{m.content}</p>
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}

function Writer({ onSend, placeholder }: { onSend: (t: string) => Promise<void>; placeholder: string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try { await onSend(text.trim()); setText(''); } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <form className="pause-write" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <textarea rows={2} maxLength={1000} aria-label={placeholder} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      <button className="primary" disabled={busy || !text.trim()} aria-label="Envoyer" title="Envoyer"><Ic n="send" /></button>
    </form>
  );
}

/** Page « Votre compte est en pause ». */
export function PausedContact({ token }: { token: string }) {
  const [d, setD] = useState<{ taken_by: string | null; messages: Msg[] } | null>(null);
  const [stop, setStop] = useState('');
  useEffect(() => {
    if (stop) return;
    let on = true;
    const load = () => api('/auth/pause-chat', { body: { token } }).then((r) => on && setD(r)).catch((e) => { if (on && (e.status === 401 || e.status === 409)) setStop(e.message); });
    void load();
    const t = window.setInterval(() => document.visibilityState === 'visible' && void load(), 4000);
    return () => { on = false; clearInterval(t); };
  }, [token, stop]);
  if (stop) return <p className="hint" role="status">{stop}</p>;
  if (!d) return <Spinner />;
  return (
    <section className="pause-contact" aria-label="Discussion avec l'équipe">
      <b>{d.taken_by ? `${d.taken_by} s'occupe de votre demande` : d.messages.length ? 'Votre message est envoyé, l’équipe va répondre ici' : "Écrire à l'équipe"}</b>
      {d.messages.length > 0 && <Thread list={d.messages} mine={(m) => !m.team} empty="" />}
      <Writer placeholder="Votre message à l'équipe" onSend={async (content) => setD(await api('/auth/pause-chat/send', { body: { token, content } }))} />
    </section>
  );
}

/** Équipe : la discussion ouverte dans la messagerie. */
export function PauseChatView({ id }: { id: number }) {
  const me = useStore((s) => s.me);
  const [d, setD] = useState<any>(undefined);
  useEffect(() => {
    let on = true;
    const load = () => api(`/pause-chats/${id}`).then((r) => on && setD(r)).catch(() => on && setD(null));
    const h = (e: Event) => { if ((e as CustomEvent).detail === id) void load(); };
    void load();
    window.addEventListener('velox:pause-chat', h);
    window.addEventListener('velox:reconnected', load);
    return () => { on = false; window.removeEventListener('velox:pause-chat', h); window.removeEventListener('velox:reconnected', load); };
  }, [id]);
  const act = (what: string, body: any = {}) => api(`/pause-chats/${id}/${what}`, { body }).then(setD);
  const run = (what: string) => void act(what).catch((e) => toast(e.message, 'error'));
  if (d === undefined) return <div className="center-msg"><Spinner /></div>;
  if (!d) return <div className="center-msg">Discussion introuvable</div>;
  const name = d.user?.username ?? 'compte supprimé';
  const mineNow = d.taken_by?.id === me?.id;
  return (
    <div className="pause-view">
      <header className="chat-head">
        <button className="icon-btn mobile-only" title="Ouvrir le menu" aria-label="Ouvrir le menu" onClick={() => document.dispatchEvent(new CustomEvent('velox:open-nav'))}><Ic n="menu" /></button>
        <Avatar user={d.user} size={32} />
        <div className="chat-title"><b>Pause : {name}</b></div>
        <span className="grow" />
        {!d.closed && (mineNow || (me?.is_owner && d.taken_by)) && <>
          <button className="small" onClick={() => run('release')}>Rendre</button>
          <button className="small" onClick={async () => { if (await uiConfirm('Terminer cette discussion ? Elle est effacée 30 jours après.')) { run('close'); } }}>Terminer</button>
        </>}
      </header>
      <div className="pause-why">
        <span><b>Raison de la pause</b> {d.reason || (d.paused ? 'aucune indiquée' : 'le compte est de nouveau en service')}</span>
        {d.paused && (can('pause') || can('unpause')) && <button className="small" onClick={() => openModal('pauseAdmin', { user: d.user })}>Gérer la pause</button>}
      </div>
      <Thread list={d.messages} mine={(m) => m.author?.id === me?.id} empty="Aucun message" />
      {d.closed ? <p className="pause-state"><Ic n="check" /> Discussion terminée <button className="small" onClick={() => navigate({ view: 'home' })}>Revenir aux messages</button></p>
        : mineNow ? <Writer placeholder={`Répondre à ${name}`} onSend={(content) => act('messages', { content }).then(() => {})} />
        : d.taken_by ? <p className="pause-state"><Ic n="lock" /> Pris en charge par {displayName(d.taken_by)}</p>
        : <p className="pause-state"><span>Personne ne s'en occupe pour le moment.</span><button className="primary" onClick={() => run('take')}><Ic n="check" /> Prendre en charge</button></p>}
      <small className="hint pause-note">Cette discussion n'est pas chiffrée de bout en bout : l'équipe qui répond aux comptes en pause peut la lire.</small>
    </div>
  );
}

/** Équipe : entrées « Pause : pseudo » en tête des messages privés. */
export function PauseEntries() {
  const list = useStore((s) => s.pauseChats);
  const route = useStore((s) => s.route);
  const me = useStore((s) => s.me);
  if (!can('pause_chat')) return null;
  return <>{list.map((c: any) => (
    <button key={c.id} data-pause={c.id} className={`dm-item ${route.view === 'home' && route.pause === c.id ? 'active' : ''} ${c.waiting ? 'unread' : ''}`} onClick={() => navigate({ view: 'home', pause: c.id })}>
      <Avatar user={c.user} size={32} />
      <span className="dm-name">Pause : {c.user?.username}<small>{!c.taken_by ? 'À prendre en charge' : c.taken_by.id === me?.id ? 'Vous vous en occupez' : `Pris en charge par ${displayName(c.taken_by)}`}</small></span>
      {c.waiting && (!c.taken_by || c.taken_by.id === me?.id) && <span className="unread-dot" />}
    </button>
  ))}</>;
}

/** Équipe : les discussions en cours, ouvertes depuis le menu du profil. */
export function PauseChatsModal() {
  const list = useStore((s) => s.pauseChats);
  return <div className="col" onClick={(e) => (e.target as HTMLElement).closest('[data-pause]') && closeModal()}>{list.length ? <PauseEntries /> : <Empty icon={<Ic n="check" />} title="Aucune discussion en attente" />}</div>;
}
