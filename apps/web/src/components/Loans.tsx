// Prêts entre amis (Paramètres → Prêts).
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { loc } from '../lib/i18n';
import { displayName, toast } from '../lib/store';
import { Ic } from './Icon';
import { Empty, Spinner } from './ui';

const fail = (e: any) => toast(e.message, 'error');
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const at = (d: string) => new Date(`${d}T12:00:00`);
const day = (d: string) => at(d).toLocaleDateString(loc(), { day: 'numeric', month: 'long', ...(d.slice(0, 4) !== String(new Date().getFullYear()) && { year: 'numeric' }) });
const left = (d: string) => Math.round((at(d).getTime() - at(iso(new Date())).getTime()) / 86400_000);

export function LoansTab() {
  const [list, setList] = useState<any[] | null>(null);
  const [tab, setTab] = useState<'out' | 'in' | 'done'>('out');
  const [edit, setEdit] = useState<any>(null);
  const load = () => void api('/me/loans').then(setList, fail);
  useEffect(() => { load(); window.addEventListener('velox:loans', load); return () => window.removeEventListener('velox:loans', load); }, []);
  if (!list) return <Spinner />;
  const run = (path: string, opts: any = { method: 'POST' }, msg?: string) => api(`/me/loans/${path}`, opts).then((l) => { setList(l); if (msg) toast(msg); }, fail);
  const out = list.filter((l) => l.mine && !l.returned_at), inn = list.filter((l) => !l.mine && !l.returned_at), done = list.filter((l) => l.returned_at);
  const shown = tab === 'out' ? out : tab === 'in' ? inn : done;
  return (
    <div className="col">
      <div className="row"><h3 className="grow">Mes prêts</h3><button disabled={!!edit} onClick={() => setEdit({})}><Ic n="plus" /> Ajouter</button></div>
      {edit && <LoanEdit loan={edit} onClose={() => setEdit(null)} onSaved={(l) => { setList(l); setEdit(null); }} />}
      <div className="vx-tabs">{([['out', "J'ai prêté", out.length], ['in', "On m'a prêté", inn.length], ['done', 'Rendus', done.length]] as const).map(([k, l, n]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}><span>{l}</span>{n > 0 && <small className="no-i18n">{n}</small>}</button>)}</div>
      {!shown.length && <Empty icon={<Ic n="handshake" />} title={tab === 'out' ? "Vous n'avez rien prêté" : tab === 'in' ? "Personne ne vous a rien prêté" : 'Aucun prêt rendu'} />}
      {shown.map((l) => {
        const who = l.user ? displayName(l.user) : l.name;
        const n = l.due_on && !l.returned_at ? left(l.due_on) : null;
        return (
          <div key={l.id} className="vx-line loan"><Ic n={l.mine ? 'handshake' : 'hand'} /><span><b translate="no">{l.item}</b>
            <small>{l.mine ? `Prêté à ${who} le ${day(l.lent_on)}` : `Prêté par ${who} le ${day(l.lent_on)}`}{l.returned_at ? <> · <span>{`rendu le ${day(iso(new Date(l.returned_at)))}`}</span></> : l.due_on && <> · <span>{`retour prévu le ${day(l.due_on)}`}</span></>}</small></span>
            {n !== null && <span className={`vx-tag ${n < 0 ? 'danger' : ''}`}>{n < 0 ? 'En retard' : n === 0 ? "Aujourd'hui" : n === 1 ? 'Demain' : `Dans ${n} jours`}</span>}
            {l.mine && !l.returned_at && l.user && n !== null && n < 0 && <button disabled={l.pinged} onClick={() => void run(`${l.id}/remind`, undefined, 'Rappel envoyé')}>{l.pinged ? 'Rappel envoyé' : 'Rappeler'}</button>}
            {l.mine && <button onClick={() => void run(`${l.id}/returned`)}>{l.returned_at ? 'Pas rendu' : 'Rendu'}</button>}
            {l.mine && !l.returned_at && <button className="icon-btn" aria-label="Modifier ce prêt" title="Modifier" onClick={() => setEdit(l)}><Ic n="edit" /></button>}
            <button className="icon-btn" aria-label="Supprimer ce prêt" title="Supprimer" onClick={async () => { if (await uiConfirm(l.mine ? `Supprimer le prêt « ${l.item} » ?` : `Retirer « ${l.item} » de votre liste ? La personne qui vous l'a prêté le voit toujours.`, { danger: true, ok: 'Supprimer' })) void run(String(l.id), { method: 'DELETE' }); }}><Ic n="trash" /></button>
          </div>
        );
      })}
      <small className="hint">La personne voit aussi le prêt et reçoit un rappel la veille du retour. « Rappeler » envoie un message gentil, une fois par jour au maximum.</small>
    </div>
  );
}

function LoanEdit({ loan, onClose, onSaved }: { loan: any; onClose: () => void; onSaved: (l: any[]) => void }) {
  const [friends, setFriends] = useState<any[]>([]);
  const [d, setD] = useState({ item: loan.item ?? '', user: loan.user?.id ? String(loan.user.id) : '', name: loan.name ?? '', lent_on: loan.lent_on ?? iso(new Date()), due_on: loan.due_on ?? '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => void (!loan.id && api('/me/relationships').then((l: any[]) => setFriends(l.filter((r) => r.status === 'friend').map((r) => r.user)), () => {})), []); // eslint-disable-line
  const set = (p: any) => setD({ ...d, ...p });
  const save = async () => {
    setBusy(true);
    const body = { item: d.item, user_id: d.user ? Number(d.user) : null, name: d.name, lent_on: d.lent_on, due_on: d.due_on || null };
    await api(loan.id ? `/me/loans/${loan.id}` : '/me/loans', { method: loan.id ? 'PUT' : 'POST', body }).then(onSaved, fail);
    setBusy(false);
  };
  return (
    <div className="vx-box col">
      <label>Ce que vous prêtez<input autoFocus maxLength={80} value={d.item} placeholder="Un livre, un objectif…" onChange={(e) => set({ item: e.target.value })} /></label>
      {loan.user ? <small className="hint">{`Prêté à ${displayName(loan.user)}`}</small> : <div className="vx-two">
        {!loan.id && <label>À qui<select value={d.user} onChange={(e) => set({ user: e.target.value })}><option value="">Une autre personne</option>{friends.map((u) => <option key={u.id} value={u.id} className="no-i18n">{displayName(u)}</option>)}</select></label>}
        {!d.user && <label>Son nom<input maxLength={60} value={d.name} onChange={(e) => set({ name: e.target.value })} /></label>}</div>}
      <div className="vx-two"><label>Prêté le<input type="date" value={d.lent_on} max={iso(new Date())} onChange={(e) => set({ lent_on: e.target.value })} /></label><label>Retour prévu (facultatif)<input type="date" value={d.due_on} min={d.lent_on} onChange={(e) => set({ due_on: e.target.value })} /></label></div>
      <div className="row"><span className="grow" /><button onClick={onClose}>Annuler</button><button className="primary" disabled={busy || !d.item.trim() || !d.lent_on || (!d.user && !d.name.trim())} onClick={() => void save()}>Enregistrer</button></div>
    </div>
  );
}
