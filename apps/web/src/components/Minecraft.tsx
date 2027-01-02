// Panneau Minecraft : infos, joueurs, carte, statistiques et console d'un serveur relié par le plugin Zouplin.
// Le serveur vérifie chaque droit ; ici on cache seulement ce qui ne servirait à rien.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, API_BASE } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { f, loc, t } from '../lib/i18n';
import { hasPerm, navigate, openModal, PERMS, S, toast, useStore } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { ContextMenu, copy, Modal, Spinner, Toggle } from './ui';

type Env = 'normal' | 'nether' | 'end';
type Player = { uuid: string; name: string; world: string | null; env: Env; x: number | null; z: number | null; hp: number | null; food: number | null; since: number | null; user?: { id: number; name: string } };
type State = {
  players: Player[]; worlds: { id: string; env: Env }[]; max: number | null; tps: number | null; mem: number | null; mem_max: number | null; cpu: number | null;
  day: number | null; time: number | null; uptime: number | null; weather: string | null; mode: string | null; difficulty: string | null; whitelist: boolean;
};
type Rights = { view: boolean; players: boolean; console: boolean; manage: boolean; owner: boolean };
type Panel = {
  linked: boolean; rights: Rights; version: string; mc_id: number; online: boolean; state: State | null; day: { at: string; players: number; online: boolean }[];
  software: string; plugin_version: string; address: string; last_seen: string | null; linked_at: string; chat_channel: number | null; can_start: boolean; team_warned: boolean;
};

const CODE_URL = 'https://github.com/feelsmanvt/velox-messagerie/tree/main/apps/minecraft';
const WORLD: Record<Env, string> = { normal: 'Surface', nether: 'Nether', end: 'End' };
const WEATHER: Record<string, string> = { clear: 'temps clair', rain: 'pluie', thunder: 'orage' };
const MODE: Record<string, string> = { survival: 'survie', creative: 'créatif', adventure: 'aventure', spectator: 'spectateur' };
const HARD: Record<string, string> = { peaceful: 'difficulté paisible', easy: 'difficulté facile', normal: 'difficulté normale', hard: 'difficulté élevée' };
const fail = (e: any) => toast(e.message, 'error');
const num = (n: number, digits = 0) => n.toLocaleString(loc(), { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const clock = (d: string | Date) => new Date(d).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });

/** Durée courte : « 12 min », « 2 h 14 », « 3 jours ». */
export function span(s: number): string {
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
  return f(m < 2880 ? '{#0} jour' : '{#0} jours', Math.floor(m / 1440));
}

/** Relance `run` tant que l'écran est visible. */
function usePoll(run: () => unknown, ms: number, deps: unknown[]) {
  const last = useRef(run);
  last.current = run;
  useEffect(() => {
    const go = () => { if (document.visibilityState === 'visible') void last.current(); };
    go();
    const id = window.setInterval(go, ms);
    document.addEventListener('visibilitychange', go);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', go); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}

export function McHead({ mc, uuid, size = 36 }: { mc: number; uuid: string; size?: number }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [mc, uuid]);
  const style = { width: size, height: size };
  if (bad) return <span className="mc-head none" style={style}><Ic n="user" /></span>;
  return <img className="mc-head" alt="" style={style} src={`${API_BASE}/api/minecraft/heads/${mc}/${uuid}`} onError={() => setBad(true)} />;
}

// ------------------------------------------------------------------ Courbe

function Line({ points, max, height = 84, fill = true, labels }: { points: { y: number; label: string }[]; max: number; height?: number; fill?: boolean; labels?: string[] }) {
  const [at, setAt] = useState<number | null>(null);
  if (points.length < 2) return <p className="hint mc-none">Pas encore assez de mesures. Revenez dans quelques minutes.</p>;
  const W = 640;
  const x = (i: number) => (i * W) / (points.length - 1);
  const y = (v: number) => height - 4 - ((height - 10) * Math.min(v, max)) / (max || 1);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ');
  const p = at === null ? null : points[at];
  return (
    <div className="mc-line" onPointerLeave={() => setAt(null)} onPointerMove={(e) => {
      const r = e.currentTarget.getBoundingClientRect();
      setAt(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - r.left) / r.width) * (points.length - 1)))));
    }}>
      <svg viewBox={`0 0 ${W} ${height}`} style={{ height }} preserveAspectRatio="none" role="img" aria-label={`${Math.min(...points.map((q) => q.y))} – ${Math.max(...points.map((q) => q.y))}`}>
        {[0, 0.5, 1].map((k) => <line key={k} x1="0" x2={W} y1={y(max * k)} y2={y(max * k)} className="mc-grid" />)}
        {fill && <polygon points={`0,${height} ${line} ${W},${height}`} className="mc-area" />}
        <polyline points={line} className="mc-curve" />
        {at !== null && <line x1={x(at)} x2={x(at)} y1="0" y2={height} className="mc-at" />}
      </svg>
      <div className="mc-axis">{p ? <b>{p.label}</b> : labels?.map((l, i) => <small key={i}>{l}</small>)}</div>
    </div>
  );
}

const Tile = ({ big, small }: { big: string; small: string }) => <div className="mc-tile"><b>{big}</b><small>{small}</small></div>;
const Bar = ({ part }: { part: number }) => <span className="mc-bar"><i style={{ width: `${Math.max(0, Math.min(100, part))}%` }} /></span>;

/** Mesures d'une journée, avec des heures sous la courbe. */
function DayCurve({ day }: { day: Panel['day'] }) {
  const pts = day.map((d) => ({ y: d.online ? d.players : 0, label: `${clock(d.at)} · ${f(d.players > 1 ? '{#0} personnes' : '{#0} personne', d.players)}` }));
  const at = (k: number) => clock(day[Math.round((day.length - 1) * k)]?.at ?? Date.now());
  return <Line points={pts} max={Math.max(4, ...day.map((d) => d.players))} labels={day.length > 1 ? [at(0), at(1 / 3), at(2 / 3), t('Maintenant')] : []} />;
}

// ------------------------------------------------------------------ Panneau

const TABS = [['info', 'Infos'], ['players', 'Joueurs'], ['map', 'Carte'], ['stats', 'Statistiques'], ['console', 'Console']] as const;
type Tab = (typeof TABS)[number][0] | 'more';

