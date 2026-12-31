// Autour des amis : surnom privé et listes, anniversaire, quêtes de la semaine, parrainage, et les
// cartes « Trouver des joueurs » et « Trouver une date ».
import { useEffect, useState, type ReactNode } from 'react';
import { api, mediaUrl } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { openChannel } from '../lib/open';
import { setLabels } from '../lib/social';
import { closeModal, displayName, getUser, hasPerm, openModal, PERMS, S, setS, toast, useStore } from '../lib/store';
import { FormCard } from './Forms';
import { Hare } from './Hare';
import { EffectGrid, ownedRewards } from './ProfileEffects';
import { TournamentCard } from './Tournaments';
import { Ic, type IconName } from './Icon';
import { Avatar, copy, Empty, fmtDate, fmtTime, Modal, Spinner, Toggle } from './ui';
import { loc, f, t } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');

// ------------------------------------------------------------------ Surnom privé et listes

/** Heure seule : la date est déjà écrite à côté. */
const hourOf = (iso: string | number | Date) => new Date(iso).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });

export function LabelModal({ userId }: { userId: number }) {
  const u: any = useStore((s) => s.users[userId]) ?? getUser(userId);
  const lists = useStore((s) => s.friendLists);
  const saved = useStore((s) => s.privateNames[userId]) ?? '';
  const [name, setName] = useState(saved);
  const [inside, setInside] = useState<number[]>(() => lists.filter((l) => l.members.includes(userId)).map((l) => l.id));
  const [friend, setFriend] = useState(true);
  useEffect(() => void api(`/users/${userId}`).then((x) => setFriend(x.relationship === 'friend')).catch(() => {}), [userId]);
  if (!u) return null;
  const real = u.display_name || u.username;
  const save = async (n = name) => {
    try {
      setLabels(await api(`/me/labels/${userId}`, { method: 'PUT', body: { name: n, lists: friend ? inside : undefined } }));
      closeModal();
    } catch (e) { fail(e); }
  };
  return (
    <Modal title={`Surnom pour ${real}`} footer={<>{saved && <button className="foot-left" onClick={() => void save('')}>Retirer le surnom</button>}<button onClick={closeModal}>Annuler</button><button className="primary" onClick={() => void save()}>Enregistrer</button></>}>
      <div className="vx-line"><Avatar user={u} size={46} /><span><b>{name.trim() || real}</b><small>{real}</small></span></div>
      <label>Surnom<input autoFocus maxLength={32} value={name} placeholder={real} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} /></label>
      {friend && lists.length > 0 && <><small className="muted">Dans mes listes</small>
        <div className="vx-chips">{lists.map((l) => { const on = inside.includes(l.id); return <button key={l.id} className={on ? 'on' : ''} aria-pressed={on} onClick={() => setInside(on ? inside.filter((x) => x !== l.id) : [...inside, l.id])}>{on && <Ic n="check" />} {l.name}</button>; })}</div></>}
      <small className="hint">{real} ne le saura pas. Le surnom remplace son nom partout, seulement chez vous.</small>
    </Modal>
  );
}

// ------------------------------------------------------------------ Anniversaire

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

