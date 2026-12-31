// Zouplin Identity (Paramètres) : créer sa carte de profil, l'enregistrer, la partager, régler son lien.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { canShareOut, CARD_PRESETS, cardGif, cardImage, copyCard, cssColors, saveCard, shareCard, uploadPreview, type CardData, type CardDesign, type Qr } from '../lib/card';
import { uiConfirm } from '../lib/dialog';
import { openModal, toast, useStore } from '../lib/store';
import { AchievementBadge } from './Badges';
import { Ic } from './Icon';
import { FitCard, QrCode } from './ProfileIdCard';
import { copy, Modal, Spinner, Toggle } from './ui';
import { loc } from '../lib/i18n';

type Mine = {
  id: number; profile_id: number | null; url: string; qr: Qr; enabled: boolean; open: boolean; expires_at: string | null; max_uses: number | null; uses: number; opens: number; card: CardData; image_key: string; image_ready: boolean;
  options: CardDesign & { show: Record<string, boolean>; achievements: string[]; server_id: number | null; css: boolean; css_colors: CardDesign['colors']; image: 'png' | 'gif' };
};

const SHOW: [string, string][] = [['bio', 'Bio'], ['badges', 'Badges et Zouplin+'], ['level', 'Niveau'], ['since', "Date d'inscription"], ['achievements', '3 succès au choix'], ['server', 'Serveur préféré'], ['status', 'Statut personnalisé']];

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return <div className="idc-seg" role="group" aria-label={label}>{options.map(([k, l]) => <button key={k} type="button" className={k === value ? 'on' : ''} aria-pressed={k === value} onClick={() => onChange(k)}>{l}</button>)}</div>;
}

