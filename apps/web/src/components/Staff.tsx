// Administration → Grades : choix d'un grade avec ses droits, nom libre à cocher, comparaison des modèles.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { Right } from '../lib/staff';
import { toast } from '../lib/store';
import { Medal, StaffBadge, staffArt } from './Badges';
import { Ic, type IconName } from './Icon';
import { Avatar, Spinner } from './ui';

type Table = { rights: Right[]; presets: { name: string; rights: Right[] }[] };

const LABELS: Record<Exclude<Right, 'pause_any'>, [IconName, string, string]> = {
  pause: ['ban', 'Mettre un compte en pause', 'Pauses'],
  unpause: ['retry', 'Remettre un compte en service', 'Remises en service'],
  pause_chat: ['message', 'Répondre aux comptes en pause', 'Réponses'],
  reports: ['flag', 'Traiter les signalements', 'Signalements'],
  reviews: ['star', 'Retirer un avis sur un serveur', 'Avis'],
  idea_comments: ['comment', 'Supprimer un commentaire sur une idée', 'Commentaires'],
  ideas: ['bulb', 'Accepter ou refuser une idée', 'Idées'],
  bugs: ['bug', 'Gérer les bugs signalés', 'Bugs'],
  translations: ['translate', 'Relire les traductions', 'Traductions'],
  automations: ['bot', "Relire les modèles d'automatisation", 'Automatisations'],
};
/** Limite d'un droit, selon que le grade agit ou non sur toutes les pauses. */
const limit = (r: Right, any: boolean) => (r === 'pause' ? (any ? 'Sans limite' : '30 jours maximum') : r === 'unpause' ? (any ? 'Tous les comptes' : 'Ses propres pauses') : '');

let cache: Table | null = null;
function useTable() {
  const [t, setT] = useState(cache);
  useEffect(() => { if (!cache) void api<Table>('/admin/staff/rights').then((r) => { cache = r; setT(r); }, (e) => toast(e.message, 'error')); }, []);
  return t;
}
const find = (t: Table, role: string) => t.presets.find((p) => staffArt(p.name) === staffArt(role) && staffArt(role) !== 'grade');

/** Grade d'une personne : les modèles montrent leurs droits, un nom libre se coche droit par droit. */
export function StaffEditor({ role, ticked, onSave, onCancel }: { role: string; ticked: Right[]; onSave: (role: string, rights: Right[]) => void; onCancel?: () => void }) {
  const t = useTable();
  const [sel, setSel] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [rights, setRights] = useState<Right[]>([]);
  useEffect(() => {
    if (!t) return;
    const p = find(t, role);
    setSel(p ? p.name : role ? '' : null);
    setName(p ? '' : role);
    setRights(ticked);
  }, [t, role, ticked.join()]);
  if (!t) return <Spinner />;
  const preset = sel ? t.presets.find((p) => p.name === sel) : undefined;
  const label = preset?.name ?? name.trim();
  const same = label === role && (!!preset || [...rights].sort().join() === [...ticked].sort().join());
  return (
    <>
      <div className="staff-pick" role="group" aria-label="Grade">
        {t.presets.map((p) => <button key={p.name} aria-pressed={sel === p.name} onClick={() => setSel(p.name)}><Medal art={staffArt(p.name)} size={16} /> {p.name}</button>)}
        <button aria-pressed={sel === ''} onClick={() => setSel('')}><Medal art="grade" size={16} /> Nom libre</button>
      </div>
      {sel === '' && <input placeholder="Nom du grade" aria-label="Nom du grade" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} />}
      {sel !== null && (
        <div className="card col staff-rights">
          <div className="row wrap"><b>Droits de ce grade</b>{label && <StaffBadge role={label} />}</div>
          {!preset && <small className="hint">Aucun droit au départ : activez seulement ce qui est utile.</small>}
          {preset && !preset.rights.length && <small className="hint">Ce grade est un badge, sans aucun droit.</small>}
          <div>{t.rights.map((r) => {
            const [icon, text] = LABELS[r as Exclude<Right, 'pause_any'>];
            const on = (preset?.rights ?? rights).includes(r);
            const note = limit(r, !!preset?.rights.includes('pause_any'));
            const inside = <><Ic n={icon} /><span>{text}</span>{note && (on || !preset) && <small>{note}</small>}</>;
            return preset
              ? <div key={r} className={`staff-right ${on ? '' : 'off'}`}>{inside}<Ic n={on ? 'check' : 'minus'} /><span className="sr-only">{on ? 'Oui' : 'Non'}</span></div>
              : <label key={r} className="staff-right">{inside}<input type="checkbox" className="switch" checked={on} onChange={(e) => setRights(e.target.checked ? [...rights, r] : rights.filter((x) => x !== r))} /></label>;
          })}</div>
        </div>
      )}
      <div className="row wrap end">
        {role && <button className="danger" onClick={() => onSave('', [])}>Retirer le grade</button>}
        {onCancel && <button onClick={onCancel}>Annuler</button>}
        <button className="primary" disabled={sel === null || !label || same} onClick={() => onSave(label, preset ? [] : rights)}>{role ? 'Enregistrer' : 'Donner ce grade'}</button>
      </div>
    </>
  );
}

