// Rôles donnés pour une durée (fenêtre « Rôles de … ») et rôles automatiques (paramètres du serveur).
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { closeModal, displayName, loadMembers, S, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { useAssignable } from './MemberRoles';
import { Modal, Spinner } from './ui';
import { loc } from '../lib/i18n';

const long = (d: Date) => d.toLocaleString(loc(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).replace(' à ', ' à ');
const left = (iso: string) => {
  const m = Math.max(1, Math.round((+new Date(iso) - Date.now()) / 60000));
  if (m < 60) return `dans ${m} min`;
  if (m < 1440) return `dans ${Math.round(m / 60)} h`;
  const d = Math.round(m / 1440);
  return `dans ${d} jour${d > 1 ? 's' : ''}`;
};
const Dot = ({ color }: { color?: string }) => <span className="vx-dot" style={{ background: color || 'var(--muted)' }} />;

const TIMES: [string, number][] = [['Sans limite', 0], ['1 heure', 3600], ['1 jour', 86400], ['7 jours', 604800], ['30 jours', 2592000]];

export function MemberRolesModal({ serverId, userId }: { serverId: number; userId: number }) {
  const user = useStore((s) => s.users[userId]) ?? S().members[serverId]?.find((m: any) => m.id === userId);
  const { list, canAssign } = useAssignable(serverId);
  const [have, setHave] = useState<{ role_id: number; expires_at: string | null }[] | null>(null);
  const [role, setRole] = useState(0);
  const [time, setTime] = useState(2592000);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api(`/servers/${serverId}/members/${userId}/roles`).then(setHave, (e) => toast(e.message, 'error'));
  useEffect(() => void load(), [serverId, userId]);
  const name = displayName(user);
  const mine = list.filter((r) => have?.some((h) => h.role_id === r.id));
  const free = list.filter(canAssign);
  const picked = role || free.find((r) => !mine.includes(r))?.id || 0;
  const until = time === -1 ? (date ? new Date(date) : null) : time ? new Date(Date.now() + time * 1000) : null;
  const run = async (f: () => Promise<any>) => {
    setBusy(true);
    try { await f(); await Promise.all([load(), loadMembers(serverId)]); return true; } catch (e: any) { toast(e.message, 'error'); return false; } finally { setBusy(false); }
  };
  return (
    <Modal title={`Rôles de ${name}`} footer={(
      <>
        <button onClick={closeModal}>Annuler</button>
        <button className="primary" disabled={busy || !picked || (time === -1 && !(until && +until > Date.now() + 60_000))} onClick={async () => { if (await run(() => api(`/servers/${serverId}/members/${userId}/roles`, { body: { role_id: picked, until } }))) { setRole(0); toast('Rôle ajouté'); } }}>Ajouter le rôle</button>
      </>
    )}>
      {!have ? <Spinner /> : mine.map((r) => {
        const end = have.find((h) => h.role_id === r.id)!.expires_at;
        return (
          <div key={r.id} className="vx-line">
            <Dot color={r.color} /><span><b translate="no">{r.name}</b><small>{end ? `Se retire le ${long(new Date(end))}, ${left(end)}` : 'Sans limite'}</small></span>
            {end && <Ic n="hourglass" />}
            {canAssign(r) && <button className="icon-btn" title="Retirer ce rôle" aria-label={`Retirer le rôle ${r.name}`} disabled={busy} onClick={() => void run(() => api(`/servers/${serverId}/members/${userId}/roles/${r.id}`, { method: 'DELETE' }))}><Ic n="x" /></button>}
          </div>
        );
      })}
      {have && !mine.length && <p className="hint">Aucun rôle sur ce serveur.</p>}
      <h4>Ajouter un rôle</h4>
      {!free.length ? <p className="hint">Aucun rôle que vous puissiez donner.</p> : (
        <>
          <label>Rôle<select value={picked} onChange={(e) => setRole(Number(e.target.value))}>{free.map((r) => <option key={r.id} value={r.id}>{r.name}{mine.includes(r) ? ' (déjà donné : change la durée)' : ''}</option>)}</select></label>
          <div className="vx-chips" role="group" aria-label="Durée">
            {TIMES.map(([l, v]) => <button key={v} aria-pressed={time === v} className={time === v ? 'on' : ''} onClick={() => setTime(v)}>{l}</button>)}
            <button aria-pressed={time === -1} className={time === -1 ? 'on' : ''} onClick={() => setTime(-1)}>Choisir une date</button>
          </div>
          {time === -1 && <input type="datetime-local" aria-label="Date de fin" value={date} onChange={(e) => setDate(e.target.value)} />}
          <small className="hint">{until ? `Se retirera le ${long(until)}. ${name} sera prévenu à l'ajout et au retrait.` : `${name} sera prévenu à l'ajout.`}</small>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Rôles automatiques

type Rule = { id?: number; role_id: number; kind: 'seniority' | 'active'; days: number; window_days: number; remove: boolean; enabled: boolean; people?: number };
const AGES: [number, string][] = [[1, '1 jour'], [7, '7 jours'], [30, '30 jours'], [90, '3 mois'], [180, '6 mois'], [365, '1 an'], [730, '2 ans']];
const ACTIVE: [number, number][] = [[3, 7], [5, 7], [10, 30], [20, 30], [30, 90], [60, 90]];
const age = (d: number) => AGES.find((a) => a[0] === d)?.[1] ?? `${d} jours`;
const cond = (r: Rule) => (r.kind === 'seniority' ? `Membre depuis ${age(r.days)}` : `${r.days} jours actifs sur les ${r.window_days} derniers`);
const people = (n = 0) => `${n} personne${n > 1 ? 's' : ''}`;

export function AutoRolesTab({ serverId }: { serverId: number }) {
  const { list, canAssign } = useAssignable(serverId);
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const load = () => api(`/servers/${serverId}/auto-roles`).then(setRules, (e) => toast(e.message, 'error'));
  useEffect(() => { void loadMembers(serverId).catch(() => {}); void load(); }, [serverId]);
  if (!rules) return <Spinner />;
  const save = async (r: Rule) => {
    try {
      await api(`/servers/${serverId}/auto-roles${r.id ? '/' + r.id : ''}`, { method: r.id ? 'PUT' : 'POST', body: r });
      await load();
      return true;
    } catch (e: any) {
      toast(e.message, 'error');
      return false;
    }
  };
  const free = list.filter(canAssign);
  return (
    <div className="col">
      <h3>Rôles automatiques</h3>
      <small className="hint">Zouplin vérifie une fois par jour et donne le rôle aux personnes qui remplissent la condition.</small>
      {rules.map((r) => {
        const role = list.find((x) => x.id === r.role_id);
        const sw = <input type="checkbox" className="switch" aria-label={`Règle ${role?.name ?? ''}`} checked={r.enabled} onClick={(e) => e.stopPropagation()} onChange={(e) => void save({ ...r, enabled: e.target.checked })} />;
        return open === r.id
          ? <RuleEditor key={r.id} rule={r} roles={role && !free.includes(role) ? [role, ...free] : free} head={<><span>{people(r.people)} aujourd'hui</span>{sw}</>} cancel={() => setOpen(null)}
              save={async (n) => { if (await save(n)) setOpen(null); }}
              remove={async () => { if (await uiConfirm('Supprimer cette règle ? Les rôles déjà donnés restent.')) await api(`/servers/${serverId}/auto-roles/${r.id}`, { method: 'DELETE' }).then(load, (e) => toast(e.message, 'error')); }} />
          : <div key={r.id} className="vx-line"><button className="vx-line-main" onClick={() => setOpen(r.id!)}><Dot color={role?.color} /><span><b>{role?.name ?? 'Rôle'}</b><small>{cond(r)} · {people(r.people)}</small></span></button>{sw}</div>;
      })}
      {open === 'new' ? <RuleEditor rule={{ role_id: free[0]?.id ?? 0, kind: 'seniority', days: 30, window_days: 30, remove: false, enabled: true }} roles={free} cancel={() => setOpen(null)} save={async (n) => { if (await save(n)) setOpen(null); }} />
        : <div><button disabled={!free.length || rules.length >= 15} onClick={() => setOpen('new')}><Ic n="plus" /> Ajouter une règle</button></div>}
      {!free.length && <small className="hint">Créez d'abord un rôle placé sous le vôtre.</small>}
      <small className="hint">Les rôles par niveau restent dans le bot Niveaux.</small>
    </div>
  );
}

function RuleEditor({ rule, roles, head, save, cancel, remove }: { rule: Rule; roles: any[]; head?: React.ReactNode; save: (r: Rule) => Promise<void>; cancel: () => void; remove?: () => Promise<void> }) {
  const [d, setD] = useState(rule);
  const role = roles.find((r) => r.id === d.role_id);
  const ages = AGES.some((a) => a[0] === d.days) ? AGES : [...AGES, [d.days, `${d.days} jours`] as [number, string]];
  const act = ACTIVE.some((a) => a[0] === d.days && a[1] === d.window_days) ? ACTIVE : [...ACTIVE, [d.days, d.window_days] as [number, number]];
  return (
    <div className="q-edit">
      {head && <div className="row rule-head"><Dot color={role?.color} /><b translate="no" className="grow">{role?.name}</b>{head}</div>}
      <label>Rôle donné<select value={d.role_id} onChange={(e) => setD({ ...d, role_id: Number(e.target.value) })}>{roles.map((r) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <div className="vx-two">
        <label>Condition<select value={d.kind} onChange={(e) => setD(e.target.value === 'active' ? { ...d, kind: 'active', days: 10, window_days: 30 } : { ...d, kind: 'seniority', days: 30 })}><option value="seniority">Membre depuis</option><option value="active">Jours actifs</option></select></label>
        <label>Combien{d.kind === 'seniority'
          ? <select value={d.days} onChange={(e) => setD({ ...d, days: Number(e.target.value) })}>{ages.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          : <select value={`${d.days}/${d.window_days}`} onChange={(e) => { const [a, b] = e.target.value.split('/').map(Number); setD({ ...d, days: a, window_days: b }); }}>{act.map(([a, b]) => <option key={`${a}/${b}`} value={`${a}/${b}`}>{a} jours sur les {b} derniers</option>)}</select>}</label>
      </div>
      {d.kind === 'active' && (
        <>
          <label className="toggle-row"><span className="toggle-label">Retirer le rôle quand la condition n'est plus remplie</span><input type="checkbox" className="switch" checked={d.remove} onChange={(e) => setD({ ...d, remove: e.target.checked })} /></label>
          <small className="hint">Un jour compte dès le premier message ou les premières minutes en vocal. Écrire plus ne fait pas aller plus vite.</small>
        </>
      )}
      <div className="row">{remove && <button className="danger" onClick={() => void remove()}>Supprimer</button>}<span className="grow" /><button onClick={cancel}>Annuler</button><button className="primary" disabled={!d.role_id} onClick={() => void save(d)}>Enregistrer</button></div>
    </div>
  );
}
