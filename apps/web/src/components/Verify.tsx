// Vérifier un contact : code de sécurité à comparer, QR code à scanner, et message retenu si la clé a changé.
import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { readQrText } from '../lib/card';
import { safetyCode } from '../lib/crypto';
import { closeModal, displayName, getUser, openModal, S, toast, useStore } from '../lib/store';
import { forgetVerified, markVerified, qrText, readVerifyQr, useTrust } from '../lib/verify';
import { Ic } from './Icon';
import { copy, fmtDate, Modal, Spinner, useNarrow } from './ui';

/** QR code dessiné ici : passer par le serveur lui permettrait de montrer un autre code. */
function QrSvg({ text }: { text: string }) {
  const d = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    let path = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
    return { path, size: n + 8 };
  }, [text]);
  return <svg className="vf-qr" viewBox={`0 0 ${d.size} ${d.size}`} role="img" aria-label="QR code de vérification" shapeRendering="crispEdges"><rect width={d.size} height={d.size} fill="#fff" /><path d={d.path} fill="#000" /></svg>;
}

export function VerifyModal({ userId }: { userId: number }) {
  const user = useStore((s) => s.users[userId]) ?? getUser(userId);
  const name = displayName(user);
  const me = S().me!.id;
  const narrow = useNarrow();
  const trust = useTrust(userId);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [scan, setScan] = useState(false);
  const [differ, setDiffer] = useState(false);
  useEffect(() => { void safetyCode(userId).then(setCode).catch((e) => setError(e.message)); }, [userId]);
  const same = async () => {
    try {
      await markVerified(userId, code);
      toast(`${name} est maintenant un contact vérifié`);
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const scanned = (text: string): string | null => {
    const r = readVerifyQr(text, me, userId, code);
    if (r === 'same') { void same(); return null; }
    if (r === 'different') { setScan(false); setDiffer(true); return null; }
    return r === 'person' ? `Ce QR code n'est pas celui de ${name} pour vous.` : `Ce QR code n'est pas un code de vérification VELOX.`;
  };
  const groups = code.match(/.{5}/g) ?? [];
  if (scan) return <Modal title={`Scanner le code de ${name}`} onClose={() => setScan(false)}><Scanner onText={scanned} /></Modal>;
  if (differ) return (
    <Modal title="Les codes sont différents">
      <p>Ne partagez rien de sensible dans cette conversation pour l'instant.</p>
      <p className="hint">Demandez à {name} de fermer puis rouvrir VELOX, et comparez de nouveau. Si les codes restent différents, quelqu'un se place peut-être entre vous.</p>
      <div className="vf-foot"><button onClick={() => { void forgetVerified(userId).catch(() => {}); closeModal(); }}>Fermer</button><button className="primary" onClick={() => setDiffer(false)}>Comparer de nouveau</button></div>
    </Modal>
  );
  return (
    <Modal title={`Vérifier ${name}`}>
      <div className={`vf ${narrow ? 'narrow' : ''}`}>
        <p>{narrow ? `Scannez le QR code de ${name}, ou comparez ces chiffres pendant un appel.` : `Comparez ce code avec celui affiché chez ${name}, en personne ou pendant un appel. S'il est identique, personne ne lit vos messages à votre place.`}</p>
        {error ? <div className="form-error" role="alert">{error}</div> : !code ? <Spinner /> : (
          <>
            {trust.state === 'ok' && <p className="vf-done"><Ic n="check" /> Vérifié le {fmtDate(new Date(trust.v!.at).toISOString())}</p>}
            <div className="vf-main">
              <QrSvg text={qrText(me, userId, code)} />
              <div className="vf-code" aria-label={`Code de sécurité : ${groups.join(' ')}`}>{groups.map((g, i) => <span key={i}>{g}</span>)}</div>
            </div>
            {!narrow && <button className="vf-copy" onClick={() => copy(groups.join(' '))}><Ic n="copy" /> Copier le code</button>}
            {!narrow && <p className="hint">En personne, scannez son QR code avec le téléphone : la vérification est automatique.</p>}
            <div className="vf-foot">
              {narrow ? <button className="primary" onClick={() => setScan(true)}><Ic n="qrCode" /> Scanner le code de {name}</button> : <button onClick={() => setDiffer(true)}>Les codes sont différents</button>}
              <button className={narrow ? '' : 'primary'} onClick={() => void same()}>Les codes sont identiques</button>
              {narrow && <button className="link" onClick={() => setDiffer(true)}>Les codes sont différents</button>}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function Scanner({ onText }: { onText: (t: string) => string | null }) {
  const video = useRef<HTMLVideoElement>(null);
  const cb = useRef(onText);
  cb.current = onText;
  const [hint, setHint] = useState('Placez le QR code devant la caméra.');
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true, timer = 0;
    let stream: MediaStream | null = null;
    const loop = async () => {
      const v = video.current;
      if (!on || !v) return;
      try {
        const t = v.videoWidth ? await readQrText(v, v.videoWidth, v.videoHeight, 900) : null;
        if (!on) return;
        if (t) { const h = cb.current(t); if (h === null) return; setHint(h); }
      } catch { /* image illisible : on essaie la suivante */ }
      timer = window.setTimeout(() => void loop(), 220);
    };
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error();
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
        if (!on) return stream.getTracks().forEach((t) => t.stop());
        video.current!.srcObject = stream;
        await video.current!.play().catch(() => {});
        void loop();
      } catch { if (on) setError("La caméra n'est pas disponible. Comparez les chiffres à la place."); }
    })();
    return () => { on = false; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  if (error) return <p className="hint" role="alert">{error}</p>;
  return <div className="idc-scan"><div className="idc-cam"><video ref={video} muted playsInline /><i aria-hidden="true" /></div><p className="hint" role="status">{hint}</p></div>;
}

/** Ligne sous le nom de la conversation. */
export function TrustLine({ userId }: { userId: number | null }) {
  const t = useTrust(userId);
  if (!userId) return <small className="e2ee-line"><Ic n="lock" /> Chiffré de bout en bout</small>;
  return (
    <button type="button" className={`e2ee-line vf-line ${t.state}`} title="Vérifier ce contact" onClick={() => openModal('verify', { userId })}>
      <Ic n={t.state === 'changed' ? 'alert' : t.state === 'ok' ? 'shield' : 'lock'} /> {t.state === 'ok' ? 'Contact vérifié · chiffré de bout en bout' : t.state === 'changed' ? 'À vérifier de nouveau · chiffré de bout en bout' : 'Chiffré de bout en bout'}
    </button>
  );
}

const when = (at: number) => {
  const d = new Date(at), now = new Date();
  const h = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? `aujourd'hui à ${h}` : `le ${d.toLocaleDateString('fr-FR')} à ${h}`;
};
/** Lignes « Vous avez vérifié… » placées à leur date dans la conversation. */
export function useTrustNotes(userId: number | null): { at: number; text: string }[] {
  const t = useTrust(userId);
  if (!userId || !t.v) return [];
  const name = displayName(getUser(userId));
  const out = [{ at: t.v.at, text: `Vous avez vérifié ${name}` }];
  if (t.state === 'changed' && t.v.next) out.push({ at: t.v.next.at, text: `Le code de sécurité de ${name} a changé ${when(t.v.next.at)}` });
  return out;
}

/** Message retenu au-dessus de la zone d'écriture. */
export function HeldBanner({ ids, onSend, onClose }: { ids: number[]; onSend: () => void; onClose: () => void }) {
  const names = ids.map((id) => displayName(getUser(id))).join(', ');
  return (
    <div className="held" role="alert">
      <Ic n="alert" />
      <div>
        <b>Votre message n'est pas encore parti</b>
        <p>Le code de {names} a changé. C'est normal après une réinitialisation du compte. Sinon, quelqu'un se fait peut-être passer pour {names} : vérifiez avant d'écrire.</p>
        <div className="row wrap">
          <button onClick={onSend}>Envoyer quand même</button>
          <button className="primary" onClick={() => { onClose(); openModal('verify', { userId: ids[0] }); }}>Vérifier {displayName(getUser(ids[0]))}</button>
        </div>
      </div>
    </div>
  );
}
