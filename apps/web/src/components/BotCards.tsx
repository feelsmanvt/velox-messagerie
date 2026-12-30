// Bots « Anti-raid » et « Tableau d'honneur » : réglages (Paramètres du serveur → Bots) et cartes
// publiées dans les salons ([[raid:id]], [[raidstop:id]] et [[honor:id du message]]).
import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { renderMarkdown } from '../lib/markdown';
import { openChannel } from '../lib/open';
import { closeModal, displayName, openModal, refreshServer, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { EmojiPicker } from './Pickers';
import { SpoilerImage } from './Spoiler';
import { Avatar, Modal, Toggle } from './ui';
import { loc } from '../lib/i18n';

type BotState = { enabled: boolean; config: any };
type CardProps = { state: BotState; channels: any[]; roles: any[]; onSave: (s: BotState) => Promise<void> | void };

/** Nombre enregistré quand on quitte le champ, remis dans ses bornes. */
function Num({ label, unit, value, min, max, onSave }: { label: string; unit?: string; value: number; min: number; max: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const done = () => {
    const n = Math.min(max, Math.max(min, Math.round(Number(v)) || value));
    setV(String(n));
    if (n !== value) onSave(n);
  };
  return (
    <label>{label}
      <div className="num-field"><input type="number" min={min} max={max} value={v} onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && done()} />{unit && <span>{unit}</span>}</div>
    </label>
  );
}

const WINDOWS: [number, string][] = [[30, '30 secondes'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes'], [1800, '30 minutes'], [3600, '1 heure']];
const PAUSES: [number, string][] = [[10, '10 minutes'], [30, '30 minutes'], [60, '1 heure'], [180, '3 heures'], [720, '12 heures'], [1440, '1 jour']];

export function RaidSettings({ serverId, state, channels, roles, onSave }: CardProps & { serverId: number }) {
  const c = state.config ?? {};
  const set = (patch: any) => onSave({ ...state, config: { ...c, ...patch } });
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    try {
      await api(`/servers/${serverId}/raid/test`, { body: {} });
      toast('Alerte d’essai publiée dans le salon choisi');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="bot-card" data-bot="raid">
      <header><Ic n="alert" /><div><b>Anti-raid</b><small>Prévient l'équipe quand trop de comptes arrivent d'un coup. L'équipe décide quoi faire.</small></div>
        <Toggle checked={state.enabled} onChange={(v) => void onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          <div className="bot-two">
            <Num label="Prévenir à partir de" unit="arrivées" value={c.count ?? 10} min={3} max={200} onSave={(count) => void set({ count })} />
            <label>Pendant
              <select value={c.window ?? 60} onChange={(e) => void set({ window: Number(e.target.value) })}>
                {WINDOWS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </div>
          <label>Salon de l'alerte
            <select value={c.channel_id ?? ''} onChange={(e) => void set({ channel_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Choisir un salon…</option>
              {channels.map((x: any) => <option translate="no" key={x.id} value={x.id}>#{x.name}</option>)}
            </select>
          </label>
          {!c.channel_id && <small className="muted">Choisissez un salon réservé à l'équipe : sans salon, aucune alerte n'est envoyée.</small>}
          <label>Rôle à prévenir
            <select value={c.role_id ?? ''} onChange={(e) => void set({ role_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Aucun</option>
              {roles.map((r: any) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <label>Durée proposée pour l'arrêt des arrivées
            <select value={c.minutes ?? 30} onChange={(e) => void set({ minutes: Number(e.target.value) })}>
              {PAUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <Toggle checked={!!c.recent_only} onChange={(v) => void set({ recent_only: v })} label="Compter seulement les comptes récents" hint="Les comptes de plus de 7 jours ne déclenchent pas l'alerte." />
          <div><button disabled={busy || !c.channel_id} onClick={() => void test()}><Ic n="bell" /> Envoyer une alerte d'essai</button></div>
        </div>
      )}
    </section>
  );
}

export function HonorSettings({ state, channels, onSave }: CardProps) {
  const c = state.config ?? {};
  const set = (patch: any) => onSave({ ...state, config: { ...c, ...patch } });
  const [pick, setPick] = useState(false);
  const ignored: number[] = c.ignored ?? [];
  const emoji: string = c.emoji ?? '⭐';
  return (
    <section className="bot-card" data-bot="honor">
      <header><Ic n="star" /><div><b>Tableau d'honneur</b><small>Recopie les messages les plus aimés dans un salon à part.</small></div>
        <Toggle checked={state.enabled} onChange={(v) => void onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          <div className="bot-two">
            <div className="field">Réaction qui compte
              <button className="honor-emoji" onClick={() => setPick(!pick)}><Emoji e={emoji} />{emoji === '⭐' && ' Étoile'}<Ic n="down" /></button>
              {pick && <div className="honor-picker"><EmojiPicker onPick={(e) => { setPick(false); void set({ emoji: e }); }} onClose={() => setPick(false)} /></div>}
            </div>
            <Num label="Nombre de réactions" value={c.count ?? 5} min={1} max={100} onSave={(count) => void set({ count })} />
          </div>
          <label>Salon des meilleurs moments
            <select value={c.channel_id ?? ''} onChange={(e) => void set({ channel_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Choisir un salon…</option>
              {channels.map((x: any) => <option translate="no" key={x.id} value={x.id}>#{x.name}</option>)}
            </select>
          </label>
          <label>Salons ignorés
            <select value="" onChange={(e) => e.target.value && void set({ ignored: [...ignored, Number(e.target.value)] })}>
              <option value="">{ignored.length ? 'Ajouter un salon…' : 'Aucun'}</option>
              {channels.filter((x: any) => !ignored.includes(x.id)).map((x: any) => <option translate="no" key={x.id} value={x.id}>#{x.name}</option>)}
            </select>
          </label>
          {ignored.length > 0 && (
            <div className="role-chips">
              {ignored.map((id) => {
                const ch = channels.find((x: any) => x.id === id);
                return ch && <span key={id} className="role-chip"><span translate="no">#{ch.name}</span><button className="icon-btn" title="Ne plus ignorer" onClick={() => void set({ ignored: ignored.filter((x) => x !== id) })}><Ic n="x" /></button></span>;
              })}
            </div>
          )}
          <Toggle checked={!!c.count_author} onChange={(v) => void set({ count_author: v })} label="Compter la réaction de l'auteur" />
          <Toggle checked={c.remove_deleted !== false} onChange={(v) => void set({ remove_deleted: v })} label="Retirer si le message est supprimé" hint="Le message disparaît aussi du tableau d'honneur." />
          <small className="muted">Les salons privés ne sont jamais recopiés, sauf si tout le monde peut déjà les lire.</small>
        </div>
      )}
    </section>
  );
}

const Emoji = ({ e }: { e: string }) => (e.startsWith('<:') ? <span dangerouslySetInnerHTML={{ __html: renderMarkdown(e) }} /> : <>{e}</>);

export function CountersCard({ serverId, state, onSave }: { serverId: number; state: BotState; onSave: (s: BotState) => Promise<void> | void }) {
  const channels = useStore((s) => s.servers[serverId]?.channels);
  const list = (channels ?? []).filter((c: any) => c.kind === 'counter');
  return (
    <section className="bot-card" data-bot="counters">
      <header><Ic n="chart" /><div><b>Compteurs</b><small>Affiche des nombres en haut de la liste des salons : membres, personnes en ligne, boosts…</small></div>
        <Toggle checked={state.enabled} onChange={async (v) => { await onSave({ ...state, enabled: v }); await refreshServer(serverId); }} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          {list.map((c: any) => (
            <div key={c.id} className="counter-line"><span translate="no">{c.name}</span><button className="small" onClick={() => openModal('counter', { serverId, channel: c })}>Modifier</button></div>
          ))}
          <div><button onClick={() => openModal('counter', { serverId })}><Ic n="plus" /> Ajouter un compteur</button></div>
          <small className="muted">Si vous coupez le bot, les compteurs disparaissent de la liste et reviennent quand vous le rallumez.</small>
        </div>
      )}
    </section>
  );
}

export function CountingCard({ serverId, state, channels, onSave }: { serverId: number; state: BotState & { state?: { count: number; best: number } }; channels: any[]; onSave: (s: BotState) => Promise<void> | void }) {
  const c = state.config ?? {};
  const set = (patch: any) => onSave({ ...state, config: { ...c, ...patch } });
  const [now, setNow] = useState(state.state ?? { count: 0, best: 0 });
  const reset = async () => {
    if (!(await uiConfirm('Recommencer le compte à 1 ?'))) return;
    try { setNow(await api(`/servers/${serverId}/counting/reset`, { body: {} })); toast('Le compte recommence à 1'); } catch (e: any) { toast(e.message, 'error'); }
  };
  return (
    <section className="bot-card" data-bot="counting">
      <header><Ic n="hash" /><div><b>Comptage</b><small>Les membres comptent ensemble dans un salon : 1, 2, 3… un nombre par message.</small></div>
        <Toggle checked={state.enabled} onChange={(v) => void onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          <label>Salon du comptage
            <select value={c.channel_id ?? ''} onChange={(e) => { setNow({ ...now, count: 0 }); void set({ channel_id: e.target.value ? Number(e.target.value) : null }); }}>
              <option value="">Choisir un salon…</option>
              {channels.filter((x: any) => x.kind === 'text' && !x.gallery).map((x: any) => <option translate="no" key={x.id} value={x.id}>#{x.name}</option>)}
            </select>
          </label>
          <label>Si quelqu'un se trompe
            <select value={c.mode ?? 'reset'} onChange={(e) => void set({ mode: e.target.value })}>
              <option value="reset">On recommence à 1</option>
              <option value="strict">Le message est refusé, le compte continue</option>
            </select>
          </label>
          <Toggle checked={!!c.twice} onChange={(v) => void set({ twice: v })} label="La même personne peut compter deux fois de suite" />
          <div className="counter-line"><span>Compte actuel : <b>{now.count}</b> · Record : <b>{now.best}</b></span><button className="small" onClick={() => void reset()}>Recommencer à 1</button></div>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ Alerte dans le salon

/** Données d'une alerte, rechargées quand quelqu'un répond ou qu'un compte de plus arrive. */
function useRaid(id: number) {
  const [a, setA] = useState<any>(undefined);
  useEffect(() => {
    let alive = true;
    let timer = 0;
    const load = () => api(`/raids/${id}`).then((r) => alive && setA(r)).catch(() => alive && setA((x: any) => x ?? null));
    void load();
    // Beaucoup d'arrivées à la suite : un seul rechargement par seconde.
    const h = (e: Event) => {
      if ((e as CustomEvent).detail !== id || timer) return;
      timer = window.setTimeout(() => { timer = 0; void load(); }, 1000);
    };
    window.addEventListener('velox:raid', h);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener('velox:raid', h);
    };
  }, [id]);
  return [a, setA] as const;
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const howLong = (secs: number) => (secs < 60 ? `${secs} secondes` : secs < 3600 ? plural(Math.round(secs / 60), 'minute', 'minutes') : plural(Math.round(secs / 3600), 'heure', 'heures'));

function age(iso: string) {
  const min = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 1440) return `il y a ${Math.floor(min / 60)} h`;
  const d = Math.floor(min / 1440);
  return d < 60 ? `il y a ${plural(d, 'jour', 'jours')}` : d < 730 ? `il y a ${Math.floor(d / 30)} mois` : `il y a ${Math.floor(d / 365)} ans`;
}

const Account = ({ u }: { u: any }) => (
  <span className="raid-account"><Avatar user={u} size={28} noFrame /><span><b translate="no">{displayName(u)}</b><small>Compte créé {age(u.created_at)}{!u.member && ' · parti'}</small></span></span>
);

async function answerRaid(id: number, action: string, done: (a: any) => void) {
  try {
    done(await api(`/raids/${id}`, { body: { action } }));
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

export function RaidCard({ id }: { id: number }) {
  const [a, setA] = useRaid(id);
  const [all, setAll] = useState(false);
  if (a === undefined) return <div className="bot-panel loading" />;
  if (a === null) return <div className="bot-panel muted">Cette alerte n'est plus disponible.</div>;
  const rest = a.total - 4;
  return (
    <div className="bot-panel raid-card" data-status={a.status}>
      <h4><Ic n="alert" /> {a.test ? "Alerte d'essai" : "Beaucoup d'arrivées d'un coup"}</h4>
      <span>
        {a.test ? "Voici ce que l'équipe verra quand trop de comptes arriveront d'un coup. Les boutons ne font rien ici."
          : `${plural(a.total, 'compte a', 'comptes ont')} rejoint ${a.server_name} en ${howLong(a.window)}${a.recent ? `, et ${plural(a.recent, 'a', 'ont')} moins d'un jour` : ''}.${a.status === 'open' ? ' Que faire ?' : ''}`}
      </span>
      <div className="raid-list">{(all ? a.accounts : a.accounts.slice(0, 4)).map((u: any) => <Account key={u.id} u={u} />)}</div>
      {rest > 0 && <small className="muted">{!all && `et ${rest} ${rest > 1 ? 'autres' : 'autre'} · `}<button className="link-btn" onClick={() => setAll(!all)}>{all ? 'Réduire la liste' : 'Voir la liste'}</button></small>}
      {a.can_answer && (
        <div className="bot-actions">
          {a.status === 'open' && <button className="primary" disabled={a.test} onClick={() => void answerRaid(id, 'stop', setA)}><Ic n="door" /> Arrêter les arrivées</button>}
          <button disabled={a.test} onClick={() => openModal('raidKick', { alert: a })}><Ic n="userX" /> Choisir qui expulser</button>
          {a.quarantine && <button disabled={a.test} onClick={async () => {
            if (!(await uiConfirm('Mettre en quarantaine tous les comptes de cette alerte encore présents ? Ils ne verront plus qu\'un seul salon.', { ok: 'Isoler' }))) return;
            await api(`/raids/${id}/isolate`, { body: {} }).then((r: any) => toast(plural(r.isolated, 'compte isolé', 'comptes isolés')), (e: any) => toast(e.message, 'error'));
          }}><Ic n="lock" /> Isoler les arrivées</button>}
          {a.status === 'open' && <button disabled={a.test} onClick={() => void answerRaid(id, 'ignore', setA)}>Ne rien faire</button>}
        </div>
      )}
      <small className="muted">
        {a.status === 'open' ? 'Seuls les administrateurs peuvent répondre. Sans réponse, rien ne change.'
          : a.status === 'ignored' ? `${a.actor ? displayName(a.actor) : 'Un administrateur'} a choisi de ne rien faire.`
            : a.status === 'reopened' ? 'Les arrivées ont été rouvertes.' : 'Les arrivées ont été arrêtées.'}
      </small>
    </div>
  );
}

/** Deuxième carte : la pause des arrivées, avec ses boutons. */
export function RaidStopCard({ id }: { id: number }) {
  const [a, setA] = useRaid(id);
  const [, tick] = useState(0);
  const until = a?.paused_until ? Date.parse(a.paused_until) : 0;
  useEffect(() => {
    if (!until || until < Date.now()) return;
    const t = window.setTimeout(() => tick((x) => x + 1), Math.min(until - Date.now() + 500, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [until]);
  if (a === undefined) return <div className="bot-panel loading" />;
  if (a === null) return <div className="bot-panel muted">Cette alerte n'est plus disponible.</div>;
  const paused = until > Date.now();
  const end = new Date(until);
  const when = end.toLocaleString(loc(), end.toDateString() === new Date().toDateString() ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="bot-panel raid-card" data-status={paused ? 'paused' : 'open'}>
      <h4><Ic n="door" /> {paused ? `Arrivées arrêtées${a.actor ? ` par ${displayName(a.actor)}` : ''}` : 'Arrivées rouvertes'}</h4>
      <span>{paused ? `Les invitations sont en pause jusqu'à ${when}. Les membres actuels ne voient aucune différence.` : 'Les invitations fonctionnent à nouveau.'}</span>
      {paused && a.can_answer && (
        <div className="bot-actions">
          <button onClick={() => void answerRaid(id, 'reopen', setA)}>Rouvrir maintenant</button>
          <button onClick={() => void answerRaid(id, 'extend', setA)}>Prolonger de {howLong(a.minutes * 60)}</button>
        </div>
      )}
    </div>
  );
}

export function RaidKickModal({ alert: a }: { alert: any }) {
  const list = a.accounts.filter((u: any) => u.member);
  const [sel, setSel] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const flip = (id: number) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const recent = list.filter((u: any) => Date.now() - Date.parse(u.created_at) < 86400000).map((u: any) => u.id);
  const go = async () => {
    if (!(await uiConfirm(`Expulser ${plural(sel.length, 'compte', 'comptes')} de ${a.server_name} ?`, { danger: true, ok: 'Expulser' }))) return;
    setBusy(true);
    try {
      const r: any = await api(`/raids/${a.id}/kick`, { body: { user_ids: sel } });
      toast(`${plural(r.kicked, 'compte expulsé', 'comptes expulsés')}${r.refused ? `, ${r.refused} refusé(s) : rôle supérieur au vôtre` : ''}`, r.kicked ? 'ok' : 'error');
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title="Choisir qui expulser" footer={<><button onClick={closeModal}>Annuler</button><button className="danger" disabled={!sel.length || busy} onClick={() => void go()}><Ic n="userX" /> Expulser{sel.length ? ` (${sel.length})` : ''}</button></>}>
      {list.length === 0 ? <p className="hint">Aucun de ces comptes n'est encore sur le serveur.</p> : (
        <>
          <div className="row wrap">
            <button onClick={() => setSel(list.map((u: any) => u.id))}>Tout choisir</button>
            {recent.length > 0 && recent.length < list.length && <button onClick={() => setSel(recent)}>Comptes de moins d'un jour ({recent.length})</button>}
            {sel.length > 0 && <button onClick={() => setSel([])}>Ne rien choisir</button>}
          </div>
          <div className="raid-pick">
            {list.map((u: any) => <label key={u.id} className="check"><input type="checkbox" checked={sel.includes(u.id)} onChange={() => flip(u.id)} /><Account u={u} /></label>)}
          </div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Tableau d'honneur dans le salon

export function HonorCard({ id }: { id: number }) {
  const [c, setC] = useState<any>(undefined);
  useEffect(() => {
    let alive = true;
    api(`/honor/${id}`).then((r) => alive && setC(r)).catch(() => alive && setC(null));
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d.id === id) setC((x: any) => (x ? { ...x, count: d.count } : x));
    };
    window.addEventListener('velox:honor', h);
    return () => {
      alive = false;
      window.removeEventListener('velox:honor', h);
    };
  }, [id]);
  if (c === undefined) return <div className="bot-panel honor-card loading" />;
  if (c === null) return <div className="bot-panel honor-card muted">Ce message n'est plus visible.</div>;
  const atts: any[] = c.attachments ?? [];
  const img = atts.find((a) => (a.mime ?? '').startsWith('image/'));
  const others = atts.length - (img ? 1 : 0);
  const text = (c.content ?? '').replace(/^\[\[fwd:\d+:\d+\]\]\n?/, '');
  return (
    <div className="bot-panel honor-card">
      <div className="honor-head"><b><Emoji e={c.emoji} /> {c.count}</b><span translate="no" className="muted">#{c.channel_name}</span></div>
      <div className="row"><Avatar user={c.author} size={32} /><b translate="no">{displayName(c.author)}</b></div>
      {text && <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />}
      {img && <SpoilerImage hidden={!!img.spoiler}><img className="honor-img" src={mediaUrl(img.url)} alt={img.name ?? ''} loading="lazy" onClick={() => openModal('image', { url: mediaUrl(img.url), name: img.name ?? 'image' })} /></SpoilerImage>}
      {others > 0 && <small className="muted">{img ? 'et ' : ''}{plural(others, 'autre fichier', 'autres fichiers')}</small>}
      {!c.gone && <div><button onClick={() => void openChannel(c.channel_id, c.server_id, c.id)}>Voir le message <Ic n="right" /></button></div>}
    </div>
  );
}