export function BirthdaySection() {
  const [d, setD] = useState<any>(null);
  const [sent, setSent] = useState('');
  useEffect(() => void api('/me/birthday').then((r) => { setD(r); setSent(JSON.stringify(r)); }).catch(() => {}), []);
  if (!d) return null;
  const set = (patch: any) => setD({ ...d, ...patch });
  const max = d.month ? new Date(2024, d.month, 0).getDate() : 31;
  const done = (r: any) => { setD(r); setSent(JSON.stringify(r)); };
  const save = () => void api('/me/birthday', { method: 'PUT', body: { day: d.day, month: d.month, notify_friends: d.notify_friends, servers: d.servers.filter((s: any) => s.on).map((s: any) => s.id) } }).then((r) => { done(r); toast('Anniversaire enregistré'); }, fail);
  return (
    <section className="col birthday-set">
      <h3>Anniversaire</h3>
      <div className="vx-two">
        <label>Jour<select value={d.day ?? ''} onChange={(e) => set({ day: Number(e.target.value) || null })}><option value="">Choisir…</option>{Array.from({ length: max }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>
        <label>Mois<select value={d.month ?? ''} onChange={(e) => { const m = Number(e.target.value) || null; set({ month: m, day: m && d.day ? Math.min(d.day, new Date(2024, m, 0).getDate()) : d.day }); }}><option value="">Choisir…</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
      </div>
      <small className="hint">L'année n'est jamais demandée.</small>
      <Toggle checked={d.notify_friends} onChange={(notify_friends) => set({ notify_friends })} label="Prévenir mes amis" hint="Un rappel le matin même." />
      {d.servers.length > 0 && <><b>Serveurs qui peuvent le fêter</b>
        {d.servers.map((s: any) => (
          <div key={s.id} className="vx-line birthday-server"><span className="mini-icon">{s.icon_url ? <img src={mediaUrl(s.icon_url)} alt="" /> : s.name.slice(0, 2).toUpperCase()}</span>
            <Toggle checked={s.on} onChange={(on) => set({ servers: d.servers.map((x: any) => (x.id === s.id ? { ...x, on } : x)) })} label={s.name} hint="Bot Anniversaires activé" /></div>
        ))}</>}
      <small className="hint">Un serveur n'apparaît ici que si son équipe a activé le bot Anniversaires.</small>
      <div className="row">
        <button className="primary" disabled={!d.day || !d.month || JSON.stringify(d) === sent} onClick={save}>Enregistrer</button>
        {JSON.parse(sent || '{}').day && <button onClick={() => void api('/me/birthday', { method: 'DELETE' }).then(done, fail)}><Ic n="trash" /> Effacer ma date</button>}
      </div>
    </section>
  );
}

/** Une carte publiée dans un salon : chargée à part, et rechargée quand quelqu'un y répond. */
export function useCard(kind: string, url: string, id: number): [any, (v: any) => void] {
  const [d, setD] = useState<any>(undefined);
  useEffect(() => {
    const load = () => api(url).then(setD).catch(() => setD((x: any) => x ?? null));
    void load();
    const h = (e: Event) => { const x = (e as CustomEvent).detail; if (x.kind === kind && x.id === id) void load(); };
    window.addEventListener('velox:card', h);
    return () => window.removeEventListener('velox:card', h);
  }, [kind, url, id]);
  return [d, setD];
}

const Gone = ({ d }: { d: any }) => (d === undefined ? <div className="bot-panel loading" /> : <div className="bot-panel muted">Cette carte n'est plus disponible.</div>);

export function BirthdayCard({ id }: { id: number }) {
  const [d, setD] = useCard('birthday', `/birthdays/${id}`, id);
  const me = useStore((s) => s.me);
  if (!d) return <Gone d={d} />;
  const mine = d.user.id === me?.id;
  return (
    <div className="bot-panel birthday-card">
      <div className="row"><Hare size={84} neck="noeud" head="fete" /><span className="grow"><b>Bon anniversaire {displayName(d.user)}</b><small className="muted">{d.text || `${d.server_name} te souhaite une belle journée.`}</small></span></div>
      <div className="row">
        {!mine && <button className={d.wished ? '' : 'primary'} disabled={d.wished} onClick={() => void api(`/birthdays/${id}/wish`, { method: 'POST' }).then(setD, fail)}><Ic n="cake" /> {d.wished ? 'Souhaité' : 'Souhaiter'}</button>}
        <small className="muted">{d.wishes ? `${d.wishes} personne${d.wishes > 1 ? 's l’ont' : ' l’a'} déjà fait` : mine ? 'Bonne journée !' : 'Soyez la première personne à le faire'}</small>
      </div>
    </div>
  );
}

export function BirthdaysSettings({ state, channels, onSave }: { state: { enabled: boolean; config: any }; channels: any[]; onSave: (s: any) => void }) {
  const c = state.config ?? {};
  const [text, setText] = useState(c.text ?? '');
  useEffect(() => setText(c.text ?? ''), [c.text]);
  const set = (patch: any) => onSave({ ...state, config: { ...c, ...patch } });
  return (
    <section className="bot-card" data-bot="birthdays">
      <header><Ic n="cake" /><div><b>Anniversaires</b><small>Une carte le matin même, seulement pour les membres qui l'ont choisi.</small></div>
        <Toggle checked={state.enabled} onChange={(v) => onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && <div className="bot-body">
        <label>Publier dans<select value={c.channel_id ?? ''} onChange={(e) => set({ channel_id: e.target.value ? Number(e.target.value) : null })}><option value="">Salon principal</option>{channels.map((x) => <option translate="no" key={x.id} value={x.id}>#{x.name}</option>)}</select></label>
        <label>Petit mot (facultatif)<input maxLength={200} value={text} placeholder="Tout le serveur te souhaite une belle journée." onChange={(e) => setText(e.target.value)} onBlur={() => text !== (c.text ?? '') && set({ text })} /></label>
        <small className="muted">Chaque membre choisit dans « Mon profil » si ce serveur peut fêter son anniversaire. Personne d'autre ne voit sa date.</small>
      </div>}
    </section>
  );
}

// ------------------------------------------------------------------ Quêtes de la semaine

export function QuestsPage() {
  const me = useStore((s) => s.me)! as any;
  const [d, setD] = useState<any>(null);
  const [effects, setEffects] = useState<any[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const load = () => void api('/me/quests').then((r) => { setD(r); setS({ me: { ...S().me!, effects_left: r.effects_left } as any }); }).catch(fail);
    load();
    void api('/rewards').then((r) => setEffects(r.effects)).catch(() => {});
    window.addEventListener('velox:quest', load);
    return () => window.removeEventListener('velox:quest', load);
  }, []);
  const mine = ownedRewards(effects, me);
  const toChoose = effects.filter((x) => !mine.includes(x));
  const days = d ? Math.max(1, Math.ceil((new Date(d.next).getTime() - Date.now()) / 86400_000)) : 0;
  const done = d?.items.filter((q: any) => q.done).length ?? 0;
  return (
    <div className="friends one-col">
      <header className="chat-head"><b><Ic n="target" /> Quêtes de la semaine</b></header>
      <div className="friends-body col">
        {!d ? <Spinner /> : <>
          <div className="row"><span className="grow muted">Les mêmes pour tout le monde. Nouvelles quêtes lundi, dans {days} jour{days > 1 ? 's' : ''}.</span><span className="vx-tag">{done} finie{done > 1 ? 's' : ''} sur 3</span></div>
          {d.items.map((q: any) => (
            <section key={q.code} className="quest-card" data-done={q.done || undefined}>
              <div className="row"><Ic n={q.icon as IconName} /><span className="grow"><b>{q.title}</b><small>{q.done ? 'Terminée' : q.count ? `${q.count} sur ${q.goal} (${t(q.unit)})` : 'Pas encore commencée'}</small></span><span className="vx-tag">{q.done ? '1 effet reçu' : '+1 effet au choix'}</span><span className="vx-tag">+{q.xp} XP</span></div>
              <div className="inv-bar" role="progressbar" aria-label={q.title} aria-valuemin={0} aria-valuemax={q.goal} aria-valuenow={q.count}><i style={{ width: `${(q.count / q.goal) * 100}%` }} /></div>
            </section>
          ))}
          {me.effects_left > 0 && toChoose.length > 0 && (
            <section className="quest-card quest-gift">
              <div className="row"><Ic n="gift" /><span className="grow"><b>Vous avez {me.effects_left} effet{me.effects_left > 1 ? 's' : ''} de profil à choisir</b><small>Chaque quête finie en offre un. Il reste à vous pour toujours.</small></span><button onClick={() => setAll(!all)}>{all ? 'Réduire' : 'Tout voir'}</button></div>
              <EffectGrid list={all ? toChoose : toChoose.slice(0, 5)} />
            </section>
          )}
          <small className="hint">Les quêtes ne comptent jamais le nombre de messages envoyés.</small>
        </>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Parrainage

const RANKS: [number, string, string][] = [[1, 'Premier ami', '#C6F432'], [5, 'Bon guide', '#8AB4FF'], [10, 'Chef de meute', '#F5C542']];

export function ReferralTab() {
  const [d, setD] = useState<any>(null);
  useEffect(() => void api('/me/referral').then(setD).catch(fail), []);
  if (!d) return <Spinner />;
  const n = d.friends.length;
  return (
    <div className="col">
      <h3>Parrainage</h3>
      <p className="hint">Invitez un ami avec votre lien. Le badge arrive dès son inscription.</p>
      <div className="row"><input readOnly aria-label="Mon lien de parrainage" value={d.url.replace(/^https?:\/\//, '')} onFocus={(e) => e.target.select()} /><button className="primary" onClick={() => copy(d.url)}><Ic n="copy" /> Copier</button></div>
      <div className="ref-ranks">{RANKS.map(([min, name, color]) => <div key={min} className={n >= min ? 'on' : ''}><Hare size={64} color={color} /><b translate="no">{name}</b><small>{min} ami{min > 1 ? 's' : ''}</small></div>)}</div>
      <b>Amis inscrits ({n})</b>
      {d.friends.map((f: any) => <div key={f.user.id} className="vx-line"><Avatar user={f.user} size={36} /><span><b translate="no">{displayName(f.user)}</b><small>Inscription le {fmtDate(f.at)}</small></span></div>)}
      {!n && <small className="hint">Personne pour le moment.</small>}
    </div>
  );
}

// ------------------------------------------------------------------ Trouver des joueurs

/** Valeur d'un champ date et heure, à l'heure de l'appareil. */
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const evening = () => { const d = new Date(); d.setHours(21, 0, 0, 0); if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1); return d; };

export function PlayersNew({ channelId, serverId }: { channelId: number; serverId: number }) {
  const voices = useStore((s) => s.servers[serverId]?.channels)?.filter((c) => c.kind === 'voice') ?? [];
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [at, setAt] = useState(() => local(evening()));
  const [places, setPlaces] = useState(4);
  const [voice, setVoice] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    await api(`/channels/${channelId}/player-searches`, { body: { title, note, places, voice_id: voice, starts_at: new Date(at).toISOString() } }).then(closeModal, fail);
    setBusy(false);
  };
  return (
    <Modal title="Trouver des joueurs" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={!title.trim() || !at || busy} onClick={() => void save()}>Publier</button></>}>
      <label>Titre<input autoFocus maxLength={80} value={title} placeholder="Cherche 2 joueurs ce soir" onChange={(e) => setTitle(e.target.value)} /></label>
      <label>Jeu et précisions (facultatif)<input maxLength={200} value={note} placeholder="Course de karts, débutants bienvenus" onChange={(e) => setNote(e.target.value)} /></label>
      <div className="vx-two">
        <label>Quand<input type="datetime-local" value={at} min={local(new Date())} onChange={(e) => setAt(e.target.value)} /></label>
        <label>Places, vous compris<input type="number" min={2} max={50} value={places} onChange={(e) => setPlaces(Number(e.target.value))} /></label>
      </div>
      <label>Salon vocal<select value={voice ?? ''} onChange={(e) => setVoice(Number(e.target.value) || null)}><option value="">Aucun</option>{voices.map((v) => <option translate="no" key={v.id} value={v.id}>{v.name}</option>)}</select></label>
      <small className="hint">Les personnes inscrites reçoivent un rappel 10 minutes avant.</small>
    </Modal>
  );
}

const when = (iso: string) => {
  const d = new Date(iso), t = new Date();
  return d.toDateString() === t.toDateString() ? fmtTime(iso) : `${d.toLocaleDateString(loc(), { weekday: 'short', day: 'numeric', month: 'short' })}, ${hourOf(iso)}`;
};

export function PlayersCard({ id, serverId }: { id: number; serverId?: number | null }) {
  const [d, setD] = useCard('players', `/player-searches/${id}`, id);
  const me = useStore((s) => s.me);
  if (!d) return <Gone d={d} />;
  const sure = d.members.filter((m: any) => !m.maybe), maybe = d.members.filter((m: any) => m.maybe);
  const mine = d.members.find((m: any) => m.user.id === me?.id);
  const author = d.author_id === me?.id;
  const over = d.closed || new Date(d.starts_at).getTime() < Date.now() - 6 * 3600_000;
  const free = Math.max(0, d.places - sure.length);
  const say = (state: string) => void api(`/player-searches/${id}`, { body: { state } }).then(setD, fail);
  const close = async () => { if (await uiConfirm('Fermer cette recherche ? Plus personne ne pourra s’inscrire.', { ok: 'Fermer' })) await api(`/player-searches/${id}`, { method: 'DELETE' }).then(setD, fail); };
  return (
    <div className="bot-panel players-card">
      <div className="row"><Ic n="game" /><span className="grow"><b translate="no">{d.title}</b>{d.note && <small translate="no" className="muted">{d.note}</small>}</span>
        {!over && (author || (!!serverId && hasPerm(serverId, PERMS.MANAGE_MESSAGES, d.channel_id))) && <button className="icon-btn" title="Fermer la recherche" aria-label="Fermer la recherche" onClick={() => void close()}><Ic n="x" /></button>}</div>
      <div className="card-facts"><span><Ic n="clock" /> {when(d.starts_at)}</span>
        {d.voice && <button className="link-btn" onClick={() => void openChannel(d.voice.id, serverId)}><Ic n="volume" /> {d.voice.name}</button>}
        <span><Ic n="users" /> {sure.length} place{sure.length > 1 ? 's' : ''} sur {d.places}</span></div>
      <div className="players-row">{sure.slice(0, 12).map((m: any) => <span key={m.user.id} title={displayName(m.user)}><Avatar user={m.user} size={32} /></span>)}{!over && Array.from({ length: Math.min(free, 12 - Math.min(12, sure.length)) }, (_, i) => <i key={i} />)}</div>
      {maybe.length > 0 && <small className="muted">Peut-être : {maybe.slice(0, 8).map((m: any) => displayName(m.user)).join(', ')}{maybe.length > 8 ? ` et ${maybe.length - 8} autres` : ''}</small>}
      {over ? <small className="muted">Recherche terminée.</small> : author ? <small className="muted">Rappel 10 minutes avant</small> : (
        <div className="bot-actions"><button className={mine && !mine.maybe ? '' : 'primary'} disabled={!free && !(mine && !mine.maybe)} onClick={() => say(mine && !mine.maybe ? 'no' : 'yes')}>{mine && !mine.maybe ? 'Ne plus participer' : free ? 'Participer' : 'Complet'}</button>
          <button aria-pressed={!!mine?.maybe} className={mine?.maybe ? 'active' : ''} onClick={() => say(mine?.maybe ? 'no' : 'maybe')}>Peut-être</button><small className="muted">Rappel 10 minutes avant</small></div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Trouver une date

export function DatesNew({ channelId }: { channelId: number }) {
  const [title, setTitle] = useState('');
  const [slots, setSlots] = useState<string[]>(() => [0, 1, 2].map((k) => { const d = evening(); d.setDate(d.getDate() + k + 1); d.setHours(20); return local(d); }));
  const [ends, setEnds] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    await api(`/channels/${channelId}/date-polls`, { body: { title, slots: slots.filter(Boolean).map((s) => new Date(s).toISOString()), ends_at: ends ? new Date(ends).toISOString() : null } }).then(closeModal, fail);
    setBusy(false);
  };
  const more = () => { const last = new Date(slots.at(-1) || Date.now()); last.setDate(last.getDate() + 1); setSlots([...slots, local(last)]); };
  return (
    <Modal title="Trouver une date" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={!title.trim() || new Set(slots.filter(Boolean)).size < 2 || busy} onClick={() => void save()}>Publier</button></>}>
      <label>Question<input autoFocus maxLength={120} value={title} placeholder="Quand fait-on la sortie ?" onChange={(e) => setTitle(e.target.value)} /></label>
      <b>Dates proposées</b>
      {slots.map((s, i) => <div key={i} className="row"><input className="grow" type="datetime-local" aria-label={`Date ${i + 1}`} value={s} min={local(new Date())} onChange={(e) => setSlots(slots.map((x, k) => (k === i ? e.target.value : x)))} />
        <button className="icon-btn" title="Retirer cette date" aria-label="Retirer cette date" disabled={slots.length < 3} onClick={() => setSlots(slots.filter((_, k) => k !== i))}><Ic n="x" /></button></div>)}
      {slots.length < 10 && <div><button onClick={more}><Ic n="plus" /> Ajouter une date</button></div>}
      <label>Fin des réponses (facultatif)<input type="datetime-local" value={ends} min={local(new Date())} onChange={(e) => setEnds(e.target.value)} /></label>
    </Modal>
  );
}

export function DatesCard({ id, serverId }: { id: number; serverId?: number | null }) {
  const [d, setD] = useCard('dates', `/date-polls/${id}`, id);
  const me = useStore((s) => s.me);
  if (!d) return <Gone d={d} />;
  const mine = d.answers.find((a: any) => a.user.id === me?.id);
  const picks: number[] = mine?.picks ?? [];
  const others = d.answers.filter((a: any) => a.user.id !== me?.id);
  const pick = (i: number) => void api(`/date-polls/${id}`, { method: 'PUT', body: { picks: picks.includes(i) ? picks.filter((x) => x !== i) : [...picks, i] } }).then(setD, fail);
  const free = d.best == null ? 0 : d.answers.filter((a: any) => a.picks.includes(d.best)).length;
  const away = d.answers.length - free;
  const long = (iso: string) => f('{0} à {1}', new Date(iso).toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' }), hourOf(iso));
  const staff = d.author_id === me?.id || (!!serverId && hasPerm(serverId, PERMS.MANAGE_MESSAGES, d.channel_id));
  const cell = (on: boolean): ReactNode => <Ic n={on ? 'check' : 'minus'} />;
  return (
    <div className="bot-panel dates-card">
      <div className="row"><Ic n="dateSearch" /><span className="grow"><b translate="no">{d.title}</b><small className="muted">{d.answers.length} réponse{d.answers.length > 1 ? 's' : ''}{d.closed ? ' · terminé' : d.ends_at ? ` · se termine ${long(d.ends_at)}` : ''}</small></span>
        {!d.closed && staff && <button className="icon-btn" title="Fermer les réponses" aria-label="Fermer les réponses" onClick={async () => { if (await uiConfirm('Fermer les réponses ?', { ok: 'Fermer' })) void api(`/date-polls/${id}`, { method: 'DELETE' }).then(setD, fail); }}><Ic n="x" /></button>}</div>
      <div className="dates-scroll"><table>
        <thead><tr><th scope="col"><span className="sr-only">Personne</span></th>{d.slots.map((s: string, i: number) => <th key={s} scope="col" className={i === d.best ? 'best' : ''}><b>{new Date(s).toLocaleDateString(loc(), { weekday: 'short', day: 'numeric' })}</b><small>{hourOf(s)}</small></th>)}</tr></thead>
        <tbody>
          {others.map((a: any) => <tr key={a.user.id}><th scope="row"><span><Avatar user={a.user} size={26} /> {displayName(a.user)}</span></th>{d.slots.map((s: string, i: number) => <td key={s}><span className={a.picks.includes(i) ? 'yes' : ''} role="img" aria-label={a.picks.includes(i) ? 'Libre' : 'Pas libre'}>{cell(a.picks.includes(i))}</span></td>)}</tr>)}
          {me && (!d.closed || mine) && <tr><th scope="row"><span><Avatar user={me} size={26} /> Vous</span></th>{d.slots.map((s: string, i: number) => <td key={s}><button className={picks.includes(i) ? 'yes' : ''} disabled={d.closed} aria-pressed={picks.includes(i)} aria-label={`Libre ${long(s)}`} onClick={() => pick(i)}>{cell(picks.includes(i))}</button></td>)}</tr>}
        </tbody>
      </table></div>
      {!mine && !d.closed && <div><button onClick={() => void api(`/date-polls/${id}`, { method: 'PUT', body: { picks: [] } }).then(setD, fail)}>Aucune date ne me va</button></div>}
      {d.best != null && <div className="vx-line"><Ic n="sparkles" /><span><b>Meilleur créneau : {long(d.slots[d.best])}</b><small>{free} personne{free > 1 ? 's' : ''} disponible{free > 1 ? 's' : ''}{away ? `, ${away} absente${away > 1 ? 's' : ''}` : ''}</small></span>
        {!!serverId && hasPerm(serverId, PERMS.MANAGE_EVENTS) && <button className="primary" onClick={() => openModal('event', { serverId, draft: { title: d.title, starts_at: d.slots[d.best] } })}>Créer l'événement</button>}</div>}
    </div>
  );
}

/** Carte publiée au nom d'un membre : le jeton vient du serveur. */
export function SocialCard({ content, serverId }: { content: string; serverId?: number | null }) {
  const m = /^\[\[(players|dates|tournament|form):(\d+)\]\]$/.exec(content.trim());
  if (!m) return null;
  if (m[1] === 'tournament') return <TournamentCard id={Number(m[2])} />;
  if (m[1] === 'form') return <FormCard id={Number(m[2])} />;
  return m[1] === 'players' ? <PlayersCard id={Number(m[2])} serverId={serverId} /> : <DatesCard id={Number(m[2])} serverId={serverId} />;
}

export const NoFriends = () => <Empty icon={<Ic n="users" />} title="Aucun ami dans cette liste">Ouvrez le menu d'un ami, puis « Surnom et listes ».</Empty>;