function Compare({ onBack }: { onBack: () => void }) {
  const t = useTable();
  if (!t) return <Spinner />;
  return (
    <>
      <div className="row"><button className="icon-btn" title="Retour" aria-label="Retour" onClick={onBack}><Ic n="back" /></button><h2>Comparer les grades</h2></div>
      <div className="card staff-table"><table>
        <thead><tr><th scope="col"><span className="sr-only">Droit</span></th>{t.presets.map((p) => <th key={p.name} scope="col"><Medal art={staffArt(p.name)} size={24} /><span>{p.name}</span></th>)}</tr></thead>
        <tbody>{t.rights.map((r) => (
          <tr key={r}><th scope="row">{LABELS[r as Exclude<Right, 'pause_any'>][1]}</th>{t.presets.map((p) => {
            const note = limit(r, p.rights.includes('pause_any'));
            return <td key={p.name}>{!p.rights.includes(r) ? <><Ic n="minus" className="off" /><span className="sr-only">Non</span></> : note ? <small>{note}</small> : <><Ic n="check" /><span className="sr-only">Oui</span></>}</td>;
          })}</tr>
        ))}</tbody>
      </table></div>
      <p className="hint">Bannir, supprimer un compte, donner un grade et les autres pages de l'Administration restent réservés à l'Owner. Personne dans l'équipe ne peut mettre en pause un autre membre de l'équipe.</p>
    </>
  );
}

export function StaffAdmin() {
  const t = useTable();
  const [list, setList] = useState<any[] | null>(null);
  const [who, setWho] = useState('');
  const [pick, setPick] = useState<any>(null);
  const [compare, setCompare] = useState(false);
  const fail = (e: any) => toast(e.message, 'error');
  const load = () => void api<any[]>('/admin/staff').then(setList, fail);
  useEffect(load, []);
  const open = async () => {
    const q = who.trim().replace(/^[@#]/, '').toLowerCase();
    try {
      const found = await api<any[]>(`/admin/users?q=${encodeURIComponent(q)}`);
      const u = found.find((x) => String(x.id) === q) ?? found.find((x) => x.username.toLowerCase() === q);
      if (!u) return toast('Aucun compte avec cet identifiant ou ce @', 'error');
      setPick(list?.find((x) => x.id === u.id) ?? u);
    } catch (e) { fail(e); }
  };
  const give = (role: string, rights: Right[]) => void api('/admin/staff', { body: { user: String(pick.id), role, rights } })
    .then(() => { toast(role ? `Grade « ${role} » donné` : 'Grade retiré'); setPick(null); setWho(''); load(); }, fail);
  const sum = (x: any): string[] => {
    const rights: Right[] = (t && find(t, x.staff)?.rights) ?? x.ticked;
    return rights.filter((r) => r !== 'pause_any').map((r) => LABELS[r as Exclude<Right, 'pause_any'>][2]);
  };
  if (compare) return <Compare onBack={() => setCompare(false)} />;
  return (
    <>
      <h2>Grades de l'équipe</h2>
      {pick ? (
        <>
          <div className="friend-row static"><Avatar user={pick} size={36} /><div className="session-info"><b translate="no">{pick.display_name || pick.username}</b><small translate="no">@{pick.username}</small></div><button onClick={() => setPick(null)}>Changer</button></div>
          <StaffEditor key={pick.id} role={pick.staff ?? ''} ticked={pick.ticked ?? []} onSave={give} onCancel={() => setPick(null)} />
        </>
      ) : (
        <>
          <p className="hint">Le grade s'affiche à côté du nom. Il donne seulement les droits listés ici, jamais l'accès à cette page.</p>
          <form className="row" onSubmit={(e) => { e.preventDefault(); void open(); }}>
            <input className="grow" placeholder="Identifiant ou @pseudo" aria-label="Identifiant ou @pseudo" value={who} onChange={(e) => setWho(e.target.value)} />
            <button className="primary" disabled={!who.trim()}>Choisir un grade</button>
          </form>
          <div className="row wrap"><h4 className="grow">Membres de l'équipe ({list?.length ?? 0})</h4><button onClick={() => setCompare(true)}><Ic n="table" /> Comparer les grades</button></div>
          {list?.length === 0 && <p className="hint">Personne n'a encore de grade.</p>}
          <div>{list?.map((x) => {
            const s = sum(x);
            return (
              <div key={x.id} className="friend-row static staff-member">
                <Avatar user={x} size={36} />
                <div className="session-info"><b><span translate="no">{x.display_name || x.username}</span> <StaffBadge role={x.staff} /></b>
                  <small>{s.length === t?.rights.length ? "Tous les droits de l'équipe" : s.length ? s.map((l, i) => <span key={l}>{i > 0 && ', '}<span>{l}</span></span>) : 'Badge seulement'}</small></div>
                <button onClick={() => setPick(x)}>Modifier</button>
              </div>
            );
          })}</div>
        </>
      )}
    </>
  );
}
