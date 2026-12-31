import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { t } from '../lib/i18n';
import { api, setToken } from '../lib/api';
import { uiPrompt } from '../lib/dialog';
import { loadConfig } from '../lib/session';
import Auth from './Auth';
import { Ic } from './Icon';
import { DURATIONS, hostOf, ProfilePicker, ScopeSwitch, SiteLogo, Verified } from './IdentityUi';
import { Spinner } from './ui';

// Page `/oauth/authorize` : « Se connecter avec Zouplin ». Elle remplace toute l'application : ni conversations,
// ni passerelle temps réel, ni clés de chiffrement déverrouillées.

export const isAuthorizePage = () => location.pathname.replace(/\/$/, '') === '/oauth/authorize';

/** Paramètres du site. Un paramètre présent deux fois est refusé : Zouplin et le site pourraient le lire différemment. */
function readParams(): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(location.search)) {
    if (k in out) return null;
    out[k] = v;
  }
  return out;
}

export default function Authorize() {
  const params = useMemo(readParams, []);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [login, setLogin] = useState(false);

  const load = useCallback(async () => {
    setLogin(false);
    if (!params) return setError({ code: 'identity_blocked', message: 'La demande contient deux fois le même paramètre' });
    try {
      const r = await api('/oauth/prepare', { body: params });
      if (r.redirect) return location.replace(r.redirect);
      setError(null);
      setData(r);
      setLogin(!!r.login);
    } catch (e: any) {
      setError({ code: e.code, message: e.message });
    }
  }, [params]);

  useEffect(() => {
    document.title = t('Se connecter avec Zouplin');
    void loadConfig().then(load);
  }, [load]);

  let view;
  if (error) view = <Blocked error={error} params={params} />;
  else if (!data) view = <div className="splash"><img src="/logo.svg" width={64} height={64} alt="" /><Spinner /></div>;
  else if (login)
    view = (
      <div className="vi-login">
        <div className="vi-login-for"><SiteLogo app={data.app} size={28} /> <span>Connectez-vous pour continuer vers <b translate="no">{data.app.name}</b> ({hostOf(data.app.website)})</span></div>
        <Auth onAuthed={() => void load()} onPick={(a) => { setToken(a.token); void load(); }} />
      </div>
    );
  else view = <Consent data={data} params={params!} onError={setError} onSwitch={() => setLogin(true)} />;
  return view;
}

function Blocked({ error, params }: { error: { code: string; message: string }; params: Record<string, string> | null }) {
  const blocked = error.code === 'identity_blocked';
  return (
    <main className="vi-page">
      <div className="vi-card vi-narrow">
        <span className="vi-big-icon"><Ic n="alert" /></span>
        <div>
          <h1>{blocked ? 'Cette demande a été bloquée' : 'Connexion impossible'}</h1>
          <p>{error.message}.</p>
        </div>
        <div className="vi-box">
          <span className="hint">Aucune information n'a été transmise.</span>
          {params?.redirect_uri && <code>{params.redirect_uri.slice(0, 200)}</code>}
        </div>
        <div className="row"><a className="vi-link-btn" href="/">Revenir à Zouplin</a></div>
        <p className="hint">Vous êtes le développeur ? Vérifiez les réglages de votre application dans Paramètres, Zouplin Connect.</p>
      </div>
    </main>
  );
}

