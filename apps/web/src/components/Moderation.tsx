// Modération d'un serveur : signaler, traiter les signalements, sanctions progressives, planning de l'équipe,
// quarantaine et demandes de retour des personnes bannies.
import { askReason } from './ModTools';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { openChannel } from '../lib/open';
import { closeModal, displayName, hasPerm, type Message, openModal, PERMS, S, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, Empty, fmtDate, fmtTime, Modal, Spinner, Toggle } from './ui';
import { loc, t, tl } from '../lib/i18n';

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const fail = (e: any) => toast(e.message, 'error');

/** « il y a 4 min », « il y a 2 h », « il y a 3 jours » */
export function ago(iso: string, prefix = 'il y a ') {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return prefix ? "à l'instant" : 'quelques secondes';
  if (m < 60) return `${prefix}${m} min`;
  if (m < 1440) return `${prefix}${Math.round(m / 60)} h`;
  return prefix + plural(Math.round(m / 1440), 'jour', 'jours');
}

/** Choix unique présenté en cartes. */
export function Choice<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string, string?][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      {options.map(([v, title, hint]) => (
        <button key={v} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          <i /><span><b>{title}</b>{hint && <small>{hint}</small>}</span>
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Signaler

const REASONS = ['Spam ou publicité', 'Insultes ou harcèlement', 'Menaces', 'Contenu haineux', 'Image choquante', 'Contenu illégal', 'Hameçonnage ou arnaque', "Usurpation d'identité", 'Autre'];

export function ReportModal({ targetType, targetId, message }: { targetType: string; targetId: number; message?: Message }) {
  const sid = useStore((s) => (s.route.view === 'server' ? s.route.serverId : null));
  const server = useStore((s) => (sid ? s.servers[sid]?.server : null));
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const local = !!server && (targetType === 'message' || targetType === 'user');
  const [to, setTo] = useState<'server' | 'velox'>(local ? 'server' : 'velox');
  const [busy, setBusy] = useState(false);
  const serious = /menace|illégal/i.test(reason);
  const send = async () => {
    setBusy(true);
    try {
      await api('/reports', { body: { target_type: targetType, target_id: targetId, reason, details, to, server_id: targetType === 'server' ? null : sid } });
      toast('Signalement envoyé, merci');
      closeModal();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  const what = { message: 'ce message', user: 'cette personne', server: 'ce serveur', review: 'cet avis' }[targetType] ?? '';
  return (
    <Modal title={`Signaler ${t(what)}`} footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={!reason || busy} onClick={() => void send()}>Envoyer</button></>}>
      <div className="col">
        {message && <div className="vx-line"><Avatar user={message.author} size={34} /><span><b translate="no">{displayName(message.author)}</b><small>{message.encrypted ? 'Message chiffré : décrivez le problème' : (message.content || 'Pièce jointe').slice(0, 200)}</small></span></div>}
        <label>Raison
          <select value={reason} onChange={(e) => setReason(e.target.value)}><option value="">Choisir une raison…</option>{REASONS.map((r) => <option key={r}>{r}</option>)}</select>
        </label>
        <label>Détails (facultatif)<textarea rows={2} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} /></label>
        {local && (
          <div className="field">Qui doit regarder ?
            <Choice label="Qui doit regarder ?" value={to} onChange={setTo} options={[
              ['server', `L'équipe de ${server.name}`, 'Elle peut supprimer le message et sanctionner dans ce serveur.'],
              ['velox', "L'équipe Zouplin", 'Pour un compte ou un serveur entier.'],
            ]} />
          </div>
        )}
        <small className="hint">{local ? "Votre nom n'est pas montré au serveur. " : 'Votre signalement est confidentiel. '}
          {serious && to === 'server' ? <b>Ce signalement sera aussi envoyé à l'équipe Zouplin.</b> : "Les menaces et les contenus illégaux sont toujours envoyés aussi à l'équipe Zouplin."}</small>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ File des signalements

const OUTCOME: Record<string, string> = { handled: 'Traité', none: 'Sans suite' };

function CaseLine({ serverId, c, onTake }: { serverId: number; c: any; onTake: (id: number) => void }) {
  const open = () => openModal('reportCase', { serverId, id: c.id });
  const who = c.target ? displayName(c.target) : 'Compte supprimé';
  return (
    <div className="vx-line mod-case" data-status={c.status}>
      <button className="vx-line-main" onClick={open}>
        <Ic n="flag" />
        <span><b>{c.reason}</b><small>{who}{c.channel_name ? ` dans ${c.channel_name}` : ''} · {plural(c.count, 'signalement', 'signalements')} · {ago(c.created_at)}</small></span>
      </button>
      {c.status === 'open' ? <button onClick={() => onTake(c.id)}>Prendre</button> : c.assignee && <span className="mod-who"><Avatar user={c.assignee} size={24} noFrame /><small translate="no">{displayName(c.assignee)}</small></span>}
      <span className="vx-tag">{c.status === 'open' ? 'Nouveau' : c.status === 'taken' ? 'Pris en charge' : t(OUTCOME[c.outcome] ?? 'Fermé')}</span>
    </div>
  );
}

export function ReportsTab({ serverId }: { serverId: number }) {
  const [tab, setTab] = useState<'todo' | 'taken' | 'closed' | 'stats'>('todo');
  const [open, setOpen] = useState<any[] | null>(null);
  const [closed, setClosed] = useState<any[] | null>(null);
  const [chan, setChan] = useState('');
  const load = () => {
    api(`/servers/${serverId}/reports`).then((r: any) => setOpen(r.items)).catch(fail);
    if (tab === 'closed') api(`/servers/${serverId}/reports?status=closed`).then((r: any) => setClosed(r.items)).catch(fail);
  };
  useEffect(() => {
    load();
    const h = (e: Event) => (e as CustomEvent).detail === serverId && load();
    window.addEventListener('velox:reports', h);
    return () => window.removeEventListener('velox:reports', h);
  }, [serverId, tab]);
  if (!open) return <Spinner />;
  const take = (id: number) => void api(`/servers/${serverId}/reports/${id}`, { body: { action: 'take' } }).then(() => openModal('reportCase', { serverId, id }), fail);
  const all = [...open, ...(closed ?? [])];
  const channels = [...new Map(all.filter((c) => c.channel_id).map((c) => [String(c.channel_id), c.channel_name])).entries()];
  const keep = (l: any[]) => l.filter((c) => !chan || String(c.channel_id) === chan);
  const todo = keep(open.filter((c) => c.status === 'open'));
  const taken = keep(open.filter((c) => c.status === 'taken'));
  const shown = tab === 'todo' ? todo : tab === 'taken' ? taken : keep(closed ?? []);
  const tabs = [['todo', `À traiter (${todo.length})`], ['taken', `En cours (${taken.length})`], ['closed', 'Fermés'], ['stats', 'Statistiques']] as const;
  return (
    <div className="col mod-tab">
      <div className="row"><h3 className="grow">Signalements</h3>
        {tab !== 'stats' && channels.length > 1 && <select aria-label="Salon" value={chan} onChange={(e) => setChan(e.target.value)}><option value="">Tous les salons</option>{channels.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>}
      </div>
      <div className="vx-tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'stats' ? <ReportStats serverId={serverId} /> : tab === 'closed' && !closed ? <Spinner /> : (
        <>
          {!shown.length && <Empty icon={<Ic n="flag" />} title={tab === 'todo' ? 'Aucun signalement à traiter.' : tab === 'taken' ? 'Aucun cas en cours.' : 'Aucun cas fermé.'} />}
          {shown.map((c) => <CaseLine key={c.id} serverId={serverId} c={c} onTake={take} />)}
          <small className="hint">Plusieurs signalements du même message sont réunis dans un seul cas.</small>
        </>
      )}
    </div>
  );
}

function Tile({ value, label }: { value: ReactNode; label: string }) {
  return <div><b>{value}</b><small>{label}</small></div>;
}

function ReportStats({ serverId }: { serverId: number }) {
  const [days, setDays] = useState(30);
  const [d, setD] = useState<any>(null);
  useEffect(() => void api(`/servers/${serverId}/reports/stats?days=${days}`).then(setD).catch(fail), [serverId, days]);
  if (!d) return <Spinner />;
  const secs = d.first_secs;
  const first = secs == null ? '–' : secs < 3600 ? `${Math.max(1, Math.round(secs / 60))} min` : `${Math.round(secs / 3600)} h`;
  const top = Math.max(1, ...d.weeks.map((w: any) => w.n));
  const most = Math.max(1, ...d.channels.map((c: any) => c.n));
  return (
    <div className="col">
      <select className="mod-period" aria-label="Période" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={30}>30 derniers jours</option><option value={90}>90 derniers jours</option><option value={365}>12 derniers mois</option></select>
      <div className="inv-tiles">
        <Tile value={d.closed} label={d.closed > 1 ? 'cas fermés' : 'cas fermé'} />
        <Tile value={first} label="première réponse" />
        <Tile value={d.closed ? `${Math.round((d.late / d.closed) * 100)} %` : '–'} label="fermés après 24 h" />
      </div>
      <div className="vx-two mod-charts">
        <section><b>Cas par semaine</b>
          <div className="mod-bars">{d.weeks.slice(-13).map((w: any) => <div key={w.at} title={`Semaine du ${fmtDate(w.at)} : ${w.n}`}><i style={{ height: `${(w.n / top) * 90}px` }} /><small>{new Date(w.at).toLocaleDateString(loc(), { day: 'numeric', month: 'short' })}</small></div>)}</div>
        </section>
        <section><b>Salons les plus signalés</b>
          {!d.channels.length && <small className="hint">Aucun message signalé.</small>}
          {d.channels.map((c: any, i: number) => <div key={i} className="mod-chan"><span>{c.name || 'Salon supprimé'}</span><i className="inv-bar"><i style={{ width: `${(c.n / most) * 100}%` }} /></i><b>{c.n}</b></div>)}
        </section>
      </div>
      <small className="hint">L'équipe est comptée ensemble : aucun classement entre modérateurs.</small>
    </div>
  );
}

const TIMES: [number, string][] = [[600, '10 minutes'], [3600, '1 heure'], [86400, '1 jour'], [604800, '7 jours']];

/** Un cas : le message ou le membre signalé, les actions possibles et les notes de l'équipe. */
export function ReportCaseModal({ serverId, id }: { serverId: number; id: number }) {
  const [c, setC] = useState<any>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<'time' | 'pass' | null>(null);
  const [team, setTeam] = useState<any[]>([]);
  const isolation = useStore((s) => s.servers[serverId]?.server?.bots?.quarantine);
  const back = () => openModal('serverSettings', { serverId, tab: 'reports' });
  useEffect(() => void api(`/servers/${serverId}/reports/${id}`).then(setC).catch((e) => { fail(e); back(); }), [serverId, id]);
  const send = async (body: any) => {
    setBusy(true);
    try {
      setC(await api(`/servers/${serverId}/reports/${id}`, { body }));
      setAsk(null);
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!c) return <Modal title="Signalement" onClose={back}><Spinner /></Modal>;
  const uid = c.target?.id;
  const closed = c.status === 'closed';
  const name = c.target ? displayName(c.target) : 'Compte supprimé';
  // La sanction passe par la route habituelle (mêmes contrôles), puis le cas en garde la trace.
  const act = async (what: string, run: () => Promise<any>) => {
    setBusy(true);
    try {
      await run();
      await send({ action: 'done', text: what });
      toast('Action enregistrée dans le cas');
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  const close = async (handled: boolean) => {
    if (note.trim() && !(await send({ action: 'note', text: note }))) return;
    if (await send({ action: 'close', handled })) { toast('Cas fermé'); back(); }
  };
  const goPass = () => { setAsk(ask === 'pass' ? null : 'pass'); if (!team.length) void api(`/servers/${serverId}/team`).then((r: any) => setTeam(r), fail); };
  return (
    <Modal title={`Cas ${c.id} : ${tl(c.reason)}`} onClose={back} footer={closed ? <button onClick={back}>Retour</button> : <>
      {!c.velox && <button className="foot-left" disabled={busy} onClick={async () => { if (await uiConfirm("Envoyer ce cas à l'équipe Zouplin ? Elle verra le message et le dossier.", { ok: 'Transmettre' })) void send({ action: 'velox' }); }}>Transmettre à Zouplin</button>}
      <button disabled={busy} onClick={() => void close(false)}>Fermer sans suite</button><button className="primary" disabled={busy} onClick={() => void close(true)}>Fermer le cas</button></>}>
      <div className="col mod-case-view">
        <div className="row">
          <span className="grow hint">{closed ? `${t(OUTCOME[c.outcome] ?? 'Fermé')}, ${ago(c.closed_at)}` : c.assignee ? `Pris en charge par ${displayName(c.assignee)}, ${ago(c.assigned_at)}` : 'Personne ne s\'en occupe encore'}{c.velox ? " · l'équipe Zouplin l'a aussi" : ''}</span>
          {!closed && !c.assignee && <button disabled={busy} onClick={() => void send({ action: 'take' })}>Prendre</button>}
          {!closed && <button disabled={busy} aria-expanded={ask === 'pass'} onClick={goPass}>Passer à quelqu'un</button>}
        </div>
        {ask === 'pass' && <div className="vx-chips">{team.filter((m) => m.id !== c.assignee?.id && m.id !== uid).map((m) => <button key={m.id} disabled={busy} onClick={() => void send({ action: 'pass', user_id: m.id })}><Avatar user={m} size={20} noFrame /> {displayName(m)}</button>)}</div>}
        <div className="mod-target">
          <div className="row"><Avatar user={c.target} size={34} />
            <span className="grow"><b translate="no">{name}</b><small>{[c.channel_name, c.joined_at ? `membre depuis ${ago(c.joined_at, '')}` : c.member ? '' : "n'est plus sur le serveur", plural(c.warns, 'avertissement', 'avertissements'), c.quarantined ? 'en quarantaine' : ''].filter(Boolean).join(' · ')}</small></span>
            {c.target_type === 'message' && c.exists && c.visible ? <button onClick={() => { closeModal(); void openChannel(c.channel_id, serverId, c.target_id); }}><Ic n="eye" /> Voir</button>
              : uid && c.target_type === 'user' && <button onClick={() => openModal('profile', { userId: uid, serverId })}><Ic n="user" /> Profil</button>}
          </div>
          {c.target_type === 'message' && <p>{!c.visible ? <i className="muted">Message d'un salon que vous ne voyez pas.</i> : c.excerpt || <i className="muted">Message sans texte ou chiffré.</i>}</p>}
          {c.target_type === 'message' && !c.exists && <small className="hint">Le message a été supprimé.</small>}
        </div>
        <small className="hint">{plural(c.count, "personne l'a signalé", "personnes l'ont signalé")}{c.said.length ? ` : ${c.said.map((t: string) => `« ${t} »`).join(', ')}` : ''}</small>
        {c.report_id && c.visible && <button className="link-btn" onClick={() => void api(`/reports/${c.report_id}/evidence`).then((r) => openModal('reportEvidence', { report: r }), fail)}>Voir le dossier gardé au moment du signalement</button>}
        {!closed && (
          <div className="bot-actions">
            {c.target_type === 'message' && c.exists && <button disabled={busy} onClick={async () => { if (await uiConfirm('Supprimer ce message ?', { danger: true, ok: 'Supprimer' })) void send({ action: 'delete' }); }}><Ic n="trash" /> Supprimer le message</button>}
            {uid && c.member && hasPerm(serverId, PERMS.KICK_MEMBERS) && <>
              <button disabled={busy} onClick={async () => { const r = await askReason(serverId, `Avertir ${name} : raison`, c.reason); if (r?.trim()) void act('warn', () => api(`/servers/${serverId}/members/${uid}/cases`, { body: { kind: 'warn', reason: r } })); }}><Ic n="alert" /> Avertir</button>
              <button disabled={busy} aria-expanded={ask === 'time'} onClick={() => setAsk(ask === 'time' ? null : 'time')}><Ic n="timer" /> Exclure</button>
              {isolation && !c.quarantined && <button disabled={busy} onClick={() => void act('isolate', () => api(`/servers/${serverId}/quarantine`, { body: { user_id: uid, reason: c.reason } }))}><Ic n="lock" /> Isoler</button>}
            </>}
            {uid && hasPerm(serverId, PERMS.BAN_MEMBERS) && <button className="danger" disabled={busy} onClick={async () => { const r = await askReason(serverId, `Bannir ${name} : raison`, c.reason); if (r !== null) void act('ban', () => api(`/servers/${serverId}/moderate`, { body: { action: 'ban', user_id: uid, reason: r } })); }}><Ic n="ban" /> Bannir</button>}
          </div>
        )}
        {ask === 'time' && <div className="vx-chips">{TIMES.map(([s, l]) => <button key={s} disabled={busy} onClick={() => void act('timeout', () => api(`/servers/${serverId}/moderate`, { body: { action: 'timeout', user_id: uid, seconds: s, reason: c.reason } }))}>{l}</button>)}</div>}
        {c.notes.length > 0 && <ul className="mod-notes">{c.notes.map((n: any) => <li key={n.id} data-kind={n.kind}><small>{n.author ? displayName(n.author) : 'Compte supprimé'}{n.kind === 'action' ? ` ${n.content}` : ''} · {fmtTime(n.created_at)}</small>{n.kind === 'note' && <p translate="no">{n.content}</p>}</li>)}</ul>}
        <label>Notes de l'équipe<textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        {note.trim() && <div><button disabled={busy} onClick={async () => { if (await send({ action: 'note', text: note })) setNote(''); }}>Ajouter la note</button></div>}
        <small className="hint">Les notes restent entre vous. Les personnes qui ont signalé savent seulement que le cas est fermé.</small>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Sanctions progressives

const STEP_TIMES: [number, string][] = [[600, 'Exclure 10 minutes'], [3600, 'Exclure 1 heure'], [86400, 'Exclure 1 jour'], [259200, 'Exclure 3 jours'], [604800, 'Exclure 7 jours'], [1209600, 'Exclure 14 jours'], [2419200, 'Exclure 28 jours'], [0, "Prévenir l'équipe, qui décide"]];
const EXPIRES = [30, 60, 90, 180, 365];

export function SanctionsTab({ serverId }: { serverId: number }) {
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const all = useStore((s) => s.servers[serverId]?.channels);
  useEffect(() => void api(`/servers/${serverId}/sanctions`).then(setD).catch(fail), [serverId]);
  if (!d) return <Spinner />;
  const step = (i: number, patch: any) => setD({ ...d, steps: d.steps.map((s: any, k: number) => (k === i ? { ...s, ...patch } : s)) });
  const save = async () => {
    setBusy(true);
    try {
      setD(await api(`/servers/${serverId}/sanctions`, { method: 'PUT', body: d }));
      toast('Règles enregistrées');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col mod-tab">
      <h3>Sanctions progressives</h3>
      <Toggle checked={d.enabled} onChange={(enabled) => setD({ ...d, enabled })} label="Appliquer ces règles" hint="Une exclusion empêche d'écrire et de parler, sans quitter le serveur." />
      {d.steps.map((s: any, i: number) => (
        <div key={i} className="vx-line mod-step">
          <label>À partir de <input type="number" min={1} max={50} aria-label="Nombre d'avertissements" value={s.count} onChange={(e) => step(i, { count: Number(e.target.value) })} /> avertissement{s.count > 1 ? 's' : ''}</label>
          <Ic n="right" />
          <select aria-label="Sanction" value={s.seconds} onChange={(e) => step(i, { seconds: Number(e.target.value) })}>
            {!STEP_TIMES.some(([v]) => v === s.seconds) && <option value={s.seconds}>Exclure {Math.round(s.seconds / 3600)} h</option>}
            {STEP_TIMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <button className="icon-btn" title="Retirer ce palier" aria-label="Retirer ce palier" disabled={d.steps.length < 2} onClick={() => setD({ ...d, steps: d.steps.filter((_: any, k: number) => k !== i) })}><Ic n="trash" /></button>
        </div>
      ))}
      {d.steps.length < 10 && <div><button onClick={() => setD({ ...d, steps: [...d.steps, { count: Math.min(50, Math.max(...d.steps.map((s: any) => s.count)) + 1), seconds: 0 }] })}><Ic n="plus" /> Ajouter un palier</button></div>}
      <div className="vx-two">
        <label>Un avertissement ne compte plus après
          <select value={d.expire_days} onChange={(e) => setD({ ...d, expire_days: Number(e.target.value) })}>{[...new Set([...EXPIRES, d.expire_days])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} jours</option>)}</select>
        </label>
        <label>Prévenir dans
          <select value={d.channel_id ?? ''} onChange={(e) => setD({ ...d, channel_id: e.target.value ? Number(e.target.value) : null })}><option value="">Aucun salon</option>{(all ?? []).filter((c: any) => c.kind === 'text').map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
      </div>
      <small className="hint">Aucun bannissement automatique. La personne voit combien d'avertissements il lui reste avant la suite.</small>
      <div><button className="primary" disabled={busy} onClick={() => void save()}>Enregistrer</button></div>
    </div>
  );
}

// ------------------------------------------------------------------ Planning de l'équipe

const DAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
const LONG = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const hour = (m: number) => `${Math.floor(m / 60) % 24}${m % 60 ? ` h ${String(m % 60).padStart(2, '0')}` : ''}`;
const span = (s: any) => `${hour(s.start)}-${hour(s.end)}${s.end % 60 ? '' : ' h'}`;

export function DutyTab({ serverId }: { serverId: number }) {
  const [items, setItems] = useState<any[] | null>(null);
  const [adding, setAdding] = useState(false);
  const me = useStore((s) => s.me!);
  const manage = hasPerm(serverId, PERMS.MANAGE_SERVER);
  useEffect(() => void api(`/servers/${serverId}/duty`).then((r: any) => setItems(r.items)).catch(fail), [serverId]);
  if (!items) return <Spinner />;
  const now = items.filter((d) => d.now);
  const remove = async (d: any) => {
    if (!manage && d.user.id !== me.id) return;
    if (await uiConfirm(`Retirer la garde de ${displayName(d.user)}, ${tl(LONG[d.weekday - 1])} ${span(d)} ?`, { ok: 'Retirer', danger: true })) await api(`/servers/${serverId}/duty/${d.id}`, { method: 'DELETE' }).then((r: any) => setItems(r.items), fail);
  };
  return (
    <div className="col mod-tab">
      <div className="row"><h3 className="grow">Planning de l'équipe</h3><button className="primary" aria-expanded={adding} onClick={() => setAdding(!adding)}><Ic n="plus" /> Ajouter une garde</button></div>
      {adding && <DutyForm serverId={serverId} manage={manage} onDone={(l) => { setItems(l); setAdding(false); }} />}
      {now.length ? now.map((d) => (
        <div key={d.id} className="vx-line"><Avatar user={d.user} size={34} /><span><b>{d.user.id === me.id ? 'Vous êtes de garde' : `${displayName(d.user)} est de garde`}</b><small>Jusqu'à {hour(d.end)}{d.end % 60 ? '' : ' h'}. {d.user.id === me.id ? 'Vous recevez' : 'Cette personne reçoit'} les signalements et les alertes.</small></span></div>
      )) : <div className="vx-line"><Ic n="users" /><span><b>Personne n'est de garde</b><small>Toute l'équipe reçoit les signalements et les alertes.</small></span></div>}
      <div className="duty-week">
        {DAYS.map((l, i) => (
          <div key={l} className="duty-day"><small>{l}</small>
            <div>{items.filter((d) => d.weekday === i + 1).map((d) => (
              <button key={d.id} className={d.user.id === me.id ? 'mine' : ''} style={{ top: `${(d.start / 1440) * 100}%`, height: `${((d.end - d.start) / 1440) * 100}%` }} title={`${displayName(d.user)}, ${t(LONG[i])} ${span(d)}${manage || d.user.id === me.id ? ' : cliquer pour retirer' : ''}`} onClick={() => void remove(d)}><b>{d.user.id === me.id ? 'Vous' : displayName(d.user)}</b><span>{span(d)}</span></button>
            ))}</div>
          </div>
        ))}
      </div>
      <small className="hint">Sans personne de garde, ou sans réponse après 15 minutes, toute l'équipe est prévenue.</small>
    </div>
  );
}

function DutyForm({ serverId, manage, onDone }: { serverId: number; manage: boolean; onDone: (items: any[]) => void }) {
  const me = S().me!;
  const [team, setTeam] = useState<any[]>([]);
  const [who, setWho] = useState(me.id);
  const [days, setDays] = useState<number[]>([]);
  const [from, setFrom] = useState('18:00');
  const [to, setTo] = useState('22:00');
  useEffect(() => { if (manage) void api(`/servers/${serverId}/team`).then((r: any) => setTeam(r), fail); }, [serverId, manage]);
  const min = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };
  // Minuit choisi comme fin : fin de la journée.
  const end = min(to) || 1440;
  const save = () => void api(`/servers/${serverId}/duty`, { body: { user_id: who, weekdays: days, start: min(from), end } }).then((r: any) => onDone(r.items), fail);
  return (
    <div className="mod-target duty-form">
      {manage && team.length > 1 && <label>Personne<select value={who} onChange={(e) => setWho(Number(e.target.value))}>{team.map((m) => <option key={m.id} value={m.id}>{m.id === me.id ? 'Vous' : displayName(m)}</option>)}</select></label>}
      <div className="vx-chips" role="group" aria-label="Jours">{DAYS.map((l, i) => <button key={l} aria-pressed={days.includes(i + 1)} className={days.includes(i + 1) ? 'on' : ''} onClick={() => setDays(days.includes(i + 1) ? days.filter((d) => d !== i + 1) : [...days, i + 1])}>{l}</button>)}</div>
      <div className="vx-two"><label>De<input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>À<input type="time" value={to} onChange={(e) => setTo(e.target.value)} /></label></div>
      {end <= min(from) && <small className="hint">Une garde se termine le même jour. Pour passer minuit, ajoutez-en une deuxième le lendemain.</small>}
      <div><button className="primary" disabled={!days.length || end <= min(from)} onClick={save}>Ajouter</button></div>
    </div>
  );
}

// ------------------------------------------------------------------ Bots Quarantaine et Contestation

type CardProps = { state: { enabled: boolean; config: any }; channels: any[]; onSave: (s: any) => Promise<void> | void };

function ChannelSelect({ value, channels, empty, onChange }: { value: any; channels: any[]; empty: string; onChange: (v: number | null) => void }) {
  return <select value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}><option value="">{empty}</option>{channels.map((x: any) => <option translate="no" key={x.id} value={x.id}>{x.name}</option>)}</select>;
}

export function QuarantineSettings({ serverId, state, channels, onSave }: CardProps & { serverId: number }) {
  const c = state.config ?? {};
  const set = (patch: any) => void onSave({ ...state, config: { ...c, ...patch } });
  const [list, setList] = useState<any[]>([]);
  const load = () => void api(`/servers/${serverId}/quarantine`).then((r: any) => setList(r)).catch(() => {});
  useEffect(() => { if (state.enabled) load(); else setList([]); }, [serverId, state.enabled]);
  return (
    <section className="bot-card" data-bot="quarantine">
      <header><Ic n="lock" /><div><b>Quarantaine</b><small>Une personne isolée ne voit plus qu'un seul salon, le temps d'une vérification.</small></div>
        <Toggle checked={state.enabled} onChange={async (v) => { if (!v && list.length && !(await uiConfirm(`${plural(list.length, 'personne sort', 'personnes sortent')} de quarantaine si vous coupez ce bot.`, { ok: 'Couper' }))) return; void onSave({ ...state, enabled: v }); }} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          <label>Seul salon visible<ChannelSelect value={c.channel_id} channels={channels} empty="Créer un nouveau salon" onChange={(channel_id) => set({ channel_id })} /></label>
          <small className="muted">Isoler tout seul :</small>
          <Toggle checked={!!c.recent} onChange={(recent) => set({ recent })} label="Les comptes récents" hint={<>Créés depuis moins de <select aria-label="Âge du compte" value={c.hours ?? 24} onClick={(e) => e.stopPropagation()} onChange={(e) => set({ hours: Number(e.target.value) })}>{[1, 6, 24, 72, 168].map((h) => <option key={h} value={h}>{h < 48 ? plural(h, 'heure', 'heures') : `${h / 24} jours`}</option>)}</select></>} />
          <Toggle checked={!!c.raid} onChange={(raid) => set({ raid })} label="Les arrivées pendant une alerte Anti-raid" />
          <Toggle checked={!!c.warns} onChange={(warns) => set({ warns })} label={<>À partir de <select aria-label="Nombre d'avertissements" value={c.warn_count ?? 3} onClick={(e) => e.stopPropagation()} onChange={(e) => set({ warn_count: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 10].map((n) => <option key={n}>{n}</option>)}</select> avertissements</>} />
          {list.map((q) => (
            <div key={q.user.id} className="vx-line"><Avatar user={q.user} size={30} /><span><b translate="no">{displayName(q.user)}</b><small>{q.reason || 'Sans raison'} · {ago(q.created_at)}</small></span>
              <button onClick={() => void api(`/servers/${serverId}/quarantine/${q.user.id}`, { method: 'DELETE' }).then(load, fail)}>Faire sortir</button></div>
          ))}
          <small className="muted">Tout est coupé au départ. L'équipe peut toujours isoler quelqu'un depuis son profil. Ses rôles lui sont rendus à la sortie.</small>
        </div>
      )}
    </section>
  );
}

export function AppealsSettings({ state, channels, onSave }: CardProps) {
  const c = state.config ?? {};
  const set = (patch: any) => void onSave({ ...state, config: { ...c, ...patch } });
  const [text, setText] = useState(c.text ?? '');
  useEffect(() => setText(c.text ?? ''), [c.text]);
  return (
    <section className="bot-card" data-bot="appeals">
      <header><Ic n="gavel" /><div><b>Contestation</b><small>Une personne bannie peut demander à revenir.</small></div>
        <Toggle checked={state.enabled} onChange={(v) => void onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          <div className="bot-two">
            <label>Recevoir les demandes dans<ChannelSelect value={c.channel_id} channels={channels} empty="Choisir un salon…" onChange={(channel_id) => set({ channel_id })} /></label>
            <label>Après un refus, attendre<select value={c.days ?? 30} onChange={(e) => set({ days: Number(e.target.value) })}>{[1, 7, 14, 30, 90, 365].map((n) => <option key={n} value={n}>{plural(n, 'jour', 'jours')}</option>)}</select></label>
          </div>
          {!c.channel_id && <small className="muted">Sans salon, personne ne peut envoyer de demande. Choisissez un salon réservé à l'équipe.</small>}
          <Toggle checked={c.other !== false} onChange={(other) => set({ other })} label="Demander une autre personne" hint="La demande est proposée d'abord à quelqu'un qui n'a pas banni." />
          <label>Texte affiché à la personne<textarea rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== (c.text ?? '') && set({ text })} /></label>
        </div>
      )}
    </section>
  );
}

/** Demande d'une personne bannie, dans le salon de l'équipe ([[appeal:id]]). */
export function AppealCard({ id }: { id: number }) {
  const [a, setA] = useState<any>(undefined);
  useEffect(() => {
    const load = () => api(`/appeals/${id}`).then(setA).catch(() => setA((x: any) => x ?? null));
    void load();
    const h = (e: Event) => (e as CustomEvent).detail === id && void load();
    window.addEventListener('velox:appeal', h);
    return () => window.removeEventListener('velox:appeal', h);
  }, [id]);
  if (a === undefined) return <div className="bot-panel loading" />;
  if (a === null) return <div className="bot-panel muted">Cette demande n'est plus disponible.</div>;
  const answer = async (accept: boolean) => {
    const reply = await uiPrompt(accept ? 'Accepter la demande : message pour la personne (facultatif)' : 'Refuser la demande : message pour la personne (facultatif)');
    if (reply !== null) await api(`/appeals/${id}`, { body: { accept, reply } }).then(setA, fail);
  };
  const done = a.status !== 'pending';
  return (
    <div className="bot-panel appeal-card" data-status={a.status}>
      <div className="row"><Avatar user={a.user} size={38} />
        <span className="grow"><b>{displayName(a.user)} demande à revenir</b>
          <small className="muted">{done ? `${a.status === 'accepted' ? 'Accepté' : 'Refusé'} par ${a.handled_by ? displayName(a.handled_by) : 'un compte supprimé'}${a.reply ? ` : « ${a.reply} »` : ''}`
            : `Banni le ${fmtDate(a.banned_at)}${a.banned_by ? ` par ${displayName(a.banned_by)}` : ''}${a.ban_reason ? ` · ${a.ban_reason}` : ''}`}</small></span>
        <span className="vx-tag">{done ? (a.status === 'accepted' ? 'Accepté' : 'Refusé') : 'À traiter'}</span>
      </div>
      {!done && <p translate="no">{a.message}</p>}
      {!done && a.can_answer && (
        <div className="bot-actions"><button className="primary" onClick={() => void answer(true)}>Accepter</button><button onClick={() => void answer(false)}>Refuser</button>
          <button onClick={() => openModal('modFile', { serverId: a.server_id, user: a.user })}><Ic n="folderOpen" /> Voir le dossier</button></div>
      )}
      {!done && a.suggested && <small className="muted">Proposé à {displayName(a.suggested)}, qui n'a pas donné la sanction.</small>}
    </div>
  );
}

/** Demander à revenir sur un serveur dont on est banni. */
export function AppealModal({ serverId }: { serverId: number }) {
  const [d, setD] = useState<any>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api(`/servers/${serverId}/appeal`).then(setD);
  useEffect(() => void load().catch((e) => { fail(e); closeModal(); }), [serverId]);
  if (!d) return <Modal title="Demander à revenir"><Spinner /></Modal>;
  const wait = d.next_at ? `Votre dernière demande a été refusée. Vous pourrez réessayer le ${fmtDate(d.next_at)}.` : '';
  const can = d.open && !d.pending && !wait;
  const send = async () => {
    setBusy(true);
    try {
      await api(`/servers/${serverId}/appeal`, { body: { message: text } });
      toast('Demande envoyée');
      closeModal();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Demander à revenir dans ${d.server_name}`} footer={<><button onClick={closeModal}>{can ? 'Annuler' : 'Fermer'}</button>{can && <button className="primary" disabled={busy || text.trim().length < 10} onClick={() => void send()}>Envoyer</button>}</>}>
      <div className="col">
        <div className="mod-target"><small className="hint">Raison du bannissement, le {fmtDate(d.banned_at)}</small><b>{d.reason || 'Aucune raison donnée'}</b></div>
        {can ? <>
          <label>Votre message<textarea rows={4} maxLength={1500} placeholder={d.text} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <small className="hint">L'équipe du serveur lira ce message. Si elle refuse, vous pourrez réessayer dans {plural(d.days, 'jour', 'jours')}.</small>
        </> : <p>{!d.open ? 'Ce serveur ne reçoit pas de demandes.' : d.pending ? "Votre demande est envoyée. Vous recevrez la réponse de l'équipe ici." : wait}</p>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Personne isolée

export function QuarantineBanner({ serverId }: { serverId: number }) {
  const name = useStore((s) => s.servers[serverId]?.server.name);
  return <div className="vx-note quarantine-note"><Ic n="lock" /><div><b>Vous êtes en quarantaine dans {name}</b><small>Vous ne voyez que ce salon le temps d'une vérification. Vos rôles vous seront rendus ensuite.</small></div></div>;
}

export function QuarantinePanel({ serverId }: { serverId: number }) {
  const q = useStore((s) => s.servers[serverId]?.quarantine);
  if (!q) return null;
  return <div className="mod-target"><small className="hint">Isolé par</small><b>{q.actor ? displayName(q.actor) : 'Une règle du serveur'}</b>{q.reason && <span>{q.reason}</span>}<small className="hint">Depuis {ago(q.since, '')}</small></div>;
}

/** Isoler un membre depuis son menu ou son profil (bot Quarantaine activé). */
export async function isolateMember(serverId: number, userId: number, name: string) {
  const reason = await uiPrompt(`Mettre ${name} en quarantaine : raison (facultatif). Cette personne ne verra plus qu'un seul salon.`);
  if (reason === null) return;
  await api(`/servers/${serverId}/quarantine`, { body: { user_id: userId, reason } }).then(() => toast(`${name} est en quarantaine`), fail);
}

