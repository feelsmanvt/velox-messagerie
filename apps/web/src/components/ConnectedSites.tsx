import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { openExternal } from '../lib/external';
import { toast } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { dateTime, dayOf, DURATIONS, ERASURE, EventState, hostOf, ProfilePicker, ScopeSwitch, SCOPES, SiteLogo, Verified } from './IdentityUi';
import { Empty, Spinner } from './ui';

// Paramètres → Sites connectés (Zouplin Connect).

const fail = (e: any) => toast(e.message, 'error');

export default function ConnectedSites() {
  const [data, setData] = useState<any>(null);
  const [open, setOpen] = useState<number | null>(null);
  const load = () => api('/me/identity').then(setData).catch(fail);
  useEffect(() => void load(), []);
  if (open) return <SiteDetail id={open} onBack={() => { setOpen(null); void load(); }} />;
  if (!data) return <Spinner />;
  const active = data.sites.filter((s: any) => s.active);
  const past = data.sites.filter((s: any) => !s.active);

  const all = async () => {
    if (!(await uiConfirm(`Vous déconnecter de ${active.length} site(s) ? Chaque accès est retiré et chaque site est prévenu.`, { ok: 'Tout déconnecter', danger: true }))) return;
    try {
      await api('/me/identity/disconnect-all', { method: 'POST' });
      toast('Tous les accès sont retirés');
      void load();
    } catch (e) {
      fail(e);
    }
  };
  const row = (s: any) => (
    <div className="vi-item" key={s.id}>
      <SiteLogo app={s} />
      <div className="grow">
        <b translate="no">{s.name}</b> {s.status === 'deleted' ? <span className="badge">Supprimé</span> : <Verified app={s} />}
        <small>{s.active ? `${s.profile} · dernière connexion le ${dateTime(s.last_used)}${s.expires_at ? ` · expire le ${dayOf(s.expires_at)}` : ''}` : hostOf(s.website)}</small>
      </div>
      <button onClick={() => setOpen(s.id)}>{s.active ? 'Gérer' : 'Voir'}</button>
    </div>
  );
  return (
    <>
      <h3>Sites connectés</h3>
      <p className="hint">Les sites et applications où vous vous connectez avec Zouplin. Retirer un accès l'empêche de lire votre profil.</p>
      {active.length ? <div>{active.map(row)}</div> : <Empty icon={<Ic n="link2" />} title="Aucun site connecté" />}
      <div className="vi-box">
        <div className="row">
          <div className="grow"><b>Déconnexion globale</b><p className="hint">Retire tous les accès et demande à chaque site de fermer votre session.</p></div>
          <button className="vi-danger" disabled={!active.length} onClick={() => void all()}><Ic n="logout" /> Tout déconnecter</button>
        </div>
        {data.last_disconnect.length > 0 && (
          <div className="vi-answers">
            <p className="hint">Réponse des sites à celle du {dayOf(data.last_disconnect[0].at)}</p>
            {data.last_disconnect.map((e: any, i: number) => <span key={i}>{e.name} <EventState status={e.status} /></span>)}
          </div>
        )}
      </div>
      {past.length > 0 && <><h3>Accès retirés</h3><p className="hint">Vous pouvez encore leur demander de supprimer vos données.</p><div>{past.map(row)}</div></>}
      {data.erasures.length > 0 && (
        <>
          <h3>Demandes de suppression</h3>
          <div>
            {data.erasures.map((e: any) => (
              <div className="vi-item" key={e.ref}><div className="grow"><b translate="no">{e.name}</b><small>{e.ref} · {dayOf(e.at)}</small></div><span className={`badge ${ERASURE[e.status][1]}`}>{ERASURE[e.status][0]}</span></div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

const ACTIONS: Record<string, string> = {
  login: 'Connexion', consent: 'Accord donné', consent_changed: 'Accord modifié', revoked: 'Accès retiré', disconnect_all: 'Déconnexion globale', erasure_requested: 'Suppression demandée',
};
const dataName = (s: string) => (s === 'name' ? 'Nom' : s === 'picture' ? 'Photo' : SCOPES[s]?.[1] ?? s);

function SiteDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const [s, setS] = useState<any>(null);
  const [tab, setTab] = useState<'share' | 'data'>('share');
  const [form, setForm] = useState<{ scopes: string[]; profile_id: number | null; duration: string }>({ scopes: [], profile_id: null, duration: 'keep' });
  const [also, setAlso] = useState(false);
  const load = () => api(`/me/identity/sites/${id}`).then((r) => {
    setS(r);
    if (r.grant) setForm({ scopes: r.grant.scopes, profile_id: r.grant.profile_id, duration: 'keep' });
    else setTab('data');
  }).catch((e) => { fail(e); onBack(); });
  useEffect(() => void load(), [id]);
  if (!s) return <Spinner />;

  const run = async (f: () => Promise<any>, ok: string) => {
    try {
      await f();
      toast(ok);
      void load();
    } catch (e) {
      fail(e);
    }
  };
  const save = () => run(() => api(`/me/identity/sites/${id}`, { method: 'PATCH', body: { scopes: form.scopes, profile_id: form.profile_id, duration: form.duration === 'keep' ? null : form.duration } }), 'Accord enregistré');
  const revoke = async () => (await uiConfirm(`Retirer l'accès de ${s.name} ? Il garde les données déjà reçues.`, { ok: "Retirer l'accès", danger: true })) && run(() => api(`/me/identity/sites/${id}`, { method: 'DELETE' }), 'Accès retiré');
  const erase = async () => (await uiConfirm(`Demander à ${s.name} d'effacer vos données ?`, { ok: 'Demander' })) && run(() => api(`/me/identity/sites/${id}/erasure`, { body: { revoke: also && !!s.grant } }), 'Demande envoyée');
  const report = async () => {
    const reason = await uiPrompt(`Pourquoi signaler ${s.name} ?`, '', { ok: 'Signaler' });
    if (reason?.trim()) await run(() => api(`/me/identity/sites/${id}/report`, { body: { reason: reason.trim().slice(0, 190) } }), 'Signalement envoyé');
  };
  const e = s.erasure;
  const pending = e && !e.finished_at;

  return (
    <>
      <div className="row">
        <button className="icon-btn" aria-label="Retour" onClick={onBack}><Ic n="back" /></button>
        <SiteLogo app={s} />
        <div className="grow"><b translate="no">{s.name}</b> <Verified app={s} /><small className="hint">{hostOf(s.website)}</small></div>
        {s.status !== 'deleted' && <button onClick={() => void report()}><Ic n="flag" /> Signaler</button>}
      </div>
      <div className="vi-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'share'} className={tab === 'share' ? 'active' : ''} onClick={() => setTab('share')}>Partage et historique</button>
        <button role="tab" aria-selected={tab === 'data'} className={tab === 'data' ? 'active' : ''} onClick={() => setTab('data')}>Accès et données</button>
      </div>
      {tab === 'share' ? (
        <>
          {s.grant ? (
            <div className="vi-two">
              <div className="vi-sec">
                <h3>Informations partagées</h3>
                {s.grant.asked.length ? <div>{s.grant.asked.map((x: string) => (
                  <ScopeSwitch key={x} scope={x} checked={form.scopes.includes(x)} onChange={(v) => setForm({ ...form, scopes: v ? [...form.scopes, x] : form.scopes.filter((y) => y !== x) })} />
                ))}</div> : <p className="hint">Seulement le nom et la photo du profil.</p>}
              </div>
              <div className="vi-sec">
                <h3>Profil présenté</h3>
                <ProfilePicker profiles={s.profiles} value={form.profile_id} onChange={(p) => setForm({ ...form, profile_id: p })} />
                {form.profile_id !== s.grant.profile_id && <p className="hint">Changer de profil ferme votre session sur ce site.</p>}
                <label>Durée de l'accord
                  <select value={form.duration} onChange={(ev) => setForm({ ...form, duration: ev.target.value })}>
                    <option value="keep">{s.grant.expires_at ? `Inchangée : expire le ${dayOf(s.grant.expires_at)}` : "Inchangée : jusqu'à ce que je le retire"}</option>
                    {DURATIONS.map(([k, l]) => <option key={k} value={k}>{l}{k === 'forever' ? '' : ' à partir de maintenant'}</option>)}
                  </select>
                </label>
                <button className="primary" onClick={() => void save()}>Enregistrer</button>
              </div>
            </div>
          ) : <p className="hint">Ce site n'a plus accès à votre profil.</p>}
          <h3>Historique</h3>
          <div className="vi-scroll-x">
            <table className="vi-t">
              <thead><tr><th>Date</th><th>Action</th><th>Informations transmises</th></tr></thead>
              <tbody>{s.history.map((h: any, i: number) => (
                <tr key={i}><td>{dateTime(h.at)}</td><td>{ACTIONS[h.action] ?? h.action}</td><td>{h.action === 'login' ? h.data.map(dataName).join(', ') || 'Aucune lecture du profil' : h.data.map(dataName).join(', ')}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          <p className="hint">Ce sont deux actions séparées : l'une ne déclenche pas l'autre.</p>
          <div className="vi-two vi-tight">
            <div className="vi-box">
              <b><Ic n="logout" /> Retirer l'accès</b>
              <span className="hint">Le site ne peut plus lire votre profil et doit fermer votre session. Il garde les données déjà reçues.</span>
              <span className="grow" />
              <button className="vi-danger" disabled={!s.grant} onClick={() => void revoke()}>{s.grant ? "Retirer l'accès" : 'Accès déjà retiré'}</button>
            </div>
            <div className="vi-box">
              <b><Ic n="trash" /> Demander la suppression</b>
              {s.can_erase ? (
                <>
                  <span className="hint">Le site doit effacer les données déjà reçues.{s.grant && ' Votre accès reste ouvert : une nouvelle connexion les transmettrait de nouveau.'}</span>
                  {s.grant && <label className="vi-check"><input type="checkbox" checked={also} onChange={(ev) => setAlso(ev.target.checked)} /> Retirer aussi l'accès</label>}
                  <span className="grow" />
                  <button disabled={pending} onClick={() => void erase()}>{pending ? 'Une demande est en cours' : 'Demander la suppression'}</button>
                </>
              ) : <span className="hint">Ce site ne reçoit pas les demandes de Zouplin. Écrivez-lui depuis sa page de confidentialité.</span>}
            </div>
          </div>
          {e && <Tracking e={e} />}
          <p className="hint">Zouplin prouve l'envoi et la réponse. La suppression elle-même est déclarée par le site. <button className="link" onClick={() => openExternal(s.privacy_url)}>Page de confidentialité du site</button></p>
        </>
      )}
    </>
  );
}

function Tracking({ e }: { e: any }) {
  const ok = e.status === 'completed';
  const end: [IconName, string, string] = e.finished_at
    ? [ok ? 'badgeCheck' : 'x', ok ? 'Confirmée par le site' : e.status === 'partial' ? 'Suppression partielle' : e.status === 'refused' ? 'Refusée par le site' : 'Sans réponse du site', `${dateTime(e.finished_at)}${e.reason ? ` · ${e.reason}` : ''}`]
    : ['badgeCheck', 'Confirmée par le site', 'Vous recevrez une notification'];
  const steps: [IconName, string, string, boolean][] = [
    ['check', 'Envoyée', dateTime(e.created_at), true],
    ['check', 'Reçue par le site', e.received_at ? dateTime(e.received_at) : 'Pas encore de réponse', !!e.received_at],
    ['clock', 'Suppression en cours', e.finished_at ? '' : `Réponse attendue avant le ${dayOf(e.deadline)}`, !!e.finished_at || e.status === 'in_progress'],
    [end[0], end[1], end[2], !!e.finished_at],
  ];
  return (
    <>
      <div className="row"><h3 className="grow">Demande de suppression {e.ref}</h3><span className={`badge ${ERASURE[e.status][1]}`}>{ERASURE[e.status][0]}</span></div>
      <ol className="vi-steps">{steps.map(([ic, t, d, on]) => <li key={t} className={on ? 'on' : ''}><span className="vi-dot"><Ic n={ic} /></span><div><b>{t}</b>{d && <small>{d}</small>}</div></li>)}</ol>
    </>
  );
}
