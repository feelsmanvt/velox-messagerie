import { useEffect, useState } from 'react';
import { api, uploadFile } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { toast } from '../lib/store';
import { Ic } from './Icon';
import { dateTime, dayOf, ERASURE, EventState, hostOf, SCOPES, SiteLogo, Verified } from './IdentityUi';
import { copy, Empty, Spinner, Toggle } from './ui';

// Paramètres → Zouplin Connect : espace développeur (bêta privée).

const fail = (e: any) => toast(e.message, 'error');
const DOC = '/docs/identity.html';

export default function IdentityDev() {
  const [apps, setApps] = useState<any[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState('');
  const load = () => api('/me/apps').then(setApps).catch((e) => { fail(e); setApps([]); });
  useEffect(() => void load(), []);
  if (open) return <AppDetail id={open} secret={secret} setSecret={setSecret} onBack={() => { setOpen(null); setSecret(''); void load(); }} />;
  if (!apps) return <Spinner />;
  return (
    <>
      <h3>Zouplin Connect</h3>
      <p className="hint">Ajoutez « Se connecter avec Zouplin » à votre site. Il reçoit un profil limité, jamais le mot de passe. <a href={DOC} target="_blank" rel="noreferrer">Documentation</a></p>
      {creating
        ? <NewApp onCancel={() => setCreating(false)} onDone={(a) => { setCreating(false); setSecret(a.secret); setOpen(a.id); }} />
        : <div className="row"><span className="grow" /><button className="primary" onClick={() => setCreating(true)}><Ic n="plus" /> Nouvelle application</button></div>}
      {!apps.length && !creating && <Empty icon={<Ic n="appWindow" />} title="Aucune application" />}
      <div>
        {apps.map((a) => (
          <div className="vi-item" key={a.id}>
            <SiteLogo app={a} />
            <div className="grow"><b translate="no">{a.name}</b> <Verified app={a} /> {a.test_mode && <span className="badge"><Ic n="flask" /> Mode test</span>}<small>{hostOf(a.website)}</small></div>
            <button onClick={() => setOpen(a.id)}>Régler</button>
          </div>
        ))}
      </div>
    </>
  );
}

function NewApp({ onDone, onCancel }: { onDone: (a: any) => void; onCancel: () => void }) {
  const [f, setF] = useState({ name: '', website: 'https://', privacy_url: 'https://', redirect: 'http://localhost:3000/retour' });
  const [busy, setBusy] = useState(false);
  const field = (k: keyof typeof f, label: string, hint?: string) => <label>{label}<input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} required />{hint && <small>{hint}</small>}</label>;
  return (
    <form className="vi-box" onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      api('/me/apps', { body: f }).then(onDone).catch(fail).finally(() => setBusy(false));
    }}>
      <b>Nouvelle application</b>
      {field('name', 'Nom du site')}
      {field('website', 'Adresse du site')}
      {field('privacy_url', 'Page de confidentialité')}
      {field('redirect', 'Adresse de retour', "Où Zouplin renvoie la personne. L'application commence en mode test : localhost est accepté.")}
      <div className="row"><button className="primary" disabled={busy}>Créer</button><button type="button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}

type DevTab = 'settings' | 'hooks' | 'test' | 'stats';

