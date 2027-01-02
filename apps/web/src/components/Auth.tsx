import { Ic } from './Icon';
import { PasswordInput } from './PasswordInput';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, ApiError, clientKind, setToken } from '../lib/api';
import { borrow } from '../lib/borrow';
import { adoptKey, dropStaleKeys, setupKeys } from '../lib/crypto';
import { loginWithPasskey, passkeysSupported } from '../lib/passkey';
import { useStore } from '../lib/store';
import { currentLang } from '../lib/i18n';
import { forgetReferral, pendingReferral } from '../lib/social';
import { savedAccounts, type SavedAccount } from '../lib/accounts';
import { switchAccount } from '../lib/session';
import { QrLogin } from './Devices';
import { PwnedNote } from './Security';
import { Avatar, Toggle, useNarrow } from './ui';
import { askAppearance } from './Welcome';
import { LegalLink, LegalLinks } from './Legal';

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, o: any) => string; reset: (id?: string) => void; remove: (id: string) => void };
  }
}

function Turnstile({ siteKey, onToken }: { siteKey: string; onToken: (t: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id: string | undefined;
    let cancelled = false;
    const render = () => {
      if (cancelled || !ref.current || !window.turnstile) return;
      id = window.turnstile.render(ref.current, {
        sitekey: siteKey,
        theme: 'dark',
        language: currentLang(),
        callback: (t: string) => onToken(t),
        'expired-callback': () => onToken(''),
        'error-callback': () => onToken(''),
      });
    };
    if (window.turnstile) render();
    else {
      let s = document.getElementById('cf-turnstile') as HTMLScriptElement | null;
      if (!s) {
        s = document.createElement('script');
        s.id = 'cf-turnstile';
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        s.async = true;
        document.head.appendChild(s);
      }
      s.addEventListener('load', render);
    }
    return () => {
      cancelled = true;
      if (id && window.turnstile) window.turnstile.remove(id);
    };
  }, [siteKey, onToken]);
  return <div ref={ref} className="turnstile" />;
}

/** Lien d'inscription (bouton « Rejoindre Zouplin » de Discord) : …/?inscription ouvre l'onglet Inscription. */
function wantsSignup(): boolean {
  return /[?&](inscription|register|signup)\b/i.test(location.search) || /^#\/?(inscription|register|signup)$/i.test(location.hash);
}