export function MinecraftView({ serverId, channelId }: { serverId: number; channelId: number }) {
  const channel = useStore((s) => s.servers[serverId]?.channels.find((c) => c.id === channelId));
  const serverName = useStore((s) => s.servers[serverId]?.server.name);
  const [p, setP] = useState<Panel | null>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<Tab>('info');
  const [focus, setFocus] = useState<string | null>(null);
  const load = useCallback(() => api<Panel>(`/servers/${serverId}/minecraft`).then((v) => { setP(v); setErr(''); }).catch((e) => setErr(e.message)), [serverId]);
  usePoll(load, 5000, [load]);

  const show = p?.linked ? TABS.filter(([k]) => k !== 'console' || p.rights.console) : [];
  const more = tab === 'stats' || tab === 'console' || tab === 'more';
  return (
    <div className="mc">
      <header className="project-head mc-top">
        <Ic n="pickaxe" /><h1 className="no-i18n">{channel?.name}</h1>
        <span className="project-sum">{p?.linked && p.state?.mode ? <><span className="no-i18n">{serverName}</span> · <span>{MODE[p.state.mode]}</span></> : <span className="no-i18n">{serverName}</span>}</span>
        {p?.linked && <button className="icon-btn" title="Mon compte Minecraft" aria-label="Mon compte Minecraft" onClick={() => openModal('mcAccount', { serverId })}><Ic n="user" /></button>}
        {p?.linked && p.rights.manage && <button className="icon-btn" title="Réglages du panneau" aria-label="Réglages du panneau" onClick={() => openModal('mcSettings', { serverId })}><Ic n="settings" /></button>}
      </header>
      {!p ? <div className="mc-body">{err ? <p className="hint">{err}</p> : <Spinner />}</div> : !p.linked ? (
        <div className="mc-body"><div className="mc-card mc-center"><Ic n="pickaxe" /><b>Aucun serveur Minecraft relié</b>
          <span>{p.rights.manage ? 'Reliez votre serveur avec le plugin Zouplin, chez n’importe quel hébergeur.' : 'L’équipe du serveur n’a pas encore relié son serveur Minecraft.'}</span>
          {p.rights.manage && <button className="primary" onClick={() => openModal('mcLink', { serverId })}><Ic n="plug" /> Relier un serveur</button>}</div></div>
      ) : (
        <>
          <div className="vx-tabs mc-tabs" role="tablist" aria-label="Panneau Minecraft">
            {show.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={`${tab === k ? 'active' : ''} ${k === 'stats' || k === 'console' ? 'mc-wide' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
            <button role="tab" aria-selected={more} className={`mc-narrow ${more ? 'active' : ''}`} onClick={() => setTab('more')}>Plus</button>
          </div>
          <div className={`mc-body ${tab === 'map' || tab === 'console' ? 'full' : ''}`}>
            {err && <p className="hint" role="status">{err}</p>}
            {p.version !== p.plugin_version && p.rights.manage && <div className="mc-row"><Ic n="download" /><div className="grow"><b>Une nouvelle version du plugin existe</b><small>{f('Votre serveur utilise la version {0}, la dernière est la {1}.', p.plugin_version || '?', p.version)}</small></div><DownloadPlugin /></div>}
            {tab === 'more' && <div className="mc-list">{show.filter(([k]) => k === 'stats' || k === 'console').map(([k, l]) => <button key={k} className="mc-row" onClick={() => setTab(k)}><Ic n={k === 'stats' ? 'stats' : 'terminal'} /><b className="grow">{l}</b><Ic n="right" /></button>)}</div>}
            {tab === 'info' && <Info serverId={serverId} p={p} reload={load} />}
            {tab === 'players' && <Players serverId={serverId} p={p} reload={load} onMap={(uuid) => { setFocus(uuid); setTab('map'); }} />}
            {tab === 'map' && <McMap serverId={serverId} p={p} focus={focus} onFocused={() => setFocus(null)} />}
            {tab === 'stats' && <Stats serverId={serverId} mc={p.mc_id} />}
            {tab === 'console' && p.rights.console && <Console serverId={serverId} />}
          </div>
        </>
      )}
    </div>
  );
}

function Info({ serverId, p, reload }: { serverId: number; p: Panel; reload: () => unknown }) {
  const [busy, setBusy] = useState(false);
  const s = p.state;
  const power = async (action: 'start' | 'stop' | 'restart') => {
    if (action === 'stop' && !(await uiConfirm(p.can_start ? 'Arrêter le serveur Minecraft ? Les personnes en jeu seront déconnectées.' : 'Arrêter le serveur Minecraft ? Sans clé de votre hébergeur, vous ne pourrez pas le rallumer depuis Zouplin.', { danger: true }))) return;
    if (action === 'restart' && !(await uiConfirm('Redémarrer le serveur Minecraft ? Les personnes en jeu seront déconnectées un moment.', { danger: true }))) return;
    setBusy(true);
    await api(`/servers/${serverId}/minecraft/power`, { body: { action } }).then(() => toast(action === 'start' ? 'Démarrage demandé' : action === 'stop' ? 'Arrêt demandé' : 'Redémarrage demandé')).catch(fail);
    setBusy(false);
    void reload();
  };
  const today = <div className="mc-card"><h3>Dernières 24 heures</h3><DayCurve day={p.day} /></div>;
  if (!p.online || !s) return (
    <>
      <div className="mc-card mc-center">
        <Ic n="cloudOff" /><b>Le serveur est éteint</b>
        <span>{p.last_seen ? f('Dernier signe de vie le {0}.', new Date(p.last_seen).toLocaleString(loc(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })) : 'Aucun signe de vie pour le moment.'}{p.team_warned && <> <span>L’équipe a été prévenue.</span></>}</span>
        {p.can_start ? <><button className="primary" disabled={busy} onClick={() => void power('start')}><Ic n="power" /> Démarrer le serveur</button><small>Comptez une à deux minutes.</small></>
          : p.rights.owner && <button onClick={() => openModal('mcHost', { serverId })}><Ic n="power" /> Le rallumer depuis Zouplin</button>}
      </div>
      {today}
    </>
  );
  const h = s.time === null ? null : (s.time / 1000 + 6) % 24;
  return (
    <>
      <div className="mc-row mc-state"><i className="mc-dot" /><div className="grow"><b>{f('En ligne depuis {0}', span(s.uptime ?? 0))}</b><small><span className="no-i18n">{p.software}</span>{s.mode && <> · <span>{MODE[s.mode]}</span></>}{s.difficulty && <>, <span>{HARD[s.difficulty]}</span></>}</small></div>
        {p.rights.console && <span className="mc-acts"><button disabled={busy} onClick={() => void power('restart')}><Ic n="retry" /> Redémarrer</button><button className="danger" disabled={busy} onClick={() => void power('stop')}><Ic n="stop" /> Arrêter</button></span>}</div>
      {p.address && <div className="mc-row"><Ic n="plug" /><div className="grow"><small>Adresse du serveur</small><b className="no-i18n">{p.address}</b></div><button onClick={() => void copy(p.address)}><Ic n="copy" /> Copier</button></div>}
      <div className="mc-tiles">
        <Tile big={`${s.players.length} / ${num(s.max ?? 0)}`} small={s.players.length > 1 ? 'personnes en jeu' : 'personne en jeu'} />
        <Tile big={s.tps === null ? '–' : num(s.tps, 1)} small="TPS, sur 20" />
        <Tile big={f('Jour {0}', num(s.day ?? 0))} small={[h === null ? '' : `${Math.floor(h)} h ${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`, s.weather ? t(WEATHER[s.weather]) : ''].filter(Boolean).join(', ')} />
      </div>
      <div className="mc-card">
        {s.mem !== null && !!s.mem_max && <div className="mc-gauge"><span>Mémoire</span><b>{f('{0} Go sur {1}', num(s.mem / 1024, 1), num(s.mem_max / 1024, 1))}</b><Bar part={(100 * s.mem) / s.mem_max} /></div>}
        {s.cpu !== null && <div className="mc-gauge"><span>Processeur</span><b>{num(s.cpu)} %</b><Bar part={s.cpu} /></div>}
      </div>
      {today}
    </>
  );
}

// ------------------------------------------------------------------ Joueurs

const act = (serverId: number, kind: string, name = '', text = '') => api(`/servers/${serverId}/minecraft/action`, { body: { kind, name, text } });
async function kick(serverId: number, name: string) {
  const why = await uiPrompt(f('Expulser {0} ? Écrivez une raison, montrée dans le jeu (facultatif).', name), '', { ok: 'Expulser', danger: true });
  if (why !== null) await act(serverId, 'kick', name, why).then(() => toast('Expulsion faite')).catch(fail);
}
async function whisper(serverId: number, name: string) {
  const text = await uiPrompt(f('Message pour {0}, affiché dans le jeu', name), '', { ok: 'Envoyer' });
  if (text?.trim()) await act(serverId, 'message', name, text).then(() => toast('Message envoyé')).catch(fail);
}

function Players({ serverId, p, reload, onMap }: { serverId: number; p: Panel; reload: () => unknown; onMap: (uuid: string) => void }) {
  const [q, setQ] = useState('');
  const [view, setView] = useState<'now' | 'known' | 'bans'>('now');
  const [known, setKnown] = useState<{ uuid: string; name: string; last_seen: string }[] | null>(null);
  const [bans, setBans] = useState<string[] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; pl: Player } | null>(null);
  const players = p.state?.players ?? [];
  const match = (...l: (string | undefined)[]) => l.some((n) => n?.toLowerCase().includes(q.trim().toLowerCase()));
  const loadBans = useCallback(() => api(`/servers/${serverId}/minecraft/lists/bans`).then((r) => setBans(r.names)).catch((e) => { fail(e); setBans([]); }), [serverId]);
  useEffect(() => {
    if (view === 'known') void api(`/servers/${serverId}/minecraft/known`).then(setKnown).catch(fail);
    if (view === 'bans') void loadBans();
  }, [view, serverId, loadBans]);
  const ban = async (name: string) => {
    const why = await uiPrompt(f('Bannir {0} du serveur Minecraft ? Écrivez une raison (facultatif).', name), '', { ok: 'Bannir', danger: true });
    if (why !== null) await act(serverId, 'ban', name, why).then(() => { toast('Bannissement fait'); void reload(); }).catch(fail);
  };
  const online = players.filter((x) => match(x.name, x.user?.name));
  const empty = (text: string) => <p className="hint mc-none">{q.trim() ? 'Personne ne correspond.' : text}</p>;
  return (
    <>
      <div className="mc-filter">
        <input type="search" placeholder="Chercher une personne" aria-label="Chercher une personne" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Qui montrer" value={view} onChange={(e) => setView(e.target.value as any)}>
          <option value="now">{f('En jeu ({0})', players.length)}</option><option value="known">Déjà venus</option>{p.rights.players && <option value="bans">Bannis</option>}
        </select>
        {p.rights.players && <button disabled={!p.online} onClick={() => openModal('mcWhitelist', { serverId })}><Ic n="checklist" /> Liste blanche</button>}
      </div>
      <div className="mc-list">
        {view === 'now' && (online.length ? online.map((x) => (
          <div key={x.uuid} className="mc-row">
            <McHead mc={p.mc_id} uuid={x.uuid} />
            <div className="grow"><b className="no-i18n">{x.name}</b><small>{x.user && <><span>Zouplin :</span> <button className="link no-i18n" onClick={() => openModal('profile', { userId: x.user!.id, serverId })}>{x.user.name}</button> · </>}<span>{WORLD[x.env]}</span> · <span>{f('en jeu depuis {0}', span(x.since ?? 0))}</span></small></div>
            {x.hp !== null && <small className="mc-vital" title="Vie"><Ic n="heart" />{num(Math.ceil(x.hp))}</small>}
            {x.food !== null && <small className="mc-vital" title="Faim"><Ic n="food" />{num(x.food)}</small>}
            {(p.rights.players || x.x !== null) && <button className="icon-btn" aria-label={f('Options pour {0}', x.name)} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, pl: x }); }}><Ic n="more" /></button>}
          </div>
        )) : empty(p.online ? 'Personne en jeu pour le moment.' : 'Le serveur est éteint.'))}
        {view === 'known' && (!known ? <Spinner /> : known.filter((x) => match(x.name)).length ? known.filter((x) => match(x.name)).map((x) => (
          <div key={x.uuid} className="mc-row"><McHead mc={p.mc_id} uuid={x.uuid} /><div className="grow"><b className="no-i18n">{x.name}</b><small>{f('Dernière visite le {0}', new Date(x.last_seen).toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' }))}</small></div>
            {p.rights.players && p.online && <button className="danger" onClick={() => void ban(x.name)}>Bannir</button>}</div>
        )) : empty('Personne n’est encore venu.'))}
        {view === 'bans' && (!bans ? <Spinner /> : bans.filter((n) => match(n)).length ? bans.filter((n) => match(n)).map((n) => (
          <div key={n} className="mc-row"><Ic n="ban" /><b className="grow no-i18n">{n}</b><button onClick={() => void act(serverId, 'unban', n).then(() => { toast('Bannissement levé'); void loadBans(); }).catch(fail)}>Lever le bannissement</button></div>
        )) : empty('Aucune personne bannie.'))}
      </div>
      {p.rights.players && <small className="hint">Chaque expulsion, bannissement ou changement de liste blanche est noté dans le journal, avec son auteur.</small>}
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
        { label: 'Voir l’inventaire', hidden: !p.rights.players, onClick: () => openModal('mcInventory', { serverId, mc: p.mc_id, player: menu.pl }) },
        { label: 'Voir sur la carte', hidden: menu.pl.x === null, onClick: () => onMap(menu.pl.uuid) },
        { label: 'Envoyer un message', hidden: !p.rights.players, onClick: () => void whisper(serverId, menu.pl.name) },
        { label: 'Expulser', danger: true, hidden: !p.rights.players, onClick: () => void kick(serverId, menu.pl.name) },
        { label: 'Bannir', danger: true, hidden: !p.rights.players, onClick: () => void ban(menu.pl.name) },
      ]} />}
    </>
  );
}

export function McWhitelist({ serverId }: { serverId: number }) {
  const [l, setL] = useState<{ on: boolean; names: string[] } | null>(null);
  const [name, setName] = useState('');
  const load = useCallback(() => api(`/servers/${serverId}/minecraft/lists/whitelist`).then(setL).catch(fail), [serverId]);
  useEffect(() => void load(), [load]);
  const go = (kind: string, n = '') => act(serverId, kind, n).then(() => { setName(''); return load(); }).catch(fail);
  return (
    <Modal title="Liste blanche" footer={<button className="primary" onClick={() => S().set({ modal: null })}>Terminer</button>}>
      {!l ? <Spinner /> : (
        <>
          <Toggle checked={l.on} onChange={(v) => void go(v ? 'whitelist_on' : 'whitelist_off')} label="Seules les personnes de cette liste peuvent jouer" />
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void go('whitelist_add', name.trim()); }}>
            <input className="grow" placeholder="Pseudo Minecraft" aria-label="Pseudo Minecraft" maxLength={17} value={name} onChange={(e) => setName(e.target.value)} /><button>Ajouter</button>
          </form>
          <div className="mc-list mc-scroll">{l.names.map((n) => <div key={n} className="mc-row"><b className="grow no-i18n">{n}</b><button className="icon-btn" aria-label={f('Retirer {0} de la liste', n)} onClick={() => void go('whitelist_remove', n)}><Ic n="x" /></button></div>)}{!l.names.length && <p className="hint">La liste est vide.</p>}</div>
        </>
      )}
    </Modal>
  );
}

// Objets : une icône par famille, et le nom exact au survol (les images de Mojang ne sont pas copiées ici).
const ITEMS: [RegExp, IconName, string][] = [
  [/_sword|trident|mace|spear/, 'sword', '#7ed6df'], [/pickaxe/, 'pickaxe', '#7ed6df'], [/_axe$/, 'axe', '#c9a26a'], [/shovel|_hoe|shears|anvil|brush/, 'hammer', '#b8b8c0'],
  [/helmet|_head|skull/, 'helmet', '#7ed6df'], [/chestplate|elytra|leggings/, 'shirt', '#7ed6df'], [/boots/, 'boots', '#7ed6df'], [/shield|totem/, 'shield', '#9aa4b8'], [/bow$|arrow/, 'target', '#c9a26a'],
  [/torch|campfire|lantern|coal|blaze|fire/, 'flame', '#f0a04b'], [/diamond|emerald|amethyst|netherite|lapis|quartz|ingot|nugget|redstone|raw_/, 'gem', '#56d6c2'],
  [/wheat|seeds|hay/, 'wheat', '#d9c25a'], [/beef|pork|chicken|mutton|rabbit|cod$|salmon|bread|stew|soup/, 'food', '#d9a06a'], [/apple|carrot|potato|melon|berries|cake|cookie|pie|beetroot/, 'apple', '#e5636b'],
  [/potion|bottle/, 'flask', '#c58af0'], [/book|map$|paper/, 'book', '#d8c9a8'], [/key|compass|clock/, 'compass', '#d8c060'],
];
const itemName = (id: string) => id.replace(/^minecraft:/, '').replace(/_/g, ' ');

export function McInventory({ serverId, mc, player: x }: { serverId: number; mc: number; player: Player }) {
  const [items, setItems] = useState<{ slot: number; id: string; count: number; name: string | null; wear: number | null; magic: boolean }[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => void api(`/servers/${serverId}/minecraft/players/${x.uuid}/inventory`).then((r) => setItems(r.items)).catch((e) => setErr(e.message)), [serverId, x.uuid]);
  const Slot = ({ n }: { n: number }) => {
    const i = items?.find((k) => k.slot === n);
    const [, icon, color] = ITEMS.find(([re]) => i && re.test(i.id)) ?? [null, 'package' as IconName, '#b98a5a'];
    const label = i ? [i.name ?? itemName(i.id), i.name ? itemName(i.id) : '', i.count > 1 ? `× ${i.count}` : '', i.magic ? t('enchanté') : ''].filter(Boolean).join(' · ') : undefined;
    return <span className={`mc-slot no-i18n ${i?.magic ? 'magic' : ''}`} title={label} aria-label={label} tabIndex={i ? 0 : undefined} style={{ color }}>{i && <Ic n={icon} />}{i && i.count > 1 && <small>{i.count}</small>}{i?.wear != null && <i style={{ width: `${i.wear * 100}%` }} />}</span>;
  };
  const row = (from: number, n: number) => Array.from({ length: n }, (_, i) => <Slot key={from + i} n={from + i} />);
  return (
    <Modal title={<span className="no-i18n">{x.name}</span>} footer={<><button className="danger" onClick={() => void kick(serverId, x.name)}><Ic n="logout" /> Expulser</button><button className="primary" onClick={() => void whisper(serverId, x.name)}><Ic n="message" /> Message</button></>}>
      <div className="mc-who"><McHead mc={mc} uuid={x.uuid} size={54} /><div><b className="no-i18n">{x.user?.name ?? x.name}</b><small><span>{f('En jeu depuis {0}', span(x.since ?? 0))}</span> · <span>{WORLD[x.env]}</span>{x.x !== null && <span className="no-i18n">, x {Math.round(x.x)}, z {Math.round(x.z!)}</span>}</small></div></div>
      {err ? <p className="hint">{err}</p> : !items ? <Spinner /> : (
        <div className="mc-bag"><div className="mc-armor">{[39, 38, 37, 36, 40].map((n) => <Slot key={n} n={n} />)}</div><div><div className="mc-slots">{row(9, 27)}</div><div className="mc-slots hot">{row(0, 9)}</div></div></div>
      )}
      <small className="hint">Lecture seule : rien ne peut être pris ni ajouté. Cette consultation est notée dans le journal.</small>
    </Modal>
  );
}

// ------------------------------------------------------------------ Carte

const SIZE = 128;
function McMap({ serverId, p, focus, onFocused }: { serverId: number; p: Panel; focus: string | null; onFocused: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const images = useRef(new Map<string, { at: number; img: ImageBitmap | null }>());
  const [tiles, setTiles] = useState<[string, number, number, number][] | null>(null);
  const [world, setWorld] = useState('');
  const [view, setView] = useState({ x: 0, z: 0, zoom: 2 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [tick, setTick] = useState(0);
  const [mouse, setMouse] = useState<{ x: number; z: number } | null>(null);
  const touch = useRef(new Map<number, { x: number; y: number }>());
  const placed = useRef('');
  const players = p.state?.players ?? [];
  const list = p.state?.worlds?.length ? p.state.worlds : [...new Set((tiles ?? []).map((x) => x[0]))].map((id) => ({ id, env: (/nether/.test(id) ? 'nether' : /end/.test(id) ? 'end' : 'normal') as Env }));
  const here = players.filter((x) => x.world === world && x.x !== null);

  usePoll(() => api(`/servers/${serverId}/minecraft/tiles`).then(setTiles).catch(() => setTiles((o) => o ?? [])), 6000, [serverId]);
  useEffect(() => { if (!list.some((w) => w.id === world)) setWorld(list[0]?.id ?? ''); });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Première vue d'un monde : sur une personne, sinon au milieu de ce qui est dessiné.
  const centre = useCallback(() => {
    const one = here[0];
    const t0 = (tiles ?? []).filter((x) => x[0] === world);
    if (one) setView((v) => ({ ...v, x: one.x!, z: one.z! }));
    else if (t0.length) setView((v) => ({ ...v, x: (t0.reduce((s, x) => s + x[1], 0) / t0.length + 0.5) * SIZE, z: (t0.reduce((s, x) => s + x[2], 0) / t0.length + 0.5) * SIZE }));
  }, [here, tiles, world]);
  useEffect(() => {
    if (focus) {
      const x = players.find((y) => y.uuid === focus);
      if (x?.world && x.x !== null) { placed.current = x.world; setWorld(x.world); setView({ x: x.x, z: x.z!, zoom: 4 }); }
      onFocused();
    } else if (world && tiles && placed.current !== world) { placed.current = world; centre(); }
  }, [focus, world, tiles, centre]);

  // Zones visibles : téléchargées une fois, puis seulement quand elles changent.
  useEffect(() => {
    if (!tiles || !size.w) return;
    const halfX = size.w / 2 / view.zoom + SIZE, halfZ = size.h / 2 / view.zoom + SIZE;
    for (const [w, x, z, at] of tiles) {
      if (w !== world || Math.abs((x + 0.5) * SIZE - view.x) > halfX || Math.abs((z + 0.5) * SIZE - view.z) > halfZ) continue;
      const k = `${w}/${x}/${z}`;
      const had = images.current.get(k);
      if (had && had.at >= at) continue;
      images.current.set(k, { at, img: had?.img ?? null });
      void api<Response>(`/servers/${serverId}/minecraft/tiles/${encodeURIComponent(w)}/${x}/${z}`, { raw: true }).then((r) => r.blob()).then(createImageBitmap)
        .then((img) => { images.current.set(k, { at, img }); setTick((n) => n + 1); }).catch(() => images.current.delete(k));
    }
  }, [tiles, world, view, size, serverId]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !size.w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = view.zoom * dpr < 1;
    for (const [k, v] of images.current) {
      const [w, x, z] = k.split('/');
      if (w !== world || !v.img) continue;
      const left = Math.round(((Number(x) * SIZE - view.x) * view.zoom + size.w / 2) * dpr), top = Math.round(((Number(z) * SIZE - view.z) * view.zoom + size.h / 2) * dpr);
      const right = Math.round((((Number(x) + 1) * SIZE - view.x) * view.zoom + size.w / 2) * dpr), bottom = Math.round((((Number(z) + 1) * SIZE - view.z) * view.zoom + size.h / 2) * dpr);
      if (right > 0 && bottom > 0 && left < c.width && top < c.height) g.drawImage(v.img, left, top, right - left, bottom - top);
    }
  }, [view, size, world, tick]);

  const zoomBy = (k: number, px = size.w / 2, py = size.h / 2) => setView((v) => {
    const zoom = Math.max(0.25, Math.min(8, v.zoom * k));
    const dx = (px - size.w / 2) * (1 / v.zoom - 1 / zoom), dz = (py - size.h / 2) * (1 / v.zoom - 1 / zoom);
    return { zoom, x: v.x + dx, z: v.z + dz };
  });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoomBy(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - r.left, e.clientY - r.top); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  const move = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    if (e.pointerType === 'mouse') setMouse({ x: Math.floor((e.clientX - r.left - size.w / 2) / view.zoom + view.x), z: Math.floor((e.clientY - r.top - size.h / 2) / view.zoom + view.z) });
    const was = touch.current.get(e.pointerId);
    if (!was) return;
    const now = { x: e.clientX, y: e.clientY };
    const other = [...touch.current].find(([id]) => id !== e.pointerId)?.[1];
    if (other) zoomBy(Math.hypot(now.x - other.x, now.y - other.y) / (Math.hypot(was.x - other.x, was.y - other.y) || 1), (now.x + other.x) / 2 - r.left, (now.y + other.y) / 2 - r.top);
    else setView((v) => ({ ...v, x: v.x - (now.x - was.x) / v.zoom, z: v.z - (now.y - was.y) / v.zoom }));
    touch.current.set(e.pointerId, now);
  };
  const drop = (e: React.PointerEvent) => void touch.current.delete(e.pointerId);
  const at = mouse ?? { x: Math.round(view.x), z: Math.round(view.z) };
  const away = players.length - here.length;
  const fresh = Math.max(0, ...(tiles ?? []).filter((x) => x[0] === world).map((x) => x[3]));
  return (
    <>
      <div className="mc-filter">
        <select className="mc-world" aria-label="Monde" value={world} onChange={(e) => setWorld(e.target.value)}>{list.map((w) => <option key={w.id} value={w.id}>{t(WORLD[w.env])}{list.filter((o) => o.env === w.env).length > 1 ? ` (${w.id})` : ''}</option>)}</select>
        <small className="hint">{f(here.length > 1 ? '{#0} personnes visibles' : '{#0} personne visible', here.length)}{away > 0 && <>, <span>{f(away > 1 ? '{#0} ailleurs ou cachées' : '{#0} ailleurs ou cachée', away)}</span></>}</small>
      </div>
      <div ref={box} className="mc-map" tabIndex={0} role="application" aria-label="Carte du monde. Flèches pour se déplacer, plus et moins pour zoomer."
        onPointerDown={(e) => { if ((e.target as HTMLElement).closest('button')) return; e.currentTarget.setPointerCapture(e.pointerId); touch.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); }}
        onPointerMove={move} onPointerUp={drop} onPointerCancel={drop} onPointerLeave={() => setMouse(null)}
        onKeyDown={(e) => {
          const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as any)[e.key];
          if (d) { e.preventDefault(); setView((v) => ({ ...v, x: v.x + (d[0] * 60) / v.zoom, z: v.z + (d[1] * 60) / v.zoom })); } else if (e.key === '+') zoomBy(1.5); else if (e.key === '-') zoomBy(1 / 1.5);
        }}>
        <canvas ref={canvas} />
        {here.map((x) => {
          const left = (x.x! + 0.5 - view.x) * view.zoom + size.w / 2, top = (x.z! + 0.5 - view.z) * view.zoom + size.h / 2;
          return left < -40 || top < -40 || left > size.w + 40 || top > size.h + 40 ? null : <div key={x.uuid} className="mc-pin" style={{ left, top }}><span><McHead mc={p.mc_id} uuid={x.uuid} size={24} /></span><small className="no-i18n">{x.name}</small></div>;
        })}
        {tiles && !tiles.some((x) => x[0] === world) && <p className="mc-blank">La carte se dessine quand des personnes jouent. Revenez dans quelques minutes.</p>}
        <div className="mc-zoom"><button aria-label="Zoomer" onClick={() => zoomBy(1.5)}><Ic n="plus" /></button><button aria-label="Dézoomer" onClick={() => zoomBy(1 / 1.5)}><Ic n="minus" /></button><button aria-label="Recentrer" onClick={centre}><Ic n="locate" /></button></div>
        <small className="mc-pos"><span className="no-i18n">x {at.x} · z {at.z}</span>{fresh > 0 && <> · <span>{f('dessinée à {0}', clock(new Date(fresh * 1000)))}</span></>}</small>
      </div>
      <small className="hint">Une personne peut se cacher de la carte avec la commande /zouplin cacher.</small>
    </>
  );
}

// ------------------------------------------------------------------ Statistiques

type StatsData = { people: number; seconds: number; peak: { players: number; at: string } | null; uptime: number | null; days: { day: string; players: number }[]; top: { uuid: string; name: string; seconds: number }[]; tps: { at: string; tps: number; players: number }[] };
function Stats({ serverId, mc }: { serverId: number; mc: number }) {
  const [days, setDays] = useState(30);
  const [s, setS] = useState<StatsData | null>(null);
  usePoll(() => api(`/servers/${serverId}/minecraft/stats?days=${days}`).then(setS).catch(fail), 60_000, [serverId, days]);
  if (!s) return <Spinner />;
  const day = (d: string) => new Date(d.length > 10 ? d : d + 'T12:00').toLocaleDateString(loc(), { day: 'numeric', month: 'long' });
  const at = (k: number) => day(s.days[Math.round((s.days.length - 1) * k)]?.day ?? new Date().toISOString());
  const slow = s.tps.reduce<StatsData['tps'][0] | null>((m, x) => (x.tps < 17 && (!m || x.tps < m.tps) ? x : m), null);
  const top = s.top[0]?.seconds || 1;
  return (
    <>
      <div className="mc-tiles four">
        <Tile big={num(s.people)} small={s.people > 1 ? 'personnes différentes' : 'personne différente'} />
        <Tile big={`${num(s.seconds / 3600, s.seconds < 36000 ? 1 : 0)} h`} small="jouées en tout" />
        <Tile big={num(s.peak?.players ?? 0)} small={s.peak ? f('au même moment, le {0}', day(s.peak.at)) : 'au même moment'} />
        <Tile big={s.uptime === null ? '–' : `${num(s.uptime, 1)} %`} small="de temps en ligne" />
      </div>
      <div className="mc-card"><div className="mc-head-row"><h3>Plus grand nombre de personnes par jour</h3><select aria-label="Période" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={30}>30 derniers jours</option><option value={7}>7 derniers jours</option></select></div>
        <Line height={104} points={s.days.map((d) => ({ y: d.players, label: `${day(d.day)} · ${f(d.players > 1 ? '{#0} personnes' : '{#0} personne', d.players)}` }))} max={Math.max(4, ...s.days.map((d) => d.players))} labels={s.days.length > 1 ? [at(0), at(0.5), at(1)] : []} /></div>
      <div className="mc-two">
        <div className="mc-card"><h3>Temps de jeu</h3>{s.top.slice(0, 6).map((x) => <div key={x.uuid} className="mc-rank"><McHead mc={mc} uuid={x.uuid} size={26} /><span className="no-i18n">{x.name}</span><Bar part={(100 * x.seconds) / top} /><small>{x.seconds < 3600 ? span(x.seconds) : `${num(x.seconds / 3600)} h`}</small></div>)}{!s.top.length && <p className="hint">Personne n’a encore joué.</p>}</div>
        <div className="mc-card"><h3>Fluidité (TPS)</h3><Line height={70} fill={false} max={20} points={s.tps.map((x) => ({ y: x.tps, label: `${clock(x.at)} · ${num(x.tps, 1)} TPS` }))} labels={['Hier', 'Maintenant']} />
          {s.tps.length > 1 && <small className="hint">{slow ? f('Un ralentissement à {0}, avec {1} en jeu.', clock(slow.at), f(slow.players > 1 ? '{#0} personnes' : '{#0} personne', slow.players)) : 'Aucun ralentissement depuis 24 heures.'}</small>}</div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Console

type LogLine = { n: number; at: string; level: string; text: string };
function Console({ serverId }: { serverId: number }) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [st, setSt] = useState<{ online: boolean; blocked?: boolean } | null>(null);
  const [cmd, setCmd] = useState('');
  const past = useRef<string[]>([]);
  const back = useRef(0);
  const last = useRef(0);
  const el = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const load = () => api(`/servers/${serverId}/minecraft/console?after=${last.current}`).then((r) => {
    setSt(r);
    const fresh: LogLine[] = r.lines;
    if (!fresh.length) return;
    const again = fresh[0].n <= last.current;
    last.current = fresh[fresh.length - 1].n;
    setLines((o) => [...(again ? [] : o), ...fresh].slice(-500));
  }).catch(() => undefined);
  usePoll(load, 2000, [serverId]);
  useEffect(() => { if (stick.current && el.current) el.current.scrollTop = el.current.scrollHeight; }, [lines]);
  const send = async (c: string) => {
    if (!c.trim()) return;
    past.current = [...past.current.filter((x) => x !== c), c].slice(-50);
    back.current = 0;
    setCmd('');
    stick.current = true;
    await api(`/servers/${serverId}/minecraft/console`, { body: { command: c } }).catch(fail);
    void load();
  };
  const off = !st?.online || st.blocked;
  const quick: [string, () => unknown][] = [
    ['Annoncer', async () => { const x = await uiPrompt('Message pour toutes les personnes en jeu', '', { ok: 'Envoyer' }); if (x?.trim()) void send('say ' + x.trim()); }],
    ['Sauvegarder', () => send('save-all')], ['Faire le jour', () => send('time set day')], ['Arrêter la pluie', () => send('weather clear')],
  ];
  return (
    <>
      <div ref={el} className="mc-log no-i18n" role="log" aria-label="Console" tabIndex={0} onScroll={(e) => { const c = e.currentTarget; stick.current = c.scrollHeight - c.scrollTop - c.clientHeight < 40; }}>
        {lines.map((l) => <div key={l.n} className={l.level.toLowerCase()}><time>{new Date(l.at).toLocaleTimeString(loc())}</time><span>{l.level === 'ZOUPLIN' ? 'Zouplin' : l.level === 'WARN' ? t('ATTENTION') : l.level === 'ERROR' ? t('ERREUR') : 'INFO'}</span><p>{l.text}</p></div>)}
        {st && !lines.length && <p className="hint">{t(st.blocked ? 'La console est bloquée dans les réglages du plugin.' : st.online ? 'Rien à afficher pour le moment.' : 'Le serveur est éteint.')}</p>}
      </div>
      <form className="mc-cmd" onSubmit={(e) => { e.preventDefault(); void send(cmd); }}>
        <input placeholder="Écrire une commande" aria-label="Commande" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={1000} disabled={off} value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          back.current = Math.max(0, Math.min(past.current.length, back.current + (e.key === 'ArrowUp' ? 1 : -1)));
          setCmd(back.current ? past.current[past.current.length - back.current] : '');
        }} />
        <button className="primary" disabled={off || !cmd.trim()}><Ic n="send" /> Envoyer</button>
      </form>
      <div className="mc-quick"><small className="hint">Rapide :</small>{quick.map(([l, go]) => <button key={l} className="small" disabled={off} onClick={() => void go()}>{l}</button>)}</div>
      <small className="hint">La console donne tous les pouvoirs : chaque commande est notée dans le journal. Les adresses IP des joueurs sont masquées.</small>
    </>
  );
}

// ------------------------------------------------------------------ Fenêtres

const DownloadPlugin = () => <a className="btn primary" href={API_BASE + '/minecraft/zouplin.jar'} download="zouplin.jar"><Ic n="download" /> Télécharger le plugin</a>;
const Step = ({ n, title, text, children }: { n: number; title: string; text: string; children: ReactNode }) => <div className="mc-step"><i>{n}</i><div><b>{title}</b><small>{text}</small>{children}</div></div>;

export function McLink({ serverId }: { serverId: number }) {
  const [code, setCode] = useState<{ code: string; until: number } | null>(null);
  const [old, setOld] = useState(false);
  const ask = useCallback(() => api(`/servers/${serverId}/minecraft/code`, { body: {} }).then((r) => { setOld(false); setCode({ code: r.code, until: Date.now() + r.expires_in * 1000 }); }).catch(fail), [serverId]);
  useEffect(() => void ask(), [ask]);
  usePoll(async () => {
    if (code && Date.now() > code.until) setOld(true);
    const p = await api<Panel & { channel_id: number }>(`/servers/${serverId}/minecraft`).catch(() => null);
    if (!p?.linked) return;
    toast('Serveur Minecraft relié');
    openModal('mcSettings', { serverId });
    if (p.channel_id) navigate({ view: 'server', serverId, channelId: p.channel_id });
  }, 3000, [serverId, code?.code]);
  const line = code ? `zouplin lier ${code.code}` : '';
  return (
    <Modal title="Relier un serveur Minecraft" footer={<button onClick={() => S().set({ modal: null })}>Annuler</button>}>
      <Step n={1} title="Installez le plugin Zouplin" text="Pour Paper, Spigot et Purpur. Déposez le fichier dans le dossier « plugins » de votre serveur, puis redémarrez-le. Son code est public.">
        <span className="row wrap"><DownloadPlugin /><a className="btn" href={CODE_URL} target="_blank" rel="noopener noreferrer"><Ic n="external" /> Voir le code</a></span></Step>
      <Step n={2} title="Tapez cette commande dans la console du serveur" text="Le code sert une seule fois et expire dans 10 minutes.">
        {old ? <button onClick={() => void ask()}><Ic n="retry" /> Demander un nouveau code</button> : <span className="row"><code className="mc-code">{line || '…'}</code><button disabled={!line} onClick={() => void copy(line)}><Ic n="copy" /> Copier</button></span>}</Step>
      <div className="mc-row">{old ? <Ic n="clock" /> : <Ic n="loader" className="spin" />}<div className="grow"><b>{old ? 'Le code a expiré' : 'En attente de votre serveur'}</b><small>Cette fenêtre se met à jour toute seule.</small></div></div>
      <small className="hint">Votre serveur appelle Zouplin : aucun port à ouvrir, aucun mot de passe à donner. Cela marche chez tous les hébergeurs qui acceptent les plugins.</small>
    </Modal>
  );
}

type Conf = {
  address: string; view_role: number; players_role: number; console_role: number; chat_channel: number | null; chat_events: string[]; alert_channel: number | null; alert_down: boolean; alert_slow: boolean; alert_players: number;
  online: boolean; software: string; plugin_version: string; linked_at: string; owner: boolean; channel_id: number | null; host: { kind: string; url: string; server: string; has_key: boolean };
};
const EVENTS: [string, string][] = [['chat', 'Chat'], ['join', 'Arrivées et départs'], ['death', 'Morts'], ['advancement', 'Succès']];

export function McSettings({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const [c, setC] = useState<Conf | null>(null);
  const [chat, setChat] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const base = `/servers/${serverId}/minecraft`;
  const close = () => S().set({ modal: null });
  useEffect(() => void api<Conf>(base + '/settings').then((r) => { setC(r); setChat(r.chat_channel ? String(r.chat_channel) : ''); }).catch((e) => { fail(e); close(); }), [base]);
  if (!c) return <Modal title="Minecraft"><Spinner /></Modal>;
  const set = (v: Partial<Conf>) => setC({ ...c, ...v });
  const roles = (sp?.roles ?? []).filter((r: any) => !r.is_default);
  const everyone = (sp?.roles ?? []).find((r: any) => r.is_default)?.id;
  const channels = (sp?.channels ?? []).filter((x) => x.kind === 'text' && !x.is_ticket && !x.ticket_owner);
  const admin = c.owner || hasPerm(serverId, PERMS.ADMINISTRATOR);
  const Role = ({ k, label, zero, off }: { k: 'view_role' | 'players_role' | 'console_role'; label: string; zero: string; off?: boolean }) => (
    <label>{label}<select disabled={off} value={k === 'view_role' && c[k] === everyone ? 0 : c[k]} onChange={(e) => set({ [k]: Number(e.target.value) })}><option value={0}>{zero}</option>{roles.map((r: any) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>
  );
  const Chan = ({ value, onPick, none, make }: { value: string; onPick: (v: string) => void; none: string; make?: boolean }) => (
    <select value={value} onChange={(e) => onPick(e.target.value)}><option value="">{none}</option>{make && <option value="new">Créer le salon « chat-minecraft »</option>}{channels.map((x) => <option translate="no" key={x.id} value={x.id}>#{x.name}</option>)}</select>
  );
  const save = async () => {
    setBusy(true);
    await api(base + '/settings', { method: 'PUT', body: { ...c, chat_channel: chat && chat !== 'new' ? Number(chat) : null, new_chat: chat === 'new' } }).then(() => { toast('Réglages enregistrés'); close(); }).catch(fail);
    setBusy(false);
  };
  const unlink = async () => {
    if (!(await uiConfirm('Couper le lien avec ce serveur Minecraft ? Le salon du panneau, la carte, les statistiques et les comptes reliés sont supprimés. Votre monde Minecraft ne change pas.', { danger: true }))) return;
    await api(base, { method: 'DELETE' }).then(() => { toast('Lien coupé'); close(); }).catch(fail);
  };
  return (
    <Modal wide title="Minecraft" footer={<><button onClick={close}>Annuler</button><button className="primary" disabled={busy} onClick={() => void save()}>Enregistrer</button></>}>
      <div className="mc-row"><i className={`mc-dot ${c.online ? '' : 'off'}`} /><div className="grow"><b>{c.online ? 'Serveur relié' : 'Serveur relié, éteint pour le moment'}</b><small><span className="no-i18n">{c.software} · plugin {c.plugin_version}</span> · <span>{f('depuis le {0}', new Date(c.linked_at).toLocaleDateString(loc(), { day: 'numeric', month: 'long' }))}</span></small></div><button className="danger" onClick={() => void unlink()}><Ic n="unplug" /> Couper le lien</button></div>
      {!sp?.channels.some((x) => x.kind === 'minecraft') && <div className="mc-row"><Ic n="pickaxe" /><div className="grow"><b>Le salon du panneau a été supprimé</b></div><button onClick={() => void api(base + '/channel', { body: {} }).then(() => toast('Salon recréé')).catch(fail)}>Recréer le salon</button></div>}
      <label className="field">Adresse du serveur, affichée dans le panneau<input value={c.address} maxLength={100} placeholder="jouer.exemple.fr" spellCheck={false} onChange={(e) => set({ address: e.target.value })} /></label>
      <h3>Qui peut faire quoi</h3>
      <div className="mc-three">{Role({ k: 'view_role', label: 'Voir le panneau', zero: 'Tout le monde' })}{Role({ k: 'players_role', label: 'Gérer les joueurs', zero: 'Administration seulement', off: !admin })}{Role({ k: 'console_role', label: 'Utiliser la console', zero: 'Propriétaire seulement', off: !c.owner })}</div>
      <small className="hint">La console donne tous les pouvoirs. Le plugin peut aussi la bloquer.</small>
      <h3>Chat relié</h3>
      <label className="field">Salon{Chan({ value: chat, onPick: setChat, none: 'Aucun : le chat reste dans le jeu', make: true })}</label>
      {chat && <fieldset className="mc-checks"><legend>Messages du jeu à envoyer</legend>{EVENTS.map(([k, l]) => <label key={k}><input type="checkbox" checked={c.chat_events.includes(k)} onChange={(e) => set({ chat_events: e.target.checked ? [...c.chat_events, k] : c.chat_events.filter((x) => x !== k) })} />{l}</label>)}</fieldset>}
      <h3>Alertes de l’équipe</h3>
      <label className="field">Salon des alertes{Chan({ value: c.alert_channel ? String(c.alert_channel) : '', onPick: (v) => set({ alert_channel: v ? Number(v) : null }), none: 'Aucune alerte' })}</label>
      {c.alert_channel && <>
        <Toggle checked={c.alert_down} onChange={(v) => set({ alert_down: v })} label="Le serveur s’arrête ou revient" />
        <Toggle checked={c.alert_slow} onChange={(v) => set({ alert_slow: v })} label="Le serveur ralentit" hint="Sous 15 TPS pendant 2 minutes" />
        <label className="field">Prévenir quand ce nombre de personnes est en jeu (0 : jamais)<input type="number" min={0} max={10000} value={c.alert_players} onChange={(e) => set({ alert_players: Math.max(0, Number(e.target.value) || 0) })} /></label>
      </>}
      {c.owner && <><h3>Démarrage à distance</h3><div className="mc-row"><Ic n="power" /><div className="grow"><b>{c.host.has_key ? 'Clé de l’hébergeur enregistrée' : 'Rallumer le serveur depuis Zouplin'}</b><small>{c.host.has_key ? <span className="no-i18n">{c.host.url}</span> : 'Avec une clé Pterodactyl ou Pelican. Facultatif.'}</small></div><button onClick={() => openModal('mcHost', { serverId })}>{c.host.has_key ? 'Modifier' : 'Régler'}</button></div></>}
    </Modal>
  );
}

export function McHost({ serverId }: { serverId: number }) {
  const [h, setH] = useState<{ url: string; server: string; key: string; has: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/servers/${serverId}/minecraft`;
  const back = () => openModal('mcSettings', { serverId });
  useEffect(() => void api<Conf>(base + '/settings').then((r) => setH({ url: r.host.url, server: r.host.server, key: '', has: r.host.has_key })).catch((e) => { fail(e); S().set({ modal: null }); }), [base]);
  if (!h) return <Modal title="Démarrage à distance"><Spinner /></Modal>;
  const body = { url: h.url, server: h.server, key: h.key };
  const run = async (go: () => Promise<unknown>) => { setBusy(true); await go().catch(fail); setBusy(false); };
  const full = !!h.url.trim() && !!h.server.trim() && (!!h.key.trim() || h.has);
  return (
    <Modal title="Démarrage à distance" onBack={back} footer={<>
      {h.has && <button className="danger foot-left" disabled={busy} onClick={() => void run(async () => { if (await uiConfirm('Retirer la clé de l’hébergeur ?')) { await api(base + '/host', { method: 'DELETE' }); toast('Clé retirée'); back(); } })}>Retirer la clé</button>}
      <button disabled={busy || !full} onClick={() => void run(() => api(base + '/host/test', { body }).then((r) => toast(r.running ? 'La clé marche : le serveur est allumé' : 'La clé marche : le serveur est éteint')))}><Ic n="plug" /> Essayer la clé</button>
      <button className="primary" disabled={busy || !full} onClick={() => void run(() => api(base + '/host', { method: 'PUT', body }).then(() => { toast('Clé enregistrée'); back(); }))}>Enregistrer</button></>}>
      <p>Un serveur éteint ne peut pas répondre à Zouplin. Pour le rallumer d’ici, ajoutez une clé de votre hébergeur. C’est facultatif.</p>
      <small className="hint">Pour les hébergeurs qui utilisent le panneau Pterodactyl ou Pelican.</small>
      <label className="field">Adresse du panneau<input type="url" placeholder="https://panel.exemple.fr" value={h.url} spellCheck={false} onChange={(e) => setH({ ...h, url: e.target.value })} /></label>
      <label className="field">Identifiant du serveur<input placeholder="a1b2c3d4" value={h.server} spellCheck={false} onChange={(e) => setH({ ...h, server: e.target.value })} /><small className="hint">Il est à la fin de l’adresse de la page de votre serveur, chez l’hébergeur.</small></label>
      <label className="field">Clé API du compte client<input type="password" autoComplete="new-password" placeholder={h.has ? 'Clé enregistrée : laissez vide pour la garder' : 'Dans « Account », puis « API Credentials »'} value={h.key} onChange={(e) => setH({ ...h, key: e.target.value })} /></label>
      <div className="mc-row top"><Ic n="shield" /><small>La clé est chiffrée et n’est plus jamais affichée. Zouplin s’en sert seulement pour démarrer, arrêter et redémarrer ce serveur. Retirez-la ici à tout moment.</small></div>
    </Modal>
  );
}

type Account = { mc_id: number; server_id: number; server: string; uuid: string; name: string; show_profile: boolean; use_name: boolean; hide_map: boolean };
export function McAccount({ serverId }: { serverId?: number }) {
  const [l, setL] = useState<Account[] | null>(null);
  const [code, setCode] = useState('');
  const load = () => api<Account[]>('/me/minecraft').then(setL).catch(fail);
  useEffect(() => void load(), []);
  const me = useStore((s) => s.me);
  const patch = (a: Account, v: Partial<Account>) => api<Account[]>(`/me/minecraft/${a.mc_id}`, { method: 'PATCH', body: v }).then(setL).catch(fail);
  const list = [...(l ?? [])].sort((a, b) => Number(b.server_id === serverId) - Number(a.server_id === serverId));
  return (
    <Modal title="Votre compte Minecraft" footer={<button className="primary" onClick={() => S().set({ modal: null })}>Terminer</button>}>
      {!l && <Spinner />}
      {list.map((a) => (
        <section key={a.mc_id} className="mc-account">
          <div className="mc-row"><McHead mc={a.mc_id} uuid={a.uuid} size={44} /><div className="grow"><b className="no-i18n">{a.name}</b><small>{f('Relié sur {0}', a.server)}</small></div><button onClick={async () => { if (await uiConfirm('Retirer ce compte Minecraft ? Vous perdez aussi le rôle « Joueur ».')) void api<Account[]>(`/me/minecraft/${a.mc_id}`, { method: 'DELETE' }).then(setL).catch(fail); }}><Ic n="unplug" /> Retirer</button></div>
          <Toggle checked={a.show_profile} onChange={(v) => void patch(a, { show_profile: v })} label="Afficher ce pseudo sur mon profil" hint="Visible par les personnes qui ouvrent votre profil" />
          <Toggle checked={a.use_name} onChange={(v) => void patch(a, { use_name: v })} label="Écrire sous mon nom Zouplin" hint={f('Vos messages du jeu portent le nom « {0} » dans le salon', me?.display_name || me?.username || '')} />
          <Toggle checked={a.hide_map} onChange={(v) => void patch(a, { hide_map: v })} label="Me cacher de la carte" hint="Votre position n’est montrée à personne" />
        </section>
      ))}
      {l && <form className="mc-account" onSubmit={(e) => { e.preventDefault(); void api('/me/minecraft', { body: { code } }).then((r) => { toast(f('Compte {0} relié', r.name)); setCode(''); void load(); }).catch(fail); }}>
        <h3>{l.length ? 'Relier un autre compte' : 'Relier votre compte'}</h3>
        <small className="hint">Dans le jeu, tapez /zouplin compte, puis recopiez ici le code affiché. Vous recevez aussi le rôle « Joueur ».</small>
        <span className="row"><input className="grow mc-code" placeholder="Code à 6 caractères" aria-label="Code à 6 caractères" autoComplete="off" autoCapitalize="characters" maxLength={9} value={code} onChange={(e) => setCode(e.target.value)} /><button disabled={code.trim().length < 6}>Relier</button></span>
      </form>}
    </Modal>
  );
}

/** Ligne dans l'onglet « Bots » des réglages du serveur. */
export function MinecraftCard({ serverId }: { serverId: number }) {
  const [p, setP] = useState<Panel | null>(null);
  useEffect(() => void api<Panel>(`/servers/${serverId}/minecraft`).then(setP).catch(() => undefined), [serverId]);
  return (
    <section className="bot-card" data-bot="minecraft">
      <header><Ic n="pickaxe" /><div><b>Minecraft</b><small>Un panneau pour votre serveur Minecraft, hébergé n’importe où : joueurs, carte, chat relié et console.</small></div></header>
      <div className="bot-body">{p?.linked ? <button className="primary" onClick={() => openModal('mcSettings', { serverId })}><Ic n="settings" /> Régler le panneau</button> : <button className="primary" disabled={!p} onClick={() => openModal('mcLink', { serverId })}><Ic n="plug" /> Relier un serveur</button>}</div>
    </section>
  );
}
