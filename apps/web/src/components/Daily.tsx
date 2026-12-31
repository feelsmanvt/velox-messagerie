// Question du jour d'une conversation privée. Réponses chiffrées sur l'appareil, ouvertes quand tout le monde a répondu.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { decryptPayload, encryptPayload } from '../lib/crypto';
import { uiConfirm } from '../lib/dialog';
import { loc, t } from '../lib/i18n';
import { QUESTIONS } from '../lib/questions';
import { channelInfo } from '../lib/send';
import { displayName, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { useCard } from './Social';
import { Avatar } from './ui';

const fail = (e: any) => toast(e.message, 'error');

export async function toggleDaily(channelId: number) {
  try {
    const { on } = await api(`/channels/${channelId}/daily`);
    if (on && !(await uiConfirm('Arrêter la question du jour dans cette conversation ?', { ok: 'Arrêter' }))) return;
    if (!on && !(await uiConfirm("Recevoir une question par jour dans cette conversation ? Les réponses s'ouvrent quand tout le monde a répondu.", { ok: 'Activer' }))) return;
    await api(`/channels/${channelId}/daily`, { method: 'PUT', body: { on: !on } });
    toast(on ? 'Question du jour arrêtée' : 'Question du jour activée');
  } catch (e) { fail(e); }
}

export function DailyCard({ id }: { id: number }) {
  const [d, setD] = useCard('daily', `/daily/${id}`, id);
  const me = useStore((s) => s.me);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(false);
  const [open, setOpen] = useState<Record<number, string>>({});
  useEffect(() => {
    let live = true;
    for (const m of d?.members ?? []) {
      if (m.content) void decryptPayload(m.content, { author: m.user.id, channel: d.channel_id }).then((p) => p.text, () => t('Réponse illisible sur cet appareil')).then((x) => live && setOpen((o) => ({ ...o, [m.user.id]: x })));
    }
    return () => { live = false; };
  }, [d]);
  if (!d) return d === undefined ? <div className="bot-panel loading" /> : <div className="bot-panel muted">Cette carte n'est plus disponible.</div>;
  const mine = d.members.find((m: any) => m.user.id === me?.id);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const content = await encryptPayload({ text: text.trim() }, channelInfo(d.channel_id).recipients, d.channel_id);
      setD(await api(`/daily/${id}`, { body: { content } }));
      setText(''); setAgain(false);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const day = new Date(`${d.day}T12:00:00`).toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' });
  const left = d.members.filter((m: any) => !m.done).length;
  return (
    <div className="bot-panel daily-card">
      <small className="muted">Question du jour · <span className="no-i18n">{day}</span></small>
      <b className="daily-q">{QUESTIONS[d.question] ?? ''}</b>
      {d.members.map((m: any) => (
        <div key={m.user.id} className="daily-who"><Avatar user={m.user} size={28} />
          {d.opened ? <span className="grow"><small translate="no">{displayName(m.user)}</small><span translate="no" className="daily-a">{open[m.user.id] ?? '…'}</span></span>
            : <><b className="grow" translate="no">{displayName(m.user)}</b>{m.done ? <span className="vx-tag"><Ic n="check" /> Répondu</span> : <small className="muted">Pas encore répondu</small>}</>}
        </div>
      ))}
      {!d.opened && mine && (!mine.done || again) && (
        <form className="daily-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <textarea rows={2} maxLength={1000} value={text} aria-label="Votre réponse" placeholder="Votre réponse" onChange={(e) => setText(e.target.value)} />
          <button className="primary" disabled={!text.trim() || busy}>Répondre</button>
        </form>
      )}
      {!d.opened && <div className="row"><small className="muted grow">{d.members.length === 2 ? "Les réponses s'ouvrent quand vous aurez répondu tous les deux." : `Les réponses s'ouvrent quand tout le monde a répondu. Il en manque ${left}.`}</small>
        {mine?.done && !again && <button className="small" onClick={() => { setText(open[me!.id] ?? ''); setAgain(true); }}>Modifier</button>}</div>}
    </div>
  );
}
