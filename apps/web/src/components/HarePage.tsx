// « Mon lapin » (tenue, photo de profil), le lapin des flammes et la carte de saison.
import { useEffect, useState } from 'react';
import { api, uploadFile } from '../lib/api';
import { updateSettings, useSettings } from '../lib/settings';
import { navigate, openModal, S, setS, toast, useStore } from '../lib/store';
import { mediaUrl } from '../lib/api';
import { Hare, HARE_COLORS, HARE_ITEMS, hareSvg, type HareItem, type HareLook, type HareSlot } from './Hare';
import { Ic } from './Icon';
import { Spinner } from './ui';
import { loc, t } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');
const TABS: [string, string, (i: HareItem) => boolean][] = [
  ['all', 'Tout', () => true], ['eyes', 'Lunettes', (i) => i.slot === 'eyes'], ['head', 'Tête', (i) => i.slot === 'head'],
  ['neck', 'Cou', (i) => i.slot === 'neck'], ['face', 'Visage', (i) => i.slot === 'face'], ['plus', 'Collection', (i) => !!i.plus],
];

/** Image PNG carrée du lapin, sur un fond uni, pour la photo de profil. */
async function toPng(look: HareLook): Promise<Blob> {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(hareSvg(look, false, 'width="420" height="440"'));
  await img.decode();
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const x = c.getContext('2d')!;
  x.fillStyle = '#26262b';
  x.fillRect(0, 0, 512, 512);
  x.drawImage(img, 66, 52, 380, 398);
  return new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error('Image impossible à créer'))), 'image/png'));
}

