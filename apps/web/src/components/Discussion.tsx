// Discussions ouvertes depuis un message : elles peuvent se fermer après une durée sans message.
// Écran large : panneau à droite du salon. Écran étroit : à la place du salon.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { readableText } from '../lib/send';
import { closeModal, displayName, findChannel, hasPerm, Message, PERMS, S, setS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Modal } from './ui';

const DURATIONS: [number, string][] = [[1, '1 heure'], [24, '1 jour'], [72, '3 jours'], [168, '1 semaine'], [0, 'Jamais']];

export function threadState(t: any): string {
  if (t?.closed_at) return 'Fermée, lecture seule';
  const d = DURATIONS.find(([h]) => h === t?.auto_close_hours);
  return d && d[0] ? `Se ferme après ${d[1]} sans message` : 'Ouverte sans limite de durée';
}

/** Affiche une discussion à côté de son salon (ou à sa place sur un petit écran). */
export function openThread(t: any, parent: number, serverId: number | null, e2ee: boolean) {
  setS({ threadId: t.id, threadInfo: { ...S().threadInfo, [t.id]: { ...S().threadInfo[t.id], ...t, parent, server_id: serverId, e2ee } } });
}

function Durations({ value, onPick }: { value: number; onPick: (h: number) => void }) {
  return (
    <div className="disc-durations" role="group" aria-label="Durée sans message avant fermeture">
      {DURATIONS.map(([h, label]) => <button type="button" key={h} aria-pressed={value === h} className={value === h ? 'on' : ''} onClick={() => onPick(h)}>{label}</button>)}
    </div>
  );
}

export function CreateThread({ message }: { message: Message }) {
  const [name, setName] = useState('');
  const [hours, setHours] = useState(24);
  // Le nom n'est pas chiffré : dans une conversation privée, ne jamais y recopier le message.
  useEffect(() => void (message.encrypted ? Promise.resolve('') : readableText(message)).then((t) => setName(t.slice(0, 60) || 'Nouvelle discussion')), []);
  const create = async () => {
    try {
      const t = await api(`/channels/${message.channel_id}/messages/${message.id}/thread`, { body: { name, auto_close_hours: hours || null } });
      openThread(t, message.channel_id, findChannel(message.channel_id)?.server_id ?? null, message.encrypted);
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Ouvrir une discussion">
      <label>Nom de la discussion<input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
      <label>Fermer après, sans nouveau message</label>
      <Durations value={hours} onPick={setHours} />
      <small className="hint">Une discussion fermée reste lisible et peut être rouverte.</small>
      {message.encrypted && <small className="hint"><Ic n="lock" /> Les réponses sont chiffrées, mais pas ce nom : n'y mettez rien de privé.</small>}
      <button className="primary full" disabled={!name.trim()} onClick={() => void create()}>Ouvrir la discussion</button>
    </Modal>
  );
}

const canManage = (t: any, me?: number) => !!t && (t.owner_id === me || !t.server_id || hasPerm(t.server_id, PERMS.MANAGE_MESSAGES, t.id));

async function patch(id: number, body: object) {
  try {
    const t = await api(`/channels/${id}/thread`, { method: 'PATCH', body });
    setS({ threadInfo: { ...S().threadInfo, [id]: { ...S().threadInfo[id], ...t } } });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

/** État de la discussion et choix de la durée, sous son en-tête. */
export function ThreadBar({ id }: { id: number }) {
  const t = useStore((s) => s.threadInfo[id]);
  const me = useStore((s) => s.me?.id);
  if (!t) return null;
  return (
    <div className="disc-bar">
      <div className="disc-state"><Ic n={t.closed_at ? 'lock' : 'clock'} /> {threadState(t)}</div>
      {canManage(t, me) && !t.closed_at && <Durations value={t.auto_close_hours ?? 0} onPick={(h) => void patch(id, { auto_close_hours: h })} />}
    </div>
  );
}

export function ThreadFoot({ id }: { id: number }) {
  const t = useStore((s) => s.threadInfo[id]);
  const me = useStore((s) => s.me?.id);
  if (!canManage(t, me)) return null;
  return (
    <div className="disc-foot">
      <button onClick={() => void patch(id, { closed: !t.closed_at })}>{t.closed_at ? 'Rouvrir la discussion' : 'Fermer maintenant'}</button>
    </div>
  );
}

/** « Ouverte depuis le message de … » */
export function ThreadOrigin({ id }: { id: number }) {
  const author = useStore((s) => {
    const t = s.threadInfo[id];
    return t?.starter?.author ?? s.messages[t?.parent]?.find((m) => m.thread?.id === id)?.author;
  });
  return author ? <small>Ouverte depuis le message de {displayName(author)}</small> : null;
}

/** Bouton sous le message d'origine : nombre de réponses et état. */
export function ThreadLink({ m, serverId }: { m: Message; serverId: number | null }) {
  const t: any = m.thread;
  const n = t.message_count;
  return (
    <button className={`thread-link ${t.closed_at ? 'closed' : ''}`} title={t.name} onClick={() => openThread(t, m.channel_id, serverId, m.encrypted)}>
      <Ic n="comment" /> <b>{n ? `${n} réponse${n > 1 ? 's' : ''}` : 'Répondre'}</b>
      <span>{t.closed_at || t.auto_close_hours ? threadState(t) : t.name}</span>
    </button>
  );
}