/** `onPick` : choix d'un compte enregistré sans ouvrir la messagerie (page « Se connecter avec Zouplin »). */
export default function Auth({ onAuthed, onPick }: { onAuthed: () => void; onPick?: (a: SavedAccount) => void }) {
  const config = useStore((s) => s.config);
  const [ageOk, setAgeOk] = useState(false);
  const [termsOk, setTermsOk] = useState(false);
  const [mode, setMode] = useState<'login' | 'register' | 'mfa'>(wantsSignup() || pendingReferral() ? 'register' : 'login');
  // Lien de parrainage : le nom de la personne qui invite s'affiche au-dessus du formulaire.
  const [referral] = useState(pendingReferral);
  const [sponsor, setSponsor] = useState<any>(null);
  useEffect(() => { if (referral) void api(`/referral/${referral}`).then(setSponsor).catch(() => {}); }, [referral]);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [captcha, setCaptcha] = useState('');
  const [ticket, setTicket] = useState('');
  // Étape « code » : application 2FA, code de connexion reçu par e-mail, ou vérification de l'adresse.
  const [step, setStep] = useState<{ method: 'totp' | 'email' | 'verify'; email?: string; sent?: boolean }>({ method: 'totp' });
  const [info, setInfo] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pwRef = useRef('');

  // Config toujours fraîche à l'affichage : une page ouverte depuis longtemps garderait
  // sinon une ancienne clé Turnstile.
  useEffect(() => {
    api<any>('/config').then((c) => useStore.setState({ config: c })).catch(() => {});
  }, []);

  const [lent, setLent] = useState(false);
  const lentRef = useRef(false);
  lentRef.current = lent;
  const open = async (token: string) => { if (lentRef.current) await borrow(token); else setToken(token); };

  const finish = async (res: { token: string; user: any }) => {
    await open(res.token);
    // Nouveau compte : l'application s'ouvre sur le choix de l'apparence.
    if (mode === 'register' || step.method === 'verify') askAppearance();
    try {
      // Clé d'accès puis code reçu par mail : sans mot de passe, on ne touche pas aux clés existantes.
      if (pwRef.current) await setupKeys(res.user.id, pwRef.current);
      else await dropStaleKeys(res.user.id);
    } catch (e) {
      console.warn('Initialisation E2EE', e);
    }
    pwRef.current = '';
    onAuthed();
  };

  // Clé d'accès : l'empreinte ne donne pas le mot de passe. S'il manque la clé des messages privés sur
  // cet appareil, Zouplin la demande ensuite, une seule fois.
  const passkey = async () => {
    setError('');
    setBusy(true);
    try {
      pwRef.current = '';
      const res = await loginWithPasskey();
      if (res.mfa_required) { toCodeStep(res); setBusy(false); return; }
      await open(res.token);
      await dropStaleKeys(res.user.id).catch(() => {});
      onAuthed();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur inattendue');
      setBusy(false);
    }
  };

  // QR code accepté sur le téléphone : la clé des messages privés arrive avec la session.
  const fromPhone = async (res: any, key: ArrayBuffer | null) => {
    try {
      await open(res.token);
      if (!(key && (await adoptKey(res.user.id, key)))) await dropStaleKeys(res.user.id);
    } catch (e) { console.warn('Clé reçue du téléphone', e); }
    onAuthed();
  };

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  // Réponse du serveur qui demande un code : on passe à l'étape de saisie.
  const toCodeStep = (res: any) => {
    setTicket(res.ticket);
    setCode('');
    setStep({ method: res.email_verify_required ? 'verify' : res.method === 'email' ? 'email' : 'totp', email: res.email, sent: res.sent });
    if (res.send_error) setError(res.send_error);
    if (res.email) setCooldown(60);
    setMode('mfa');
  };

  const resend = async () => {
    setError('');
    setInfo('');
    try {
      await api('/auth/login/resend', { body: { ticket } });
      setInfo('Nouveau code envoyé.');
      setCooldown(60);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Erreur inattendue');
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setBusy(true);
    try {
      if (mode === 'register') {
        pwRef.current = password;
        const res = await api('/auth/register', { body: { username, email, password, password_confirm: confirm, captcha_token: captcha, referral: referral || undefined, age_ok: ageOk, terms_ok: termsOk } });
        forgetReferral();
        if (res.email_verify_required) toCodeStep(res);
        else await finish(res);
      } else if (mode === 'login') {
        pwRef.current = password;
        const res = await api('/auth/login', { body: { login, password } });
        if (res.mfa_required || res.email_verify_required) toCodeStep(res);
        else await finish(res);
      } else {
        const res = await api('/auth/login/mfa', { body: { ticket, code } });
        if (res.mfa_required) toCodeStep(res);
        else await finish(res);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Erreur inattendue');
      if (mode === 'register' && window.turnstile) {
        window.turnstile.reset();
        setCaptcha('');
      }
    } finally {
      setBusy(false);
    }
  };

  const siteKey: string = config?.turnstile_site_key ?? '';
  const pwOk = password.length >= 8 && /\p{L}/u.test(password) && /[^\p{L}]/u.test(password);

  const narrow = useNarrow();
  const withQr = mode === 'login' && !narrow && clientKind() !== 'android';

  return (
    <div className="auth-page">
      <div className="auth-glow" />
      <form className={`auth-card ${withQr ? 'with-qr' : ''}`} onSubmit={submit}>
        <div className="brand">
          <img src="/logo.svg" alt="" width={44} height={44} />
          <div>
            <h1>Zouplin</h1>
            <p>Communiquez librement. Rapidement. En toute confidentialité.</p>
          </div>
        </div>

        {mode !== 'mfa' && savedAccounts().length > 0 && (
          <div className="saved-accounts">
            <small>Comptes enregistrés sur cet appareil</small>
            {savedAccounts().map((a) => (
              <button type="button" key={a.id} className="saved-account" onClick={() => (onPick ? onPick(a) : void switchAccount(a.id))}>
                <Avatar user={a as any} size={28} noFrame />
                <span translate="no">{a.display_name || a.username}</span>
                <Ic n="right" />
              </button>
            ))}
          </div>
        )}

        {mode !== 'mfa' && (
          <div className="tabs">
            <button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Connexion</button>
            <button type="button" className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>Inscription</button>
          </div>
        )}

        {mode === 'login' && (
          <>
            <label>Pseudo ou adresse e-mail<input autoFocus value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" required /></label>
            <label>Mot de passe<PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
          </>
        )}

        {mode === 'register' && (
          <>
            {sponsor && <div className="vx-line"><Avatar user={{ id: 0, username: sponsor.name, avatar_url: sponsor.avatar_url } as any} size={34} /><span><b>{sponsor.name} vous invite sur Zouplin</b><small>Créez votre compte pour commencer.</small></span></div>}
            <label>Pseudo<input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required minLength={3} maxLength={32} pattern="[A-Za-z0-9]{3,32}" title="3 à 32 caractères : lettres et chiffres uniquement, sans caractère spécial" /></label>
            <label>Adresse e-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required /></label>
            <label>Mot de passe<PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required minLength={8} /></label>
            <div className={`pw-meter ${password ? (pwOk ? 'ok' : 'weak') : ''}`}>{password && (pwOk ? 'Mot de passe valide' : '8 caractères minimum, lettres et chiffres/symboles')}</div>
            <PwnedNote password={password} />
            <label>Confirmation du mot de passe<PasswordInput value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required /></label>
            {confirm && confirm !== password && <div className="field-error">Les mots de passe ne correspondent pas</div>}
            {siteKey ? <Turnstile siteKey={siteKey} onToken={setCaptcha} /> : <div className="hint">Captcha désactivé (développement)</div>}
            <label className="check-line"><input type="checkbox" checked={ageOk} onChange={(e) => setAgeOk(e.target.checked)} required /><span>J'ai 15 ans ou plus.</span></label>
            <label className="check-line"><input type="checkbox" checked={termsOk} onChange={(e) => setTermsOk(e.target.checked)} required /><span>J'accepte les <LegalLink page="conditions">conditions d'utilisation</LegalLink> et j'ai lu la <LegalLink page="confidentialite">politique de confidentialité</LegalLink>.</span></label>
            <p className="hint">
              {config?.features?.email
                ? 'Un code à 6 chiffres vous sera envoyé par e-mail pour confirmer votre adresse. '
                : 'Votre compte est actif immédiatement. '}
              Vos conversations privées sont chiffrées de bout en bout grâce à une clé protégée par votre mot de passe.
            </p>
          </>
        )}

        {mode === 'mfa' && (
          <>
            <div className="code-step-head">
              <span className="code-step-icon"><Ic n={step.method === 'totp' ? 'shield' : 'mail'} /></span>
              <h2>{step.method === 'verify' ? 'Vérifiez votre adresse e-mail' : step.method === 'email' ? 'Code de connexion' : 'Double authentification'}</h2>
            </div>
            <p className="hint">
              {step.method === 'totp'
                ? "Saisissez le code à 6 chiffres de votre application d'authentification, ou un code de secours."
                : step.sent === false
                  ? <>L'e-mail n'a pas pu partir vers <b>{step.email}</b>. Demandez un nouveau code.</>
                  : <>Un code à 6 chiffres vient d'être envoyé à <b>{step.email}</b>. Il expire dans 15 minutes. Pensez à regarder dans les spams.</>}
            </p>
            <label>Code<input autoFocus value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="123 456" maxLength={step.method === 'totp' ? 20 : 7} required /></label>
            {step.method !== 'totp' && (
              <button type="button" className="link" disabled={cooldown > 0} onClick={() => void resend()}>
                {cooldown > 0 ? `Renvoyer le code (${cooldown} s)` : 'Renvoyer le code'}
              </button>
            )}
            {info && <div className="hint ok-text">{info}</div>}
            <button type="button" className="link" onClick={() => { setMode('login'); setError(''); setInfo(''); }}><Ic n="right" style={{ transform: 'rotate(180deg)' }} /> Retour</button>
          </>
        )}

        {error && <div className="form-error">{error}</div>}
        <button className="primary big" disabled={busy || (mode === 'register' && ((!!siteKey && !captcha) || password !== confirm || !ageOk || !termsOk))}>
          {busy ? 'Patientez…' : mode === 'register' ? 'Créer mon compte' : mode === 'mfa' ? (step.method === 'verify' ? 'Confirmer mon adresse' : 'Vérifier') : 'Se connecter'}
        </button>
        {mode === 'login' && clientKind() === 'web' && !narrow && <Toggle checked={lent} onChange={setLent} label="Ordinateur prêté" hint="Déconnexion après 1 heure, rien n'est gardé ici." />}
        {mode === 'login' && passkeysSupported() && (
          <>
            <div className="auth-or"><span>ou</span></div>
            <button type="button" className="big passkey-btn" disabled={busy} onClick={() => void passkey()}><Ic n="fingerprint" /> Empreinte, visage ou code de l'appareil</button>
          </>
        )}
        {withQr && <QrLogin onLogin={(r, k) => void fromPhone(r, k)} />}
        {mode !== 'mfa' && <LegalLinks />}
      </form>
    </div>
  );
}

export function UnlockKeys({ onDone }: { onDone: () => void }) {
  const me = useStore((s) => s.me);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-backdrop">
      <form
        className="modal"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr('');
          try {
            // déchiffrement local uniquement : en cas d'échec, l'identité existante n'est jamais remplacée
            await setupKeys(me!.id, pw, true);
            onDone();
          } catch (e) {
            setErr(e instanceof Error ? e.message : 'Échec du déverrouillage');
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="modal-head"><h2><Ic n="lock" /> Dernière étape sur cet appareil</h2></div>
        <div className="modal-body">
          <p>Vous êtes connecté. Pour lire vos messages privés ici, entrez votre mot de passe une seule fois.</p>
          <label>Mot de passe<PasswordInput autoFocus value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          {passkeysSupported() && <small className="muted">Ensuite, votre empreinte ou votre visage suffira sur cet appareil.</small>}
          {err && <div className="form-error">{err}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onDone}>Plus tard</button>
          <button className="primary" disabled={busy}>Lire mes messages</button>
        </div>
      </form>
    </div>
  );
}