export function HarePage() {
  const [look, setLook] = useState<HareLook | null>(null);
  const [owned, setOwned] = useState<string[]>([]);
  const [saved, setSaved] = useState('');
  const [tab, setTab] = useState('all');
  const [busy, setBusy] = useState(false);
  useEffect(() => void api('/me/hare').then((d) => { const l = { color: HARE_COLORS[0], ...d.look }; setLook(l); setSaved(JSON.stringify(l)); setOwned(d.owned); }).catch(fail), []);
  if (!look) return <div className="center-msg"><Spinner /></div>;
  const has = (i: HareItem) => (!i.how && !i.plus) || owned.includes(i.code);
  const items = HARE_ITEMS.filter(TABS.find((t) => t[0] === tab)![2]);
  const wear = (i: HareItem) => {
    if (!has(i)) return toast(i.plus ? 'Collection réservée à Zouplin+' : `À gagner : ${t(i.how ?? '')}`);
    setLook({ ...look, [i.slot]: look[i.slot] === i.code ? null : i.code });
  };
  const random = () => {
    const pick = (slot: HareSlot, odds: number) => { const l = HARE_ITEMS.filter((i) => i.slot === slot && has(i)); return Math.random() < odds ? l[Math.floor(Math.random() * l.length)].code : null; };
    setLook({ color: HARE_COLORS[Math.floor(Math.random() * HARE_COLORS.length)], eyes: pick('eyes', 0.6), head: pick('head', 0.7), neck: pick('neck', 0.5), face: pick('face', 0.3) });
  };
  const store = async () => {
    await api('/me/hare', { method: 'PUT', body: { color: look.color, eyes: look.eyes ?? null, head: look.head ?? null, neck: look.neck ?? null, face: look.face ?? null } });
    setSaved(JSON.stringify(look));
  };
  const asAvatar = async () => {
    setBusy(true);
    try {
      await store();
      const up = await uploadFile(await toPng(look), 'lapin.png');
      const u = await api('/me', { method: 'PATCH', body: { avatar_url: up.url } });
      setS({ me: { ...S().me!, ...u }, users: { ...S().users, [u.id]: { ...S().users[u.id], ...u } } });
      toast('Votre lapin est votre photo de profil');
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <div className="friends one-col">
      <header className="chat-head"><b><Ic n="hare" /> Mon lapin</b></header>
      <div className="friends-body hare-page">
        <div className="col hare-side">
          <div className="hare-show"><Hare size={230} label="Aperçu de mon lapin" {...look} /></div>
          <div className="hare-sizes"><Hare size={48} {...look} /><Hare size={32} {...look} /><Hare size={20} {...look} /></div>
          <button className="primary" disabled={busy} onClick={() => void asAvatar()}>{busy ? 'Un instant…' : 'Utiliser comme photo de profil'}</button>
          <button onClick={random}><Ic n="sparkles" /> Au hasard</button>
          <button disabled={JSON.stringify(look) === saved} onClick={() => void store().then(() => toast('Tenue enregistrée'), fail)}>Enregistrer la tenue</button>
        </div>
        <div className="col">
          <b>Couleur</b>
          <div className="hare-colors" role="group" aria-label="Couleur">{HARE_COLORS.map((c, i) => <button key={c} className={look.color === c ? 'on' : ''} style={{ background: c }} aria-pressed={look.color === c} aria-label={`Couleur ${i + 1}`} onClick={() => setLook({ ...look, color: c })} />)}
            <label className="hare-any" title="Autre couleur"><Ic n="palette" /><input type="color" value={look.color} aria-label="Autre couleur" onChange={(e) => setLook({ ...look, color: e.target.value })} /></label></div>
          <div className="vx-tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
          <div className="hare-grid">
            {tab !== 'plus' && <button onClick={() => setLook(tab === 'all' ? { color: look.color } : { ...look, [tab]: null })}><Hare size={62} color={look.color} /><small>Aucun</small></button>}
            {items.map((i) => (
              <button key={i.code} className={look[i.slot] === i.code ? 'on' : ''} aria-pressed={look[i.slot] === i.code} data-locked={!has(i) || undefined} title={has(i) ? i.name : i.plus ? `${t(i.name)} : collection Zouplin+` : `${t(i.name)} : ${t(i.how ?? '')}`} onClick={() => wear(i)}>
                <Hare size={62} color={look.color} {...{ [i.slot]: i.code }} /><small>{i.name}</small>{(i.how || i.plus) && <span className="hare-lock"><Ic n={i.plus ? 'crown' : has(i) ? 'check' : 'gift'} /></span>}
              </button>
            ))}
          </div>
          <small className="hint hare-legend"><span><Ic n="gift" /> À gagner : quêtes, flammes, parrainage, saisons</span><span><Ic n="crown" /> Collection Zouplin+</span></small>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Lapin des flammes

const STEPS: [number, number, HareLook][] = [[1, 44, {}], [7, 66, {}], [30, 88, { neck: 'echarpe' }], [100, 106, { head: 'couronne' }]];
const stepOf = (n: number) => [...STEPS].reverse().find((s) => n >= s[0]) ?? STEPS[0];

/** Il dort quand il reste moins de 6 heures et qu'il manque une photo. */
function useAsleep(f: any): number | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  if (f?.status !== 'active' || !f.deadline || f.members?.every((m: any) => m.submitted_today)) return null;
  const left = new Date(f.deadline).getTime() - now;
  return left > 0 && left < 6 * 3600_000 ? left : null;
}

export function FlameHare({ flame }: { flame: any }) {
  const asleep = useAsleep(flame) != null;
  const [, , look] = stepOf(flame.count);
  const next = STEPS.find((s) => s[0] > flame.count);
  const from = stepOf(flame.count)[0];
  return (
    <div className="flame-hare">
      <Hare size={120} asleep={asleep} {...look} label={asleep ? "Le lapin s'endort" : 'Le lapin de la flamme'} />
      {next && <><div className="inv-bar"><i style={{ width: `${Math.max(3, ((flame.count - Math.min(from, flame.count)) / (next[0] - from)) * 100)}%` }} /></div>
        <small className="muted">{next[0] - flame.count} jour{next[0] - flame.count > 1 ? 's' : ''} avant {next[0] === 100 ? 'sa couronne' : next[0] === 30 ? 'son écharpe' : 'de grandir'}</small></>}
      <div className="flame-steps">{STEPS.map(([n, size, l]) => <span key={n} data-done={flame.count >= n || undefined}><Hare size={size * 0.55} {...l} /><small>{n} j</small></span>)}</div>
      {asleep && <p className="hint">Il s'endort : il reste moins de 6 heures et une photo manque. Il se réveille aussitôt après.</p>}
    </div>
  );
}

/** En haut d'une conversation privée qui a une flamme. */
export function FlameBar({ channelId }: { channelId: number }) {
  const on = useStore((s) => s.privateChannels.find((c) => c.id === channelId)?.flame?.status === 'active');
  const flame = useStore((s) => s.flames[channelId]?.flame);
  useEffect(() => {
    if (on && !S().flames[channelId]) void api(`/channels/${channelId}/flame`).then((f) => setS({ flames: { ...S().flames, [channelId]: f } })).catch(() => {});
  }, [channelId, on]);
  const left = useAsleep(flame);
  const me = useStore((s) => s.me?.id);
  if (!on || flame?.status !== 'active') return null;
  const mine = flame.members.find((m: any) => m.user_id === me);
  const n = `${flame.count} jour${flame.count > 1 ? 's' : ''}`;
  const h = left ? Math.floor(left / 3600_000) : 0;
  return (
    <div className="flame-bar" data-asleep={left != null || undefined}>
      <button className="flame-bar-main" title="Ouvrir la flamme" onClick={() => setS({ rightPanel: 'flame' })}>
        <Hare size={left != null ? 38 : 26} asleep={left != null} {...stepOf(flame.count)[2]} />
        <span><b>{left != null && <Ic n="hourglass" className="shape-only" />}{n}</b><small>{left != null ? `Le lapin s'endort : encore ${h ? `${h} h` : `${Math.max(1, Math.floor(left / 60_000))} min`} pour garder la flamme`
          : flame.members.every((m: any) => m.submitted_today) ? 'Photos du jour envoyées' : mine?.submitted_today ? 'Votre photo est envoyée' : 'Photo du jour à envoyer'}</small></span>
      </button>
      {left != null && mine && !mine.submitted_today && <button className="primary" onClick={() => openModal('flameCamera', { flameId: flame.id, channelId })}><Ic n="camera" /> Envoyer une photo</button>}
    </div>
  );
}

// ------------------------------------------------------------------ Saisons

const SEASONS: Record<string, { title: string; icon: 'frozen' | 'moon' | 'sun'; look: HareLook; gift: string }> = {
  noel: { title: "C'est la saison de Noël", icon: 'frozen', look: { head: 'noel' }, gift: 'un bonnet' },
  halloween: { title: "C'est la saison d'Halloween", icon: 'moon', look: { color: '#FF9B5E', head: 'sorcier' }, gift: 'un chapeau pointu' },
  ete: { title: "C'est la saison de l'été", icon: 'sun', look: { color: '#F5C542', head: 'paille' }, gift: 'un chapeau de paille' },
};
const SPOTS = [[6, 12, 18], [22, 62, 12], [41, 10, 14], [63, 58, 20], [80, 14, 12], [93, 66, 16]];

export function SeasonCard() {
  const s = useSettings();
  const [d, setD] = useState<any>(null);
  const on = s.seasonDecor !== false;
  useEffect(() => { if (on) void api('/me/season').then((r) => setD(r.season)).catch(() => {}); }, [on]);
  const until = d && new Date(d.until + 'T12:00').toLocaleDateString(loc(), { day: 'numeric', month: 'long' });
  if (!on || !d || !SEASONS[d.code]) return null;
  // Tout est déjà récupéré : la carte peut être rangée pour la saison.
  if (s.seasonSeen === `${d.code}-${d.until}`) return null;
  const x = SEASONS[d.code];
  return (
    <section className="season-card" data-season={d.code} aria-label={x.title}>
      {SPOTS.map(([l, t, z]) => <span key={l} className="season-spot" style={{ left: `${l}%`, top: `${t}%` }}><Ic n={x.icon} size={z} /></span>)}
      <Hare size={96} {...x.look} />
      <div className="col">
        <b>{x.title}</b>
        <span className="muted">Jusqu'au {until} : {d.stickers.length} autocollants et {t(x.gift)} pour votre lapin.</span>
        <div className="season-stickers">{d.stickers.map((k: any) => <img key={k.id} src={mediaUrl(k.url)} alt={k.name} title={k.name} />)}</div>
        <div className="row wrap">
          {d.claimed ? <><button className="primary" onClick={() => navigate({ view: 'home', page: 'hare' })}><Ic n="hare" /> Voir mon lapin</button><button onClick={() => void updateSettings({ seasonSeen: `${d.code}-${d.until}` })}>Ranger la carte</button></>
            : <button className="primary" onClick={() => void api('/me/season', { method: 'POST' }).then((r) => { setD(r.season); toast('Autocollants et accessoire ajoutés'); }, fail)}>Récupérer</button>}
          <button onClick={() => { void updateSettings({ seasonDecor: false }); toast('Décor coupé : Paramètres, Apparence pour le remettre'); }}>Couper le décor</button>
        </div>
      </div>
    </section>
  );
}
