// Paramètres du serveur → Invitations → Statistiques.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { displayName } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { Avatar, Spinner } from './ui';

const stayed = (x: any) => `${x.stayed} resté${x.stayed > 1 ? 's' : ''} sur ${x.joins}`;

export function InviteStats({ serverId }: { serverId: number }) {
  const [days, setDays] = useState(30);
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    let on = true;
    api(`/servers/${serverId}/invite-stats?days=${days}`).then((r) => on && setD(r), (e) => on && setError(e.message));
    return () => { on = false; };
  }, [serverId, days]);
  if (error) return <p className="hint">{error}</p>;
  if (!d) return <Spinner />;
  const other: [string, IconName, string][] = [['public', 'globe', 'Page publique et Découvrir'], ['short', 'link', 'Lien court du serveur']];
  return (
    <div className="col invite-stats">
      <div className="row"><span className="hint grow">Qui a invité qui, et qui est resté.</span>
        <select aria-label="Période" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>7 derniers jours</option><option value={30}>30 derniers jours</option><option value={90}>90 derniers jours</option><option value={0}>Depuis le début</option></select>
      </div>
      <div className="inv-tiles">
        <div><b>{d.total.joins}</b><small>arrivée{d.total.joins > 1 ? 's' : ''}</small></div>
        <div><b>{d.total.stayed}</b><small>toujours là</small></div>
        <div title="Parmi les personnes arrivées il y a plus de 7 jours"><b>{d.total.week == null ? '–' : `${d.total.week} %`}</b><small>restés après 7 jours</small></div>
      </div>
      {!d.total.joins && <p className="hint">Aucune arrivée sur cette période.</p>}
      {d.people.map((p: any, i: number) => (
        <div key={p.user?.id ?? i} className="inv-person">
          <button className="vx-line" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
            <Avatar user={p.user} size={34} />
            <span><b>{p.user ? displayName(p.user) : 'Compte ou lien supprimé'}</b><small>{p.links} lien{p.links > 1 ? 's' : ''}</small></span>
            <i className="inv-bar"><i style={{ width: `${(p.stayed / Math.max(1, p.joins)) * 100}%` }} /></i>
            <em>{stayed(p)}</em>
            <Ic n={open === i ? 'down' : 'right'} />
          </button>
          {open === i && <ul>{p.codes.map((c: any) => <li key={c.code}><span className="mono">{c.code}</span><small>{stayed(c)}</small></li>)}</ul>}
        </div>
      ))}
      {other.map(([k, icon, label]) => d.other[k] && <div key={k} className="vx-line"><Ic n={icon} /><span><b>{label}</b></span><em>{stayed(d.other[k])}</em></div>)}
      <small className="hint">Compté à partir de l'activation de cette mise à jour. Visible par les personnes qui peuvent gérer le serveur.</small>
    </div>
  );
}