function Consent({ data, params, onError, onSwitch }: { data: any; params: Record<string, string>; onError: (e: any) => void; onSwitch: () => void }) {
  const { app } = data;
  const [edit, setEdit] = useState(!data.known);
  const [profile, setProfile] = useState<number | null>(data.profile_id ?? data.profiles[0].id);
  // Rien n'est coché d'avance. Seules les informations déjà accordées à ce site le restent.
  const [scopes, setScopes] = useState<string[]>(data.optional.filter((s: string) => data.granted.includes(s)));
  const [duration, setDuration] = useState('forever');
  const [tester, setTester] = useState<number | null>(data.testers[0]?.id ?? null);
  const [step, setStep] = useState<'consent' | 'check'>('consent');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');

  const send = async (allow: boolean) => {
    setBusy(true);
    setErr('');
    try {
      const r = await api('/oauth/decide', { body: { params, allow, keep: !edit, profile_id: profile, scopes, duration, code, password, tester: app.test_mode ? tester : null } });
      location.replace(r.redirect);
    } catch (e: any) {
      if (e.code === 'identity_blocked') onError({ code: e.code, message: e.message });
      setErr(e.message);
      setBusy(false);
    }
  };
  const next = (e: FormEvent) => {
    e.preventDefault();
    if (step === 'consent' && (data.mfa !== 'none' || data.password)) return setStep('check');
    void send(true);
  };
  const report = async () => {
    const reason = await uiPrompt(`Pourquoi signaler ${app.name} ?`, '', { ok: 'Signaler' });
    if (!reason?.trim()) return;
    try {
      await api(`/me/identity/sites/${app.id}/report`, { body: { reason: reason.trim().slice(0, 190) } });
      setInfo('Signalement envoyé. Merci !');
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const pair = <div className="vi-pair"><SiteLogo app={app} size={48} /><Ic n="switch" /><img src="/logo.svg" width={48} height={48} alt="Zouplin" /></div>;

  if (step === 'check')
    return (
      <main className="vi-page">
        <form className="vi-card vi-narrow" onSubmit={next}>
          {pair}
          <div>
            <h1>Confirmez que c'est bien vous</h1>
            <p className="hint">
              {data.mfa === 'setup'
                ? `${app.name} exige la double authentification, et elle n'est pas active sur votre compte.`
                : data.mfa === 'code' ? `${app.name} exige une double authentification récente.` : `${app.name} demande de confirmer votre mot de passe.`}
            </p>
          </div>
          {data.mfa === 'setup'
            ? <p>Activez-la dans Zouplin : Paramètres, Compte & sécurité. Puis recommencez depuis le site.</p>
            : (
              <>
                {data.password && <label>Mot de passe Zouplin<input type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>}
                {data.mfa === 'code' && <label>Code de votre application, ou code de secours<input className="vi-otp" autoFocus={!data.password} inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} required /></label>}
              </>
            )}
          {err && <div className="form-error" role="alert">{err}</div>}
          <div className="row">
            <button type="button" className="big" onClick={() => { setStep('consent'); setErr(''); }}>Retour</button>
            {data.mfa !== 'setup' && <button className="primary big grow" disabled={busy}>{busy ? 'Patientez…' : 'Continuer'}</button>}
          </div>
          <div className="vi-box"><span className="hint">Le site saura seulement que la vérification a réussi. Il ne reçoit ni le mot de passe ni le code.</span></div>
        </form>
      </main>
    );

  return (
    <main className="vi-page">
      <form className={`vi-card ${edit && !app.test_mode ? '' : 'vi-narrow'}`} onSubmit={next}>
        <header className="vi-head">
          {pair}
          <div className="grow">
            <h1>Se connecter à {app.name}</h1>
            <p className="hint">{hostOf(app.website)} <Verified app={app} /> {app.test_mode && <span className="badge"><Ic n="flask" /> Mode test</span>}</p>
          </div>
          <div className="vi-who hint">@{data.username}<button type="button" className="link" onClick={onSwitch}>Changer de compte</button></div>
        </header>

        {app.test_mode ? (
          <>
            <div className="vi-sec">
              <h3>Compte de test</h3>
              <p className="hint">Votre propre compte n'est jamais transmis pendant un essai.</p>
              {data.testers.map((t: any) => (
                <label className="vi-prof" key={t.id}>
                  <input type="radio" name="vi-tester" checked={tester === t.id} onChange={() => setTester(t.id)} />
                  <Ic n="flask" /><span className="grow"><b translate="no">{t.name}</b>{t.suspended && <small className="hint">Suspendu : la connexion doit échouer</small>}</span><span className="vi-tick"><Ic n="check" /></span>
                </label>
              ))}
            </div>
            <Choices data={data} scopes={scopes} setScopes={setScopes} />
          </>
        ) : !edit ? (
          <div className="vi-box">
            <span>Vous avez déjà autorisé ce site{data.granted.length ? '' : ' à connaître votre nom et votre photo'}.</span>
            <button type="button" className="link" onClick={() => setEdit(true)}>Voir ou modifier ce qui est partagé</button>
          </div>
        ) : (
          <div className="vi-two">
            <div className="col">
              <div className="vi-sec"><h3>Profil à présenter</h3><ProfilePicker profiles={data.profiles} value={profile} onChange={setProfile} /></div>
              <div className="vi-sec"><h3>Toujours transmis</h3><p className="hint">Le nom et la photo de ce profil, avec un identifiant créé pour ce site seulement.</p></div>
              <div className="vi-box"><b><Ic n="lock" /> Jamais transmis</b><span className="hint">Mot de passe, messages, amis, serveurs et adresse IP.</span></div>
              <label>Durée de l'accord<select value={duration} onChange={(e) => setDuration(e.target.value)}>{DURATIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            </div>
            <Choices data={data} scopes={scopes} setScopes={setScopes} />
          </div>
        )}

        {err && <div className="form-error" role="alert">{err}</div>}
        {info && <div className="hint ok-text" role="status">{info}</div>}
        <footer className="vi-actions">
          <button type="button" className="link" onClick={() => void report()}><Ic n="flag" /> Signaler ce site</button>
          <a className="hint" href={app.privacy_url} target="_blank" rel="noreferrer">Confidentialité du site</a>
          <span className="grow" />
          <button type="button" className="big" disabled={busy} onClick={() => void send(false)}>Refuser</button>
          <button className="primary big" disabled={busy || (app.test_mode && !tester)}>{busy ? 'Patientez…' : edit ? 'Autoriser et continuer' : 'Continuer'}</button>
        </footer>
      </form>
    </main>
  );
}

function Choices({ data, scopes, setScopes }: { data: any; scopes: string[]; setScopes: (s: string[]) => void }) {
  if (!data.optional.length) return <div className="vi-sec"><h3>À vous de choisir</h3><p className="hint">Ce site ne demande aucune information facultative.</p></div>;
  return (
    <div className="vi-sec">
      <h3>À vous de choisir</h3>
      <p className="hint">{data.app.name} demande aussi ces informations. La connexion marche sans elles.</p>
      <div>
        {data.optional.map((s: string) => (
          <ScopeSwitch key={s} scope={s} checked={scopes.includes(s)} hint={data.app.test_mode ? undefined : s === 'email' ? data.email : s === 'username' ? `@${data.username}, le même sur tous les sites` : undefined}
            onChange={(v) => setScopes(v ? [...scopes, s] : scopes.filter((x) => x !== s))} />
        ))}
      </div>
    </div>
  );
}

