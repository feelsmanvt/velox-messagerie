// Boosts de serveur : niveaux donnés par l'Owner de Zouplin, flamme du serveur, effets animés
// de l'icône et de la bannière, lien court, et intégrations (webhooks entrants et sortants, flux RSS).
import { cropImage } from '../lib/crop';
import { useEffect, useState } from 'react';
import { api, mediaUrl, publicBase, uploadFile } from '../lib/api';
import { openModal, refreshServer, refreshServerList, S, toast, useStore, type ServerFlame } from '../lib/store';
import { Ic } from './Icon';
import { ProfileEffect } from './ProfileEffects';
import { copy, Modal, Toggle } from './ui';
import { loc, t as tr } from '../lib/i18n';

export const TIERS = [
  { level: 1, boosts: 2, name: 'Étincelle', perks: ['Flamme du serveur, 1 bouclier par mois', "Effet animé sur l'icône", 'Lien court personnalisé'] },
  { level: 2, boosts: 7, name: 'Brasier', perks: ['2 boucliers par mois', 'Effet animé sur la bannière', 'Rôles en dégradé et icônes animées'] },
  { level: 3, boosts: 14, name: 'Supernova', perks: ['4 boucliers par mois', "Effets premium : Pluie d'étoiles, Braises, Neige, Holographique, Orbite"] },
];
const BASIC = ['etincelles', 'lueur', 'particules', 'aurore_boreale'];
const PREMIUM = ['pluie_etoiles', 'braises_plus', 'neige', 'holo', 'orbite'];
export const EFFECT_NAMES: Record<string, string> = {
  etincelles: 'Étincelles', lueur: 'Lueur', particules: 'Particules', aurore_boreale: 'Aurore boréale',
  pluie_etoiles: "Pluie d'étoiles", braises_plus: 'Braises', neige: 'Neige', holo: 'Holographique', orbite: 'Orbite',
};
export const ROLE_ANIMS: [string, string][] = [['', 'Aucune'], ['pulse', 'Pulsation'], ['spin', 'Rotation'], ['bounce', 'Rebond'], ['shine', 'Éclat'], ['float', 'Flottement']];

/** Effets disponibles à ce niveau (la bannière demande le niveau 2). */
export function effectsFor(level: number, banner: boolean): string[] {
  if (level < (banner ? 2 : 1)) return [];
  return level >= 3 ? [...BASIC, ...PREMIUM] : BASIC;
}

const tierName = (level: number) => tr(TIERS.find((t) => t.level === level)?.name ?? '');

export function BoostBadge({ level, compact }: { level?: number | null; compact?: boolean }) {
  if (!level) return null;
  return (
    <span className="boost-badge" title={`Serveur boosté : niveau ${level} (${tierName(level)})`}>
      <Ic n="rocket" />{compact ? level : `Niveau ${level}`}
    </span>
  );
}

/** « Serveur en feu : N jours », avec la progression du jour. */
export function ServerFlameBar({ flame }: { flame?: ServerFlame | null }) {
  if (!flame) return null;
  const pct = Math.min(100, Math.round((flame.posters_today / Math.max(1, flame.threshold)) * 100));
  return (
    <div className={`server-flame ${flame.count > 0 ? 'on' : ''} ${flame.lit_today ? 'lit' : ''}`}
      title={`Record : ${flame.best} jour(s). Aujourd'hui : ${flame.posters_today}/${flame.threshold} membres ont posté. Boucliers restants ce mois-ci : ${flame.shields_left}/${flame.shields_per_month}.`}>
      <Ic n="flame" />
      <span>{flame.count > 0 ? <>Serveur en feu : <b>{flame.count} jour{flame.count > 1 ? 's' : ''}</b></> : 'Flamme à allumer'}</span>
      <span className="server-flame-shields" aria-label={`${flame.shields_left} bouclier(s)`}><Ic n="shield" />{flame.shields_left}</span>
      {!flame.lit_today && <span className="server-flame-progress"><i style={{ width: pct + '%' }} /></span>}
    </div>
  );
}

