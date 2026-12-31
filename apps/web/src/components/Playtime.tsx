// Temps de jeu (Paramètres → Temps de jeu) et heures montrées aux amis sur le profil.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { loc } from '../lib/i18n';
import { hours, setCounting } from '../lib/playtime';
import { toast } from '../lib/store';
import { Ic } from './Icon';
import { Spinner, Toggle } from './ui';

const fail = (e: any) => toast(e.message, 'error');
const at = (d: string) => new Date(`${d}T12:00:00`);
const monthName = (d: string) => { const s = at(d).toLocaleDateString(loc(), { month: 'long', year: 'numeric' }); return s[0].toUpperCase() + s.slice(1); };

function last(d: string) {
  const n = Math.round((new Date(new Date().toDateString()).getTime() - new Date(at(d).toDateString()).getTime()) / 86400_000);
  if (n <= 0) return "Dernière partie aujourd'hui";
  if (n === 1) return 'Dernière partie hier';
  return `Dernière partie le ${at(d).toLocaleDateString(loc(), { day: 'numeric', month: 'long' })}`;
}

export function PlaytimeTab() {
  const [d, setD] = useState<any>(null);
  const got = (x: any) => { setD(x); setCounting(x.enabled); };
  useEffect(() => void api('/me/playtime').then(got, fail), []);
  if (!d) return <Spinner />;
  const set = (p: any) => void api('/me/playtime', { method: 'PUT', body: { enabled: d.enabled, friends: d.friends, warn_minutes: d.warn_minutes, ...p } }).then(got, fail);
  const months: string[] = [...new Set([d.month, ...d.months])].sort().reverse();
  const top = d.games[0]?.seconds || 1;
  return (
    <div className="col">
      <div className="row"><h3 className="grow">Temps de jeu</h3>{months.length > 1 && <select className="no-i18n" aria-label="Mois" value={d.month} onChange={(e) => void api(`/me/playtime?month=${e.target.value}`).then(got, fail)}>{months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select>}</div>
      <Toggle checked={d.enabled} onChange={(enabled) => set({ enabled })} label="Compter mon temps de jeu" hint="Avec l'application PC, quand l'activité de jeu est reconnue." />
      {(d.enabled || d.games.length > 0) && <>
        <div className="inv-tiles"><div><b className="no-i18n">{hours(d.total)}</b><small>ce mois-ci</small></div><div><b className="no-i18n">{hours(d.per_day)}</b><small>par jour en moyenne</small></div><div><b>{d.games.length}</b><small>{d.games.length > 1 ? 'jeux' : 'jeu'}</small></div></div>
        {!d.games.length && <p className="hint">Aucune partie comptée ce mois-ci.</p>}
        {d.games.map((g: any) => <div key={g.name} className="vx-line game-time"><Ic n="game" /><span><b translate="no">{g.name}</b><span className="inv-bar"><i style={{ width: `${Math.max(2, (g.seconds / top) * 100)}%` }} /></span><small>{last(g.last)}</small></span><b className="no-i18n">{hours(g.seconds)}</b></div>)}
        <div className="vx-two"><label>Qui peut le voir<select value={d.friends ? 'f' : ''} onChange={(e) => set({ friends: !!e.target.value })}><option value="">Moi uniquement</option><option value="f">Mes amis</option></select></label>
          <label>Me prévenir après<select value={d.warn_minutes} onChange={(e) => set({ warn_minutes: Number(e.target.value) })}><option value={0}>Jamais</option>{[60, 120, 180, 240, 360].map((m) => <option key={m} value={m}>{`${m / 60} h par jour`}</option>)}</select></label></div>
      </>}
      <div className="row"><small className="hint grow">Effacé tout seul après 12 mois.</small>{d.months.length > 0 && <button className="danger" onClick={async () => { if (await uiConfirm('Effacer tout votre temps de jeu ? Il ne pourra pas être retrouvé.', { danger: true, ok: 'Tout effacer' })) void api('/me/playtime', { method: 'DELETE' }).then(got, fail); }}>Tout effacer</button>}</div>
    </div>
  );
}

export function FriendPlaytime({ userId }: { userId: number }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => { let live = true; void api(`/users/${userId}/playtime`).then((x) => live && setD(x), () => {}); return () => { live = false; }; }, [userId]);
  if (!d?.games?.length) return null;
  return <><h4>Temps de jeu ce mois-ci</h4>{d.games.slice(0, 5).map((g: any) => <div key={g.name} className="row"><Ic n="game" /><span className="grow" translate="no">{g.name}</span><b className="no-i18n">{hours(g.seconds)}</b></div>)}</>;
}
