// Compte rendu de réunion : bandeau pour tout l'appel, panneau où chacun écrit, réglage du salon vocal.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { cacheUsers, displayName, hasPerm, PERMS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, fmtTime, Toggle } from './ui';
import { loc } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');
const GROUPS = [['decision', 'Décisions', 'check'], ['todo', 'À faire', 'todo'], ['note', 'Notes', 'fileText']] as const;

/** Dans l'appel : bouton pour commencer, ou bandeau et panneau si un compte rendu est en cours. */
export function MeetingBar({ channelId, serverId }: { channelId: number; serverId: number }) {
  const [d, setD] = useState<any>(null);
  const [open, setOpen] = useState(true);
  const me = useStore((s) => s.me?.id);
  useEffect(() => {
    const load = () => void api(`/channels/${channelId}/meeting`).then(setD, () => {});
    load();
    const on = (e: Event) => { const x = (e as CustomEvent).detail; if (x.channel_id === channelId) setD((p: any) => ({ ...(p ?? {}), meeting: x.meeting })); };
    window.addEventListener('velox:meeting', on);
    return () => window.removeEventListener('velox:meeting', on);
  }, [channelId]);
  const m = d?.meeting;
  useEffect(() => { if (m) cacheUsers(m.present); }, [m]);
  if (!m) return d?.can_start ? <div className="meeting-start"><button onClick={() => void api(`/channels/${channelId}/meeting`, { body: {} }).then((x) => setD({ ...d, meeting: x }), fail)}><Ic n="notebook" /> Commencer un compte rendu</button></div> : null;
  const team = hasPerm(serverId, PERMS.MANAGE_MESSAGES, channelId);
  const canEnd = m.started_by?.id === me || team;
  const end = async () => { if (await uiConfirm(`Terminer le compte rendu ? Il sera rangé dans la note « ${m.note ?? ''} ».`, { ok: 'Terminer' })) await api(`/meetings/${m.id}/end`, { body: {} }).then(() => toast('Compte rendu rangé dans la note'), fail); };
  return (
    <>
      <div className="meeting-bar" role="status"><Ic n="notebook" /><span className="grow"><b>Un compte rendu est en cours</b><small>Les présences sont notées. Le son n'est pas enregistré.</small></span>
        <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Masquer' : 'Ouvrir'}</button>{canEnd && <button className="primary" onClick={() => void end()}>Terminer</button>}</div>
      {open && <Panel m={m} mine={me} any={canEnd} />}
    </>
  );
}

function Panel({ m, mine, any }: { m: any; mine?: number; any: boolean }) {
  const [kind, setKind] = useState('decision');
  const [text, setText] = useState('');
  const add = async () => { if (text.trim()) await api(`/meetings/${m.id}/lines`, { body: { kind, content: text } }).then(() => setText(''), fail); };
  return (
    <aside className="meeting-panel" aria-label="Compte rendu">
      <b>Réunion du {new Date(m.started_at).toLocaleDateString(loc(), { day: 'numeric', month: 'long' })}</b>
      <small className="muted">Commencée {fmtTime(m.started_at).replace(/^[AH]/, (c) => c.toLowerCase())}{m.started_by && <> par {displayName(m.started_by)}</>}</small>
      <b>Présents ({m.present.length})</b>
      <div className="row wrap">{m.present.map((u: any) => <span key={u.id} title={displayName(u)}><Avatar user={u} size={26} noFrame /></span>)}</div>
      {GROUPS.map(([k, l, i]) => { const list = m.lines.filter((x: any) => x.kind === k); return list.length > 0 && (
        <div key={k} className="col"><b>{l}</b>{list.map((x: any) => <div key={x.id} className="meeting-line"><Ic n={i} /><span className="grow no-i18n">{x.content}</span>{(any || x.user_id === mine) && <button className="icon-btn" aria-label="Retirer cette ligne" onClick={() => void api(`/meetings/${m.id}/lines/${x.id}`, { method: 'DELETE' }).catch(fail)}><Ic n="x" /></button>}</div>)}</div>
      ); })}
      <form className="col" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className="vx-chips" role="group" aria-label="Type de ligne">{GROUPS.map(([k, l]) => <button type="button" key={k} className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}</div>
        <input value={text} maxLength={500} placeholder="Écrire dans le compte rendu" aria-label="Écrire dans le compte rendu" onChange={(e) => setText(e.target.value)} />
      </form>
      {m.note && <small className="hint">Rangé dans <b className="no-i18n">{m.note}</b> à la fin de l'appel.</small>}
    </aside>
  );
}

/** Dans les paramètres d'un salon vocal. Enregistré tout de suite. */
export function MeetingSettings({ serverId, channelId }: { serverId: number; channelId: number }) {
  const [d, setD] = useState<any>(null);
  const channels = useStore((s) => s.servers[serverId]?.channels);
  const notes = (channels ?? []).filter((c: any) => c.kind === 'note');
  useEffect(() => void api(`/channels/${channelId}/meeting`).then(setD, () => {}), [channelId]);
  if (!d) return null;
  const save = (p: any) => { const n = { ...d, ...p }; void api(`/channels/${channelId}/meeting`, { method: 'PUT', body: { note_id: n.enabled ? n.note_id : null, team_only: n.team_only } }).then(() => setD(n), fail); };
  return (
    <div className="col">
      <Toggle checked={d.enabled} onChange={(on) => { if (!on) save({ enabled: false }); else if (notes.length) save({ enabled: true, note_id: notes[0].id }); else toast("Créez d'abord une note pour ranger les comptes rendus", 'error'); }} label="Comptes rendus de réunion" hint="Ajoute un bouton dans l'appel pour en commencer un." />
      {d.enabled && <><label>Ranger les notes dans<select value={d.note_id ?? ''} onChange={(e) => save({ note_id: Number(e.target.value) })}>{!d.note_id && <option value="">Une note que vous ne voyez pas</option>}{notes.map((n: any) => <option translate="no" key={n.id} value={n.id}>{n.name}</option>)}</select></label>
        <label>Qui peut commencer<select value={d.team_only ? 1 : 0} onChange={(e) => save({ team_only: e.target.value === '1' })}><option value={0}>Les personnes qui peuvent écrire</option><option value={1}>L'équipe de modération</option></select></label>
        <small className="hint">Tout l'appel est prévenu par un bandeau. Aucun son n'est enregistré.</small></>}
    </div>
  );
}
