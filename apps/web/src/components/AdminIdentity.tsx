import { FormEvent, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { toast } from '../lib/store';
import { Ic } from './Icon';
import { dateTime, dayOf, hostOf, SCOPES, SiteLogo, Verified } from './IdentityUi';
import { Empty } from './ui';

// Panel → Zouplin Connect : applications, connexions d'un compte, invitations, journal.
// Les signalements de sites sont dans « Signalements », avec les autres.

const fail = (e: any) => toast(e.message, 'error');
const AUDIT: Record<string, string> = {
  app_created: 'Application créée', app_updated: 'Application modifiée', app_deleted: 'Application supprimée', secret_rotated: 'Secret renouvelé',
  admin_app_verify: 'Application vérifiée', admin_app_unverify: 'Vérification retirée', admin_app_suspend: 'Application suspendue', admin_app_activate: 'Application réactivée', admin_app_delete: "Application supprimée par l'équipe",
  admin_user_viewed: "Connexions d'un compte consultées", admin_user_revoked: 'Compte déconnecté des sites', beta_invited: 'Compte invité', beta_removed: 'Invitation retirée',
};

export default function AdminIdentity() {
  const [tab, setTab] = useState<'apps' | 'user' | 'beta' | 'audit'>('apps');
  return (
    <>
      <h2>Zouplin Connect</h2>
      <div className="tabs">
        {([['apps', 'Applications'], ['user', 'Compte'], ['beta', 'Invitations'], ['audit', 'Journal']] as const).map(([k, l]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'apps' && <Apps />}
      {tab === 'user' && <Account />}
      {tab === 'beta' && <Beta />}
      {tab === 'audit' && <Journal />}
    </>
  );
}

function Apps() {
  const [list, setList] = useState<any[] | null>(null);
  const load = () => api('/admin/identity/apps').then(setList).catch(fail);
  useEffect(() => void load(), []);
  const act = async (a: any, action: string) => {
    let reason = '';
    if (action === 'suspend' || action === 'delete') {
      const r = await uiPrompt(action === 'suspend' ? `Motif de la suspension de ${a.name}, transmis au développeur` : `Supprimer ${a.name} ? Les accès sont coupés et les identifiants effacés. Indiquez le motif.`, '', { ok: action === 'suspend' ? 'Suspendre' : 'Supprimer', danger: true });
      if (!r?.trim()) return;
      reason = r.trim();
    }
    if (action === 'verify' && !(await uiConfirm(`Vérifier ${a.name} ? Contrôlez d'abord que ${hostOf(a.website)} et ses adresses de retour appartiennent bien à ce développeur.`, { ok: 'Vérifier' }))) return;
    try {
      await api(`/admin/identity/apps/${a.id}`, { method: 'PATCH', body: { action, reason } });
      void load();
    } catch (e) {
      fail(e);
    }
  };
  if (list && !list.length) return <Empty icon={<Ic n="appWindow" />} title="Aucune application" />;
  return (
    <>
      {list?.map((a) => (
        <div className="report-card" key={a.id}>
          <div className="row">
            <SiteLogo app={a} size={36} />
            <div className="grow"><b>{a.name}</b> <Verified app={a} /> {a.test_mode && <span className="badge">Mode test</span>} {a.reports > 0 && <span className="badge vi-bad">{a.reports} signalement(s)</span>}<small className="hint">{a.website} · par {a.owner ?? 'compte supprimé'} · {dayOf(a.created_at)} · {a.grants} accord(s)</small></div>
          </div>
          <small className="hint">Demande : {['Nom et photo', ...a.scopes.map((s: string) => SCOPES[s]?.[1] ?? s)].join(', ')}</small>
          <small className="hint">Retour : {a.redirects.join(', ')}</small>
          {a.status_reason && <small className="hint">Motif : {a.status_reason}</small>}
          <div className="row">
            <button onClick={() => void act(a, a.verified ? 'unverify' : 'verify')}>{a.verified ? 'Retirer la vérification' : 'Vérifier'}</button>
            <button onClick={() => void act(a, a.status === 'suspended' ? 'activate' : 'suspend')}>{a.status === 'suspended' ? 'Réactiver' : 'Suspendre'}</button>
            <span className="grow" />
            <button className="vi-danger" onClick={() => void act(a, 'delete')}><Ic n="trash" /> Supprimer</button>
          </div>
        </div>
      ))}
    </>
  );
}

function Account() {
  const [name, setName] = useState('');
  const [d, setD] = useState<any>(null);
  const find = (e?: FormEvent) => {
    e?.preventDefault();
    api(`/admin/identity/users/${encodeURIComponent(name.trim())}`).then(setD).catch((err) => { setD(null); fail(err); });
  };
  const cut = async () => {
    if (!(await uiConfirm(`Déconnecter ${d.username} de tous les sites ?`, { ok: 'Déconnecter', danger: true }))) return;
    await api(`/admin/identity/users/${encodeURIComponent(d.username)}`, { method: 'DELETE' }).catch(fail);
    find();
  };
  return (
    <>
      <form className="row" onSubmit={find}><input className="grow" placeholder="Pseudo exact du compte" value={name} onChange={(e) => setName(e.target.value)} /><button className="primary" disabled={!name.trim()}>Consulter</button></form>
      <p className="hint">Chaque consultation est inscrite au journal.</p>
      {d && !d.sites.length && <Empty icon={<Ic n="link2" />} title={`${d.username} n'est relié à aucun site`} />}
      {d?.sites.map((s: any, i: number) => <div className="vi-item" key={i}><div className="grow"><b>{s.name}</b><small>{hostOf(s.website)} · depuis le {dayOf(s.since)} · dernière connexion le {dateTime(s.last_used)} · {s.sessions} session(s) ouverte(s)</small></div></div>)}
      {d?.sites.length > 0 && <div className="row"><button className="vi-danger" onClick={() => void cut()}><Ic n="logout" /> Tout déconnecter</button></div>}
    </>
  );
}

function Beta() {
  const [d, setD] = useState<any>(null);
  const [name, setName] = useState('');
  useEffect(() => void api('/admin/identity/beta').then(setD).catch(fail), []);
  const set = (username: string, invited: boolean) => api('/admin/identity/beta', { body: { username, invited } }).then((r) => { setD(r); setName(''); }).catch(fail);
  return (
    <>
      <p className="hint">Bêta privée : seuls ces comptes voient Zouplin Connect et peuvent s'y connecter. Vous y avez toujours accès.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void set(name, true); }}><input className="grow" placeholder="Pseudo à inviter" value={name} onChange={(e) => setName(e.target.value)} /><button className="primary" disabled={!name.trim()}>Inviter</button></form>
      {d?.users.map((u: string) => <div className="vi-item" key={u}><b className="grow">{u}</b><button onClick={() => void set(u, false)}>Retirer</button></div>)}
    </>
  );
}

function Journal() {
  const [l, setL] = useState<any[] | null>(null);
  useEffect(() => void api('/admin/identity/audit').then(setL).catch(fail), []);
  if (l && !l.length) return <Empty icon={<Ic n="rules" />} title="Journal vide" />;
  return (
    <div className="vi-scroll-x"><table className="vi-t">
      <thead><tr><th>Date</th><th>Action</th><th>Application</th><th>Par</th><th>Détail</th></tr></thead>
      <tbody>{l?.map((x) => <tr key={x.id}><td>{dateTime(x.at)}</td><td>{AUDIT[x.action] ?? x.action}</td><td>{x.app ?? x.details.name ?? ''}</td><td>{x.actor ?? ''}</td><td>{x.details.reason ?? (x.details.user_id ? `Compte ${x.details.user_id}` : x.details.verification_lost ? 'Vérification perdue' : '')}</td></tr>)}</tbody>
    </table></div>
  );
}
