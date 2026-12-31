// Messages programmés : création, puis modification jusqu'à l'envoi.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { decryptPayload, encryptPayload, PlainPayload } from '../lib/crypto';
import { uiConfirm } from '../lib/dialog';
import { buildBody, channelInfo, extractMentions } from '../lib/send';
import { closeModal, displayName, findChannel, S, toast } from '../lib/store';
import { Ic } from './Icon';
import { Empty, Modal } from './ui';
import { loc } from '../lib/i18n';

const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function futureDate(v: string): Date {
  const at = new Date(v);
  if (!(at.getTime() >= Date.now() + 30_000)) throw new Error('Choisissez une date dans le futur');
  return at;
}

export function ScheduleModal({ channelId, text: initial }: { channelId: number; text?: string }) {
  const [text, setText] = useState(initial ?? '');
  const [when, setWhen] = useState(() => { const d = new Date(Date.now() + 3600_000); d.setSeconds(0, 0); return localInput(d); });
  const save = async () => {
    try {
      const at = futureDate(when);
      const { content, encrypted, attachments, mentions } = await buildBody(channelId, text, [], extractMentions(text));
      await api(`/channels/${channelId}/scheduled`, { body: { content, encrypted, attachments, mentions, send_at: at.toISOString() } });
      toast(`Message programmé pour le ${at.toLocaleString(loc())}`);
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Programmer un message">
      <textarea autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Votre message" />
      <label>Date et heure d'envoi<input type="datetime-local" value={when} min={localInput(new Date())} onChange={(e) => setWhen(e.target.value)} /></label>
      <small className="hint">Les messages des conversations privées sont chiffrés dès maintenant sur votre appareil. Vous pourrez modifier ce message jusqu'à son envoi.</small>
      <button className="primary full" disabled={!text.trim()} onClick={() => void save()}>Programmer</button>
    </Modal>
  );
}

function place(cid: number): string {
  const c: any = findChannel(cid);
  if (!c) return S().threadInfo[cid]?.name ?? 'conversation';
  if (!c.members) return 'salon ' + (c.name ?? '');
  if (c.kind === 'self') return 'Mon espace';
  const others = c.members.filter((m: any) => m.id !== S().me?.id);
  if (c.kind === 'group') return 'groupe ' + (c.name || others.map(displayName).join(', '));
  return 'message privé à ' + displayName(others[0] ?? c.members[0]);
}

function ScheduledCard({ s, editing, onEdit, onChange }: { s: any; editing: boolean; onEdit: (v: boolean) => void; onChange: (s: any | null) => void }) {
  const [payload, setPayload] = useState<PlainPayload | null>(s.encrypted ? null : { text: s.content });
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!s.encrypted) return setPayload({ text: s.content });
    decryptPayload(s.content).then(setPayload).catch(() => setFailed(true));
  }, [s.content]);
  const files = (s.encrypted ? payload?.attachments : s.attachments)?.length ?? 0;
  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (e: any) {
      toast(e.message, 'error');
      if (e.status === 404) onChange(null); // parti entre-temps
    } finally {
      setBusy(false);
    }
  };
  const start = () => {
    setText(payload?.text ?? '');
    setWhen(localInput(new Date(s.send_at)));
    onEdit(true);
  };
  const save = () => act(async () => {
    const body: any = {};
    if (when !== localInput(new Date(s.send_at))) body.send_at = futureDate(when).toISOString();
    if (text !== payload!.text) {
      const mentions = extractMentions(text);
      const info = channelInfo(s.channel_id);
      if (s.encrypted && !info.e2ee) throw new Error('Ouvrez d\'abord cette conversation, puis réessayez');
      body.encrypted = s.encrypted;
      body.mentions = mentions;
      body.content = s.encrypted ? await encryptPayload({ ...payload!, text, mentions }, info.recipients, s.channel_id) : text;
    }
    if (Object.keys(body).length) onChange(await api(`/me/scheduled/${s.id}`, { method: 'PATCH', body }));
    onEdit(false);
  });
  const date = new Date(s.send_at);
  return (
    <article className={`sched-card ${editing ? 'editing' : ''}`}>
      <div className="sched-when"><Ic n="clock" /> {date.toLocaleString(loc(), { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })} · {place(s.channel_id)}</div>
      {editing ? (
        <>
          <label>Message<textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <label>Date et heure d'envoi<input type="datetime-local" value={when} min={localInput(new Date())} onChange={(e) => setWhen(e.target.value)} /></label>
          <div className="sched-actions end">
            <button onClick={() => onEdit(false)}>Annuler</button>
            <button className="primary" disabled={busy || (!text.trim() && !files)} onClick={() => void save()}>Enregistrer</button>
          </div>
        </>
      ) : (
        <>
          <div className="sched-text">
            {failed ? <span className="muted"><Ic n="lock" /> Impossible de déchiffrer ce message</span> : payload ? payload.text : <span className="muted"><Ic n="lock" /> Déchiffrement…</span>}
            {files > 0 && <span className="muted"><Ic n="clip" /> {files} pièce(s) jointe(s)</span>}
          </div>
          <div className="sched-actions">
            <button disabled={busy || !payload} onClick={start}><Ic n="edit" /> Modifier</button>
            <button disabled={busy} onClick={() => void act(async () => { await api(`/me/scheduled/${s.id}/send`, { body: {} }); toast('Message envoyé'); onChange(null); })}><Ic n="send" /> Envoyer maintenant</button>
            <button className="icon-btn" disabled={busy} aria-label="Supprimer ce message programmé" title="Supprimer" onClick={async () => {
              if (await uiConfirm('Supprimer ce message programmé ?')) void act(async () => { await api(`/me/scheduled/${s.id}`, { method: 'DELETE' }); onChange(null); });
            }}><Ic n="trash" /></button>
          </div>
        </>
      )}
    </article>
  );
}

export function Scheduled() {
  const [list, setList] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<number | null>(null);
  useEffect(() => void api('/me/scheduled').then(setList).catch((e) => { toast(e.message, 'error'); setList([]); }), []);
  const change = (id: number, v: any | null) =>
    setList((l) => l!.flatMap((x) => (x.id !== id ? [x] : v ? [v] : [])).sort((a, b) => Date.parse(a.send_at) - Date.parse(b.send_at)));
  return (
    <Modal title="Messages programmés" footer={<span className="sched-foot">Modifiable jusqu'à l'envoi. Pour programmer un message : menu « … » de la zone de saisie.</span>}>
      {list && !list.length && <Empty icon={<Ic n="alarm" />} title="Aucun message programmé" />}
      {list?.map((s) => <ScheduledCard key={s.id} s={s} editing={edit === s.id} onEdit={(v) => setEdit(v ? s.id : null)} onChange={(v) => change(s.id, v)} />)}
    </Modal>
  );
}