/** Icône de serveur avec son effet animé éventuel. */
export function ServerIcon({ sv, size = 48 }: { sv: any; size?: number }) {
  return (
    <span className="srv-icon" style={{ width: size, height: size }}>
      {sv.icon_url ? <img src={mediaUrl(sv.icon_url)} alt="" /> : <span className="rail-initials">{String(sv.name ?? '').slice(0, 2).toUpperCase()}</span>}
      {sv.icon_effect && sv.boost_level > 0 && <span className="srv-fx"><ProfileEffect code={sv.icon_effect} /></span>}
    </span>
  );
}

// ------------------------------------------------------------------ Booster un serveur

const SOURCE_LABEL: Record<string, string> = { plus: 'Inclus avec Zouplin+', gift: "Offert par l'équipe Zouplin", purchase: 'Acheté' };

type MyBoost = { id: number; source: string; expires_at: string | null; server_id: number | null; server_name: string | null };

/** Fenêtre « Booster le serveur » : chacun place ses boosts (Zouplin+, offerts, achetés) ; le niveau suit
 *  le nombre total de boosts. L'Owner de Zouplin peut en plus fixer directement un niveau. */
export function BoostModal({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const isOwner = !!useStore((s) => s.me?.is_owner);
  const [mine, setMine] = useState<{ boosts: MyBoost[]; price_eur: number; purchase_available: boolean } | null>(null);
  const [level, setLevel] = useState<number>(sp?.server.granted_level ?? sp?.server.boost_level ?? 0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/me/boosts').then(setMine).catch((e) => toast(e.message, 'error'));
  }, []);
  if (!sp) return null;
  const sv = sp.server;
  const total: number = sv.boosts ?? 0;
  const cur: number = sv.boost_level ?? 0;
  const next = TIERS.find((t) => t.level === cur + 1);
  const refresh = async () => {
    await refreshServer(serverId);
    await refreshServerList();
  };
  const place = async (b: MyBoost, target: number | null) => {
    setBusy(true);
    try {
      const r = await api(`/me/boosts/${b.id}`, { method: 'PUT', body: { server_id: target } });
      setMine((m) => (m ? { ...m, boosts: r.boosts } : m));
      await refresh();
      toast(target ? 'Boost placé sur ce serveur' : 'Boost retiré de ce serveur');
    } catch (e: any) {
      toast(e.message, 'error');
    }
    setBusy(false);
  };
  const saveLevel = async () => {
    setBusy(true);
    try {
      await api(`/servers/${serverId}/boost`, { method: 'PUT', body: { level } });
      await refresh();
      toast(level ? `Niveau ${level} donné à ce serveur` : 'Niveau donné retiré');
    } catch (e: any) {
      toast(e.message, 'error');
    }
    setBusy(false);
  };
  const here = mine?.boosts.filter((b) => b.server_id === serverId) ?? [];
  const free = mine?.boosts.filter((b) => !b.server_id) ?? [];
  const elsewhere = mine?.boosts.filter((b) => b.server_id && b.server_id !== serverId) ?? [];
  const row = (b: MyBoost, action: React.ReactNode) => (
    <div key={b.id} className="my-boost">
      <Ic n="rocket" />
      <div className="grow">
        <b>{SOURCE_LABEL[b.source] ?? 'Boost'}</b>
        <small>
          {b.server_id ? (b.server_id === serverId ? 'Placé sur ce serveur' : `Placé sur « ${b.server_name ?? 'un autre serveur'} »`) : 'Disponible'}
          {b.expires_at ? ` · jusqu'au ${new Date(b.expires_at).toLocaleDateString(loc())}` : ''}
        </small>
      </div>
      {action}
    </div>
  );
  return (
    <Modal title={<><Ic n="rocket" /> Booster « {sv.name} »</>}>
      <div className="boost-status">
        <Ic n="rocket" />
        <div>
          <b>{cur ? `Niveau ${cur} · ${tierName(cur)}` : 'Serveur non boosté'} — {total} boost{total > 1 ? 's' : ''}</b>
          <small>{next ? `Encore ${Math.max(0, next.boosts - total)} boost${next.boosts - total > 1 ? 's' : ''} pour le niveau ${next.level} (${tr(next.name)}).` : 'Niveau maximal atteint.'}</small>
        </div>
      </div>
      {next && <div className="boost-progress"><span style={{ width: `${Math.min(100, (total / next.boosts) * 100)}%` }} /></div>}

      <h4><Ic n="rocket" /> Vos boosts</h4>
      {!mine ? <p className="hint">Chargement…</p> : !mine.boosts.length ? (
        <p className="hint">Vous n'avez aucun boost. Zouplin+ en inclut deux, et l'équipe Zouplin peut vous en offrir.</p>
      ) : (
        <div className="col">
          {here.map((b) => row(b, <button disabled={busy} onClick={() => void place(b, null)}>Retirer</button>))}
          {free.map((b) => row(b, <button className="primary" disabled={busy} onClick={() => void place(b, serverId)}>Booster ce serveur</button>))}
          {elsewhere.map((b) => row(b, <button disabled={busy} onClick={() => void place(b, serverId)}>Déplacer ici</button>))}
        </div>
      )}
      <p className="hint">Vos boosts s'ajoutent à ceux des autres membres : le niveau monte tout seul à 2, 7 et 14 boosts. Vous pouvez retirer ou déplacer un boost à tout moment.</p>

      <h4><Ic n="gem" /> Obtenir des boosts</h4>
      <div className="boost-buy">
        <div><b>{mine?.price_eur ?? 2} € par boost et par mois</b><small>Zouplin+ inclut 2 boosts tant que l'abonnement court.</small></div>
        <button disabled title="Le paiement n'est pas encore en place">Acheter — bientôt disponible</button>
      </div>

      {isOwner && (
        <>
          <h4><Ic n="crown" /> Niveau donné par l'Owner</h4>
          <p className="hint">Réservé à l'Owner de Zouplin : fixe directement un niveau minimum. Les boosts des membres s'y ajoutent ; le niveau 0 retire ce niveau donné.</p>
          <div className="boost-tiers">
            <button type="button" className={`boost-tier ${level === 0 ? 'on' : ''}`} onClick={() => setLevel(0)} aria-pressed={level === 0}>
              <b>Niveau 0</b><small>Aucun niveau donné</small>
            </button>
            {TIERS.map((t) => (
              <button type="button" key={t.level} className={`boost-tier ${level === t.level ? 'on' : ''}`} onClick={() => setLevel(t.level)} aria-pressed={level === t.level}>
                <b><Ic n="rocket" /> Niveau {t.level} · {tr(t.name)}</b>
                <small>{t.boosts} boosts</small>
                <ul>{t.perks.map((p) => <li key={p}>{p}</li>)}</ul>
              </button>
            ))}
          </div>
          <div className="row end">
            <button className="primary" disabled={busy || level === (sv.granted_level ?? 0)} onClick={() => void saveLevel()}>Appliquer</button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Onglet « Boost » des paramètres

function EffectGrid({ list, value, onChange, preview }: { list: string[]; value: string; onChange: (c: string) => void; preview: (code: string) => React.ReactNode }) {
  return (
    <div className="reward-grid effect">
      {['', ...list].map((code) => (
        <button type="button" key={code || 'none'} className={`reward-tile${value === code ? ' on' : ''}`} onClick={() => onChange(code)} aria-pressed={value === code}>
          <span className="reward-thumb fx">{preview(code)}</span>
          <small>{code ? EFFECT_NAMES[code] ?? code : 'Aucun'}</small>
          {value === code && <span className="reward-check"><Ic n="check" /></span>}
        </button>
      ))}
    </div>
  );
}

export function BoostTab({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId])!;
  const sv = sp.server;
  const level: number = sv.boost_level ?? 0;
  const [icon, setIcon] = useState<string>(sv.icon_effect ?? '');
  const [banner, setBanner] = useState<string>(sv.banner_effect ?? '');
  const [vanity, setVanity] = useState<string>(sv.vanity ?? '');
  useEffect(() => { setIcon(sv.icon_effect ?? ''); setBanner(sv.banner_effect ?? ''); setVanity(sv.vanity ?? ''); }, [sv.icon_effect, sv.banner_effect, sv.vanity]);
  const base = publicBase(S().config?.public_url as string | undefined);
  const save = async () => {
    try {
      await api(`/servers/${serverId}/perks`, { method: 'PATCH', body: { icon_effect: icon, banner_effect: level >= 2 ? banner : undefined, vanity: vanity.trim().toLowerCase() } });
      await refreshServer(serverId);
      await refreshServerList();
      toast('Avantages enregistrés');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="col">
      <div className="boost-status">
        <Ic n="rocket" />
        <div>
          <b>{level ? `Niveau ${level} · ${tierName(level)}` : 'Serveur non boosté'}</b>
          <small>{level ? `${sv.boosts} boosts` : 'Aucun boost pour le moment.'} Les membres boostent le serveur depuis son menu (« Booster le serveur »).</small>
        </div>
      </div>
      <div className="boost-tiers compact">
        {TIERS.map((t) => (
          <div key={t.level} className={`boost-tier ${level >= t.level ? 'on' : 'locked'}`}>
            <b>{level >= t.level ? <Ic n="check" /> : <Ic n="lock" />} Niveau {t.level} · {tr(t.name)} <small>({t.boosts} boosts)</small></b>
            <ul>{t.perks.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        ))}
      </div>
      {level > 0 && (
        <>
          <h4><Ic n="flame" /> Flamme du serveur</h4>
          <ServerFlameBar flame={sp.flame} />
          <p className="hint">
            La série monte chaque jour (heure de Paris) où au moins {sp.flame?.threshold ?? 2} membres différents postent un message ou une photo.
            Un jour creux consomme un bouclier ; sans bouclier, la série repart de zéro. Les boucliers se rechargent le 1er de chaque mois.
          </p>
          <h4><Ic n="sparkles" /> Effet animé de l'icône</h4>
          <EffectGrid list={effectsFor(level, false)} value={icon} onChange={setIcon} preview={(code) => (
            <span className="srv-fx-preview"><ServerIcon sv={{ ...sv, icon_effect: code, boost_level: level }} size={44} /></span>
          )} />
          <h4><Ic n="image" /> Effet animé de la bannière</h4>
          {level >= 2 ? (
            <EffectGrid list={effectsFor(level, true)} value={banner} onChange={setBanner} preview={(code) => (
              <span className="banner-fx-preview" style={sv.banner_url ? { backgroundImage: `url(${mediaUrl(sv.banner_url)})` } : undefined}>{code && <ProfileEffect code={code} />}</span>
            )} />
          ) : <p className="hint"><Ic n="lock" /> Débloqué au niveau 2.</p>}
          <h4><Ic n="link" /> Lien court</h4>
          <label>Identifiant (3 à 32 caractères : lettres minuscules, chiffres, tirets)
            <div className="vanity-input">
              <span>{base.replace(/^https?:\/\//, '')}/</span>
              <input value={vanity} maxLength={32} placeholder="mon-serveur" onChange={(e) => setVanity(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} />
            </div>
          </label>
          {sv.vanity && (
            <div className="row vanity-link">
              <code className="grow">{base}/{sv.vanity}</code>
              <button onClick={() => void copy(`${base}/${sv.vanity}`)}><Ic n="copy" /> Copier</button>
            </div>
          )}
          <p className="hint">Le lien fonctionne comme une invitation permanente. Écrit dans un message sous la forme <code>velox/{sv.vanity || 'identifiant'}</code>, il s'affiche aussi comme une invitation.</p>
          <button className="primary" onClick={() => void save()}>Enregistrer</button>
        </>
      )}
    </div>
  );
}

/** Champs « dégradé » et « animation de l'icône » de l'éditeur de rôle (niveau 2 de boost). */
export function RoleBoostFields({ level, draft, setDraft }: { level: number; draft: any; setDraft: (d: any) => void }) {
  if (level < 2) return <p className="hint"><Ic n="lock" /> Dégradés et icônes animées : niveau 2 de boost.</p>;
  const g: string[] = draft.gradient ?? [];
  const setG = (list: string[]) => setDraft({ ...draft, gradient: list });
  return (
    <div className="col role-boost">
      <Toggle checked={g.length > 1} onChange={(v) => setG(v ? [draft.color ?? '#a78bfa', '#22d3ee'] : [])} label="Nom en dégradé" hint="Remplace la couleur du rôle dans la liste des membres et sur le pseudo." />
      {g.length > 1 && (
        <div className="row">
          {g.map((c, i) => <input key={i} type="color" value={c} onChange={(e) => setG(g.map((x, j) => (j === i ? e.target.value : x)))} />)}
          {g.length < 3 ? <button onClick={() => setG([...g, '#f472b6'])}><Ic n="plus" /> Couleur</button> : <button onClick={() => setG(g.slice(0, 2))}><Ic n="x" /> Couleur</button>}
          <span className="role-grad-preview" style={{ backgroundImage: `linear-gradient(90deg, ${g.join(', ')})` }}>{draft.name}</span>
        </div>
      )}
      <label>Animation de l'icône
        <select value={draft.icon_anim ?? ''} onChange={(e) => setDraft({ ...draft, icon_anim: e.target.value })}>
          {ROLE_ANIMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ Onglet « Intégrations »

const EVENT_LABELS: Record<string, string> = {
  message_create: 'Nouveau message', member_join: 'Arrivée d\'un membre', member_leave: 'Départ d\'un membre',
  channel_create: 'Salon créé', channel_delete: 'Salon supprimé', boost_update: 'Niveau de boost', server_flame: 'Flamme du serveur',
};

function Secret({ label, value, onClose }: { label: string; value: string; onClose: () => void }) {
  return (
    <div className="secret-box">
      <b><Ic n="key" /> {label}</b>
      <small>Copiez-le maintenant : il ne sera plus affiché.</small>
      <div className="row"><code className="grow">{value}</code><button onClick={() => void copy(value)}><Ic n="copy" /> Copier</button><button className="icon-btn" title="Fermer" onClick={onClose}><Ic n="x" /></button></div>
    </div>
  );
}

export function IntegrationsTab({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId])!;
  const textChannels = sp.channels.filter((c) => (c.kind === 'text' || c.kind === 'announcement') && !c.ticket_owner);
  const chanName = (id: number) => '#' + (sp.channels.find((c) => c.id === id)?.name ?? 'salon supprimé');
  const [hooksIn, setHooksIn] = useState<any[]>([]);
  const [hooksOut, setHooksOut] = useState<any[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [feeds, setFeeds] = useState<any[]>([]);
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [newIn, setNewIn] = useState({ name: 'Webhook', channel_id: textChannels[0]?.id ?? 0 });
  const [newOut, setNewOut] = useState<{ url: string; events: string[] }>({ url: '', events: ['message_create', 'member_join', 'member_leave'] });
  const [newFeed, setNewFeed] = useState({ url: '', channel_id: textChannels[0]?.id ?? 0 });
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const [a, b, c] = await Promise.all([api(`/servers/${serverId}/webhooks`), api(`/servers/${serverId}/hooks`), api(`/servers/${serverId}/feeds`)]);
    setHooksIn(a); setHooksOut(b.hooks); setEvents(b.events); setFeeds(c);
  };
  useEffect(() => { void load().catch((e) => toast(e.message, 'error')); }, [serverId]);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try { await f(); await load(); } catch (e: any) { toast(e.message, 'error'); }
    setBusy(false);
  };
  return (
    <div className="col integrations">
      <p className="hint"><Ic n="info" /> Guide complet : <a href="/docs/webhooks.html" target="_blank" rel="noopener">documentation des webhooks et intégrations</a>.</p>

      <h4><Ic n="webhook" /> Webhooks entrants</h4>
      <p className="hint">Une URL secrète qui publie dans un salon : JSON générique (<code>{'{"content": "…"}'}</code>) ou événements GitHub.</p>
      {secret && <Secret label={secret.label} value={secret.value} onClose={() => setSecret(null)} />}
      {hooksIn.map((w) => (
        <div key={w.id} className="integ-item">
          {w.avatar_url ? <img className="integ-avatar" src={mediaUrl(w.avatar_url)} alt="" /> : <span className="integ-avatar"><Ic n="webhook" /></span>}
          <div className="grow">
            <b translate="no">{w.name}</b>
            <small>{chanName(w.channel_id)} · {w.last_used_at ? 'dernier envoi ' + new Date(w.last_used_at).toLocaleString(loc()) : 'jamais utilisé'}</small>
          </div>
          <button className="icon-btn" title="Changer l'avatar" disabled={busy} onClick={() => {
            const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
            i.onchange = async () => { const picked = i.files?.[0]; const f = picked && (await cropImage(picked, 'avatar')); if (f) void run(async () => { const up = await uploadFile(f, f.name); await api(`/servers/${serverId}/webhooks/${w.id}`, { method: 'PATCH', body: { avatar_url: up.url } }); }); };
            i.click();
          }}><Ic n="image" /></button>
          <button className="icon-btn" title="Nouvelle URL (l'ancienne cesse de fonctionner)" disabled={busy} onClick={() => void run(async () => {
            const r = await api(`/servers/${serverId}/webhooks/${w.id}/token`, { method: 'POST' });
            setSecret({ label: `Nouvelle URL de « ${w.name} »`, value: r.url });
          })}><Ic n="retry" /></button>
          <button className="icon-btn danger" title="Supprimer" disabled={busy} onClick={() => void run(() => api(`/servers/${serverId}/webhooks/${w.id}`, { method: 'DELETE' }))}><Ic n="trash" /></button>
        </div>
      ))}
      <form className="row" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        const r = await api(`/servers/${serverId}/webhooks`, { body: newIn });
        setSecret({ label: `URL du webhook « ${r.name} »`, value: r.url });
      }); }}>
        <input value={newIn.name} maxLength={32} placeholder="Nom" onChange={(e) => setNewIn({ ...newIn, name: e.target.value })} />
        <select value={newIn.channel_id} onChange={(e) => setNewIn({ ...newIn, channel_id: Number(e.target.value) })}>
          {textChannels.map((c) => <option translate="no" key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
        <button className="primary" disabled={busy || !newIn.channel_id}><Ic n="plus" /> Créer</button>
      </form>

      <h4><Ic n="plug" /> Webhooks sortants</h4>
      <p className="hint">Zouplin envoie les événements choisis à votre URL (HTTPS), signés avec HMAC-SHA256 (en-tête <code>X-Velox-Signature</code>).</p>
      {hooksOut.map((h) => (
        <div key={h.id} className="integ-item">
          <span className="integ-avatar"><Ic n="plug" /></span>
          <div className="grow">
            <b className="ellipsis">{h.url}</b>
            <small>{h.events.map((e: string) => EVENT_LABELS[e] ?? e).join(', ')}</small>
            <small className={h.last_error ? 'error-text' : ''}>
              {h.last_at ? `${h.last_status ? 'HTTP ' + h.last_status : 'Échec'} le ${new Date(h.last_at).toLocaleString(loc())}` : 'Aucun envoi'}{h.last_error ? ' · ' + h.last_error : ''}
              {!h.enabled && h.failures > 0 ? ' · désactivé après trop d\'échecs' : ''}
            </small>
          </div>
          <Toggle checked={h.enabled} onChange={(v) => void run(() => api(`/servers/${serverId}/hooks/${h.id}`, { method: 'PATCH', body: { enabled: v } }))} label="" />
          <button className="icon-btn" title="Journal des envois" onClick={() => openModal('hookLog', { serverId, hookId: h.id, name: new URL(h.url).hostname })}><Ic n="history" /></button>
          <button className="icon-btn" title="Envoyer un test" disabled={busy} onClick={() => void run(async () => {
            const r = await api(`/servers/${serverId}/hooks/${h.id}/test`, { method: 'POST' });
            toast(r.ok ? `Test reçu (HTTP ${r.status})` : `Échec du test : ${r.error ?? 'HTTP ' + r.status}`, r.ok ? undefined : 'error');
          })}><Ic n="send" /></button>
          <button className="icon-btn" title="Nouveau secret" disabled={busy} onClick={() => void run(async () => {
            const r = await api(`/servers/${serverId}/hooks/${h.id}/secret`, { method: 'POST' });
            setSecret({ label: 'Nouveau secret de signature', value: r.secret });
          })}><Ic n="key" /></button>
          <button className="icon-btn danger" title="Supprimer" disabled={busy} onClick={() => void run(() => api(`/servers/${serverId}/hooks/${h.id}`, { method: 'DELETE' }))}><Ic n="trash" /></button>
        </div>
      ))}
      <form className="col" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        const r = await api(`/servers/${serverId}/hooks`, { body: newOut });
        setSecret({ label: 'Secret de signature', value: r.secret });
        setNewOut({ ...newOut, url: '' });
      }); }}>
        <input type="url" value={newOut.url} placeholder="https://exemple.org/zouplin" onChange={(e) => setNewOut({ ...newOut, url: e.target.value })} />
        <div className="event-checks">
          {events.map((ev) => (
            <label key={ev} className="check">
              <input type="checkbox" checked={newOut.events.includes(ev)} onChange={(e) => setNewOut({ ...newOut, events: e.target.checked ? [...newOut.events, ev] : newOut.events.filter((x) => x !== ev) })} />
              {EVENT_LABELS[ev] ?? ev}
            </label>
          ))}
        </div>
        <button className="primary" disabled={busy || !newOut.url || !newOut.events.length}><Ic n="plus" /> Ajouter</button>
      </form>

      <h4><Ic n="rss" /> Flux RSS</h4>
      <p className="hint">Les nouveaux articles d'un flux RSS ou Atom sont publiés dans le salon choisi (vérification toutes les 10 minutes).</p>
      {feeds.map((f) => (
        <div key={f.id} className="integ-item">
          <span className="integ-avatar"><Ic n="rss" /></span>
          <div className="grow">
            <b>{f.title || f.url}</b>
            <small className="ellipsis">{chanName(f.channel_id)} · {f.url}</small>
            {f.last_error && <small className="error-text">{f.last_error}</small>}
          </div>
          <button className="icon-btn danger" title="Supprimer" disabled={busy} onClick={() => void run(() => api(`/servers/${serverId}/feeds/${f.id}`, { method: 'DELETE' }))}><Ic n="trash" /></button>
        </div>
      ))}
      <form className="row" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        await api(`/servers/${serverId}/feeds`, { body: newFeed });
        setNewFeed({ ...newFeed, url: '' });
        toast('Flux ajouté');
      }); }}>
        <input className="grow" type="url" value={newFeed.url} placeholder="https://exemple.org/feed.xml" onChange={(e) => setNewFeed({ ...newFeed, url: e.target.value })} />
        <select style={{ flex: '0 1 200px', width: 'auto' }} value={newFeed.channel_id} onChange={(e) => setNewFeed({ ...newFeed, channel_id: Number(e.target.value) })}>
          {textChannels.map((c) => <option translate="no" key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
        <button className="primary" disabled={busy || !newFeed.url}><Ic n="plus" /> Suivre</button>
      </form>
    </div>
  );
}
