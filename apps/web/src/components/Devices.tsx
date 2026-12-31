// Appareils : connexion par QR code (ordinateur et téléphone), ordinateur prêté, appareil perdu.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { extend, useBorrowed } from '../lib/borrow';
import { exportWithPassword } from '../lib/crypto';
import { uiConfirm } from '../lib/dialog';
import { loc } from '../lib/i18n';
import { openSealed, readQrLogin, seal, startQr, vaultOpen, vaultReady, type QrTicket, type Scanned } from '../lib/qr';
import { logout } from '../lib/session';
import { closeModal, openModal, S, toast } from '../lib/store';
import { Ic } from './Icon';
import { PasswordInput } from './PasswordInput';
import { Modal, Spinner } from './ui';
import { QrSvg, Scanner } from './Verify';

const left = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}` : `${s} s`; };

/** Horloge à la seconde, seulement tant que le composant est affiché. */
function useNow(every = 1000) {
  const [now, set] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => set(Date.now()), every); return () => clearInterval(t); }, [every]);
  return now;
}

/** Codes renouvelés tout seuls avant de demander un clic : une page oubliée ouverte n'en crée pas sans fin. */
const RENEW = 5;

/** Ordinateur : le code à scanner. `onLogin` reçoit la clé des messages privés si le téléphone l'a donnée. */
export function QrLogin({ onLogin }: { onLogin: (res: any, key: ArrayBuffer | null) => void }) {
  const [t, setT] = useState<QrTicket | null>(null);
  const [state, setState] = useState<'load' | 'wait' | 'seen' | 'old' | 'error'>('load');
  const [note, setNote] = useState('');
  const [round, setRound] = useState(0);
  const renewed = useRef(0);
  const cb = useRef(onLogin);
  cb.current = onLogin;
  const now = useNow();
  useEffect(() => {
    let on = true;
    const again = () => {
      if (!on) return;
      if (++renewed.current <= RENEW) setRound((n) => n + 1);
      else setState('old');
    };
    void (async () => {
      let ticket: QrTicket;
      try { ticket = await startQr(); } catch (e: any) { if (on) { setNote(e.message); setState('error'); } return; }
      if (!on) return;
      setT(ticket);
      setState('wait');
      let seen = false;
      while (on) {
        try {
          const r = await api(`/qr-login/${ticket.id}/wait`, { body: { secret: ticket.secret, seen } });
          if (!on) return;
          if (r.token) {
            const key = r.sealed ? await openSealed(ticket, r.sealed).catch(() => null) : null;
            return cb.current(r, key);
          }
          seen = r.state === 'seen';
          setState(seen ? 'seen' : 'wait');
        } catch (e: any) {
          if (!on) return;
          if (e.code === 'expired') return again();
          if (e.status === 0 && Date.now() < ticket.until) { await new Promise((r) => setTimeout(r, 3000)); continue; }
          setNote(e.message);
          setState('error');
          return;
        }
      }
    })();
    return () => { on = false; };
  }, [round]);
  const retry = () => { renewed.current = 0; setNote(''); setState('load'); setRound((n) => n + 1); };
  return (
    <div className="qr-login">
      <div className="qr-box">
        {t && state !== 'load' ? <QrSvg text={t.text} label="QR code de connexion" /> : <Spinner />}
        {(state === 'old' || state === 'error') && <button type="button" className="qr-over" onClick={retry}><Ic n="retry" /> Nouveau code</button>}
        {state === 'seen' && <div className="qr-over"><Ic n="phoneDevice" /> Répondez sur votre téléphone</div>}
      </div>
      <b>Se connecter avec son téléphone</b>
      <small>Dans Zouplin sur votre téléphone : Paramètres, Appareils, Scanner un code.</small>
      {note ? <small className="field-error" role="alert">{note}</small> : t && (state === 'wait' || state === 'seen') && <small className="qr-code">Code <b translate="no">{t.code}</b> · encore <span translate="no">{left(t.until - now)}</span></small>}
    </div>
  );
}

/** Téléphone : scanner le code affiché sur l'ordinateur, puis accepter. */
export function QrScanModal() {
  const uid = S().me!.id;
  const [scan, setScan] = useState<Scanned | null>(null);
  const [pc, setPc] = useState<any>(null);
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const quick = vaultReady(uid);
  const found = (text: string): string | null => {
    if (!text.startsWith('velox-login:')) return "Ce n'est pas un code de connexion Zouplin.";
    void (async () => {
      const s = await readQrLogin(text);
      if (!s) return setError('Ce code est abîmé. Affichez-en un nouveau sur l’ordinateur.');
      setScan(s);
      try { setPc(await api(`/qr-login/${s.id}`)); } catch (e: any) { setError(e.message); }
    })();
    return null;
  };
  const accept = async () => {
    setBusy(true);
    setError('');
    try {
      const key = quick ? await vaultOpen(uid) : await exportWithPassword(pw);
      if (quick && !key) return;
      await api(`/qr-login/${scan!.id}/accept`, { body: { sealed: key ? await seal(scan!, key) : null } });
      toast('Ordinateur connecté');
      closeModal();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const refuse = async () => {
    if (scan && pc) await api(`/qr-login/${scan.id}/refuse`, { method: 'POST' }).catch(() => {});
    closeModal();
  };
  if (!scan && !error) return <Modal title="Connecter un ordinateur"><Scanner onText={found} failed="La caméra n'est pas disponible. Autorisez-la, puis réessayez." /></Modal>;
  if (!pc) return (
    <Modal title="Connecter un ordinateur" footer={error ? <button className="primary" onClick={() => { setError(''); setScan(null); }}>Scanner de nouveau</button> : undefined}>
      {error ? <p role="alert">{error}</p> : <Spinner />}
    </Modal>
  );
  return (
    <Modal title="Connecter un ordinateur">
      <form className="qr-accept" onSubmit={(e) => { e.preventDefault(); void accept(); }}>
        <Ic n="laptop" className="qr-hero" />
        <h3>Connecter cet ordinateur à votre compte ?</h3>
        <div className="vx-line"><Ic n="screen" /><span><b translate="no">{pc.device}</b><small>{pc.same_network ? 'Même réseau que ce téléphone' : <>Lieu approximatif : <span translate="no">{pc.place}</span></>}</small></span></div>
        <div className="vx-line"><Ic n="check" /><span><b>Vérifiez que c'est bien le vôtre</b><small>L'écran doit afficher le code <b translate="no">{scan!.code}</b></small></span></div>
        <div className="vx-line"><Ic n="key" /><span><b>Vos conversations privées s'ouvriront aussi</b><small>La clé est chiffrée pour cet ordinateur seulement.</small></span></div>
        <div className="qr-warn"><b>Quelqu'un vous a envoyé ce code ?</b><small>Refusez. Un vrai code se scanne toujours sur votre propre écran.</small></div>
        {!quick && <label>Votre mot de passe<PasswordInput value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required /></label>}
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="primary big" disabled={busy || (!quick && !pw)}>{busy ? 'Patientez…' : quick ? "Accepter avec l'empreinte ou le code" : 'Accepter'}</button>
        <button type="button" className="big" onClick={() => void refuse()}>Refuser</button>
      </form>
    </Modal>
  );
}

/** Rappel cinq minutes avant la fin d'une session sur un ordinateur prêté. */
export function BorrowedNotice() {
  const until = useBorrowed();
  return until > 1 ? <Notice until={until} key={until} /> : null;
}
function Notice({ until }: { until: number }) {
  const now = useNow(until - Date.now() > 360_000 ? 10_000 : 1000);
  const [hidden, setHidden] = useState(false);
  const rest = until - now;
  useEffect(() => { if (rest <= 0) void logout(true); }, [rest <= 0]); // eslint-disable-line react-hooks/exhaustive-deps
  if (rest > 300_000 || rest <= 0 || hidden) return null;
  const min = Math.ceil(rest / 60_000);
  return (
    <Modal title={min > 1 ? `Votre session se termine dans ${min} minutes` : 'Votre session se termine dans moins d’une minute'} onClose={() => setHidden(true)}
      footer={<><button onClick={() => void logout(true)}>Me déconnecter maintenant</button><button className="primary" onClick={() => void extend().catch((e) => toast(e.message, 'error'))}>Rester 1 heure de plus</button></>}>
      <div className="borrow-text"><Ic n="timer" /><p>Vous avez choisi « Ordinateur prêté ». Zouplin va vous déconnecter et effacer ce qui reste sur cette machine : messages gardés, clés et fichiers temporaires.</p></div>
      <div className="borrow-bar"><i style={{ width: `${Math.max(2, (rest / 300_000) * 100)}%` }} /></div>
      <small className="hint">Les fichiers que vous avez enregistrés dans Téléchargements restent. Pensez à les supprimer.</small>
    </Modal>
  );
}

const ICON: Record<string, any> = { web: 'globe', desktop: 'screen', android: 'phoneDevice' };

export function DeviceList({ sessions, reload }: { sessions: any[]; reload: () => void }) {
  const act = async (f: () => Promise<any>, ok?: string) => { try { await f(); if (ok) toast(ok); } catch (e: any) { toast(e.message, 'error'); } reload(); };
  const wipe = async (s: any) => {
    if (!(await uiConfirm(`${s.device} sera déconnecté tout de suite. Les messages, les clés et les images que Zouplin y garde seront effacés dès que l'appareil retrouvera du réseau. Vos messages restent sur votre compte.`, { title: 'Effacer cet appareil ?', ok: 'Effacer', danger: true }))) return;
    void act(() => api(`/me/sessions/${s.id}/wipe`, { method: 'POST' }), 'Effacement demandé');
  };
  const lost = sessions.some((s) => s.wipe_requested_at);
  return (
    <>
      <div className="device-head"><h3>Appareils connectés</h3><button onClick={() => openModal('qrScan')}><Ic n="scan" /> Scanner un code</button></div>
      {sessions.map((s) => s.wipe_requested_at ? (
        <div key={s.id} className="vx-line device-line">
          <Ic n={ICON[s.client] ?? 'screen'} />
          <span><b translate="no">{s.device}</b><small>Effacement demandé le {new Date(s.wipe_requested_at).toLocaleString(loc())}</small><small>Il est déjà déconnecté du compte. Les messages gardés seront supprimés dès que Zouplin y retrouvera du réseau.</small></span>
          <span className="vx-tag">En attente de réseau</span>
        </div>
      ) : (
        <div key={s.id} className="vx-line device-line">
          <Ic n={s.expires_at ? 'laptop' : ICON[s.client] ?? 'screen'} />
          <span>
            <b>{s.expires_at ? 'Ordinateur prêté' : <span translate="no">{s.device}</span>}</b>
            {s.expires_at ? <small><span translate="no">{s.device}</span> · se termine à {new Date(s.expires_at).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })}</small>
              : <small>{s.location} · {s.ip} · {s.current ? 'maintenant' : <>actif {new Date(s.last_seen).toLocaleString(loc())}</>}</small>}
          </span>
          {s.current ? <span className="vx-tag">Cet appareil</span> : (
            <>
              {!s.expires_at && <button className="danger" onClick={() => void wipe(s)}><Ic n="eraser" /> Effacer cet appareil</button>}
              <button onClick={() => void act(() => api(`/me/sessions/${s.id}`, { method: 'DELETE' }))}>Déconnecter</button>
            </>
          )}
        </div>
      ))}
      {lost && <small className="hint">Si le téléphone ne se reconnecte jamais, ce qui est gardé dessus y reste : utilisez aussi « Localiser mon appareil » de Google.</small>}
    </>
  );
}
