// Zouplin Identity : carte d'une autre personne, dans l'application, dans un message ou sur la page publique `/c/<code>`.
import { useEffect, useRef, useState } from 'react';
import { api, getToken } from '../lib/api';
import { cardPageCode, readQr, rememberCard, type CardData, type Qr } from '../lib/card';
import { closeModal, openModal, toast } from '../lib/store';
import { Ic } from './Icon';
import { FitCard, VeloxMark } from './ProfileIdCard';
import { Modal, Spinner } from './ui';

type Seen = { card: CardData; qr: Qr; live: boolean; open: boolean };
type Link = { relationship: string | null; mutual_servers: number; mine: boolean };

function useCard(code: string, view: boolean) {
  const [d, setD] = useState<Seen | null>(null);
  const [link, setLink] = useState<Link | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    setD(null); setLink(null); setError('');
    api(`/cards/${code}${view ? '?view=1' : ''}`).then((r) => on && setD(r)).catch((e) => on && setError(e.message));
    if (getToken()) api(`/cards/${code}/me`).then((r) => on && setLink(r)).catch(() => {});
    return () => { on = false; };
  }, [code, view]);
  return { d, link, setLink, error };
}

function AddButton({ code, d, link, setLink, big }: { code: string; d: Seen; link: Link | null; setLink: (l: Link) => void; big?: boolean }) {
  const [busy, setBusy] = useState(false);
  const name = d.card.display_name || d.card.username;
  if (link?.mine) return <p className="hint">C'est votre carte.</p>;
  if (link?.relationship === 'friend') return <p className="idc-done"><Ic n="check" /> Vous êtes amis avec {name}</p>;
  if (link?.relationship === 'outgoing') return <p className="idc-done"><Ic n="check" /> Demande envoyée à {name}</p>;
  if (!d.open && link?.relationship !== 'incoming') return <p className="hint">Cette carte ne permet plus d'envoyer de demande d'ami.</p>;
  const add = async () => {
    setBusy(true);
    try {
      const r = await api(`/cards/${code}/add`, { body: {} });
      setLink({ mutual_servers: 0, mine: false, ...link, relationship: r.status });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally { setBusy(false); }
  };
  return <button className={`primary ${big ? 'big' : ''}`} disabled={busy} onClick={() => void add()}><Ic n="userPlus" /> {busy ? 'Envoi…' : 'Ajouter en ami'}</button>;
}

const size = (c: CardData) => (c.design.kind === 'collection' || c.design.format === 'vertical' ? 14 : 16);

/** Fenêtre ouverte après un scan ou depuis un message. */
export function CardModal({ code }: { code: string }) {
  const { d, link, setLink, error } = useCard(code, true);
  return (
    <Modal title={d ? `Carte de ${d.card.display_name || d.card.username}` : 'Carte de profil'}>
      <div className="idc-seen">
        {error ? <p role="alert">{error}</p> : !d ? <Spinner /> : (
          <>
            <FitCard card={d.card} qr={d.qr} size={size(d.card)} />
            {!!link?.mutual_servers && !link.mine && <p className="hint">{link.mutual_servers} serveur{link.mutual_servers > 1 ? 's' : ''} en commun</p>}
            <AddButton code={code} d={d} link={link} setLink={setLink} big />
          </>
        )}
      </div>
    </Modal>
  );
}

/** Carte sous un message qui contient son lien. */
export function CardEmbed({ code }: { code: string }) {
  const { d, link, setLink, error } = useCard(code, false);
  if (error) return <div className="invite-embed invalid"><Ic n="idCard" /> {error}</div>;
  if (!d) return <div className="invite-embed loading" />;
  return (
    <div className="idc-embed">
      <FitCard card={d.card} qr={d.qr} size={size(d.card) - 4} />
      <div className="row"><AddButton code={code} d={d} link={link} setLink={setLink} /><button onClick={() => openModal('card', { code })}><Ic n="idCard" /> Voir la carte</button></div>
    </div>
  );
}

/** Page publique : visible sans compte, hors des moteurs de recherche. Le CSS personnalisé n'y est jamais appliqué. */
export function CardPage() {
  const code = cardPageCode()!;
  const { d, link, setLink, error } = useCard(code, true);
  const logged = !!getToken();
  useEffect(() => {
    const m = document.createElement('meta');
    m.name = 'robots';
    m.content = 'noindex, nofollow';
    document.head.append(m);
    return () => m.remove();
  }, []);
  const name = d ? d.card.display_name || d.card.username : '';
  useEffect(() => { if (name) document.title = `${name} · Zouplin`; }, [name]);
  const go = (path: string) => { if (!link?.relationship) rememberCard(code); location.href = path; };
  return (
    <div className="idc-page">
      <header><span className="idc-logo"><VeloxMark />Zouplin</span><button onClick={() => (logged ? (location.href = '/') : go('/'))}>{logged ? 'Ouvrir Zouplin' : 'Se connecter'}</button></header>
      <main>
        {error ? <div className="idc-side"><h1>Carte introuvable</h1><p className="hint">{error}</p></div> : !d ? <Spinner /> : (
          <>
            <FitCard card={d.card} qr={d.qr} size={size(d.card) + 1} />
            <div className="idc-side">
              <h1>Ajouter {name} sur Zouplin</h1>
              {d.open && !link?.relationship && !link?.mine && <p className="hint">{d.live ? 'Ce code vous ajoute directement en ami.' : `${name} devra accepter votre demande.`}</p>}
              {logged ? <AddButton code={code} d={d} link={link} setLink={setLink} big /> : d.open ? (
                <>
                  <button className="primary big" onClick={() => go('/')}><Ic n="userPlus" /> Ajouter en ami</button>
                  <button className="big" onClick={() => go('/?inscription')}>Créer un compte</button>
                  <p className="hint">Une fois connecté, l'ajout vous sera proposé.</p>
                </>
              ) : <p className="hint">Cette carte ne permet plus d'envoyer de demande d'ami.</p>}
              {d.card.server?.vanity && <a href={`/${d.card.server.vanity}`}>Voir le serveur {d.card.server.name}</a>}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

/** Scanner : caméra ou image déjà enregistrée. L'image reste sur l'appareil. */
export function CardScan() {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('Placez le QR code devant la caméra.');
  const [torch, setTorch] = useState<boolean | null>(null);
  const found = (r: { code?: string; other?: boolean }) => {
    if (r.code) { openModal('card', { code: r.code }); return true; }
    if (r.other) setHint("Ce QR code n'est pas une carte Zouplin.");
    return false;
  };
  useEffect(() => {
    let on = true;
    let timer = 0;
    let stream: MediaStream | null = null;
    const loop = async () => {
      const v = video.current;
      if (!on || !v) return;
      try {
        if (v.videoWidth) { const r = await readQr(v, v.videoWidth, v.videoHeight, 720); if (!on || found(r)) return; }
      } catch { /* image illisible : on essaie la suivante */ }
      timer = window.setTimeout(() => void loop(), 220);
    };
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error();
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
        if (!on) return stream.getTracks().forEach((t) => t.stop());
        track.current = stream.getVideoTracks()[0];
        if ((track.current.getCapabilities?.() as any)?.torch) setTorch(false);
        video.current!.srcObject = stream;
        await video.current!.play().catch(() => {});
        void loop();
      } catch { if (on) setError("La caméra n'est pas disponible. Vous pouvez choisir une image."); }
    })();
    return () => { on = false; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  const file = async (f?: File) => {
    if (!f) return;
    try {
      const b = await createImageBitmap(f);
      let r: { code?: string; other?: boolean } = {};
      // Une grande image se lit parfois mieux réduite.
      for (const max of [1600, 900, 500]) { r = await readQr(b, b.width, b.height, max); if (r.code) break; }
      if (!found(r) && !r.other) toast('Aucun QR code trouvé dans cette image', 'error');
    } catch { toast('Image illisible', 'error'); }
  };
  return (
    <Modal title="Scanner une carte">
      <div className="idc-scan">
        {error ? <p className="hint" role="alert">{error}</p> : <div className="idc-cam"><video ref={video} muted playsInline /><i aria-hidden="true" /></div>}
        {!error && <p className="hint" role="status">{hint}</p>}
        <div className="idc-actions">
          <label className="btn"><Ic n="image" /> Depuis une image<input type="file" accept="image/*" hidden onChange={(e) => { void file(e.target.files?.[0]); e.target.value = ''; }} /></label>
          <button onClick={() => openModal('settings', { tab: 'card' })}><Ic n="qrCode" /> Mon QR code</button>
          {torch !== null && <button aria-pressed={torch} onClick={() => { const v = !torch; void track.current?.applyConstraints({ advanced: [{ torch: v } as any] }).then(() => setTorch(v)).catch(() => {}); }}><Ic n="flashlight" /> Lampe</button>}
          <button onClick={closeModal}>Fermer</button>
        </div>
      </div>
    </Modal>
  );
}
