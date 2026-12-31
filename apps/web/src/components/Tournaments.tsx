// Tournois d'un serveur (création, tableau, poules, scores) et défi d'une semaine entre serveurs alliés.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { openChannel } from '../lib/open';
import { closeModal, displayName, hasPerm, navigate, openModal, PERMS, S, toast, useStore } from '../lib/store';
import { Mini } from './Allies';
import { Ic } from './Icon';
import { Choice } from './Moderation';
import { Avatar, ContextMenu, Empty, Modal, Spinner } from './ui';
import { loc, t } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const when = (iso: string) => new Date(iso).toLocaleString(loc(), { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

type Match = { id: number; phase: 'pool' | 'final'; round: number; slot: number; a_id: number | null; b_id: number | null; a_says: [number, number] | null; b_says: [number, number] | null; a_score: number | null; b_score: number | null; winner_id: number | null; status: string; thread_id: number | null };
type Entry = { id: number; name: string; captain_id: number; pool: number | null; members: any[] };
type Cup = { id: number; server_id: number; channel_id: number; channel: string; name: string; game: string; format: string; team_size: number; places: number; closes_at: string; starts_at: string; role: string | null; role_days: number | null; status: string; winner_id: number | null; entries: Entry[]; matches: Match[]; mine: number | null; manage: boolean };

export const openTournament = (c: { id: number; server_id: number; channel_id: number }) => { closeModal(); navigate({ view: 'server', serverId: c.server_id, channelId: c.channel_id, page: 'tournament', pageId: c.id }); };

function useCup(url: string, id?: number): [Cup | null | undefined, (c: Cup) => void] {
  const [d, setD] = useState<Cup | null | undefined>(undefined);
  useEffect(() => {
    const load = () => api(url).then((c: Cup) => { setD(c); }).catch(() => setD((x) => x ?? null));
    void load();
    const h = (e: Event) => { const x = (e as CustomEvent).detail; if (x.kind === 'tournament' && (!id || x.id === id)) void load(); };
    window.addEventListener('velox:card', h);
    return () => window.removeEventListener('velox:card', h);
  }, [url]);
  return [d, setD];
}

const nameOf = (c: Cup, id: number | null) => c.entries.find((e) => e.id === id)?.name;
/** Nom d'un tour, d'après le nombre de matchs qu'il contient. */
const roundName = (n: number) => ({ 1: 'Finale', 2: 'Demi-finales', 4: 'Quarts de finale', 8: 'Huitièmes de finale', 16: 'Seizièmes de finale', 32: 'Premier tour' } as Record<number, string>)[n] ?? 'Tour';
const live = (c: Cup) => {
  if (c.status === 'open') return new Date(c.closes_at).getTime() > Date.now() ? 'inscriptions ouvertes' : 'inscriptions terminées';
  if (c.status === 'done') return 'terminé';
  if (c.status === 'cancelled') return 'annulé';
  const finals = c.matches.filter((m) => m.phase === 'final');
  if (!finals.length) return 'poules en cours';
  const now = Math.min(...finals.filter((m) => m.status !== 'done').map((m) => m.round));
  return ({ 1: 'finale en cours', 2: 'demi-finales en cours', 4: 'quarts de finale en cours' } as Record<number, string>)[finals.filter((m) => m.round === now).length] ?? 'en cours';
};

// ------------------------------------------------------------------ Liste et création

export function TournamentsModal({ serverId }: { serverId: number }) {
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => void api(`/servers/${serverId}/tournaments`).then(setList, fail), [serverId]);
  return (
    <Modal title="Tournois" footer={hasPerm(serverId, PERMS.MANAGE_EVENTS) ? <button className="primary" onClick={() => openModal('tournamentNew', { serverId })}><Ic n="plus" /> Nouveau tournoi</button> : undefined}>
      {!list ? <Spinner /> : !list.length ? <Empty icon={<Ic n="trophy" />} title="Aucun tournoi pour le moment" /> : list.map((c) => (
        <button key={c.id} className="vx-line" onClick={() => void api(`/tournaments/${c.id}`).then(openTournament, fail)}>
          <Ic n="trophy" /><span><b translate="no">{c.name}</b><small>{c.status === 'done' ? 'Terminé' : when(c.starts_at)}</small></span><span className="vx-tag">{c.entries} / {c.places}</span>
        </button>
      ))}
    </Modal>
  );
}

export function TournamentNew({ serverId, channelId }: { serverId: number; channelId?: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const at = (days: number, h: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return local(d); };
  const texts = sp.channels.filter((c: any) => c.kind === 'text' && !c.ticket_owner);
  const [d, setD] = useState({ name: '', game: '', format: 'pools', places: 16, team: 'solo', size: 2, closes_at: at(6, 18), starts_at: at(7, 14), channel_id: channelId ?? texts[0]?.id ?? 0, role_id: 0, role_days: 30, staff: 0 });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof d>) => setD({ ...d, ...p });
  const roles = hasPerm(serverId, PERMS.MANAGE_ROLES) ? sp.roles.filter((r: any) => !r.is_default) : [];
  const save = async () => {
    setBusy(true);
    try {
      openTournament(await api(`/servers/${serverId}/tournaments`, { body: {
        name: d.name, game: d.game, format: d.format, places: d.places, team_size: d.team === 'solo' ? 1 : d.size, channel_id: d.channel_id, staff_channel_id: d.staff || null,
        closes_at: new Date(d.closes_at).toISOString(), starts_at: new Date(d.starts_at).toISOString(), role_id: d.role_id || null, role_days: d.role_id && d.role_days ? d.role_days : null,
      } }));
    } catch (e) { fail(e); setBusy(false); }
  };
  return (
    <Modal title="Nouveau tournoi" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !d.name.trim() || !d.closes_at || !d.starts_at} onClick={() => void save()}>Créer le tournoi</button></>}>
      <div className="vx-two">
        <label>Nom<input autoFocus maxLength={60} value={d.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label>Jeu ou activité<input maxLength={60} value={d.game} onChange={(e) => set({ game: e.target.value })} /></label>
        <label>Format<select value={d.format} onChange={(e) => set({ format: e.target.value })}><option value="pools">Poules puis finale</option><option value="direct">Élimination directe</option></select></label>
        <label>Places<select value={d.places} onChange={(e) => set({ places: Number(e.target.value) })}>{[4, 8, 12, 16, 24, 32, 48, 64].map((n) => <option key={n}>{n}</option>)}</select></label>
      </div>
      <Choice label="Participants" value={d.team} onChange={(team) => set({ team })} options={[['solo', 'Seul'], ['team', 'En équipe', '2 à 6 personnes']]} />
      <div className="vx-two">
        {d.team === 'team' && <label>Personnes par équipe<select value={d.size} onChange={(e) => set({ size: Number(e.target.value) })}>{[2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></label>}
        <label>Fin des inscriptions<input type="datetime-local" value={d.closes_at} min={local(new Date())} onChange={(e) => set({ closes_at: e.target.value })} /></label>
        <label>Début<input type="datetime-local" value={d.starts_at} min={d.closes_at} onChange={(e) => set({ starts_at: e.target.value })} /></label>
        <label>Salon<select value={d.channel_id} onChange={(e) => set({ channel_id: Number(e.target.value) })}>{texts.map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Scores à trancher dans<select value={d.staff} onChange={(e) => set({ staff: Number(e.target.value) })}><option value={0}>Notification seulement</option>{texts.map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        {roles.length > 0 && <label>Rôle du gagnant<select value={d.role_id} onChange={(e) => set({ role_id: Number(e.target.value) })}><option value={0}>Aucun</option>{roles.map((r: any) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
        {d.role_id > 0 && <label>Durée du rôle<select value={d.role_days} onChange={(e) => set({ role_days: Number(e.target.value) })}><option value={7}>7 jours</option><option value={30}>30 jours</option><option value={90}>90 jours</option><option value={0}>Sans fin</option></select></label>}
      </div>
      <small className="hint">Chaque match a son fil de discussion. Le score est accepté quand les deux côtés donnent le même.</small>
    </Modal>
  );
}

// ------------------------------------------------------------------ Inscription

async function join(c: Cup, entry?: Entry): Promise<Cup | null> {
  let name = '';
  if (!entry && c.team_size > 1) {
    const r = await uiPrompt('Nom de votre équipe');
    if (!r?.trim()) return null;
    name = r.trim();
  }
  return api(`/tournaments/${c.id}/join`, { body: { entry_id: entry?.id ?? null, name } });
}
const leave = (c: Cup) => api(`/tournaments/${c.id}/join`, { method: 'DELETE' });

function JoinButton({ c, onDone }: { c: Cup; onDone: (c: Cup) => void }) {
  if (c.status !== 'open' || new Date(c.closes_at).getTime() < Date.now()) return null;
  if (c.mine) return <button onClick={async () => { if (await uiConfirm('Quitter ce tournoi ?', { ok: 'Quitter' })) void leave(c).then(onDone, fail); }}>Quitter</button>;
  return <button className="primary" disabled={c.entries.length >= c.places} onClick={() => void join(c).then((r) => r && onDone(r), fail)}>{c.entries.length >= c.places ? 'Complet' : c.team_size > 1 ? 'Créer une équipe' : "S'inscrire"}</button>;
}

/** Carte publiée dans le salon du tournoi. */
export function TournamentCard({ id }: { id: number }) {
  const [c, setC] = useCup(`/tournaments/${id}`, id);
  if (!c) return <div className={`bot-panel ${c === undefined ? 'loading' : 'muted'}`}>{c === null && "Ce tournoi n'est plus disponible."}</div>;
  return (
    <div className="bot-panel cup-card">
      <div className="row"><Ic n="trophy" /><span className="grow"><b translate="no">{c.name}</b>{c.game && <small translate="no" className="muted">{c.game}</small>}</span><span className="vx-tag">{live(c)}</span></div>
      <div className="card-facts"><span><Ic n="clock" /> {when(c.starts_at)}</span><span><Ic n="users" /> {c.entries.length} / {c.places}</span></div>
      {c.winner_id && <p><b translate="no">{nameOf(c, c.winner_id)}</b> gagne le tournoi.</p>}
      <div className="bot-actions"><JoinButton c={c} onDone={setC} /><button onClick={() => openTournament(c)}>Voir le tournoi</button></div>
    </div>
  );
}

// ------------------------------------------------------------------ Scores

export function ScoreModal({ match, cup }: { match: Match; cup: Cup }) {
  const said = cup.mine === match.a_id ? match.a_says : match.b_says;
  const [a, setA] = useState(String(said?.[0] ?? ''));
  const [b, setB] = useState(String(said?.[1] ?? ''));
  const other = cup.mine === match.a_id ? match.b_says : match.a_says;
  const send = () => void api(`/tournament-matches/${match.id}/score`, { body: { a: Number(a), b: Number(b) } }).then((c: Cup) => {
    const m = c.matches.find((x) => x.id === match.id);
    toast(m?.status === 'done' ? 'Score accepté' : m?.status === 'dispute' ? "Scores différents : l'équipe du serveur va trancher" : "Score envoyé : il manque celui de l'autre côté");
    closeModal();
  }, fail);
  return (
    <Modal title="Donner le score" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={a === '' || b === ''} onClick={send}>Envoyer</button></>}>
      <div className="vx-two">
        <label><span translate="no">{nameOf(cup, match.a_id)}</span><input autoFocus type="number" min={0} max={999} value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label><span translate="no">{nameOf(cup, match.b_id)}</span><input type="number" min={0} max={999} value={b} onChange={(e) => setB(e.target.value)} /></label>
      </div>
      {other && <p className="hint">L'autre côté a donné {other[0]} à {other[1]}.</p>}
      <small className="hint">Sans réponse de l'autre côté après 24 heures, l'équipe du serveur tranche.</small>
    </Modal>
  );
}

/** Les deux scores et la décision : dans le salon de l'équipe, ou depuis le tableau. */
function Decide({ c, m, onDone }: { c: Cup; m: Match; onDone: (c: Cup) => void }) {
  const say = (result: string) => void api(`/tournament-matches/${m.id}/decide`, { body: { result } }).then(onDone, fail);
  const side = (id: number | null, s: [number, number] | null) => {
    const e = c.entries.find((x) => x.id === id);
    return <div className="vx-line"><Avatar user={e?.members[0]} size={30} /><span><b translate="no">{e?.name}</b><small>{s ? 'Score donné' : 'Aucun score donné'}</small></span>{s && <b>{s[0]} à {s[1]}</b>}</div>;
  };
  const open = m.status === 'dispute' || m.status === 'ready';
  return (
    <>
      {side(m.a_id, m.a_says)}{side(m.b_id, m.b_says)}
      {open && c.manage && <div className="bot-actions"><button className="primary" onClick={() => say('a')}><span translate="no">{nameOf(c, m.a_id)}</span> gagne</button><button onClick={() => say('b')}><span translate="no">{nameOf(c, m.b_id)}</span> gagne</button><button onClick={() => say('replay')}>Rejouer</button></div>}
      {m.status === 'done' && <p>Score retenu : <b>{m.a_score} à {m.b_score}</b></p>}
    </>
  );
}

export function DecideModal({ match, cup }: { match: Match; cup: Cup }) {
  return <Modal title="Match"><Decide c={cup} m={match} onDone={closeModal} /></Modal>;
}

/** Carte « à trancher » du salon de l'équipe. */
export function DisputeCard({ id }: { id: number }) {
  const [c, setC] = useCup(`/tournament-matches/${id}`);
  const m = c?.matches.find((x) => x.id === id);
  if (!c || !m) return <div className={`bot-panel ${c === undefined ? 'loading' : 'muted'}`}>{c === null && "Ce match n'est plus disponible."}</div>;
  return (
    <div className="bot-panel cup-card">
      <div className="row"><b className="grow">{m.a_says && m.b_says ? 'Les deux scores ne sont pas les mêmes' : "L'autre côté n'a pas répondu"}</b><span className="vx-tag">{m.status === 'done' ? 'Réglé' : m.status === 'dispute' ? 'À trancher' : 'À rejouer'}</span></div>
      <Decide c={c} m={m} onDone={setC} />
      <small className="hint"><span translate="no">{c.name}</span> · visible par les personnes de ce salon seulement.</small>
    </div>
  );
}

// ------------------------------------------------------------------ Page d'un tournoi

function Box({ c, m }: { c: Cup; m: Match }) {
  const bye = m.status === 'done' && m.a_score === null;
  const line = (id: number | null, s: number | null) => (
    <span className={m.winner_id && m.winner_id === id ? 'won' : ''}><i translate={id ? 'no' : undefined}>{id ? nameOf(c, id) : bye ? 'Sans adversaire' : 'À venir'}</i><b>{s ?? '–'}</b></span>
  );
  const mine = !!c.mine && (m.a_id === c.mine || m.b_id === c.mine);
  return <button className={`cup-match ${mine && m.status !== 'done' ? 'mine' : ''}`} data-status={m.status} disabled={!c.manage || !m.a_id || !m.b_id} onClick={() => openModal('tournamentMatch', { cup: c, match: m })}>{line(m.a_id, m.a_score)}{line(m.b_id, m.b_score)}</button>;
}

function Board({ c }: { c: Cup }) {
  const finals = c.matches.filter((m) => m.phase === 'final');
  if (!finals.length) return <Empty icon={<Ic n="trophy" />} title={c.status === 'open' ? 'Le tableau est tiré au sort au début du tournoi' : 'Le tableau final arrive après les poules'} />;
  const rounds = [...new Set(finals.map((m) => m.round))].sort((a, b) => a - b);
  return <div className="cup-board">{rounds.map((r) => { const l = finals.filter((m) => m.round === r); return <div key={r} className="cup-round"><small>{t(roundName(l.length))}</small><div>{l.map((m) => <Box key={m.id} c={c} m={m} />)}</div></div>; })}</div>;
}

function Pools({ c }: { c: Cup }) {
  const pools = [...new Set(c.entries.filter((e) => e.pool !== null).map((e) => e.pool!))].sort((a, b) => a - b);
  if (!pools.length) return <Empty icon={<Ic n="grid" />} title={c.format === 'pools' ? 'Les poules sont tirées au sort au début du tournoi' : "Ce tournoi n'a pas de poules"} />;
  const row = (e: Entry) => {
    let pts = 0, diff = 0, won = 0, played = 0, scored = 0;
    for (const m of c.matches) if (m.phase === 'pool' && m.status === 'done' && (m.a_id === e.id || m.b_id === e.id)) {
      const us = m.a_id === e.id ? m.a_score! : m.b_score!, them = m.a_id === e.id ? m.b_score! : m.a_score!;
      played++; diff += us - them; scored += us;
      if (m.winner_id === e.id) { won++; pts += 3; } else if (!m.winner_id) pts += 1;
    }
    return { e, pts, diff, won, played, scored };
  };
  return <div className="cup-pools">{pools.map((p) => (
    <section key={p}>
      <h4>Poule {String.fromCharCode(65 + p)}</h4>
      <table><thead><tr><th>Participant</th><th>Joués</th><th>Gagnés</th><th>Écart</th><th>Points</th></tr></thead>
        <tbody>{c.entries.filter((e) => e.pool === p).map(row).sort((a, b) => b.pts - a.pts || b.diff - a.diff || b.scored - a.scored || a.e.id - b.e.id).map((r, i) => <tr key={r.e.id} data-in={i < 2 || undefined}><td translate="no">{r.e.name}</td><td>{r.played}</td><td>{r.won}</td><td>{r.diff > 0 ? '+' : ''}{r.diff}</td><td><b>{r.pts}</b></td></tr>)}</tbody></table>
      <div className="cup-list">{c.matches.filter((m) => m.phase === 'pool' && m.round === p).map((m) => <Box key={m.id} c={c} m={m} />)}</div>
    </section>
  ))}</div>;
}

export function TournamentPage({ id }: { id: number }) {
  const [c, setC] = useCup(`/tournaments/${id}`, id);
  const [tab, setTab] = useState('board');
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (!c) return c === null ? <Empty icon={<Ic n="trophy" />} title="Ce tournoi n'est plus disponible" /> : <Spinner />;
  const people = c.entries.reduce((n, e) => n + e.members.length, 0);
  const next = c.matches.find((m) => (m.status === 'ready' || m.status === 'dispute') && c.mine && (m.a_id === c.mine || m.b_id === c.mine));
  const said = next && (c.mine === next.a_id ? next.a_says : next.b_says);
  const thread = (m: Match) => void api(`/tournament-matches/${m.id}/thread`, { method: 'POST' }).then((r: any) => openChannel(r.thread_id, c.server_id), fail);
  return (
    <div className="friends one-col">
      <header className="chat-head"><b><Ic n="trophy" /> Tournoi</b></header>
      <div className="friends-body col cup-page">
        <div className="row cup-top"><span className="grow"><h2 translate="no">{c.name}</h2><small className="muted">{c.game && <><span translate="no">{c.game}</span> · </>}{c.entries.length} {c.team_size > 1 ? `équipe${c.entries.length > 1 ? 's' : ''}` : `participant${c.entries.length > 1 ? 's' : ''}`} · {live(c)}</small></span>
          <JoinButton c={c} onDone={setC} />
          <button onClick={() => void openChannel(c.channel_id, c.server_id)}><Ic n="hash" /> <span translate="no">{c.channel}</span></button>
          {c.manage && c.status !== 'done' && c.status !== 'cancelled' && <button onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }}><Ic n="settings" /> Gérer</button>}</div>
        {c.winner_id && <div className="vx-line on"><Ic n="trophy" /><span><b><span translate="no">{nameOf(c, c.winner_id)}</span> gagne le tournoi</b>{c.role && <small>Rôle reçu : {c.role}</small>}</span></div>}
        <div className="vx-tabs" role="tablist">{[['board', 'Tableau'], ...(c.format === 'pools' ? [['pools', 'Poules']] : []), ['people', `Participants (${people})`], ['rules', 'Règles']].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
        {tab === 'board' && <Board c={c} />}
        {tab === 'pools' && <Pools c={c} />}
        {tab === 'people' && (!c.entries.length ? <Empty icon={<Ic n="users" />} title="Personne n'est encore inscrit" /> : c.entries.map((e) => (
          <div key={e.id} className="vx-line"><Avatar user={e.members[0]} size={32} /><span><b translate="no">{e.name}</b>{c.team_size > 1 && <small translate="no">{e.members.map(displayName).join(', ')}</small>}</span>
            {c.team_size > 1 && c.status === 'open' && !c.mine && e.members.length < c.team_size && new Date(c.closes_at).getTime() > Date.now() && <button onClick={() => void join(c, e).then((r) => r && setC(r), fail)}>Rejoindre</button>}
            {c.team_size > 1 && <span className="vx-tag">{e.members.length} / {c.team_size}</span>}</div>
        )))}
        {tab === 'rules' && <ul className="cup-rules">
          <li>Fin des inscriptions : {when(c.closes_at)}</li><li>Début : {when(c.starts_at)}</li>
          <li>{c.format === 'pools' ? 'Poules : 3 points par victoire, 1 par égalité. Les deux premiers de chaque poule vont en finale.' : 'Élimination directe : une défaite et le tournoi est fini.'}</li>
          <li>Les deux côtés donnent le score. S'il n'est pas le même, l'équipe du serveur tranche.</li><li>Sans réponse d'un côté après 24 heures, l'équipe du serveur tranche aussi.</li>
          {c.role && <li>Le gagnant reçoit le rôle {c.role}{c.role_days ? ` pendant ${c.role_days} jours` : ''}.</li>}
        </ul>}
        {next && <div className="vx-line on cup-mine"><Ic n="swords" /><span><b>Votre match : <span translate="no">{nameOf(c, next.a_id)}</span> contre <span translate="no">{nameOf(c, next.b_id)}</span></b><small>{next.status === 'dispute' ? "Scores différents : l'équipe du serveur va trancher" : said ? `Vous avez donné ${said[0]} à ${said[1]}. Il manque l'autre côté.` : 'Donnez le score quand le match est fini.'}</small></span>
          <button onClick={() => thread(next)}><Ic n="message" /> Ouvrir le fil</button>{next.status === 'ready' && <button className="primary" onClick={() => openModal('tournamentScore', { cup: c, match: next })}>Donner le score</button>}</div>}
      </div>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} items={[
        { label: 'Commencer maintenant', hidden: c.status !== 'open', onClick: async () => { if (await uiConfirm('Fermer les inscriptions et commencer maintenant ?', { ok: 'Commencer' })) void api(`/tournaments/${c.id}/start`, { method: 'POST' }).then(setC, fail); } },
        { label: 'Annuler le tournoi', danger: true, onClick: async () => { if (await uiConfirm(`Annuler « ${c.name} » ? Le tournoi ne pourra pas reprendre.`, { danger: true, ok: 'Annuler le tournoi', cancel: 'Garder' })) void api(`/tournaments/${c.id}`, { method: 'DELETE' }).then(() => toast('Tournoi annulé'), fail); } },
      ]} />}
    </div>
  );
}

// ------------------------------------------------------------------ Défi entre serveurs alliés

export function DuelPage({ serverId }: { serverId: number }) {
  const [d, setD] = useState<any>(null);
  const [ally, setAlly] = useState(0);
  useEffect(() => {
    const load = () => void api(`/servers/${serverId}/duels`).then(setD, fail);
    setD(null);
    load();
    const h = (e: Event) => { if ((e as CustomEvent).detail === serverId) load(); };
    window.addEventListener('velox:duel', h);
    return () => window.removeEventListener('velox:duel', h);
  }, [serverId]);
  const x = d?.duel;
  const answer = (accept: boolean) => void api(`/servers/${serverId}/duels/${x.id}/answer`, { body: { accept } }).then(setD, fail);
  const left = x?.ends_at ? Math.max(0, new Date(x.ends_at).getTime() - Date.now()) : 0;
  const days = Math.floor(left / 86400_000), hours = Math.max(1, Math.ceil(left / 3600_000));
  const side = (s: any) => <div className="duel-side"><Mini sv={s.server} size={56} /><b translate="no">{s.server.name}</b><strong>{s.total.toLocaleString(loc())}</strong><small className="muted">{s.people} personne{s.people > 1 ? 's' : ''} sur {s.size}</small></div>;
  const whole = x ? Math.max(1, x.us.total + x.them.total) : 1;
  const invite = d?.manage && (!x || x.status === 'done') && (
    <section className="col">
      <h4>Lancer un défi</h4>
      {d.allies.length ? <div className="row"><select aria-label="Serveur allié" value={ally || d.allies[0].id} onChange={(e) => setAlly(Number(e.target.value))}>{d.allies.map((a: any) => <option translate="no" key={a.id} value={a.id}>{a.name}</option>)}</select>
        <button className="primary" onClick={() => void api(`/servers/${serverId}/duels`, { body: { server_id: ally || d.allies[0].id } }).then((r) => { setD(r); toast('Demande envoyée'); }, fail)}>Proposer un défi</button></div>
        : <p className="hint">Un défi se lance entre deux serveurs alliés. <button className="link-btn" onClick={() => openModal('serverSettings', { serverId, tab: 'allies' })}>Trouver un allié</button></p>}
    </section>
  );
  return (
    <div className="friends one-col">
      <header className="chat-head"><b><Ic n="swords" /> Défi entre serveurs</b></header>
      <div className="friends-body col duel-page">
        {!d ? <Spinner /> : <>
          {!x && !d.manage && <Empty icon={<Ic n="swords" />} title="Aucun défi en cours" />}
          {x?.status === 'pending' && <div className="vx-line"><Mini sv={x.them.server} size={42} /><span><b>{x.received ? `${x.them.server.name} vous propose un défi` : `Demande envoyée à ${x.them.server.name}`}</b><small>Une semaine, dès que c'est accepté.</small></span>{x.received && <button className="primary" onClick={() => answer(true)}>Accepter</button>}<button onClick={() => answer(false)}>{x.received ? 'Refuser' : 'Annuler'}</button></div>}
          {(x?.status === 'running' || x?.status === 'done') && <>
            <section className="duel-board">
              <div className="duel-sides">{side(x.us)}<div className="duel-mid"><b>contre</b><small className="muted">{x.status === 'done' ? (x.won === null ? 'égalité' : x.won ? 'gagné' : 'perdu') : days ? `encore ${days} jour${days > 1 ? 's' : ''}` : `encore ${hours} heure${hours > 1 ? 's' : ''}`}</small></div>{side(x.them)}</div>
              <div className="duel-bar"><i style={{ flexGrow: x.us.total || (x.them.total ? 0.02 : 1) }} /><i style={{ flexGrow: x.them.total || (x.us.total ? 0.02 : 1) }} title={`${Math.round((x.them.total / whole) * 100)} %`} /></div>
            </section>
            <div className="inv-tiles"><div><b>{x.us.games}</b><small>{x.us.games > 1 ? 'parties gagnées' : 'partie gagnée'}</small></div><div><b>{x.us.quests}</b><small>{x.us.quests > 1 ? 'quêtes finies' : 'quête finie'}</small></div>{x.status === 'running' && <div><b>+ {x.today}</b><small>vos points aujourd'hui, sur {x.per_day}</small></div>}</div>
          </>}
          {x?.status === 'running' && <>
            <h4>Gagner des points</h4>
            <div className="vx-line"><Ic n="game" /><span><b>Gagner une partie contre l'autre serveur</b><small>{x.points.game} points</small></span><button onClick={() => { const c: any = S().route; openModal('players', { serverId, channelId: c.channelId }); }}>Trouver quelqu'un</button></div>
            <div className="vx-line"><Ic n="target" /><span><b>Finir une quête de la semaine</b><small>{x.points.quest} points</small></span><button onClick={() => navigate({ view: 'home', page: 'quests' })}>Voir</button></div>
          </>}
          {invite}
          <small className="hint">30 points par personne et par jour. Le total est rapporté à la taille du serveur. Le serveur gagnant affiche un trophée pendant un mois.</small>
        </>}
      </div>
    </div>
  );
}
