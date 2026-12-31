import { HelpTeam } from './Ideas';
import { Ic } from './Icon';
import { uiConfirm, uiPrompt } from '../lib/dialog';
// Tableau de bord Owner. Aucune vue ne donne accès au contenu des conversations privées.
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { openModal, toast, useStore } from '../lib/store';
import { Avatar, Badge, Empty, fmtBytes, fmtDate, fmtDuration, Toggle } from './ui';
import { Medal, StaffBadge, STAFF_PRESETS } from './Badges';
import MailBroadcast from './MailBroadcast';

import { AdminGifts } from './Features';
import AdminIdentity from './AdminIdentity';
import { PauseAdmin } from './Security';
import { loc } from '../lib/i18n';

type Tab = 'help' | 'overview' | 'users' | 'pause' | 'staff' | 'supporters' | 'servers' | 'performance' | 'reports' | 'maintenance' | 'announcements' | 'versions' | 'mail' | 'security' | 'shop' | 'identity';

const TABS: [Tab, string][] = [
  ['overview', 'Vue d\'ensemble'],
  ['users', 'Utilisateurs'],
  ['pause', 'Comptes en pause'],
  ['staff', 'Grades'],
  ['supporters', 'Soutien'],
  ['shop', 'Boutique et cadeaux'],
  ['servers', 'Serveurs'],
  ['performance', 'Performances'],
  ['reports', 'Signalements'],
  ['help', 'Idées et bugs'],
  ['identity', 'Zouplin Connect'],
  ['maintenance', 'Maintenance'],
  ['announcements', 'Annonces'],
  ['versions', 'Versions'],
  ['mail', 'E-mails'],
  ['security', 'Sécurité'],
];

