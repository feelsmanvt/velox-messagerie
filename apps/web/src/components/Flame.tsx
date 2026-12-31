import { loc } from '../lib/i18n';
import { FlameHare } from './HarePage';
import { Ic } from './Icon';
import { TimezoneSelect } from './TimezoneSelect';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { buildBody } from '../lib/send';
import { closeModal, displayName, getUser, S, setS, toast, useStore } from '../lib/store';
import { Avatar, Modal } from './ui';

function useCountdown(deadline?: string) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!deadline) return '';
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0) return 'échéance atteinte';
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${h} h ${String(m).padStart(2, '0')} min ${String(s).padStart(2, '0')} s`;
}

export function FlamePanel({ channelId }: { channelId: number }) {
  const state = useStore((s) => s.flames[channelId]);
  const me = useStore((s) => s.me);
  const [tz, setTz] = useState(me?.timezone ?? 'Europe/Paris');
  const countdown = useCountdown(state?.flame?.deadline);
  useEffect(() => {
    api(`/channels/${channelId}/flame`).then((f) => setS({ flames: { ...S().flames, [channelId]: f } })).catch(() => {});
  }, [channelId]);
  const f = state?.flame;
  const mine = f?.members?.find((m: any) => m.user_id === me?.id);
  const act = async (path: string, body?: any) => {
    try {
      const res = await api(path, { body: body ?? {} });
      setS({ flames: { ...S().flames, [channelId]: res.state ?? res } });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const endFlame = async () => {
    if (!f) return;
    if (!(await uiConfirm(`Mettre fin à la flamme (${f.count} jour${f.count > 1 ? 's' : ''}) ? Elle s'arrête ici, sans gel de la conversation. Le record est conservé.`, { ok: 'Terminer la flamme' }))) return;
    await act(`/flames/${f.id}/end`);
  };
  const locked = state?.locked_until && new Date(state.locked_until) > new Date();

  return (
    <div className="flame-panel">
      <div className={`flame-hero ${f?.status ?? 'none'}`}>
        {f?.status === 'active' && <FlameHare flame={f} />}
        <div className="flame-emoji" hidden={f?.status === 'active'}>{f?.status === 'lost' || f?.status === 'ended' ? <Ic n="frozen" /> : <Ic n="flame" />}</div>
        <div className="flame-count">{f?.count ?? 0}</div>
        <small>jour{(f?.count ?? 0) > 1 ? 's' : ''} · record {f?.best ?? 0}</small>
      </div>

      {(!f || f.status === 'ended') && (
        <>
          <p>Lancez un défi quotidien : chaque jour, chaque membre envoie une photo prise avec la caméra Zouplin avant <b>23h59</b>.</p>
          <label>Fuseau horaire de la flamme<TimezoneSelect value={tz} onChange={setTz} /></label>
          <button className="primary" disabled={!!locked} onClick={() => act(`/channels/${channelId}/flame`, { timezone: tz })}><Ic n="flame" /> Proposer une flamme</button>
        </>
      )}

      {f?.status === 'pending' && (
        <>
          <p>En attente de l'accord de tous les membres :</p>
          <ul className="flame-members">
            {f.members.map((m: any) => (
              <li key={m.user_id}><Avatar user={getUser(m.user_id)} size={22} /> {displayName(getUser(m.user_id))} {m.accepted ? <Ic n="check" /> : <Ic n="clock" />}</li>
            ))}
          </ul>
          {mine && !mine.accepted && (
            <div className="row">
              <button className="primary" onClick={() => act(`/flames/${f.id}/accept`)}>Accepter</button>
              <button onClick={() => act(`/flames/${f.id}/decline`)}>Refuser</button>
            </div>
          )}
          {mine?.accepted && <button className="danger" onClick={() => void endFlame()}><Ic n="x" /> Annuler la flamme</button>}
        </>
      )}

      {f?.status === 'active' && (
        <>
          <div className="flame-deadline">
            <Ic n="alarm" /> Échéance 23h59 ({f.timezone}) — <b>{countdown}</b>
            <small>Heure du serveur : {new Date(f.server_time).toLocaleTimeString(loc())}</small>
          </div>
          <ul className="flame-members">
            {f.members.map((m: any) => (
              <li key={m.user_id}><Avatar user={getUser(m.user_id)} size={22} /> {displayName(getUser(m.user_id))} {m.submitted_today ? 'photo envoyée' : <><Ic n="clock" /> en attente</>}</li>
            ))}
          </ul>
          {mine && !mine.submitted_today && (
            <button className="primary big" onClick={() => S().set({ modal: { type: 'flameCamera', props: { flameId: f.id, channelId } } })}><Ic n="camera" /> Prendre ma photo du jour</button>
          )}
          {mine && <button className="danger" onClick={() => void endFlame()}><Ic n="x" /> Terminer la flamme ici</button>}
          <p className="hint">Seule la caméra intégrée est acceptée (pas d'import depuis la galerie). En cas d'oubli, la flamme est perdue et la conversation gelée 24 h.</p>
        </>
      )}

      {f?.status === 'lost' && (
        <>
          <p>La flamme s'est éteinte. Le record ({f.best} jours) et l'historique sont conservés.</p>
          {locked ? <p className="hint"><Ic n="frozen" /> Conversation gelée jusqu'au {new Date(state.locked_until).toLocaleString(loc())}</p> : (
            <button className="primary" onClick={() => act(`/flames/${f.id}/restart`)}><Ic n="flame" /> Rallumer la flamme</button>
          )}
        </>
      )}

      {f?.history?.length > 0 && (
        <>
          <h4>Historique</h4>
          <ul className="flame-history">
            {f.history.slice(0, 20).map((h: any) => (
              <li key={h.id}>
                {h.event === 'validated' ? <Ic n="flame" /> : h.event === 'lost' || h.event === 'ended' ? <Ic n="frozen" /> : h.event === 'started' ? <Ic n="sparkles" /> : <Ic n="retry" />} {h.day ? new Date(h.day).toLocaleDateString(loc()) : ''} — {
                  { validated: `jour ${h.count} validé`, lost: `perdue après ${h.count} j`, ended: `terminée après ${h.count} j`, started: 'allumée', restarted: 'relancée' }[h.event as string]
                }
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Caméra intégrée obligatoire : aucune importation de fichier n'est proposée. */
export function FlameCamera({ flameId, channelId }: { flameId: number; channelId: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [nonce, setNonce] = useState<string | null>(null);
  const [shot, setShot] = useState<{ blob: Blob; url: string; w: number; h: number } | null>(null);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [caption, setCaption] = useState('');
  // Téléphone : caméra en plein écran, comme un appareil photo.
  const [full] = useState(() => window.matchMedia('(max-width: 720px)').matches);

  const [camError, setCamError] = useState('');

  // Le jeton est demandé en parallèle : la caméra s'affiche sans attendre le serveur.
  useEffect(() => {
    api(`/flames/${flameId}/nonce`, { body: {} }).then((n: any) => setNonce(n.nonce)).catch((e: any) => setError(e?.message ?? 'Jeton indisponible'));
  }, [flameId]);

  useEffect(() => {
    let s: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setCamError('Aucune caméra disponible sur cet appareil.');
      try {
        // En plein écran, on vise une image en portrait de bonne définition.
        const size = full ? { width: { ideal: 1920 }, height: { ideal: 1080 }, aspectRatio: { ideal: window.innerHeight / window.innerWidth } } : { width: { ideal: 1280 } };
        s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, ...size }, audio: false });
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        setCamError('');
        setStream(s);
        if (video.current) video.current.srcObject = s;
      } catch (e: any) {
        if (cancelled) return;
        const n = e?.name;
        setCamError(
          n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError' ? 'Aucune caméra détectée sur cet appareil.'
          : n === 'NotAllowedError' || n === 'SecurityError' ? "L'accès à la caméra est refusé. Autorisez-le dans les réglages de l'appareil ou du navigateur, puis réessayez."
          : n === 'NotReadableError' || n === 'AbortError' ? 'La caméra est déjà utilisée par une autre application.'
          : (e?.message ?? 'Caméra inaccessible'),
        );
      }
    })();
    return () => {
      cancelled = true;
      s?.getTracks().forEach((t) => t.stop());
    };
  }, [facing, flameId]);

  const capture = () => {
    const v = video.current!;
    const c = document.createElement('canvas');
    // Zone réellement visible (la vidéo remplit l'écran en étant recadrée) : la photo correspond à ce qu'on voit.
    let sx = 0, sy = 0, sw = v.videoWidth, sh = v.videoHeight;
    if (full && v.clientWidth && v.clientHeight) {
      const view = v.clientWidth / v.clientHeight;
      if (sw / sh > view) { const w = Math.round(sh * view); sx = Math.round((sw - w) / 2); sw = w; }
      else { const h = Math.round(sw / view); sy = Math.round((sh - h) / 2); sh = h; }
    }
    c.width = sw;
    c.height = sh;
    const ctx = c.getContext('2d')!;
    if (facing === 'user') {
      ctx.translate(c.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, sw, sh);
    c.toBlob((b) => b && setShot({ blob: b, url: URL.createObjectURL(b), w: c.width, h: c.height }), 'image/jpeg', 0.88);
  };

  const send = async () => {
    if (!shot || !nonce) return;
    setBusy(true);
    try {
      const body = await buildBody(channelId, caption, [{ blob: shot.blob, name: 'flamme.jpg', mime: 'image/jpeg', width: shot.w, height: shot.h }]);
      const res = await api(`/flames/${flameId}/submit`, { body: { nonce, content: body.content, encrypted: body.encrypted, attachments: body.attachments, source: 'camera' } });
      setS({ flames: { ...S().flames, [channelId]: res.state } });
      stream?.getTracks().forEach((t) => t.stop());
      closeModal();
      toast('Photo du jour envoyée !');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const retake = () => {
    setShot(null);
    // Relance la lecture au cas où le navigateur l'aurait suspendue pendant l'aperçu.
    window.setTimeout(() => {
      if (video.current && stream && video.current.srcObject !== stream) video.current.srcObject = stream;
      void video.current?.play().catch(() => {});
    }, 0);
  };
  const close = () => {
    stream?.getTracks().forEach((t) => t.stop());
    closeModal();
  };

  if (full) {
    return createPortal(
      <div className="flame-cam-full" role="dialog" aria-modal="true" aria-label="Photo de flamme du jour">
        <video ref={video} autoPlay playsInline muted className={facing === 'user' ? 'mirror' : ''} style={shot ? { display: 'none' } : undefined} />
        {shot && <img src={shot.url} alt="Aperçu" />}
        <div className="fcf-top">
          <button className="fcf-round" onClick={close} aria-label="Fermer"><Ic n="x" /></button>
          <b>Flamme du jour</b>
          <span className="fcf-spacer" />
        </div>
        {error && <div className="fcf-error">{error}</div>}
        {camError && !shot && (
          <div className="fcf-nocam">
            <Ic n="camera" />
            <p>{camError}</p>
            <button onClick={close}>Fermer</button>
          </div>
        )}
        <div className="fcf-bottom">
          {camError && !shot ? null : !shot ? (
            <div className="fcf-controls">
              <span className="fcf-spacer" />
              <button className="fcf-shutter" onClick={capture} disabled={!stream} aria-label="Capturer" />
              <button className="fcf-round" onClick={() => setFacing(facing === 'user' ? 'environment' : 'user')} aria-label="Changer de caméra"><Ic n="retry" /></button>
            </div>
          ) : (
            <>
              <input placeholder="Légende (facultative)" value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={200} />
              <div className="fcf-controls">
                <button onClick={retake}><Ic n="retry" /> Reprendre</button>
                <button className="primary" onClick={() => void send()} disabled={busy || !nonce}>{busy ? 'Envoi…' : nonce ? 'Envoyer' : 'Préparation…'} <Ic n="send" /></button>
              </div>
            </>
          )}
        </div>
      </div>,
      document.body,
    );
  }

  return (
    <Modal title="Photo de flamme du jour">
      {error && <div className="form-error">{error}</div>}
      {camError && <div className="form-error">{camError}</div>}
      <div className="camera">
        {/* La vidéo reste montée (masquée pendant l'aperçu) pour garder le flux de la caméra quand on reprend la photo. */}
        <video ref={video} autoPlay playsInline muted className={facing === 'user' ? 'mirror' : ''} style={shot ? { display: 'none' } : undefined} />
        {shot && <img src={shot.url} alt="Aperçu" />}
      </div>
      {shot && <input placeholder="Légende (facultative)" value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={200} />}
      <div className="row center">
        {!shot ? (
          <>
            <button onClick={() => setFacing(facing === 'user' ? 'environment' : 'user')}><Ic n="retry" /> Changer de caméra</button>
            <button className="primary big" onClick={capture} disabled={!stream}><Ic n="camera" /> Capturer</button>
          </>
        ) : (
          <>
            <button onClick={() => {
              setShot(null);
              // Relance la lecture au cas où le navigateur l'aurait suspendue pendant l'aperçu.
              window.setTimeout(() => {
                if (video.current && stream && video.current.srcObject !== stream) video.current.srcObject = stream;
                void video.current?.play().catch(() => {});
              }, 0);
            }}><Ic n="retry" /> Reprendre</button>
            <button className="primary big" onClick={() => void send()} disabled={busy}>{busy ? 'Envoi…' : 'Envoyer'}</button>
          </>
        )}
      </div>
      <p className="hint">Capture horodatée par le serveur et liée à un jeton à usage unique valable 3 minutes.</p>
    </Modal>
  );
}
