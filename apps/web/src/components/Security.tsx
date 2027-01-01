// Sécurité du compte : page « Ce n'est pas moi » du mail, compte en pause, protection et mots de passe volés.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { lock, lockState } from '../lib/lock';
import { uiConfirm } from '../lib/dialog';
import { can } from '../lib/staff';
import { usePwned } from '../lib/pwned';
import { openModal, S, setS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { PausedContact } from './PauseChats';
import { Avatar, Empty, Modal, Spinner, Toggle } from './ui';
import { loc } from '../lib/i18n';

export const isSecurityPage = () => location.pathname.replace(/\/$/, '') === '/securite';
const fmt = (iso: string) => new Date(iso).toLocaleString(loc(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const hour = (iso: string) => new Date(iso).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
/** Ouvert par la messagerie après la connexion : réglages du mot de passe. */
const OPEN = 'velox.openPassword';
export function takeOpenPassword(): boolean {
  const on = sessionStorage.getItem(OPEN) === '1';
  sessionStorage.removeItem(OPEN);
  return on;
}

type Info = { device: string; place: string; at: string; refused_at: string | null; email_code?: boolean };

function Protected({ info, onChange, onLater }: { info: Info; onChange: () => void; onLater: () => void }) {
  return (
    <>
      <span className="sec-icon"><Ic n="shield" /></span>
      <h1>Votre compte est protégé</h1>
      <p>L'appareil a été déconnecté. La personne connaît peut-être votre mot de passe : changez-le maintenant.</p>
      <div className="sec-device"><Ic n="screen" /><span><b>{info.device}</b><small>Déconnecté à {hour(info.refused_at!)}</small></span></div>
      <button className="primary big" onClick={onChange}>Changer mon mot de passe</button>
      <button className="big" onClick={onLater}>Plus tard</button>
      {info.email_code !== false && <p className="hint">Tant que le mot de passe n'est pas changé, chaque connexion demande un code reçu par mail.</p>}
    </>
  );
}

function Ask({ info, busy, onRefuse, onMe }: { info: Info; busy: boolean; onRefuse: () => void; onMe: () => void }) {
  return (
    <>
      <h1>Ce n'était pas vous ?</h1>
      <dl className="sec-list"><dt>Appareil</dt><dd>{info.device}</dd><dt>Lieu</dt><dd>{info.place} (approximatif)</dd><dt>Heure</dt><dd>{fmt(info.at)}</dd></dl>
      <ul className="mask-info">
        <li><Ic n="logout" /> Cet appareil sera déconnecté tout de suite.</li>
        <li><Ic n="mail" /> Chaque nouvelle connexion demandera un code reçu par mail.</li>
        <li><Ic n="lock" /> Cette protection reste jusqu'à ce que vous changiez de mot de passe.</li>
      </ul>
      <button className="danger big" disabled={busy} onClick={onRefuse}>Déconnecter cet appareil</button>
      <button className="big" disabled={busy} onClick={onMe}>C'était moi, ne rien faire</button>
    </>
  );
}

/** Page ouverte par le mail. Le jeton est après le « # » : il n'est écrit dans aucun journal de serveur. */
export function SecurityPage() {
  const [token] = useState(() => location.hash.slice(1));
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState(false);
  useEffect(() => {
    history.replaceState(null, '', '/securite');
    if (!token) return setError("Ce lien n'est pas complet. Ouvrez-le de nouveau depuis le mail.");
    api('/auth/alert', { body: { token } }).then(setInfo).catch((e) => setError(e.message));
  }, []);
  const refuse = async () => {
    setBusy(true);
    try { setInfo(await api('/auth/alert/refuse', { body: { token } })); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const home = () => location.replace('/');
  return (
    <div className="auth-page"><div className="auth-glow" />
      <main className="auth-card sec-card">
        <div className="sec-brand"><img src="/logo.svg" alt="" width={28} height={28} /> Zouplin</div>
        {error ? <><h1>Lien non valable</h1><p role="alert">{error}</p><button className="primary big" onClick={home}>Ouvrir Zouplin</button></>
          : !info ? <Spinner />
          : me ? <><h1>Merci</h1><p>Rien n'a été changé sur votre compte.</p><button className="primary big" onClick={home}>Ouvrir Zouplin</button></>
          : info.refused_at ? <Protected info={info} onChange={() => { sessionStorage.setItem(OPEN, '1'); home(); }} onLater={home} />
          : <Ask info={info} busy={busy} onRefuse={() => void refuse()} onMe={() => setMe(true)} />}
      </main>
    </div>
  );
}

/** Même question, ouverte depuis la boîte de réception ou la notification du téléphone. */
export function LoginAlertModal({ data }: { data: any }) {
  const [info, setInfo] = useState<Info>({ device: data.device, place: data.place, at: data.at, refused_at: null });
  const [busy, setBusy] = useState(false);
  const refuse = async () => {
    setBusy(true);
    try { setInfo(await api(`/me/login-alerts/${data.alert_id}/refuse`, { body: {} })); } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal>
      <div className="sec-card">
        {info.refused_at ? <Protected info={info} onChange={() => openModal('settings', { tab: 'account' })} onLater={() => setS({ modal: null })} />
          : <Ask info={info} busy={busy} onRefuse={() => void refuse()} onMe={() => setS({ modal: null })} />}
      </div>
    </Modal>
  );
}

export function ProtectedNote() {
  const on = useStore((s) => !!(s.me as any)?.login_protected);
  if (!on) return null;
  return <div className="card sec-note"><Ic n="shield" /><p><b>Votre compte est protégé.</b> Changez votre mot de passe : jusque-là, chaque connexion demande un code reçu par mail.</p></div>;
}

export function PwnedNote({ password, min }: { password: string; min?: number }) {
  if (!usePwned(password, min)) return null;
  return (
    <div className="pwned" role="alert"><Ic n="alert" /><div>
      <b>Ce mot de passe a déjà été volé</b>
      <p>Il figure dans une fuite d'un autre site. Vous pouvez continuer, mais un autre serait plus sûr.</p>
      <small>La vérification n'envoie jamais votre mot de passe : seulement 5 caractères d'une empreinte.</small>
    </div></div>
  );
}

// ------------------------------------------------------------------ Compte en pause

export function PausedPage() {
  const p = useStore((s) => s.paused)!;
  const contact = (useStore((s) => s.config) as any)?.support_email as string | undefined;
  return (
    <div className="auth-page"><div className="auth-glow" />
      <main className="auth-card sec-card">
        <span className="sec-icon"><Ic n="lock" /></span>
        <h1>Votre compte est en pause</h1>
        <p>L'équipe Zouplin a mis ce compte en pause. Vos messages, vos amis et vos serveurs sont gardés.</p>
        <dl className="sec-list">
          {p.reason && <><dt>Raison</dt><dd translate="no">{p.reason}</dd></>}
          <dt>Retour automatique</dt><dd>{p.until ? fmt(p.until) : 'Sans date pour le moment'}</dd>
        </dl>
        {p.contact ? <PausedContact token={p.contact} /> : <a className="btn big" href={contact ? `mailto:${contact}` : 'https://chat.velox-panel.org/aide/'} target="_blank" rel="noreferrer">Contacter l'équipe</a>}
        <button className="link" onClick={() => setS({ paused: null })}>Se connecter avec un autre compte</button>
      </main>
    </div>
  );
}

const DAYS: [number | null, string][] = [[7, '7 jours'], [14, '14 jours'], [30, '30 jours'], [null, 'Sans date']];

/** Owner et équipe Zouplin : mettre un compte en pause, voir et lever les pauses. */
export function PauseAdmin({ user: fixed }: { user?: any }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<any[] | null>(null);
  const [found, setFound] = useState<any[]>([]);
  const [pick, setPick] = useState<any>(fixed ?? null);
  const [reason, setReason] = useState('');
  const [days, setDays] = useState<number | null>(7);
  const load = () => void api('/admin/pause').then(setList).catch(() => setList([]));
  useEffect(load, []);
  useEffect(() => {
    if (!q.trim()) return setFound([]);
    const t = setTimeout(() => void api(`/admin/pause/search?q=${encodeURIComponent(q)}`).then(setFound).catch((e) => toast(e.message, 'error')), 300);
    return () => clearTimeout(t);
  }, [q]);
  const run = async () => {
    try {
      await api(`/admin/users/${pick.id}/pause`, { body: { reason, days } });
      toast(`Compte de ${pick.username} mis en pause`);
      setReason(''); setQ(''); setPick(fixed ?? null); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const stop = async (u: any) => {
    if (!(await uiConfirm(`Remettre en service le compte de ${u.username} ?`))) return;
    await api(`/admin/users/${u.id}/pause`, { method: 'DELETE' }).then(() => toast('Compte remis en service')).catch((e) => toast(e.message, 'error'));
    load();
  };
  const row = (u: any, act: React.ReactNode) => (
    <div key={u.id} className="friend-row"><Avatar user={u} size={34} noFrame /><div className="row-info"><b translate="no">{u.display_name || u.username}</b><small>@{u.username}{u.paused && ` · ${u.until ? `jusqu'au ${fmt(u.until)}` : 'sans date'} · ${u.reason}`}</small></div>{act}</div>
  );
  const shown = fixed ? list?.filter((u) => u.id === fixed.id) : list;
  return (
    <div className="col pause-admin">
      {!fixed && !pick && can('pause') && <><input type="search" placeholder="Pseudo ou identifiant du compte" value={q} onChange={(e) => setQ(e.target.value)} />{found.filter((u) => !u.paused).map((u) => row(u, <button onClick={() => setPick(u)}>Mettre en pause</button>))}</>}
      {pick && can('pause') && !shown?.some((u) => u.id === pick.id) && (
        <div className="card col">
          <b>Mettre en pause le compte de {pick.display_name || pick.username}</b>
          <label>Raison (visible par la personne)<textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="row wrap" role="group" aria-label="Durée">{DAYS.filter(([d]) => d !== null || can('pause_any')).map(([d, l]) => <button key={l} aria-pressed={days === d} className={days === d ? 'primary' : ''} onClick={() => setDays(d)}>{l}</button>)}</div>
          {!can('pause_any') && <small className="hint">Votre grade permet une pause de 30 jours au plus. Pour une pause plus longue, demandez à un Administrateur.</small>}
          <small className="hint">Tous ses appareils sont déconnectés et la connexion est refusée. Ses données, ses amis et ses serveurs sont gardés. L'action est écrite dans le journal.</small>
          <div className="row">{!fixed && <button onClick={() => setPick(null)}>Annuler</button>}<button className="danger" disabled={!reason.trim()} onClick={() => void run()}>Mettre en pause</button></div>
        </div>
      )}
      {!fixed && <h4>Comptes en pause</h4>}
      {!list && <Spinner />}
      {!fixed && list && !list.length && <Empty icon={<Ic n="lock" />} title="Aucun compte en pause" />}
      {shown?.map((u) => row(u, !can('unpause') ? null : can('pause_any') || u.by?.id === S().me?.id ? <button onClick={() => void stop(u)}>Remettre en service</button>
        : <small className="hint pause-other">{u.by ? `Pause de ${u.by.display_name || u.by.username}` : "Pause d'un autre membre"}</small>))}
    </div>
  );
}

// ------------------------------------------------------------------ Verrouillage et écran (Android)

export function LockTab() {
  const [s, setState] = useState(lockState);
  useEffect(() => {
    const f = () => setState(lockState());
    window.addEventListener('velox:lock', f);
    return () => window.removeEventListener('velox:lock', f);
  }, []);
  if (!s) return null;
  return (
    <div className="col">
      <h3>Verrouillage et écran</h3>
      <Toggle checked={s.enabled} onChange={(v) => (v ? lock.setup() : lock.disable())} label="Verrouiller Zouplin" hint="Un code est demandé à l'ouverture." />
      {s.enabled && (
        <>
          {s.canBiometric && <Toggle checked={s.biometric} onChange={lock.biometric} label="Empreinte ou visage" hint="Plus rapide que le code, qui reste utilisable." />}
          <label>Verrouiller après
            <select value={s.delay} onChange={(e) => lock.delay(Number(e.target.value))}><option value={0}>Tout de suite</option><option value={60}>1 minute</option><option value={300}>5 minutes</option><option value={900}>15 minutes</option><option value={3600}>1 heure</option></select>
          </label>
          <button onClick={lock.change}>Changer le code</button>
          {s.emergency !== undefined && (
            <>
              <h3>Code d'urgence</h3>
              <p className="hint">Un second code, à donner si quelqu'un vous oblige à ouvrir Zouplin.</p>
              <Toggle checked={s.emergency} onChange={(v) => (v ? lock.emergency() : lock.noEmergency())} label="Utiliser un code d'urgence" hint="Différent de votre vrai code." />
              {s.emergency && (
                <>
                  <button onClick={lock.emergency}>Changer le code d'urgence</button>
                  <b>Quand ce code est tapé</b>
                  <label className={`vx-line radio ${s.emergencyErase ? '' : 'on'}`}><input type="radio" name="urgence" checked={!s.emergencyErase} onChange={() => lock.erase(false)} /><span><b>Cacher le privé</b><small>Conversations privées, groupes et amis paraissent vides. Votre vrai code remet tout.</small></span></label>
                  <label className={`vx-line radio ${s.emergencyErase ? 'on' : ''}`}><input type="radio" name="urgence" checked={!!s.emergencyErase} onChange={() => lock.erase(true)} /><span><b>Cacher et effacer</b><small>Supprime aussi les messages gardés sur ce téléphone.</small></span></label>
                  <div className="vx-note"><div><b>À savoir</b><small>L'empreinte ouvre toujours le vrai Zouplin. Vous pouvez la couper plus haut.</small></div></div>
                </>
              )}
            </>
          )}
        </>
      )}
      <Toggle checked={s.secure} onChange={lock.secure} label="Écran protégé" hint="Masque Zouplin dans les applications récentes et bloque les captures d'écran." />
      <small className="hint">Ces réglages valent pour ce téléphone. Les notifications n'affichent pas le texte des messages quand Zouplin est verrouillé.</small>
    </div>
  );
}