export default function CardStudio() {
  const me = useStore((s) => s.me)!;
  const servers = useStore((s) => s.serverList);
  const [d, setD] = useState<Mine | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'card' | 'link'>('card');
  const [profiles, setProfiles] = useState<any[]>([]);
  const [catalog, setCatalog] = useState<any[]>([]);
  const [busy, setBusy] = useState('');
  const [percent, setPercent] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const wait = useRef<number | undefined>(undefined);
  const seq = useRef(0);

  const load = (profile?: number) => api('/me/cards' + (profile ? `?profile=${profile}` : '')).then(async (r: Mine) => {
    // Le CSS a changé depuis la dernière fois : la carte reprend ses couleurs.
    const css_colors = cssColors();
    if (r.options.css && JSON.stringify(css_colors) !== JSON.stringify({ bg: r.options.css_colors.bg, text: r.options.css_colors.text, accent: r.options.css_colors.accent })) {
      r = await api(`/me/cards/${r.id}`, { method: 'PATCH', body: { options: { ...r.options, css_colors } } });
    }
    setD(r);
  }).catch((e) => setError(e.message));
  useEffect(() => {
    void load();
    api('/me/profiles').then((p) => setProfiles(p ?? [])).catch(() => {});
    api('/achievements').then(setCatalog).catch(() => {});
    return () => clearTimeout(wait.current);
  }, []);
  // Aperçu du lien (Discord…) : refait un peu après chaque changement, une seule tentative par version de la carte.
  const tried = useRef('');
  useEffect(() => {
    if (!d || d.image_ready || !d.enabled || tried.current === d.image_key) return;
    const { id, image_key } = d;
    const t = setTimeout(async () => {
      if (!ref.current) return;
      tried.current = image_key;
      try {
        await uploadPreview(ref.current, d.card.design, d.options.css, id, image_key, d.options.image === 'gif');
        setD((x) => (x?.image_key === image_key ? { ...x, image_ready: true } : x));
      } catch { /* sans image, le lien garde la photo de profil en aperçu */ }
    }, d.options.image === 'gif' ? 2000 : 700);
    return () => clearTimeout(t);
  }, [d, tab]);
  if (error) return <div className="form-error" role="alert">{error}</div>;
  if (!d) return <Spinner />;

  /** Affiche tout de suite, puis enregistre (la dernière réponse seule compte). */
  const save = (body: any, delay = 0) => {
    clearTimeout(wait.current);
    const n = ++seq.current;
    wait.current = window.setTimeout(async () => {
      try {
        const r = await api(`/me/cards/${d.id}`, { method: 'PATCH', body });
        if (n === seq.current) setD(r);
      } catch (e: any) {
        toast(e.message, 'error');
        void load(d.profile_id ?? undefined);
      }
    }, delay);
  };
  const o = d.options;
  const set = (p: Partial<Mine['options']>, delay = 0) => {
    const options = { ...o, ...p };
    setD({ ...d, options, card: { ...d.card, design: { kind: options.kind, format: options.format, colors: options.css ? options.css_colors : options.colors } } });
    save({ options }, delay);
  };
  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setPercent(0);
    try { await fn(); } catch (e: any) { toast(e?.message || "Impossible de créer l'image", 'error'); } finally { setBusy(''); }
  };
  const image = () => cardImage(ref.current!, d.card.design, o.css);
  /** Le fichier dans le format choisi : PNG fixe, ou GIF où la photo et la bannière bougent. */
  const file = async () => {
    if (o.image !== 'gif') return image();
    const r = await cardGif(ref.current!, d.card.design, o.css, 900, (p) => setPercent(Math.round(p * 100)));
    if (!r.animated) toast("Votre photo et votre bannière ne sont pas animées : le GIF est fixe");
    return r.blob;
  };
  const colors = { ...CARD_PRESETS[0], ...o.colors };
  const owned = catalog.filter((a) => me.achievements?.includes(a.code));

  return (
    <div className="idc-studio">
      <h3>Zouplin Identity</h3>
      <p className="hint">Votre carte de profil, à enregistrer ou à partager. Son QR code permet de vous ajouter en ami.</p>
      <Seg label="Rubrique" value={tab} onChange={setTab} options={[['card', 'Ma carte'], ['link', 'Lien et QR code']]} />
      {tab === 'card' ? (
        <div className="idc-cols">
          <div className="idc-view">
            <Seg label="Style de carte" value={o.kind} onChange={(kind) => set({ kind })} options={[['member', 'Membre'], ['collection', 'Collection']]} />
            {o.kind === 'member' && <Seg label="Format" value={o.format} onChange={(format) => set({ format })} options={[['vertical', 'Vertical'], ['horizontal', 'Horizontal'], ['square', 'Carré']]} />}
            <FitCard ref={ref} card={d.card} qr={d.qr} size={o.kind === 'collection' || o.format === 'vertical' ? 14 : 16} />
            <Seg label="Type d'image" value={o.image} onChange={(image) => set({ image })} options={[['png', 'PNG fixe'], ['gif', 'GIF animé']]} />
            {o.image === 'gif' && <p className="hint">Votre photo et votre bannière animées tournent en boucle (5 secondes au plus). La copie d'image reste en PNG.</p>}
            {!d.enabled && <p className="hint">Votre carte est désactivée : son QR code ne mène nulle part.</p>}
            <p className="hint">Quand vous envoyez votre lien sur Discord ou une autre messagerie, cette image s'affiche.</p>
            <div className="idc-actions">
              <button className="primary" disabled={!!busy} onClick={() => void run('save', async () => saveCard(await file(), d.card))}><Ic n="download" /> {busy === 'save' ? `Création… ${percent ? percent + ' %' : ''}` : "Enregistrer l'image"}</button>
              <button disabled={!d.enabled} onClick={() => openModal('forward', { text: d.url, title: 'Envoyer ma carte' })}><Ic n="send" /> Envoyer sur Zouplin</button>
              <button disabled={!!busy} onClick={() => void run('copy', () => copyCard(image))}><Ic n="copy" /> Copier l'image</button>
              <button onClick={() => void copy(d.url)}><Ic n="link" /> Copier le lien</button>
              {canShareOut() && <button disabled={!!busy || !d.enabled} onClick={() => void run('share', async () => shareCard(await file(), d.card, d.url))}><Ic n="share" /> Autres applications</button>}
              <button disabled={!d.enabled} onClick={() => openModal('cardLive', { id: d.id })}><Ic n="timer" /> Ajouter en personne</button>
            </div>
          </div>
          <div className="idc-opts">
            {profiles.length > 1 && (
              <label>Profil<select value={d.profile_id ?? ''} onChange={(e) => void load(Number(e.target.value))}>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? ' (actif)' : ''}</option>)}</select></label>
            )}
            <b>Couleurs</b>
            {o.css ? <p className="hint">Elles viennent de votre CSS personnalisé. Décochez « Utiliser mon CSS » pour les choisir ici.</p> : <><div className="idc-presets">
              {CARD_PRESETS.map((p) => (
                <button key={p.label} type="button" title={p.label} aria-label={p.label} aria-pressed={colors.bg === p.bg && colors.accent === p.accent} style={{ background: `linear-gradient(135deg, ${p.bg} 50%, ${p.accent} 50%)` }}
                  onClick={() => set({ colors: { bg: p.bg, text: p.text, accent: p.accent } })} />
              ))}
            </div>
            <div className="idc-colors">
              {([['bg', 'Fond'], ['text', 'Texte'], ['accent', 'Accent']] as const).map(([k, l]) => (
                <label key={k}>{l}<input type="color" value={colors[k]} onChange={(e) => set({ colors: { bg: colors.bg, text: colors.text, accent: colors.accent, [k]: e.target.value } }, 400)} /></label>
              ))}
            </div></>}
            <Toggle label="Utiliser mon CSS" hint="La carte et l'image reprennent les couleurs et le style de votre CSS personnalisé." checked={o.css} onChange={(css) => set(css ? { css, css_colors: cssColors() } : { css })} />
            <b>Ce que la carte montre</b>
            <p className="hint">Photo, décoration, bannière, nom et QR code sont toujours affichés.</p>
            {SHOW.map(([k, l]) => <Toggle key={k} label={l} checked={!!o.show[k]} onChange={(v) => set({ show: { ...o.show, [k]: v } })} />)}
            {o.show.achievements && (
              <div className="idc-pick">
                {owned.map((a) => {
                  const on = o.achievements.includes(a.code);
                  return <button key={a.code} type="button" title={a.name} aria-label={a.name} aria-pressed={on} disabled={!on && o.achievements.length >= 3} onClick={() => set({ achievements: on ? o.achievements.filter((x) => x !== a.code) : [...o.achievements, a.code] })}><AchievementBadge code={a.code} size={26} /></button>;
                })}
                {!owned.length && <p className="hint">Vous n'avez pas encore de succès.</p>}
              </div>
            )}
            {o.show.server && (
              <label>Serveur<select value={o.server_id ?? ''} onChange={(e) => set({ server_id: Number(e.target.value) || null })}><option value="">Choisir un serveur</option>{servers.map((s: any) => <option translate="no" key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            )}
          </div>
        </div>
      ) : (
        <div className="idc-link">
          {!d.image_ready && <div hidden><FitCard ref={ref} card={d.card} qr={d.qr} size={16} /></div>}
          <Toggle label="Carte active" hint="Toute personne qui a l'image ou le lien peut voir votre carte." checked={d.enabled} onChange={(v) => save({ enabled: v })} />
          <div className="idc-linkbox">
            <QrCode qr={d.qr} />
            <div>
              <div className="row"><input readOnly aria-label="Lien de la carte" value={d.url.replace(/^https?:\/\//, '')} /><button onClick={() => void copy(d.url)}><Ic n="copy" /> Copier</button></div>
              <p className="hint">Carte ouverte {d.opens} fois. Aucun nom n'est enregistré.</p>
              {!d.open && d.enabled && <p className="hint">Ce lien montre votre carte, mais ne permet plus de vous ajouter.</p>}
            </div>
          </div>
          <label>Durée du lien
            <select value={d.expires_at ? 'set' : '0'} onChange={(e) => save({ expires_days: Number(e.target.value) })}>
              <option value="0">Illimitée</option>
              {d.expires_at && <option value="set" disabled>Jusqu'au {new Date(d.expires_at).toLocaleDateString(loc())}</option>}
              {[[1, '1 jour'], [7, '7 jours'], [30, '30 jours'], [365, '1 an']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label>Nombre de demandes d'ami
            <select value={d.max_uses ?? 0} onChange={(e) => save({ max_uses: Number(e.target.value) })}>
              <option value={0}>Illimité</option>
              {[1, 5, 10, 50, 100].map((v) => <option key={v} value={v}>{v}{v === d.max_uses ? ` (${d.uses} utilisée${d.uses > 1 ? 's' : ''})` : ''}</option>)}
            </select>
          </label>
          <p className="hint">Vous recevez une demande à accepter. Les personnes bloquées ne peuvent pas vous ajouter avec ce lien.</p>
          <div className="row idc-rotate">
            <span className="grow"><b>Changer de QR code</b><small className="hint">L'ancien ne marchera plus, même sur les images déjà envoyées.</small></span>
            <button className="danger" onClick={async () => {
              if (!(await uiConfirm("L'ancien lien et l'ancien QR code ne marcheront plus, même sur les images déjà envoyées.", { title: 'Changer de QR code', ok: 'Changer', danger: true }))) return;
              await run('rotate', async () => { setD(await api(`/me/cards/${d.id}/rotate`, { body: {} })); toast('Nouveau QR code créé'); });
            }}><Ic n="retry" /> Changer</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Code « en personne » : 5 minutes, une seule personne. */
export function CardLive({ id }: { id?: number }) {
  const [code, setCode] = useState<{ qr: Qr; end: number } | null>(null);
  const [error, setError] = useState('');
  const [, tick] = useState(0);
  const make = async () => {
    try {
      setError('');
      const card = id ?? (await api('/me/cards')).id;
      const r = await api(`/me/cards/${card}/live`, { body: {} });
      setCode({ qr: r.qr, end: Date.now() + r.expires_in * 1000 });
    } catch (e: any) { setError(e.message); }
  };
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) { asked.current = true; void make(); }
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const left = code ? Math.max(0, Math.ceil((code.end - Date.now()) / 1000)) : 0;
  return (
    <Modal title="Ajouter en personne">
      <div className="idc-live">
        <h3>Montrez ce code à votre ami</h3>
        {error ? <div className="form-error" role="alert">{error}</div> : !code ? <Spinner /> : (
          <>
            <QrCode qr={code.qr} className={left ? '' : 'off'} />
            <b className="idc-time" role="timer">{left ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Code expiré'}</b>
          </>
        )}
        <div className="idc-note"><Ic n="shield" /><span>Pas de demande à accepter<small className="hint">La première personne qui le scanne devient votre ami. N'envoyez pas ce code en image.</small></span></div>
        <button onClick={() => void make()}><Ic n="retry" /> Nouveau code</button>
      </div>
    </Modal>
  );
}