function AppDetail({ id, secret, setSecret, onBack }: { id: number; secret: string; setSecret: (s: string) => void; onBack: () => void }) {
  const [a, setA] = useState<any>(null);
  const [f, setF] = useState<any>(null);
  const [tab, setTab] = useState<DevTab>('settings');
  const [busy, setBusy] = useState(false);
  const take = (r: any) => {
    setA(r);
    setF({
      name: r.name, website: r.website, privacy_url: r.privacy_url, logo_url: r.logo_url, scopes: r.scopes, require_mfa: r.require_mfa, session_secs: r.session_secs,
      test_mode: r.test_mode, redirects: r.redirects, logout_url: r.logout_url ?? '', erasure_url: r.erasure_url ?? '',
    });
  };
  const load = () => api(`/me/apps/${id}`).then(take).catch((e) => { fail(e); onBack(); });
  useEffect(() => void load(), [id]);
  if (!a || !f) return <Spinner />;

  const run = async (g: () => Promise<any>, ok?: string) => {
    setBusy(true);
    try {
      await g();
      if (ok) toast(ok);
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const save = async (patch: any = {}) => {
    const next = { ...f, ...patch };
    const visible = next.name !== a.name || next.website !== a.website || next.privacy_url !== a.privacy_url || next.logo_url !== a.logo_url || JSON.stringify([...next.redirects].sort()) !== JSON.stringify(a.redirects);
    if (a.verified && visible && !(await uiConfirm('Ce changement retire le badge « Vérifié ». Continuer ?', { ok: 'Enregistrer' }))) return;
    await run(() => api(`/me/apps/${id}`, { method: 'PATCH', body: next }), 'Application enregistrée');
  };
  const rotate = async () => {
    if (!(await uiConfirm("Créer un nouveau secret ? L'ancien est refusé aussitôt : votre site ne pourra plus se connecter avant la mise à jour.", { ok: 'Renouveler', danger: true }))) return;
    await run(async () => setSecret((await api(`/me/apps/${id}/secret`, { method: 'POST' })).secret));
  };
  const remove = async () => {
    const typed = await uiPrompt(`Les personnes ne pourront plus se connecter avec Zouplin, et leurs identifiants sont effacés. Tapez « ${a.name} » pour confirmer.`, '', { ok: 'Supprimer', danger: true });
    if (typed === null) return;
    if (typed.trim() !== a.name) return toast('Le nom ne correspond pas', 'error');
    try {
      await api(`/me/apps/${id}`, { method: 'DELETE' });
      onBack();
    } catch (e) {
      fail(e);
    }
  };
  const logo = (file?: File) => file && void uploadFile(file, file.name).then((r) => setF({ ...f, logo_url: r.url })).catch(fail);
  const hook = (kind: 'logout' | 'erasure', label: string) => {
    const key = `${kind}_url`;
    const saved = (a[key] ?? '') === f[key].trim();
    return (
      <label>{label}
        <span className="row">
          <input className="grow" value={f[key]} placeholder={`https://${hostOf(a.website)}/velox/…`} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
          {saved && a[key] && (a[`${kind}_tested_at`] ? <span className="badge vi-ok"><Ic n="check" /> Testée</span> : <span className="badge vi-no">À tester</span>)}
          {saved ? <button type="button" disabled={busy || !a[key]} onClick={() => void run(() => api(`/me/apps/${id}/hooks/${kind}/test`, { method: 'POST' }), 'Adresse vérifiée et activée')}>Tester</button>
            : <button type="button" disabled={busy} onClick={() => void save()}>Enregistrer</button>}
        </span>
      </label>
    );
  };
  const answer = async (e: any, status: string) => {
    let reason: string | null = '';
    if (status !== 'completed') {
      reason = await uiPrompt('Motif transmis à la personne', '', { ok: 'Envoyer' });
      if (!reason?.trim()) return;
    } else if (!(await uiConfirm(`Confirmer que les données liées à ${e.ref} sont effacées ? Cette réponse est définitive.`, { ok: 'Confirmer' }))) return;
    await run(() => api(`/me/apps/${id}/erasures/${e.id}`, { body: { status, reason } }), 'Réponse envoyée');
  };

  return (
    <>
      <div className="row">
        <button className="icon-btn" aria-label="Retour" onClick={onBack}><Ic n="back" /></button>
        <SiteLogo app={a} />
        <div className="grow"><b translate="no">{a.name}</b> <Verified app={a} /> {a.test_mode && <span className="badge"><Ic n="flask" /> Mode test</span>}<small className="hint">{hostOf(a.website)}</small></div>
      </div>
      {a.status === 'suspended' && <div className="form-error">Application suspendue par l'équipe Zouplin : {a.status_reason}</div>}
      {secret && (
        <div className="notice">
          <b>Secret de l'application : copiez-le maintenant, il ne sera plus affiché.</b>
          <span className="row"><code className="grow vi-break">{secret}</code><button onClick={() => copy(secret)}><Ic n="copy" /> Copier</button></span>
          <span className="hint">Gardez-le sur votre serveur, jamais dans une page web ni dans un dépôt public.</span>
        </div>
      )}
      <div className="vi-tabs" role="tablist">
        {([['settings', 'Réglages'], ['hooks', 'Notifications'], ['test', 'Mode test'], ['stats', 'Statistiques']] as [DevTab, string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'settings' && (
        <>
          <div className="vi-two">
            <div className="vi-sec">
              <label>Nom<input value={f.name} maxLength={40} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
              <label>Site<input value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></label>
              <label>Page de confidentialité<input value={f.privacy_url} onChange={(e) => setF({ ...f, privacy_url: e.target.value })} /></label>
              <label>Logo<span className="row"><SiteLogo app={f} size={36} /><input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => logo(e.target.files?.[0])} /></span></label>
              <label>Identifiant de l'application<span className="row"><input className="grow" readOnly value={a.client_id} /><button type="button" className="icon-btn" aria-label="Copier l'identifiant" onClick={() => copy(a.client_id)}><Ic n="copy" /></button></span></label>
              <label>Secret<span className="row"><input className="grow" readOnly value={`Créé le ${dayOf(a.secret_created_at)}`} /><button type="button" onClick={() => void rotate()}><Ic n="retry" /> Renouveler</button></span></label>
            </div>
            <div className="vi-sec">
              <h3>Informations demandées</h3>
              <div className="vi-checks">
                <label className="vi-check"><input type="checkbox" checked disabled /> Nom et photo</label>
                {Object.entries(SCOPES).map(([k, [, l]]) => (
                  <label className="vi-check" key={k}><input type="checkbox" checked={f.scopes.includes(k)} onChange={(e) => setF({ ...f, scopes: e.target.checked ? [...f.scopes, k] : f.scopes.filter((x: string) => x !== k) })} /> {l}</label>
                ))}
              </div>
              <p className="hint">Demandez le minimum : chaque personne peut refuser le reste.</p>
              <Toggle checked={f.require_mfa} onChange={(v) => setF({ ...f, require_mfa: v })} label="Exiger la double authentification" />
              <label>Durée des sessions<select value={f.session_secs} onChange={(e) => setF({ ...f, session_secs: Number(e.target.value) })}>
                <option value={3600}>1 heure</option><option value={86400}>24 heures</option><option value={604800}>7 jours</option><option value={2592000}>30 jours</option>
              </select></label>
              <p className="hint">Jamais au-delà de l'accord donné par la personne.</p>
            </div>
          </div>
          <h3>Adresses de retour</h3>
          <p className="hint">Elles doivent correspondre exactement. HTTPS obligatoire, sauf localhost en mode test.</p>
          {f.redirects.map((r: string, i: number) => (
            <div className="row" key={i}>
              <input className="grow" aria-label={`Adresse de retour ${i + 1}`} value={r} onChange={(e) => setF({ ...f, redirects: f.redirects.map((x: string, j: number) => (j === i ? e.target.value : x)) })} />
              <button className="icon-btn" aria-label="Retirer cette adresse" disabled={f.redirects.length < 2} onClick={() => setF({ ...f, redirects: f.redirects.filter((_: string, j: number) => j !== i) })}><Ic n="trash" /></button>
            </div>
          ))}
          <div className="row"><button disabled={f.redirects.length >= 10} onClick={() => setF({ ...f, redirects: [...f.redirects, 'https://'] })}><Ic n="plus" /> Ajouter</button></div>
          <div className="row"><button className="primary" disabled={busy} onClick={() => void save()}>Enregistrer</button><span className="grow" /><button className="vi-danger" onClick={() => void remove()}><Ic n="trash" /> Supprimer l'application</button></div>
        </>
      )}

      {tab === 'hooks' && (
        <>
          <p className="hint">Zouplin prévient votre serveur quand une personne retire son accès ou demande la suppression de ses données.</p>
          {hook('logout', 'Fermeture de session')}
          {hook('erasure', 'Suppression des données')}
          <div className="vi-box"><b><Ic n="shieldCheck" /> À vérifier avant d'agir</b><span className="hint">La signature de Zouplin, votre identifiant d'application, la date (2 minutes au plus) et le numéro unique du message, à refuser s'il a déjà été reçu. Le bouton « Tester » contrôle ces points. <a href={DOC} target="_blank" rel="noreferrer">Voir les exemples</a></span></div>
          {a.erasures.length > 0 && (
            <>
              <h3>Suppressions à confirmer</h3>
              <div>{a.erasures.map((e: any) => (
                <div className="vi-item vi-wrap" key={e.id}>
                  <div className="grow"><b>{e.ref}</b> <span className={`badge ${ERASURE[e.status][1]}`}>{ERASURE[e.status][0]}</span><small>Personne <code className="vi-break">{e.sub}</code> · avant le {dayOf(e.deadline)}</small></div>
                  <button disabled={busy} onClick={() => void answer(e, 'refused')}>Refuser</button>
                  <button disabled={busy} onClick={() => void answer(e, 'partial')}>En partie</button>
                  <button className="primary" disabled={busy} onClick={() => void answer(e, 'completed')}>Confirmer</button>
                </div>
              ))}</div>
            </>
          )}
          <h3>Derniers envois</h3>
          {a.events.length ? (
            <div className="vi-scroll-x"><table className="vi-t">
              <thead><tr><th>Date</th><th>Événement</th><th>Essais</th><th>Réponse</th></tr></thead>
              <tbody>{a.events.map((e: any) => (
                <tr key={e.id}><td>{dateTime(e.at)}</td><td>{e.kind === 'erasure' ? (e.cause === 'reminder' ? 'Rappel de suppression' : 'Suppression demandée') : e.cause === 'global' ? 'Déconnexion globale' : 'Accès retiré'}</td><td>{e.attempts}</td><td><EventState status={e.status} /></td></tr>
              ))}</tbody>
            </table></div>
          ) : <p className="hint">Aucun envoi pour le moment.</p>}
        </>
      )}

      {tab === 'test' && (
        <>
          <Toggle checked={a.test_mode} onChange={(v) => void save({ test_mode: v })} label="Mode test" hint="Une fois activé, seuls les comptes de test peuvent se connecter, avec votre session de développeur, et localhost est accepté." />
          <div className="row"><h3 className="grow">Comptes de test</h3><button disabled={a.testers.length >= 10} onClick={async () => { const n = await uiPrompt('Nom du compte de test', '', { ok: 'Ajouter' }); if (n?.trim()) await run(() => api(`/me/apps/${id}/testers`, { body: { name: n.trim() } })); }}><Ic n="plus" /> Ajouter</button></div>
          <div>{a.testers.map((t: any) => (
            <div className="vi-item vi-wrap" key={t.id}>
              <Ic n="flask" />
              <div className="grow"><b translate="no">{t.name}</b><small>{t.suspended ? 'Compte bloqué : la connexion doit échouer' : t.profile.email}</small></div>
              {!t.suspended && <button disabled={busy} onClick={() => void run(() => api(`/me/apps/${id}/testers/${t.id}/revoke`, { method: 'POST' }), "Retrait d'accès envoyé")}>Retirer l'accès</button>}
              {!t.suspended && <button disabled={busy} onClick={() => void run(() => api(`/me/apps/${id}/testers/${t.id}/erase`, { method: 'POST' }), 'Demande de suppression envoyée')}>Demander la suppression</button>}
              <button className="icon-btn" aria-label={`Supprimer ${t.name}`} onClick={() => void run(() => api(`/me/apps/${id}/testers/${t.id}`, { method: 'DELETE' }))}><Ic n="trash" /></button>
            </div>
          ))}</div>
          <p className="hint">Ces personnes sont fictives. Lancez la connexion depuis votre site : Zouplin vous demande quel compte de test utiliser. Votre propre compte n'est jamais transmis.</p>
        </>
      )}

      {tab === 'stats' && (
        <>
          <h3>Sur 30 jours</h3>
          <div className="vi-num"><div><b>{a.stats.logins}</b>connexions</div><div><b>{a.stats.people}</b>personnes</div><div><b>{a.stats.grants}</b>accords actifs</div></div>
          <p className="hint">Des totaux seulement, sans la liste des personnes. Les essais ne sont pas comptés.</p>
        </>
      )}
    </>
  );
}
