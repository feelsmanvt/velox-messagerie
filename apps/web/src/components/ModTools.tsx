// Outils de l'équipe d'un serveur : mode calme, raisons toutes prêtes, essai de l'AutoMod, images déjà
// supprimées, adresse d'agenda et affiche avec QR code.
import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { api, mediaUrl } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { downloadFile } from '../lib/download';
import { closeModal, displayName, findChannel, getUser, hasPerm, openModal, PERMS, toast, useStore } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { inviteLink } from './ServerSettings';
import { Choice } from './Moderation';
import { copy, fmtDate, Modal, Spinner, Toggle } from './ui';
import { currentLang, loc, t } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');

// ------------------------------------------------------------------ Mode calme

export type Calm = { mode: 'slow' | 'read' | 'closed'; except: number[]; message: string; by: number | null; until: string };
/** Secondes entre deux messages imposées par le mode calme dans ce salon (0 : aucune). */
export function calmSlow(channelId: number): number {
  const s = useStore.getState();
  const ch: any = findChannel(channelId) ?? s.threadInfo[channelId];
  const c: Calm | null | undefined = ch?.server_id ? s.servers[ch.server_id]?.calm : null;
  return c?.mode === 'slow' && !c.except.includes(ch.parent ?? ch.id) && new Date(c.until).getTime() > Date.now() ? 30 : 0;
}

const DURATIONS: [number, string][] = [[15, '15 minutes'], [30, '30 minutes'], [60, '1 heure'], [180, '3 heures'], [720, '12 heures'], [1440, '1 jour'], [10080, '7 jours']];