export default function AdminDashboard() {
  const [tab, setTab] = useState<Tab>('overview');
  const identityOn = !!useStore((s) => s.config)?.features?.identity;
  return (
    <div className="admin">
      <aside className="admin-nav">
        <h3><Ic n="crown" /> Administration</h3>
        {TABS.filter(([k]) => k !== 'identity' || identityOn).map(([k, l]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
        <p className="hint">Accès réservé à l'Owner. Les conversations privées restent chiffrées et inaccessibles.</p>
      </aside>
      <section className="admin-body">
        {tab === 'overview' && <Overview />}
        {tab === 'users' && <Users />}
        {tab === 'pause' && <PauseAdmin />}
        {tab === 'staff' && <StaffAdmin />}
        {tab === 'supporters' && <SupportersAdmin />}
        {tab === 'shop' && <AdminGifts />}
        {tab === 'servers' && <Servers />}
        {tab === 'performance' && <Performance />}
        {tab === 'reports' && <Reports />}
        {tab === 'help' && <HelpTeam />}
        {tab === 'identity' && <AdminIdentity />}
        {tab === 'maintenance' && <Maintenance />}
        {tab === 'announcements' && <Announcements />}
        {tab === 'versions' && <Versions />}
        {tab === 'mail' && <MailBroadcast />}
        {tab === 'security' && <Security />}
      </section>
    </div>
  );
}

function useLoad<T>(path: string, deps: unknown[] = [], every?: number): [T | null, () => void, string] {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<T>(path).then((d) => { setData(d); setErr(''); }).catch((e) => setErr(e.message));
  useEffect(() => {
    void load();
    if (!every) return;
    const t = setInterval(() => void load(), every);
    return () => clearInterval(t);
  }, deps);
  return [data, load, err];
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="stat">
      <small>{label}</small>
      <b>{value}</b>
      {sub && <small className="hint">{sub}</small>}
    </div>
  );
}

function Bars({ data, label }: { data: { day: string; count: number }[]; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.count));
  return (
    <div className="chart">
      <h4>{label}</h4>
      <div className="bars">
        {data.map((d) => (
          <div key={d.day} className="bar" title={`${new Date(d.day).toLocaleDateString(loc())} : ${d.count}`}>
            <span style={{ height: `${(d.count / max) * 100}%` }} />
          </div>
        ))}
        {!data.length && <small className="hint">Pas encore de données</small>}
      </div>
    </div>
  );
}

function Overview() {
  const [s] = useLoad<any>('/admin/stats', [], 15000);
  if (!s) return <p className="hint">Chargement…</p>;
  return (
    <>
      <h2>Vue d'ensemble</h2>
      <div className="stats">
        <Stat label="Utilisateurs" value={s.users_total} sub={`+${s.users_today} aujourd'hui · +${s.users_week} cette semaine`} />
        <Stat label="En ligne" value={s.online_users} sub={`${s.ws_connections} connexion(s) WebSocket`} />
        <Stat label="Messages" value={s.messages_total} sub={`${s.messages_24h} sur 24 h · ${s.messages_encrypted_share} % chiffrés`} />
        <Stat label="Serveurs" value={s.servers_total} sub={`${s.servers_public} public(s)`} />
        <Stat label="Conversations privées" value={s.dms_total + s.groups_total} sub={`${s.dms_total} DM · ${s.groups_total} groupes`} />
        <Stat label="Flammes actives" value={s.flames_active} sub={`record : ${s.flames_best} jours`} />
        <Stat label="Vocal" value={s.voice_participants} sub="participant(s) connecté(s)" />
        <Stat label="Signalements ouverts" value={s.reports_open} />
        <Stat label="Comptes bannis" value={s.banned_users} />
        <Stat label="2FA activée" value={s.twofa_users} sub={s.users_total ? `${Math.round((100 * s.twofa_users) / s.users_total)} % des comptes` : ''} />
        <Stat label="Disponibilité" value={fmtDuration(s.uptime_secs)} sub={`${s.messages_since_start} message(s) depuis le démarrage`} />
      </div>
      <div className="charts">
        <Bars data={s.signups_30d} label="Inscriptions (30 jours)" />
        <Bars data={s.messages_14d} label="Messages (14 jours)" />
      </div>
    </>
  );
}

function Users() {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  const [list, reload] = useLoad<any[]>(`/admin/users?q=${encodeURIComponent(debounced)}`, [debounced]);
  const [sel, setSel] = useState<number | null>(null);
  return (
    <>
      <h2>Utilisateurs</h2>
      <input autoComplete="off" placeholder="Rechercher par pseudo, e-mail ou #ID" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="admin-split">
        <table className="table">
          <thead><tr><th>ID</th><th>Pseudo</th><th>E-mail</th><th>Niv.</th><th>Messages</th><th>Boost</th><th>2FA</th><th>Statut</th></tr></thead>
          <tbody>
            {list?.map((u) => (
              <tr key={u.id} className={sel === u.id ? 'sel' : ''} onClick={() => setSel(u.id)}>
                <td>{u.id}</td><td>{u.username}</td><td>{u.email}</td><td>{u.level}</td><td>{u.messages_sent}</td>
                <td translate="no">{u.boost_server ?? '—'}</td>
                <td>{u.totp_enabled ? <Ic n="check" /> : '—'}</td>
                <td>{u.banned_until && new Date(u.banned_until) > new Date() ? <Badge color="var(--danger)">Banni</Badge> : 'Actif'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {sel && <UserDetail id={sel} onChange={reload} onDeleted={() => { setSel(null); reload(); }} />}
      </div>
    </>
  );
}

function UserDetail({ id, onChange, onDeleted }: { id: number; onChange: () => void; onDeleted: () => void }) {
  const [u, reload] = useLoad<any>(`/admin/users/${id}`, [id]);
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState('');
  if (!u) return <div className="admin-detail"><p className="hint">Chargement…</p></div>;
  const banned = u.banned_until && new Date(u.banned_until) > new Date();
  const act = async (fn: () => Promise<any>, msg: string) => {
    try {
      await fn();
      toast(msg);
      reload();
      onChange();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="admin-detail">
      <h3>{u.username} <small>#{u.id}</small></h3>
      <dl>
        <dt>E-mail</dt><dd>{u.email}</dd>
        <dt>Inscription</dt><dd>{fmtDate(u.created_at)}</dd>
        <dt>Présence</dt><dd>{u.presence}</dd>
        <dt>Niveau</dt><dd>{u.level} ({u.xp} XP)</dd>
        <dt>Messages</dt><dd>{u.messages_sent}</dd>
        <dt>Serveurs</dt><dd>{u.servers}</dd>
        <dt>Sessions actives</dt><dd>{u.active_sessions}</dd>
        <dt>2FA</dt><dd>{u.totp_enabled ? 'activée' : 'non'}</dd>
        <dt>Signalements reçus</dt><dd>{u.reports_against}</dd>
        <dt>Boost placé sur</dt><dd>{u.boost_server ? <span translate="no">{u.boost_server}</span> : 'aucun serveur'}</dd>
        {banned && <><dt>Banni jusqu'au</dt><dd>{new Date(u.banned_until).getFullYear() > 9000 ? 'définitivement' : new Date(u.banned_until).toLocaleString(loc())} — {u.ban_reason}</dd></>}
      </dl>
      <h4>Dernières connexions</h4>
      <ul className="compact-list">
        {u.recent_logins.map((l: any, i: number) => (
          <li key={i}>{l.success ? <Ic n="check" /> : <Ic n="x" />} {new Date(l.created_at).toLocaleString(loc())} · {l.client} · {l.device} · {l.ip}</li>
        ))}
      </ul>
      {!u.is_owner && (
        <>
          <h4>Sanctions</h4>
          {banned ? (
            <button onClick={() => act(() => api(`/admin/users/${id}/unban`, { body: {} }), 'Compte débanni')}>Lever le bannissement</button>
          ) : (
            <div className="col">
              <input placeholder="Motif (obligatoire)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <input placeholder="Durée en heures (vide = définitif)" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} />
              <button className="danger" disabled={!reason.trim()} onClick={async () => (await uiConfirm(`Bannir ${u.username} ? Il quittera tous les serveurs (sauf les siens) et ses messages seront masqués.`)) && act(() => api(`/admin/users/${id}/ban`, { body: { reason, hours: hours ? Number(hours) : null } }), 'Compte banni')}><Ic n="shield" /> Bannir</button>
            </div>
          )}
          <button onClick={() => act(() => api(`/admin/users/${id}/sessions`, { method: 'DELETE' }), 'Sessions révoquées')}>Déconnecter toutes les sessions</button>
          <h4>Pause</h4>
          <PauseAdmin key={u.id} user={u} />
          <h4>Supprimer le compte</h4>
          <p className="hint">Définitif : le compte et ses serveurs sont supprimés, le pseudo « {u.username} » et l’adresse e-mail redeviennent disponibles. Ses messages restent, signés « Utilisateur supprimé ».</p>
          <button className="danger" onClick={async () => {
            const typed = await uiPrompt(`Pour supprimer définitivement ${u.username}, tapez son pseudo :`);
            if (typed?.trim() !== u.username) { if (typed != null) toast('Pseudo différent : rien n’a été supprimé', 'error'); return; }
            try {
              await api(`/admin/users/${id}`, { method: 'DELETE' });
              toast(`Compte ${u.username} supprimé, pseudo disponible`);
              onDeleted();
            } catch (e: any) {
              toast(e.message, 'error');
            }
          }}><Ic n="trash" /> Supprimer le compte et libérer le pseudo</button>
        </>
      )}
      <h4>Grade de l'équipe</h4>
      <StaffPicker value={u.staff_role ?? ''} onSave={(role) => act(() => api(`/admin/users/${id}/staff`, { method: 'PUT', body: { role } }), role ? `Grade « ${role} » donné` : 'Grade retiré')} />
      <h4>Badge Soutien</h4>
      <p className="hint">Pour une personne qui a donné au projet. Aucun avantage.</p>
      {u.supporter
        ? <button className="danger" onClick={() => act(() => api(`/admin/supporters/${id}`, { method: 'DELETE' }), 'Badge Soutien retiré')}>Retirer le badge</button>
        : <button onClick={() => act(() => api('/admin/supporters', { body: { user: String(id) } }), 'Badge Soutien donné')}>Donner le badge</button>}
      <button onClick={() => openModal('profile', { userId: id })}>Voir le profil public</button>
    </div>
  );
}

/** Choix d'un grade : modèles (Support, Modérateur…) ou nom libre. */
function StaffPicker({ value, onSave }: { value: string; onSave: (role: string) => void }) {
  const preset = STAFF_PRESETS.includes(value) ? value : value ? '__autre' : '';
  const [sel, setSel] = useState(preset);
  const [custom, setCustom] = useState(preset === '__autre' ? value : '');
  useEffect(() => {
    const p = STAFF_PRESETS.includes(value) ? value : value ? '__autre' : '';
    setSel(p);
    setCustom(p === '__autre' ? value : '');
  }, [value]);
  const role = sel === '__autre' ? custom.trim() : sel;
  return (
    <div className="col">
      <div className="row wrap">
        <select value={sel} onChange={(e) => setSel(e.target.value)}>
          <option value="">Aucun grade</option>
          {STAFF_PRESETS.map((p) => <option key={p} value={p}>{p}</option>)}
          <option value="__autre">Autre…</option>
        </select>
        {sel === '__autre' && <input placeholder="Nom du grade" maxLength={24} value={custom} onChange={(e) => setCustom(e.target.value)} />}
        <button className="primary" disabled={role === value || (sel === '__autre' && !role)} onClick={() => onSave(role)}>Enregistrer</button>
      </div>
      {role && <small className="hint">Aperçu : <StaffBadge role={role} /></small>}
    </div>
  );
}

function StaffAdmin() {
  const [list, reload] = useLoad<any[]>('/admin/staff');
  const [who, setWho] = useState('');
  const give = async (user: string, role: string) => {
    try {
      await api('/admin/staff', { body: { user, role } });
      toast(role ? `Grade « ${role} » donné` : 'Grade retiré');
      setWho('');
      reload();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <>
      <h2>Grades de l'équipe</h2>
      <p className="hint">Le grade s'affiche à côté du nom (profil, messages, liste des membres), avec son icône. Pour l'ôter, choisissez « Aucun grade ».</p>
      <div className="card col">
        <input placeholder="Identifiant ou @pseudo (ex. 12 ou @testeur)" value={who} onChange={(e) => setWho(e.target.value)} />
        {who.trim() && <StaffPicker value="" onSave={(role) => void give(who, role)} />}
      </div>
      <h4>Membres de l'équipe ({list?.length ?? 0})</h4>
      {list?.length === 0 && <p className="hint">Personne n'a encore de grade.</p>}
      {list?.map((x) => (
        <div key={x.id} className="friend-row">
          <Avatar user={x} size={32} />
          <div className="session-info"><b>{x.display_name || x.username} <StaffBadge role={x.staff} /></b><small>@{x.username} · #{x.id}</small></div>
          <button onClick={() => void give(String(x.id), '')}>Retirer</button>
        </div>
      ))}
    </>
  );
}

/** Badge Soutien : un merci aux personnes qui ont donné, sans avantage. */
function SupportersAdmin() {
  const [list, reload] = useLoad<any[]>('/admin/supporters');
  const [who, setWho] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<any>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      setWho('');
      reload();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2><Medal art="soutien" size={22} /> Soutien</h2>
      <p className="hint">Un badge pour remercier les personnes qui ont donné de l'argent au projet. Il ne donne aucun avantage. Elles reçoivent aussi le rôle « Soutien » du serveur officiel.</p>
      <div className="card col">
        <input placeholder="Identifiant ou @pseudo (ex. 12 ou @testeur)" value={who} onChange={(e) => setWho(e.target.value)} />
        <button className="primary" disabled={!who.trim() || busy} onClick={() => void act(() => api('/admin/supporters', { body: { user: who } }), 'Badge Soutien donné')}>Donner le badge</button>
      </div>
      <h4>Personnes remerciées ({list?.length ?? 0})</h4>
      {list?.length === 0 && <p className="hint">Personne pour le moment.</p>}
      {list?.map((x) => (
        <div key={x.id} className="friend-row">
          <Avatar user={x} size={32} />
          <div className="session-info"><b>{x.display_name || x.username}</b><small>@{x.username} · depuis le {fmtDate(x.since)}</small></div>
          <button className="danger" disabled={busy} onClick={() => void act(() => api(`/admin/supporters/${x.id}`, { method: 'DELETE' }), 'Badge Soutien retiré')}>Retirer</button>
        </div>
      ))}
    </>
  );
}

function Servers() {
  const [list] = useLoad<any[]>('/admin/servers');
  return (
    <>
      <h2>Serveurs</h2>
      <table className="table">
        <thead><tr><th>ID</th><th>Nom</th><th>Propriétaire</th><th>Membres</th><th>Salons</th><th>Msg 24 h</th><th>Visibilité</th><th>Création</th></tr></thead>
        <tbody>
          {list?.map((s) => (
            <tr key={s.id}>
              <td>{s.id}</td><td>{s.name} {s.is_official && <Ic n="check" />}</td><td>{s.owner_username}</td><td>{s.member_count}</td><td>{s.channel_count}</td>
              <td>{s.messages_24h}</td><td>{s.is_public ? 'Public' : 'Privé'}</td><td>{fmtDate(s.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Gauge({ label, pct, text }: { label: string; pct: number; text: string }) {
  return (
    <div className="gauge">
      <small>{label}</small>
      <div className="gauge-bar"><span style={{ width: `${Math.min(100, pct)}%` }} className={pct > 85 ? 'hot' : pct > 60 ? 'warm' : ''} /></div>
      <small>{text}</small>
    </div>
  );
}

function Performance() {
  const [p, , err] = useLoad<any>('/admin/performance', [], 5000);
  if (err) return <div className="form-error">{err}</div>;
  if (!p) return <p className="hint">Mesure en cours…</p>;
  const memPct = (100 * p.system.memory_used) / p.system.memory_total;
  return (
    <>
      <h2>Performances <small className="hint">(actualisé toutes les 5 s)</small></h2>
      <div className="stats">
        <Gauge label={`CPU (${p.system.cpu_count} cœurs)`} pct={p.system.cpu_percent} text={`${p.system.cpu_percent.toFixed(1)} %`} />
        <Gauge label="Mémoire système" pct={memPct} text={`${fmtBytes(p.system.memory_used)} / ${fmtBytes(p.system.memory_total)}`} />
        <Stat label="Mémoire du serveur Zouplin" value={fmtBytes(p.system.process_memory)} />
        <Stat label="Disponibilité" value={fmtDuration(p.uptime_secs)} sub={p.system.os} />
        <Stat label="WebSocket" value={p.websocket.connections} sub={`${p.websocket.online_users} utilisateur(s) en ligne`} />
        <Stat label="Vocal" value={p.voice.participants} sub="participant(s)" />
        <Stat label="SFU" value={p.voice.sfu_enabled ? p.voice.sfu_participants : 'désactivé'} sub={p.voice.sfu_enabled ? `relayé(s) · UDP ${p.voice.sfu_udp_port}` : 'repli pair-à-pair'} />
        <Stat label="Web Push" value={p.push_subscriptions ?? 0} sub="appareil(s) abonné(s)" />
      </div>
      <h3>PostgreSQL</h3>
      {p.postgres.status === 'ok' ? (
        <div className="stats">
          <Stat label="Statut" value="Opérationnel" sub={p.postgres.version.split(',')[0]} />
          <Stat label="Latence" value={`${p.postgres.latency_ms.toFixed(1)} ms`} />
          <Stat label="Taille de la base" value={fmtBytes(p.postgres.database_size)} />
          <Stat label="Connexions" value={p.postgres.connections} sub={`pool : ${p.postgres.pool_size} (${p.postgres.pool_idle} libres)`} />
        </div>
      ) : (
        <div className="form-error">Base de données injoignable : {p.postgres.error}</div>
      )}
    </>
  );
}

function Reports() {
  const [status, setStatus] = useState('open');
  const [list, reload] = useLoad<any[]>(`/admin/reports${status ? `?status=${status}` : ''}`, [status]);
  useEffect(() => {
    const h = () => reload();
    window.addEventListener('velox:admin-report', h);
    return () => window.removeEventListener('velox:admin-report', h);
  }, [status]);
  const set = async (id: number, s: string) => {
    await api(`/admin/reports/${id}`, { method: 'PATCH', body: { status: s } }).catch((e) => toast(e.message, 'error'));
    reload();
  };
  return (
    <>
      <h2>Signalements</h2>
      <div className="tabs">
        {[['open', 'Ouverts'], ['reviewing', 'En cours'], ['resolved', 'Résolus'], ['rejected', 'Rejetés'], ['', 'Tous']].map(([k, l]) => (
          <button key={k} className={status === k ? 'active' : ''} onClick={() => setStatus(k)}>{l}</button>
        ))}
      </div>
      {list && !list.length && <Empty icon={<Ic n="inbox" />} title="Aucun signalement" />}
      {list?.map((r) => (
        <div key={r.id} className="report-card">
          <div className="row">
            <Badge>{r.target_type}</Badge> <b>{r.target_label ?? r.target_id}</b>
            <span className="grow" />
            <small>par {r.reporter ?? 'compte supprimé'} · {new Date(r.created_at).toLocaleString(loc())}</small>
          </div>
          <p><b>{r.reason}</b>{r.details && ` — ${r.details}`}</p>
          <div className="row">
            <small>Statut : {r.status}</small>
            <span className="grow" />
            {r.target_type === 'review' && r.target_label && r.status !== 'resolved' && <button className="danger" onClick={async () => { if (!(await uiConfirm('Retirer cet avis ? Son auteur est prévenu.'))) return; await api(`/reviews/${r.target_id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error')); await set(r.id, 'resolved'); }}>Retirer l'avis</button>}
            {r.status !== 'reviewing' && <button onClick={() => void set(r.id, 'reviewing')}>Prendre en charge</button>}
            {r.status !== 'resolved' && <button className="primary" onClick={() => void set(r.id, 'resolved')}>Résolu</button>}
            {r.status !== 'rejected' && <button onClick={() => void set(r.id, 'rejected')}>Rejeter</button>}
          </div>
        </div>
      ))}
    </>
  );
}

function Maintenance() {
  const [m, reload] = useLoad<any>('/admin/maintenance');
  const [msg, setMsg] = useState('');
  useEffect(() => setMsg(m?.message ?? ''), [m]);
  if (!m) return null;
  const save = async (enabled: boolean) => {
    if (enabled && !(await uiConfirm('Activer la maintenance ? Tous les utilisateurs (sauf vous) seront bloqués.'))) return;
    await api('/admin/maintenance', { method: 'PUT', body: { enabled, message: msg } }).catch((e) => toast(e.message, 'error'));
    reload();
  };
  return (
    <>
      <h2>Mode maintenance</h2>
      <p>État actuel : {m.enabled ? <Badge color="var(--danger)">ACTIVÉ</Badge> : <Badge color="var(--ok)">Désactivé</Badge>}</p>
      <label>Message affiché aux utilisateurs<textarea rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Zouplin est en cours de maintenance, retour très bientôt !" /></label>
      <div className="row">
        {m.enabled ? (
          <>
            <button onClick={() => void save(true)}>Mettre à jour le message</button>
            <button className="primary" onClick={() => void save(false)}>Désactiver la maintenance</button>
          </>
        ) : (
          <button className="danger" onClick={() => void save(true)}>Activer la maintenance</button>
        )}
      </div>
      <p className="hint">L'Owner garde l'accès complet pendant la maintenance.</p>
    </>
  );
}

function Announcements() {
  const [list, reload] = useLoad<any[]>('/admin/announcements');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [level, setLevel] = useState('info');
  const publish = async () => {
    try {
      await api('/admin/announcements', { body: { title, body, level } });
      setTitle('');
      setBody('');
      reload();
      toast('Annonce diffusée');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <>
      <h2>Annonces globales</h2>
      <div className="col card">
        <input placeholder="Titre" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea rows={3} placeholder="Contenu (Markdown)" value={body} onChange={(e) => setBody(e.target.value)} />
        <div className="row">
          <select value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="info">Information</option>
            <option value="warning">Avertissement</option>
            <option value="critical">Critique</option>
          </select>
          <button className="primary" disabled={!title.trim() || !body.trim()} onClick={() => void publish()}><Ic n="megaphone" /> Diffuser</button>
        </div>
      </div>
      {list?.map((a) => (
        <div key={a.id} className={`report-card ann-${a.level}`}>
          <div className="row">
            <b>{a.title}</b> <Badge>{a.level}</Badge>
            <span className="grow" />
            <small>{new Date(a.created_at).toLocaleString(loc())}</small>
            {a.active ? <button onClick={async () => { await api(`/admin/announcements/${a.id}`, { method: 'DELETE' }); reload(); }}>Terminer</button> : <small className="hint">terminée</small>}
          </div>
          <p>{a.body}</p>
        </div>
      ))}
    </>
  );
}

function Versions() {
  const [v, reload] = useLoad<any>('/admin/versions');
  const [draft, setDraft] = useState<any>(null);
  useEffect(() => setDraft(v), [v]);
  if (!draft) return null;
  const set = (p: string, k: string, val: string) => setDraft({ ...draft, [p]: { ...draft[p], [k]: val } });
  const save = async () => {
    try {
      await api('/admin/versions', { method: 'PUT', body: draft });
      toast('Versions publiées');
      reload();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <>
      <h2>Versions des clients</h2>
      <p className="hint">Si la version d'un client est inférieure à la version minimale, une mise à jour obligatoire est demandée.</p>
      <table className="table">
        <thead><tr><th>Plateforme</th><th>Version actuelle</th><th>Version minimale</th><th>Lien de téléchargement</th></tr></thead>
        <tbody>
          {['web', 'windows', 'linux', 'android'].map((p) => (
            <tr key={p}>
              <td>{{ web: 'Web', windows: 'Windows', linux: 'Linux', android: 'Android' }[p]}</td>
              <td><input value={draft[p]?.current ?? ''} onChange={(e) => set(p, 'current', e.target.value)} /></td>
              <td><input value={draft[p]?.minimum ?? ''} onChange={(e) => set(p, 'minimum', e.target.value)} /></td>
              <td><input value={draft[p]?.url ?? ''} onChange={(e) => set(p, 'url', e.target.value)} placeholder="https://…" /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="primary" onClick={() => void save()}>Publier</button>
    </>
  );
}

function Security() {
  const [list] = useLoad<any[]>('/admin/security-events', [], 20000);
  const [kind, setKind] = useState('');
  const kinds = [...new Set(list?.map((e) => e.kind) ?? [])];
  const icons: Record<string, React.ReactNode> = { login_failed: <Ic n="x" />, login_locked: <Ic n="lock" />, spam_blocked: <Ic n="alert" />, phishing_blocked: <Ic n="link" />, admin_ban: <Ic n="shield" />, admin_unban: <Ic n="unlock" />, login_success: <Ic n="check" />, mfa_failed: <Ic n="lock" /> };
  return (
    <>
      <h2>Journal de sécurité</h2>
      <select value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="">Tous les événements</option>
        {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
      </select>
      <table className="table">
        <thead><tr><th>Date</th><th>Type</th><th>Utilisateur</th><th>IP</th><th>Détails</th></tr></thead>
        <tbody>
          {list?.filter((e) => !kind || e.kind === kind).map((e) => (
            <tr key={e.id}>
              <td>{new Date(e.created_at).toLocaleString(loc())}</td>
              <td>{icons[e.kind] ?? '•'} {e.kind}</td>
              <td>{e.user_id ?? '—'}</td>
              <td className="mono">{e.ip}</td>
              <td className="mono small">{JSON.stringify(e.details)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export { useStore, Toggle };