export function CalmModal({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const [d, setD] = useState({ mode: 'slow' as Calm['mode'], minutes: 60, except: [] as number[], message: '' });
  const [busy, setBusy] = useState(false);
  const list = sp.channels.filter((c: any) => !c.ticket_owner && ['text', 'announcement', 'forum', 'voice', 'stage'].includes(c.kind));
  const go = () => { setBusy(true); void api(`/servers/${serverId}/calm`, { method: 'PUT', body: d }).then(() => { toast('Le serveur est en mode calme'); closeModal(); }, (e) => { fail(e); setBusy(false); }); };
  return (
    <Modal title="Calmer le serveur" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy} onClick={go}>Calmer le serveur</button></>}>
      <Choice label="Mode calme" value={d.mode} onChange={(mode) => setD({ ...d, mode })} options={[['slow', 'Ralentir', 'Un message toutes les 30 secondes par personne.'], ['read', 'Lecture seule', "Seule l'équipe peut écrire. Les salons vocaux restent ouverts."], ['closed', 'Tout fermer', "Plus de messages, plus d'entrées en vocal, plus de nouveaux membres."]]} />
      <div className="vx-two">
        <label>Durée<select value={d.minutes} onChange={(e) => setD({ ...d, minutes: Number(e.target.value) })}>{DURATIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Sauf dans<select value={0} onChange={(e) => setD({ ...d, except: [...d.except, Number(e.target.value)] })}><option value={0}>Ajouter un salon…</option>{list.filter((c: any) => !d.except.includes(c.id)).map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      {d.except.length > 0 && <div className="vx-chips">{d.except.map((id) => <button key={id} translate="no" title="Retirer" onClick={() => setD({ ...d, except: d.except.filter((x) => x !== id) })}>{list.find((c: any) => c.id === id)?.name} <Ic n="x" /></button>)}</div>}
      <label>Message affiché (facultatif)<input maxLength={200} value={d.message} placeholder="On fait une petite pause." onChange={(e) => setD({ ...d, message: e.target.value })} /></label>
      <small className="hint">Les réglages de chaque salon sont gardés : tout redevient comme avant à la fin ou quand vous arrêtez.</small>
    </Modal>
  );
}

export async function stopCalm(serverId: number) {
  if (await uiConfirm('Arrêter le mode calme maintenant ?', { ok: 'Arrêter' })) await api(`/servers/${serverId}/calm`, { method: 'DELETE' }).catch(fail);
}

export function CalmBanner({ serverId, channelId }: { serverId: number; channelId: number }) {
  const c: Calm | null | undefined = useStore((s) => s.servers[serverId]?.calm);
  const parent = useStore((s) => s.threadInfo[channelId]?.parent);
  useStore((s) => (c?.by ? s.users[c.by] : null));
  if (!c || new Date(c.until).getTime() < Date.now() || c.except.includes(parent ?? channelId)) return null;
  const end = new Date(c.until);
  const at = end.toLocaleString(loc(), { ...(end.toDateString() === new Date().toDateString() ? {} : { weekday: 'long' }), hour: '2-digit', minute: '2-digit' });
  return (
    <div className="calm-bar" role="status"><Ic n="snail" /><span className="grow"><b>Mode calme jusqu'à {at}</b>
      <small>{c.message ? <span translate="no">{c.message}</span> : c.mode === 'slow' ? 'Un message toutes les 30 secondes.' : c.mode === 'read' ? "Seule l'équipe peut écrire." : 'Le serveur est fermé pour le moment.'}{c.by && hasPerm(serverId, PERMS.MANAGE_MESSAGES) ? <> <span>Lancé par {displayName(getUser(c.by))}.</span></> : null}</small></span>
      {hasPerm(serverId, PERMS.MANAGE_CHANNELS) && <button onClick={() => void stopCalm(serverId)}>Arrêter</button>}</div>
  );
}

// ------------------------------------------------------------------ Raisons toutes prêtes

export type Reason = { label: string; text: string; action: 'warn' | 'timeout' | 'kick' | 'ban'; seconds: number };
const known = new Map<number, Reason[]>();
/** Raisons du serveur, chargées une fois. */
export async function reasonsOf(serverId: number): Promise<Reason[]> {
  if (!known.has(serverId)) known.set(serverId, await api<Reason[]>(`/servers/${serverId}/mod-reasons`).catch(() => []));
  return known.get(serverId)!;
}
/** Demande une raison, avec les raisons toutes prêtes du serveur au-dessus du champ. */
export async function askReason(serverId: number, message: string, value = ''): Promise<string | null> {
  return uiPrompt(message, value, { chips: await reasonsOf(serverId) });
}
const LENGTHS: [number, string][] = [[600, '10 minutes'], [3600, '1 heure'], [86400, '1 jour'], [604800, '7 jours']];
export const reasonAction = (r: Reason) => (r.action === 'warn' ? 'Avertissement' : r.action === 'kick' ? 'Expulsion' : r.action === 'ban' ? 'Bannissement' : `Exclusion ${t(LENGTHS.find(([v]) => v === r.seconds)?.[1] ?? `${Math.round(r.seconds / 60)} min`)}`);

export function ReasonsSection({ serverId }: { serverId: number }) {
  const [list, setList] = useState<Reason[] | null>(null);
  const [edit, setEdit] = useState<{ i: number; r: Reason } | null>(null);
  useEffect(() => void api(`/servers/${serverId}/mod-reasons`).then(setList, fail), [serverId]);
  if (!list) return <Spinner />;
  const save = (next: Reason[]) => void api(`/servers/${serverId}/mod-reasons`, { method: 'PUT', body: next }).then((r: any) => { setList(r); known.set(serverId, r); setEdit(null); }, fail);
  const r = edit?.r;
  const set = (p: Partial<Reason>) => setEdit({ ...edit!, r: { ...edit!.r, ...p } });
  const form = r && (
    <section className="form-block">
      <div className="vx-two"><label>Nom<input autoFocus maxLength={40} value={r.label} onChange={(e) => set({ label: e.target.value })} /></label>
        <label>Sanction proposée<select value={r.action === 'timeout' ? String(r.seconds) : r.action} onChange={(e) => set(/^\d/.test(e.target.value) ? { action: 'timeout', seconds: Number(e.target.value) } : { action: e.target.value as Reason['action'], seconds: 0 })}>
          <option value="warn">Avertissement</option>{LENGTHS.map(([v, l]) => <option key={v} value={v}>{`Exclusion ${l}`}</option>)}<option value="kick">Expulsion</option><option value="ban">Bannissement</option></select></label></div>
      <label>Texte envoyé à la personne<textarea rows={2} maxLength={300} value={r.text} onChange={(e) => set({ text: e.target.value })} /></label>
      <div className="row"><button onClick={() => setEdit(null)}>Annuler</button><button className="primary" disabled={!r.label.trim() || !r.text.trim()} onClick={() => save(edit!.i < 0 ? [...list, r] : list.map((x, k) => (k === edit!.i ? r : x)))}>Enregistrer</button></div>
    </section>
  );
  return (
    <div className="col">
      <div className="row"><h3 className="grow">Raisons toutes prêtes</h3>{list.length < 25 && <button onClick={() => setEdit({ i: -1, r: { label: '', text: '', action: 'warn', seconds: 0 } })}><Ic n="plus" /> Ajouter</button>}</div>
      {edit?.i === -1 && form}
      {list.map((x, i) => (edit?.i === i ? <div key={i}>{form}</div> : (
        <div key={i} className="vx-line"><Ic n="note" /><span><b translate="no">{x.label}</b><small translate="no">{x.text}</small></span><span className="vx-tag">{reasonAction(x)}</span>
          <button className="icon-btn" title="Modifier" aria-label="Modifier" onClick={() => setEdit({ i, r: x })}><Ic n="edit" /></button>
          <button className="icon-btn" title="Supprimer" aria-label="Supprimer" onClick={() => save(list.filter((_, k) => k !== i))}><Ic n="trash" /></button></div>
      )))}
      <small className="hint">Choisir une raison remplit le texte et propose la sanction. L'équipe peut toujours tout changer avant de valider. 25 au maximum.</small>
    </div>
  );
}

// ------------------------------------------------------------------ AutoMod : essai et images déjà supprimées

const RULES: Record<string, [IconName, string]> = { words: ['ban', 'Mots interdits'], invites: ['userPlus', "Invitations vers d'autres serveurs"], links: ['link', 'Liens'], mentions: ['at', 'Mentions en masse'], caps: ['textSize', 'Majuscules'] };
const DOES: Record<string, string> = { delete: 'Bloquer', warn: 'Avertir', timeout: 'Exclure' };

export function AutoModTab({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const [text, setText] = useState('');
  const [role, setRole] = useState(0);
  const [chan, setChan] = useState(0);
  const [r, setR] = useState<any>(null);
  const [img, setImg] = useState<any>(null);
  useEffect(() => void api(`/servers/${serverId}/blocked-images`).then(setImg, fail), [serverId]);
  useEffect(() => {
    if (!text.trim()) return setR(null);
    let on = true;
    const h = setTimeout(() => void api(`/servers/${serverId}/automod/test`, { body: { text, role_id: role || null, channel_id: chan || null } }).then((x) => on && setR(x), fail), 400);
    return () => { on = false; clearTimeout(h); };
  }, [text, role, chan, serverId]);
  const guard = (p: any) => { const n = { ...img, ...p }; setImg(n); void api(`/servers/${serverId}/blocked-images`, { method: 'PUT', body: { enabled: n.enabled, alert: n.alert, keep_days: n.keep_days } }).then(setImg, (e) => { fail(e); setImg(img); }); };
  const hits = r?.rules.filter((x: any) => x.hit).length ?? 0;
  const found = (x: any) => (!x.on ? 'Règle désactivée' : x.code === 'mentions' ? `${x.found.split('/')[0]} mentions, ${x.found.split('/')[1]} au maximum` : x.code === 'caps' ? `${x.found} de majuscules, limite à 75 %` : x.found || 'Rien trouvé');
  return (
    <div className="col mod-tab">
      <div className="row"><h3 className="grow">Essayer une phrase</h3><button onClick={() => openModal('serverSettings', { serverId, tab: 'bots' })}><Ic n="shield" /> Modifier les règles</button></div>
      <textarea rows={2} maxLength={4000} aria-label="Phrase à essayer" placeholder="Écrivez une phrase pour voir si elle passerait" value={text} onChange={(e) => setText(e.target.value)} />
      {r && <>
        <div className={`vx-line automod-verdict ${r.blocked ? 'no' : ''}`}><Ic n={r.blocked ? 'ban' : 'check'} /><span><b>{r.blocked ? 'Ce message serait bloqué' : 'Ce message passerait'}</b><small>{r.skipped === 'role' ? 'Ce rôle est exempté.' : r.skipped === 'channel' ? 'Ce salon est exempté.' : `${hits} règle${hits > 1 ? 's' : ''} sur ${r.rules.length} réagi${hits > 1 ? 'ssent' : 't'}`}</small></span></div>
        {[...r.rules].sort((a: any, b: any) => Number(b.hit) - Number(a.hit)).map((x: any) => <div key={x.code} className={`vx-line ${x.on ? '' : 'muted'}`}><Ic n={x.hit ? RULES[x.code][0] : x.on ? 'check' : 'minus'} /><span><b>{RULES[x.code][1]}</b><small>{found(x)}</small></span><span className="vx-tag">{!x.on ? 'Désactivée' : x.hit ? DOES[r.action] ?? 'Bloquer' : 'Laisse passer'}</span></div>)}
      </>}
      <div className="vx-two">
        <label>Essayer comme<select value={role} onChange={(e) => setRole(Number(e.target.value))}><option value={0}>Nouveau membre</option>{sp.roles.filter((x: any) => !x.is_default).map((x: any) => <option translate="no" key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Dans<select value={chan} onChange={(e) => setChan(Number(e.target.value))}><option value={0}>N'importe quel salon</option>{sp.channels.filter((c: any) => c.kind === 'text').map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      <small className="hint">Rien n'est envoyé et personne n'est sanctionné.</small>
      <h3>Images déjà supprimées</h3>
      {!img ? <Spinner /> : <>
        <Toggle checked={img.enabled} onChange={(enabled) => guard({ enabled })} label="Bloquer une image retirée par l'équipe" hint="Même si elle a été réduite, recadrée légèrement ou enregistrée à nouveau." />
        {img.enabled && <div className="vx-two">
          <label>Quand elle revient<select value={img.alert ? 1 : 0} onChange={(e) => guard({ alert: e.target.value === '1' })}><option value={1}>Bloquer et prévenir l'équipe</option><option value={0}>Bloquer seulement</option></select></label>
          <label>Garder la liste<select value={img.keep_days} onChange={(e) => guard({ keep_days: Number(e.target.value) })}><option value={30}>30 jours</option><option value={90}>90 jours</option><option value={365}>1 an</option></select></label></div>}
        {img.total > 0 && <b>{img.total} image{img.total > 1 ? 's' : ''} dans la liste</b>}
        {img.items.map((x: any) => <div key={x.id} className="vx-line"><Ic n="eyeOff" /><span><b>Ajoutée {x.by ? `par ${displayName(x.by)} ` : ''}le {fmtDate(x.created_at)}</b><small>{x.hits ? `Bloquée ${x.hits} fois` : 'Jamais revenue'}</small></span><button onClick={() => void api(`/servers/${serverId}/blocked-images/${x.id}`, { method: 'DELETE' }).then(setImg, fail)}>Retirer</button></div>)}
        <small className="hint">Zouplin garde seulement une empreinte de l'image, pas l'image. Les conversations privées, chiffrées, ne sont jamais concernées.</small>
      </>}
    </div>
  );
}

// ------------------------------------------------------------------ Agenda

export function AgendaModal({ serverId }: { serverId: number }) {
  const name = useStore((s) => s.servers[serverId]?.server.name);
  const [d, setD] = useState<{ url: string; mine_only: boolean } | null>(null);
  const [help, setHelp] = useState(false);
  const path = `/servers/${serverId}/agenda`;
  useEffect(() => void api(path).then(setD, (e) => { fail(e); closeModal(); }), [path]);
  const renew = async () => { if (await uiConfirm("Changer l'adresse ? Les agendas qui utilisent l'ancienne ne se mettront plus à jour.", { ok: 'Changer' })) await api(path, { method: 'POST' }).then((r: any) => { setD(r); toast('Nouvelle adresse créée'); }, fail); };
  return (
    <Modal title="Ajouter les événements à mon agenda" footer={<><button className="foot-left" disabled={!d} onClick={() => void renew()}>Changer l'adresse</button><button className="primary" onClick={closeModal}>Terminé</button></>}>
      <p>Les événements de {name} apparaissent dans l'agenda de votre téléphone et se mettent à jour tout seuls.</p>
      {!d ? <Spinner /> : <>
        <div className="row"><input className="grow mono" readOnly aria-label="Adresse de l'agenda" value={d.url.replace(/^https?:\/\//, '').replace(/agenda\/.+\.ics/, 'agenda/••••••••.ics')} /><button className="primary" onClick={() => void copy(d.url)}><Ic n="copy" /> Copier</button></div>
        <div className="vx-two"><a className="btn" href={d.url.replace(/^https?:/, 'webcal:')}><Ic n="calendarPlus" /> Ouvrir dans mon agenda</a><button aria-expanded={help} onClick={() => setHelp(!help)}><Ic n="book" /> Aide Google Agenda</button></div>
        {help && <ol className="agenda-help"><li>Copiez l'adresse ci-dessus.</li><li>Ouvrez Google Agenda sur un ordinateur.</li><li>À côté de « Autres agendas », choisissez « + », puis « À partir de l'URL ».</li><li>Collez l'adresse et ajoutez l'agenda : il apparaît aussi sur votre téléphone.</li></ol>}
        <Toggle checked={d.mine_only} onChange={(mine_only) => void api(path, { method: 'PATCH', body: { mine_only } }).then(setD, fail)} label="Seulement ceux qui m'intéressent" />
      </>}
      <small className="hint">Cette adresse est personnelle. Si vous la partagez par erreur, changez-la : l'ancienne ne marchera plus. L'agenda peut mettre quelques heures à se mettre à jour.</small>
    </Modal>
  );
}

// ------------------------------------------------------------------ Affiche avec QR code

const FORMATS: Record<string, [string, number, number]> = { a4: ['A4', 1240, 1754], a5: ['A5', 1240, 1754], story: ['Story de téléphone', 1080, 1920], square: ['Carré', 1240, 1240] };

async function picture(url: string): Promise<ImageBitmap | null> {
  try { const r = await fetch(url); return r.ok ? await createImageBitmap(await r.blob()) : null; } catch { return null; }
}
async function svgPicture(url: string): Promise<HTMLImageElement | null> {
  return new Promise((done) => { const i = new Image(); i.onload = () => done(i); i.onerror = () => done(null); i.src = url; });
}

/** L'affiche est dessinée sur l'appareil : rien n'est envoyé. */
async function draw(cv: HTMLCanvasElement, o: { name: string; text: string; link: string; format: string; dark: boolean; banner: string | null }) {
  const [, W, H] = FORMATS[o.format];
  const image = o.banner ? await picture(o.banner) : null;
  const logo = await svgPicture('/logo.svg');
  await document.fonts?.ready;
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  const ink = o.dark ? '#fafafa' : '#0a0a0a', soft = o.dark ? '#a3a3a3' : '#525252';
  const font = getComputedStyle(document.body).fontFamily;
  g.fillStyle = o.dark ? '#0f0f11' : '#ffffff'; g.fillRect(0, 0, W, H);
  g.textAlign = 'center';
  const lines = (s: string, max: number, limit: number) => {
    const out: string[] = []; let cur = '';
    // Un mot plus large que l'affiche (ou un texte sans espaces) est coupé.
    for (const w of s.split(/\s+/).flatMap((w) => { const p: string[] = []; let c = ''; for (const x of w) { if (g.measureText(c + x).width > max) { p.push(c); c = ''; } c += x; } return [...p, c]; })) {
      if (cur && g.measureText(`${cur} ${w}`).width > max) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
    }
    if (cur) out.push(cur);
    if (out.length > limit) { out.length = limit; out[limit - 1] = out[limit - 1].replace(/.$/u, '…'); }
    return out;
  };
  const small = o.format === 'square';
  let y = 90;
  if (image) {
    const h = small ? 250 : 460, w = W - 180, k = Math.max(w / image.width, h / image.height);
    g.save(); g.beginPath(); g.roundRect(90, y, w, h, 24); g.clip();
    g.drawImage(image, 90 + (w - image.width * k) / 2, y + (h - image.height * k) / 2, image.width * k, image.height * k); g.restore();
    y += h + (small ? 40 : 60);
  } else y += small ? 60 : 180;
  g.fillStyle = ink; g.font = `700 ${small ? 72 : 96}px ${font}`;
  for (const l of lines(o.name, W - 200, 2)) { y += small ? 72 : 96; g.fillText(l, W / 2, y); y += 14; }
  y += 24; g.fillStyle = soft; g.font = `400 ${small ? 36 : 46}px ${font}`;
  for (const l of lines(o.text, W - 260, small ? 2 : 4)) { y += small ? 44 : 60; g.fillText(l, W / 2, y); }
  const q = qrcode(0, 'M'); q.addData(o.link); q.make();
  const n = q.getModuleCount(), foot = small ? 170 : 220, room = H - y - foot;
  const cell = Math.max(3, Math.floor(Math.min(room - 80, W * 0.52) / (n + 8))), side = cell * (n + 8);
  const x0 = Math.round((W - side) / 2), y0 = Math.round(y + (room - side) / 2 + 10);
  g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(x0, y0, side, side, 20); g.fill();
  g.fillStyle = '#000000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) g.fillRect(x0 + (c + 4) * cell, y0 + (r + 4) * cell, cell, cell);
  g.fillStyle = soft; g.font = `400 ${small ? 32 : 40}px ${font}`;
  g.fillText(t('Scannez pour nous rejoindre'), W / 2, H - foot + (small ? 40 : 60));
  g.fillStyle = ink; g.font = `700 44px ${font}`;
  const wide = g.measureText('Zouplin').width, left = (W - wide - (logo ? 72 : 0)) / 2;
  if (logo) g.drawImage(logo, left, H - 122, 56, 56);
  g.textAlign = 'left'; g.fillText('Zouplin', left + (logo ? 72 : 0), H - 78);
}

export function PosterModal({ serverId }: { serverId: number }) {
  const sv = useStore((s) => s.servers[serverId].server);
  const [d, setD] = useState({ text: String(sv.description ?? '').slice(0, 160), format: 'a4', dark: false, hours: 0, banner: true });
  const [codes, setCodes] = useState<Record<number, string>>({});
  const ref = useRef<HTMLCanvasElement>(null);
  const code = codes[d.hours];
  const link = code ? inviteLink(code) : '';
  useEffect(() => { if (!code) void api(`/servers/${serverId}/invites`, { body: { expires_hours: d.hours || null, max_uses: null } }).then((r: any) => setCodes((x) => ({ ...x, [d.hours]: r.code })), fail); }, [d.hours]);
  const banner = d.banner && sv.banner_url ? mediaUrl(sv.banner_url) : null;
  useEffect(() => {
    if (!link || !ref.current) return;
    // Dessinée à part puis posée d'un coup : pas de clignotement, et la dernière saisie gagne.
    let on = true;
    const h = setTimeout(async () => { const cv = document.createElement('canvas'); await draw(cv, { ...d, name: sv.name, link, banner }); if (on && ref.current) { ref.current.width = cv.width; ref.current.height = cv.height; ref.current.getContext('2d')!.drawImage(cv, 0, 0); } }, 150);
    return () => { on = false; clearTimeout(h); };
  }, [d, link, banner, sv.name]);
  const file = useMemo(() => `Affiche ${sv.name}.png`, [sv.name]);
  const blob = () => new Promise<Blob>((ok, no) => ref.current!.toBlob((b) => (b ? ok(b) : no(new Error("L'image n'a pas pu être créée"))), 'image/png'));
  const save = async () => { const url = URL.createObjectURL(await blob()); await downloadFile(url, file, 'image/png'); setTimeout(() => URL.revokeObjectURL(url), 60_000); };
  const share = async () => {
    const f = new File([await blob()], 'affiche.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], text: link }).catch(() => {});
    else await copy(link);
  };
  const print = async () => {
    const url = URL.createObjectURL(await blob());
    const box = document.createElement('div'); box.className = 'print-poster'; box.dataset.size = d.format;
    const page = document.createElement('style'); page.textContent = `@page { size: ${d.format === 'a5' ? 'A5' : 'A4'} portrait; margin: 0; }`;
    const img = new Image(); img.alt = ''; img.src = url; await img.decode();
    box.append(page, img); document.body.appendChild(box);
    window.addEventListener('afterprint', () => { box.remove(); URL.revokeObjectURL(url); }, { once: true });
    window.print();
  };
  return (
    <Modal wide title="Affiche du serveur" footer={<><button disabled={!link} onClick={() => void share()}>Partager</button><button disabled={!link} onClick={() => void save().catch(fail)}><Ic n="download" /> Télécharger l'image</button>{!(window as any).VeloxAndroid && <button className="primary" disabled={!link} onClick={() => void print().catch(fail)}><Ic n="printer" /> Imprimer</button>}</>}>
      <div className="poster">
        <canvas ref={ref} role="img" aria-label="Aperçu de l'affiche" lang={currentLang()} />
        <div className="col">
          <label>Texte<textarea rows={3} maxLength={160} value={d.text} onChange={(e) => setD({ ...d, text: e.target.value })} /></label>
          <div className="vx-two"><label>Format<select value={d.format} onChange={(e) => setD({ ...d, format: e.target.value })}>{Object.entries(FORMATS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Couleur<select value={d.dark ? 'dark' : 'light'} onChange={(e) => setD({ ...d, dark: e.target.value === 'dark' })}><option value="light">Clair</option><option value="dark">Sombre</option></select></label></div>
          <label>Invitation<select value={d.hours} onChange={(e) => setD({ ...d, hours: Number(e.target.value) })}><option value={0}>Sans date de fin</option><option value={720}>Valable 30 jours</option><option value={168}>Valable 7 jours</option></select></label>
          {sv.banner_url && <Toggle checked={d.banner} onChange={(v) => setD({ ...d, banner: v })} label="Montrer la bannière" />}
          <small className="hint">Le QR code mène à cette invitation. Si vous la supprimez, l'affiche ne marche plus.</small>
        </div>
      </div>
    </Modal>
  );
}
