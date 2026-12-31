// Jeux d'un appel : bataille navale, échecs, petit bac et loup-garou. Le serveur applique les règles
// et n'envoie à chacun que ce qu'il a le droit de voir.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { act, useAct } from '../lib/callActivity';
import { currentLang, f, t } from '../lib/i18n';
import { displayName, EMPTY_ARR, getUser, S, useStore } from '../lib/store';
import { clock } from './Floor';
import { Ic } from './Icon';
import { Avatar } from './ui';

type P = { people: ReactNode; head: ReactNode };
const nameOf = (id: number) => displayName(getUser(id));
const meId = () => S().me?.id ?? 0;
const useData = <T,>() => useAct((s) => s.act!.data) as T;
type Seats = { at: (number | null)[]; queue: number[]; wins: Record<string, number> };

/** Secondes restantes jusqu'à une échéance du serveur. */
function useLeft(deadline: number, every = 250) {
  const skew = useAct((s) => s.skew);
  const [, tick] = useState(0);
  useEffect(() => { const i = window.setInterval(() => tick((n) => n + 1), every); return () => clearInterval(i); }, [every]);
  return Math.max(0, Math.ceil((deadline - Date.now() - skew) / 1000));
}
const Shell = ({ people, head, children, className = '' }: P & { children: ReactNode; className?: string }) => (
  <div className="act"><div className="act-main">{head}<div className={`act-stage game ${className}`}>{children}</div>{people}</div></div>
);

/** Prendre une place, attendre son tour ou partir. */
function SeatButtons({ s, playing, over }: { s: Seats; playing: boolean; over: boolean }) {
  const me = meId(), full = s.at.every((x) => x != null), mine = s.at.includes(me);
  return (
    <>
      {over && mine && <button className="primary" onClick={() => act('again')}>{s.queue.length ? 'Partie suivante' : 'Rejouer'}</button>}
      {!mine && !s.queue.includes(me) && <button className={full ? '' : 'primary'} onClick={() => act('join')}>{full ? 'Jouer ensuite' : 'Prendre la place'}</button>}
      {s.queue.includes(me) && <button onClick={() => act('leave')}>Quitter la file</button>}
      {mine && !playing && <button onClick={() => act('leave')}>Laisser la place</button>}
      {!!s.queue.length && <small className="muted">{f('Ensuite : {0}.', s.queue.map(nameOf).join(', '))}</small>}
    </>
  );
}

// ------------------------------------------------------------------ Bataille navale

const FLEET = [5, 4, 3, 3, 2];
const COLS = 'ABCDEFGHIJ';
type Ship = [number, boolean];
const cellsOf = ([c, down]: Ship, n: number) => Array.from({ length: n }, (_, i) => c + (down ? i * 10 : i));
const fits = (s: Ship, n: number, used: Set<number>) => (s[1] ? Math.floor(s[0] / 10) : s[0] % 10) + n <= 10 && cellsOf(s, n).every((c) => !used.has(c));
function randomFleet(): Ship[] {
  for (;;) {
    const used = new Set<number>(), out: Ship[] = [];
    for (const n of FLEET) {
      const ok: Ship[] = [];
      for (let c = 0; c < 100; c++) for (const d of [true, false]) if (fits([c, d], n, used)) ok.push([c, d]);
      if (!ok.length) break;
      const s = ok[Math.floor(Math.random() * ok.length)];
      cellsOf(s, n).forEach((c) => used.add(c));
      out.push(s);
    }
    if (out.length === FLEET.length) return out;
  }
}

function Sea({ ships, shots, sunk, onPick, label }: { ships: Set<number>; shots: Map<number, boolean>; sunk: Set<number>; onPick?: (c: number) => void; label: string }) {
  return (
    <div className="sea" role="grid" aria-label={label}>
      <i />{[...COLS].map((c) => <i key={c}>{c}</i>)}
      {Array.from({ length: 10 }, (_, y) => [<i key={'r' + y}>{y + 1}</i>, ...Array.from({ length: 10 }, (_, x) => {
        const c = y * 10 + x, hit = shots.get(c);
        const state = hit ? t(sunk.has(c) ? 'coulé' : 'touché') : hit === false ? t("à l'eau") : ships.has(c) ? t('bateau') : '';
        return <button key={c} className={`${ships.has(c) ? 'ship' : ''} ${hit ? 'hit' : hit === false ? 'miss' : ''} ${sunk.has(c) ? 'sunk' : ''}`} disabled={!onPick || hit !== undefined} aria-label={`${COLS[x]}${y + 1}${state ? ', ' + state : ''}`} onClick={() => onPick?.(c)}>{hit && <Ic n="x" />}</button>;
      })])}
    </div>
  );
}

export function Battle({ people, head }: P) {
  const d = useData<{ seats: Seats; boards: { ready: boolean; shots: [number, boolean][]; sunk: number[][]; left: number; ships: number[][] | null }[]; turn: number; playing: boolean; over: number | null; gave_up: boolean }>();
  const me = d.seats.at.indexOf(meId());
  const [draft, setDraft] = useState<Ship[]>([]);
  const [down, setDown] = useState(false);
  const mine = me < 0 ? 0 : me, other = 1 - mine;
  const full = d.seats.at.every((x) => x != null);
  const placing = me >= 0 && !d.boards[me].ready && d.over == null;
  useEffect(() => { if (!placing) setDraft([]); }, [placing]);
  const draftCells = new Set(draft.flatMap((s, i) => cellsOf(s, FLEET[i])));
  const board = (i: number) => ({ ships: new Set((d.boards[i].ships ?? []).flat()), shots: new Map(d.boards[i].shots), sunk: new Set(d.boards[i].sunk.flat()) });
  const put = (c: number) => { const n = FLEET[draft.length]; if (n && fits([c, down], n, draftCells)) setDraft([...draft, [c, down]]); };
  const him = d.seats.at[other];
  const boats = (i: number) => f(d.boards[i].left > 1 ? '{0} a encore {1} bateaux sur 5' : '{0} a encore {1} bateau sur 5', d.seats.at[i] == null ? t('Place libre') : nameOf(d.seats.at[i]!), d.boards[i].left);
  return (
    <Shell people={people} head={head} className="battle">
      {placing ? (
        <div className="battle-place">
          <Sea label="Vos bateaux" ships={draftCells} shots={new Map()} sunk={new Set()} onPick={put} />
          <div className="col">
            <h3>Placez vos bateaux</h3>
            {FLEET[draft.length] ? <p>{f('Touchez une case pour poser le bateau de {0} cases.', FLEET[draft.length])}</p> : <p>Vos cinq bateaux sont placés.</p>}
            <div className="row wrap"><button aria-pressed={down} onClick={() => setDown(!down)}><Ic n="retry" /> {down ? 'Vertical' : 'Horizontal'}</button><button disabled={!draft.length} onClick={() => setDraft(draft.slice(0, -1))}><Ic n="undo" /> Reprendre</button><button onClick={() => setDraft(randomFleet())}><Ic n="shapes" /> Au hasard</button></div>
            <button className="primary" disabled={draft.length < 5} onClick={() => act('place', { ships: draft })}>C'est prêt</button>
          </div>
        </div>
      ) : (
        <div className="battle-two">
          <div><b>{me >= 0 ? 'Vos bateaux' : him != null || d.seats.at[0] != null ? nameOf(d.seats.at[mine] ?? 0) : 'Place libre'}</b><Sea label="Vos bateaux" {...board(mine)} /></div>
          <div><b role="status">{d.over != null ? f('{0} gagne', nameOf(d.seats.at[d.over] ?? 0)) : d.playing ? (me >= 0 && d.turn === me ? 'À vous de tirer' : f('{0} tire', nameOf(d.seats.at[d.turn] ?? 0))) : full ? f('{0} place ses bateaux', nameOf(d.seats.at[d.boards[0].ready ? 1 : 0] ?? 0)) : 'En attente'}</b>
            <Sea label="À vous de tirer" {...board(other)} onPick={d.playing && me >= 0 && d.turn === me ? (c) => act('shoot', { c }) : undefined} /></div>
        </div>
      )}
      <div className="game-foot">
        {him != null && <Avatar user={getUser(him)} size={28} />}<span className="grow">{!full ? 'Il faut une deuxième personne pour commencer.' : d.over != null && d.gave_up ? 'Partie abandonnée' : boats(other)}</span>
        {d.playing && me >= 0 && <button onClick={() => act('resign')}><Ic n="flag" /> Abandonner</button>}
        <SeatButtons s={d.seats} playing={d.playing} over={d.over != null} />
      </div>
    </Shell>
  );
}

// ------------------------------------------------------------------ Échecs

const PIECES: Record<string, string> = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const PIECE_NAMES: Record<string, string> = { p: 'pion', n: 'cavalier', b: 'fou', r: 'tour', q: 'dame', k: 'roi' };
/** Lettres des pièces dans la langue de l'interface (Cavalier, Fou, Tour, Dame, Roi). */
const LETTERS: Record<string, string> = { fr: 'CFTDR', es: 'CATDR', de: 'SLTDK', pt: 'CBTDR' };
const san = (m: string) => { const l = LETTERS[currentLang()]; return l ? m.replace(/[NBRQK]/g, (c) => l['NBRQK'.indexOf(c)]) : m; };
const WHY: Record<string, string> = { mate: 'Échec et mat', stalemate: 'Pat : égalité', material: 'Plus assez de pièces : égalité', repeat: 'Position répétée trois fois : égalité', fifty: '50 coups sans prise : égalité', agreed: 'Partie nulle, d’un commun accord', time: 'Temps écoulé', resign: 'Partie abandonnée' };

export function Chess({ people, head }: P) {
  const d = useData<{ seats: Seats; board: string; white: number; turn: number; legal: [number, number][]; moves: string[]; last: [number, number] | null; minutes: number; left: [number, number]; at: number; check: boolean; draw: number | null; over: number | null; why: string }>();
  const me = d.seats.at.indexOf(meId());
  const skew = useAct((s) => s.skew);
  useLeft(0, 500);
  const [from, setFrom] = useState<number | null>(null);
  const [promo, setPromo] = useState<[number, number] | null>(null);
  useEffect(() => { setFrom(null); setPromo(null); }, [d.board, d.turn]);
  const flip = me >= 0 && me !== d.white;
  const live = d.over == null && d.seats.at.every((x) => x != null);
  const targets = new Set(d.legal.filter(([a]) => a === from).map(([, b]) => b));
  const pick = (c: number) => {
    if (from != null && targets.has(c)) {
      if (d.board[from].toLowerCase() === 'p' && (c < 8 || c >= 56)) return setPromo([from, c]);
      act('move', { from, to: c });
      return setFrom(null);
    }
    setFrom(d.legal.some(([a]) => a === c) && c !== from ? c : null);
  };
  const order = Array.from({ length: 64 }, (_, i) => (flip ? 63 - i : i));
  const time = (i: number) => (d.minutes ? clock(Math.max(0, Math.ceil((d.left[i] - (live && d.turn === i && d.at ? Date.now() + skew - d.at : 0)) / 1000))) : '');
  const pairs = useMemo(() => { const o: string[] = []; for (let i = 0; i < d.moves.length; i += 2) o.push(`${i / 2 + 1}. ${san(d.moves[i])}${d.moves[i + 1] ? ' ' + san(d.moves[i + 1]) : ''}`); return o; }, [d.moves]);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [pairs.length, d.moves.length]);
  const top = flip ? d.white : 1 - d.white;
  const seat = (i: number) => {
    const u = d.seats.at[i];
    const w = u != null ? d.seats.wins[String(u)] ?? 0 : 0;
    return (
      <div className={`vx-line ${live && d.turn === i ? 'on' : ''}`}>{u == null ? <Ic n="user" /> : <Avatar user={getUser(u)} size={32} />}
        <span><b>{u == null ? 'Place libre' : <><span translate="no">{nameOf(u)}</span>{i === me && ' (vous)'}</>}</b><small>{[t(i === d.white ? 'Blancs' : 'Noirs'), time(i), live && d.turn === i ? t(i === me ? 'à vous' : 'réfléchit') : '', w ? f(w > 1 ? '{0} parties gagnées' : '{0} partie gagnée', w) : ''].filter(Boolean).join(' · ')}</small></span></div>
    );
  };
  return (
    <Shell people={people} head={head} className="chess">
      <div className="chess-board" role="grid" aria-label="Échiquier">
        {order.map((c) => {
          const p = d.board[c], low = p?.toLowerCase(), white = p !== low, dark = (Math.floor(c / 8) + (c % 8)) % 2 === 1;
          const name = `${'abcdefgh'[c % 8]}${8 - Math.floor(c / 8)}`;
          const king = d.check && low === 'k' && white === (d.turn === d.white);
          return (
            <button key={c} className={`${dark ? 'dark' : ''} ${d.last?.includes(c) ? 'last' : ''} ${from === c ? 'from' : ''} ${targets.has(c) ? 'can' : ''} ${king ? 'check' : ''}`} disabled={!live || d.turn !== me} aria-label={PIECES[low] ? `${name}, ${t(PIECE_NAMES[low])} ${t(white ? 'blanc' : 'noir')}` : name} onClick={() => pick(c)}>
              {PIECES[low] && <span className={white ? 'w' : 'b'} aria-hidden="true">{PIECES[low]}{'\uFE0E'}</span>}
            </button>
          );
        })}
        {promo && <div className="chess-promo" role="dialog" aria-label="Choisir la pièce">{['q', 'r', 'b', 'n'].map((p) => <button key={p} title={t(PIECE_NAMES[p])} aria-label={t(PIECE_NAMES[p])} onClick={() => { act('move', { from: promo[0], to: promo[1], promo: p }); setPromo(null); setFrom(null); }}><span className={me === d.white ? 'w' : 'b'}>{PIECES[p]}{'\uFE0E'}</span></button>)}</div>}
      </div>
      <div className="chess-side">
        {seat(top)}{seat(1 - top)}
        {d.over != null && <b role="status">{d.over < 2 && d.seats.at[d.over] != null ? f('{0} gagne', nameOf(d.seats.at[d.over]!)) + '. ' : ''}{t(WHY[d.why] ?? 'Partie terminée')}</b>}
        <div className="floor-card"><b>Coups</b><div className="chess-moves" ref={end} translate="no">{pairs.length ? pairs.map((p) => <span key={p}>{p}</span>) : <small className="muted" translate="yes">Aucun coup joué.</small>}</div></div>
        {me >= 0 && !d.moves.length && <label>Temps<select value={d.minutes} onChange={(e) => act('clock', { minutes: Number(e.target.value) })}><option value={0}>Sans limite</option>{[3, 5, 10, 15, 30].map((m) => <option key={m} value={m}>{f('{0} minutes chacun', m)}</option>)}</select></label>}
        {me >= 0 && live && !!d.moves.length && <div className="row wrap"><button disabled={d.draw === me} onClick={() => act('draw')}>{d.draw === 1 - me ? 'Accepter la nulle' : d.draw === me ? 'Nulle proposée' : 'Proposer nulle'}</button><button onClick={() => act('resign')}><Ic n="flag" /> Abandonner</button></div>}
        <SeatButtons s={d.seats} playing={live && !!d.moves.length} over={d.over != null} />
      </div>
    </Shell>
  );
}

// ------------------------------------------------------------------ Petit bac

const Faces = ({ ids }: { ids: number[] }) => <div className="act-faces">{ids.map((p) => <span key={p} title={nameOf(p)}><Avatar user={getUser(p)} size={44} />{nameOf(p)}</span>)}</div>;

export function Bac({ people, head }: P) {
  const d = useData<{ phase: string; players: number[]; cats: string[]; seconds: number; rounds: number; round: number; letter: string; deadline: number; first: number | null; scores: Record<string, number>; rows: { id: number; words: { w: string; p: number; no: number; mine: boolean }[] }[]; mine: string[] | null; filled: Record<string, number> }>();
  const me = meId(), inside = d.players.includes(me);
  const left = useLeft(d.deadline);
  const [words, setWords] = useState<string[]>([]);
  const [cat, setCat] = useState('');
  const key = `${d.phase}:${d.round}:${d.letter}`;
  useEffect(() => { if (d.phase === 'play') setWords(d.cats.map((_, i) => d.mine?.[i] ?? '')); }, [key]);
  const timers = useRef<Record<number, number>>({});
  const fill = (i: number, v: string) => {
    setWords((w) => w.map((x, n) => (n === i ? v : x)));
    clearTimeout(timers.current[i]);
    timers.current[i] = window.setTimeout(() => act('fill', { i, t: v }), 250);
  };
  if (d.phase === 'lobby' || d.phase === 'end') {
    const best = Object.entries(d.scores).sort((a, b) => b[1] - a[1]);
    const addCat = () => { const c = cat.trim(); if (c && d.cats.length < 8 && !d.cats.includes(c)) act('setup', { cats: [...d.cats, c] }); setCat(''); };
    return (
      <Shell people={people} head={head} className="act-lobby">
        {d.phase === 'end' ? <div className="act-podium"><Ic n="trophy" /><h3>Partie terminée</h3>{best.slice(0, 5).map(([u, p], i) => <div key={u}><b>{i + 1}</b><Avatar user={getUser(Number(u))} size={30} /><span translate="no">{nameOf(Number(u))}</span><b>{p}</b></div>)}</div>
          : <><h3>Petit bac</h3><p className="muted">Une lettre, une catégorie, un mot. 10 points par mot, 5 s'il est en double.</p></>}
        <Faces ids={d.players} />
        {inside && <div className="bac-setup">
          <div className="vx-chips" role="group" aria-label="Catégories">{d.cats.map((c) => <button key={c} className="on" disabled={d.cats.length <= 2} title={f('Retirer {0}', t(c))} onClick={() => act('setup', { cats: d.cats.filter((x) => x !== c) })}>{c} <Ic n="x" /></button>)}</div>
          {d.cats.length < 8 && <form className="row" onSubmit={(e) => { e.preventDefault(); addCat(); }}><input value={cat} maxLength={24} placeholder="Ajouter une catégorie" aria-label="Ajouter une catégorie" onChange={(e) => setCat(e.target.value)} /><button disabled={!cat.trim()}>Ajouter</button></form>}
          <div className="vx-two"><label>Temps<select value={d.seconds} onChange={(e) => act('setup', { seconds: Number(e.target.value) })}>{[60, 90, 120, 180].map((s) => <option key={s} value={s}>{f('{0} secondes', s)}</option>)}</select></label>
            <label>Manches<select value={d.rounds} onChange={(e) => act('setup', { rounds: Number(e.target.value) })}>{[3, 5, 8].map((s) => <option key={s} value={s}>{s}</option>)}</select></label></div>
        </div>}
        <div className="row center">{inside ? <button onClick={() => act('leave')}>Ne plus jouer</button> : <button className="primary" disabled={d.players.length >= 12} onClick={() => act('join')}>Jouer</button>}
          {inside && <button className="primary" disabled={d.players.length < 2} onClick={() => act('begin')}>{d.phase === 'end' ? 'Rejouer' : 'Commencer'}</button>}</div>
        <small className="muted">2 à 12 personnes. Catégories, temps et nombre de manches au choix.</small>
      </Shell>
    );
  }
  const title = <><span className="bac-letter" translate="no">{d.letter}</span><span className="grow"><b>{f('Lettre {0}, manche {1} sur {2}', d.letter, d.round, d.rounds)}</b>
    <small className="muted" role="status">{d.phase === 'review' ? 'Contestez un mot en appuyant dessus : la majorité décide.' : d.first ? f('{0} a fini : dernières secondes', nameOf(d.first)) : 'Un mot par catégorie, avec cette première lettre.'}</small></span></>;
  if (d.phase === 'play') return (
    <Shell people={people} head={head} className="bac">
      <div className="row bac-top">{title}<b className={`turn-time ${left <= 10 ? 'late' : ''}`} role="timer">{clock(left)}</b></div>
      {inside && d.mine ? <form className="bac-form" onSubmit={(e) => { e.preventDefault(); words.forEach((w, i) => { clearTimeout(timers.current[i]); act('fill', { i, t: w }); }); act('done'); }}>
        {d.cats.map((c, i) => <label key={c}>{c}<input autoFocus={i === 0} value={words[i] ?? ''} maxLength={40} autoComplete="off" onChange={(e) => fill(i, e.target.value)} /></label>)}
        <button className="primary" disabled={!words.length || words.some((w) => !w.trim())}>J'ai fini</button>
      </form> : <p className="hint">Vous jouerez à la prochaine partie.</p>}
      <div className="vx-chips">{Object.entries(d.filled).map(([u, n]) => <span key={u} className="vx-tag"><span translate="no">{nameOf(Number(u))}</span> {n}/{d.cats.length}</span>)}</div>
    </Shell>
  );
  return (
    <Shell people={people} head={head} className="bac">
      <div className="row wrap bac-top">{title}{inside && <button className="primary" onClick={() => act('next', { round: d.round })}><Ic n="right" /> {d.round < d.rounds ? 'Manche suivante' : 'Résultats'}</button>}</div>
      <div className="bac-table"><table><thead><tr><th />{d.cats.map((c) => <th key={c}>{c}</th>)}<th>Total</th></tr></thead><tbody>
        {d.rows.map((r) => <tr key={r.id}><th><span className="row"><Avatar user={getUser(r.id)} size={24} /><span translate="no">{nameOf(r.id)}</span></span></th>
          {r.words.map((w, i) => { const can = r.id !== me && !!w.w && d.rows.some((x) => x.id === me); return <td key={i}><button disabled={!can} aria-pressed={w.mine} className={w.mine ? 'mine' : ''} onClick={() => act('contest', { who: r.id, i })}><span translate="no" className={w.w && !w.p ? 'no' : ''}>{w.w || '—'}</span><small>{w.p === 5 ? '5, en double' : w.p}{w.no > 0 && ` · ${f(w.no > 1 ? '{0} votes contre' : '{0} vote contre', w.no)}`}</small></button></td>; })}
          <td><b>{r.words.reduce((s, w) => s + w.p, 0)}</b></td></tr>)}
      </tbody></table></div>
    </Shell>
  );
}

// ------------------------------------------------------------------ Loup-garou

const ROLES: Record<string, { name: string; you: string; icon: any; text: string }> = {
  wolf: { name: 'Loup-garou', you: 'Vous êtes loup-garou', icon: 'moon', text: 'Chaque nuit, vous choisissez une victime avec les autres loups. Le jour, faites-vous passer pour un villageois.' },
  seer: { name: 'Voyante', you: 'Vous êtes la voyante', icon: 'eye', text: "Chaque nuit, vous découvrez le rôle d'une personne. Personne d'autre ne voit cette carte." },
  witch: { name: 'Sorcière', you: 'Vous êtes la sorcière', icon: 'flask', text: 'Vous avez une potion qui sauve et une potion qui élimine. Chacune sert une seule fois.' },
  hunter: { name: 'Chasseur', you: 'Vous êtes le chasseur', icon: 'target', text: 'Si vous êtes éliminé, vous emportez une personne avec vous.' },
  girl: { name: 'Petite fille', you: 'Vous êtes la petite fille', icon: 'eyeOff', text: 'La nuit, vous apercevez les personnes visées par les loups, sans savoir qui ils sont.' },
  villager: { name: 'Villageois', you: 'Vous êtes villageois', icon: 'user', text: 'Le jour, discutez et votez pour éliminer les loups-garous.' },
};
const EXTRAS = ['seer', 'witch', 'hunter', 'girl'];

export function Wolf({ people, head }: P) {
  const d = useData<{ phase: string; night: number; deadline: number; extra: string[]; fallen: number[]; won: string | null; me: { role: string; alive: boolean } | null; silenced: boolean; players: { id: number; alive: boolean; role: string | null }[]; votes: Record<string, number>; known: [number, number, string][]; seen: number[]; prey: number | null; potions: [boolean, boolean] | null }>();
  const left = useLeft(d.deadline);
  const [poison, setPoison] = useState(false);
  useEffect(() => setPoison(false), [d.phase, d.night]);
  const me = meId(), inside = d.players.some((p) => p.id === me);
  if (d.phase === 'lobby' || d.phase === 'end') return (
    <Shell people={people} head={head} className="act-lobby">
      {d.phase === 'end' ? <><Ic n="trophy" /><h3 role="status">{d.won === 'wolves' ? 'Les loups-garous gagnent' : d.won === 'village' ? 'Le village gagne' : 'Partie terminée'}</h3>
        <div className="wolf-grid">{d.players.map((p) => <div key={p.id} className={`wolf-p ${p.alive ? '' : 'out'}`}><Avatar user={getUser(p.id)} size={44} /><b translate="no">{nameOf(p.id)}</b><small>{t(ROLES[p.role ?? 'villager']?.name ?? '')}</small></div>)}</div></>
        : <><h3>Loup-garou</h3><p className="muted">Les loups éliminent une personne chaque nuit. Le jour, le village vote pour les démasquer.</p><Faces ids={d.players.map((p) => p.id)} /></>}
      {inside && <div className="vx-chips" role="group" aria-label="Rôles">{EXTRAS.map((r) => { const on = d.extra.includes(r); return <button key={r} className={on ? 'on' : ''} aria-pressed={on} title={t(ROLES[r].text)} onClick={() => act('setup', { extra: on ? d.extra.filter((x) => x !== r) : [...d.extra, r] })}>{ROLES[r].name}</button>; })}</div>}
      <div className="row center">{inside ? <button onClick={() => act('leave')}>Ne plus jouer</button> : <button className="primary" disabled={d.players.length >= 16} onClick={() => act('join')}>Jouer</button>}
        {inside && <button className="primary" disabled={d.players.length < 6} onClick={() => act('begin')}>{d.phase === 'end' ? 'Rejouer' : 'Commencer'}</button>}</div>
      <small className="muted">6 à 16 personnes. Zouplin anime la partie : pas besoin de narrateur. Rôles au choix : voyante, sorcière, chasseur, petite fille.</small>
    </Shell>
  );
  const role = d.me?.role, alive = !!d.me?.alive, dark = ['seer', 'wolves', 'witch'].includes(d.phase);
  const wolves = role === 'wolf';
  const fell = d.fallen.map(nameOf).join(', ');
  const titles: Record<string, string> = {
    seer: f('Nuit {0} : la voyante observe', d.night), wolves: f('Nuit {0} : les loups choisissent', d.night), witch: f('Nuit {0} : la sorcière réfléchit', d.night),
    morning: d.fallen.length ? f('Cette nuit : {0}', fell) : t("Personne n'a été éliminé cette nuit"), hunter: t('Le chasseur choisit sa cible'),
    day: f('Jour {0} : le village vote', d.night), verdict: d.fallen.length ? f('Le village élimine {0}', fell) : t('Le village ne tombe pas d’accord'), shot: f('Le chasseur emporte {0}', fell),
  };
  const mine = d.votes[String(me)];
  // Ce que la personne peut faire en touchant quelqu'un.
  const go: ((id: number) => void) | null = d.phase === 'seer' && role === 'seer' && alive ? (id) => act('look', { who: id }) : (d.phase === 'wolves' && wolves && alive) || (d.phase === 'day' && alive) ? (id) => act('vote', { who: id })
    : d.phase === 'witch' && role === 'witch' && alive && poison ? (id) => act('poison', { who: id }) : d.phase === 'hunter' && role === 'hunter' && d.fallen.includes(me) ? (id) => act('shoot', { who: id }) : null;
  const hint = !d.me ? 'Vous regardez la partie.' : go ? 'Touchez une personne pour la choisir.' : !alive ? 'Vous êtes éliminé : vous voyez la suite sans parler.' : d.silenced ? "Votre micro est coupé jusqu'au matin." : 'Discutez, votre micro est ouvert.';
  const R = role ? ROLES[role] : null;
  return (
    <Shell people={people} head={head} className="wolf">
      <div className="wolf-main">
        <div className="vx-line"><Ic n={dark ? 'moon' : 'sun'} /><span><b role="status">{titles[d.phase] ?? ''}</b><small>{hint}</small></span><b className="turn-time" role="timer">{clock(left)}</b></div>
        <div className="wolf-grid">
          {d.players.map((p) => { const n = Object.values(d.votes).filter((v) => v === p.id).length; const off = !go || !p.alive || p.id === me || (wolves && dark && p.role === 'wolf'); return (
            <button key={p.id} className={`wolf-p ${p.alive ? '' : 'out'} ${mine === p.id ? 'on' : ''} ${d.seen.includes(p.id) || d.prey === p.id ? 'seen' : ''}`} disabled={off} aria-pressed={mine === p.id} onClick={() => go?.(p.id)}>
              <Avatar user={getUser(p.id)} size={44} /><b translate="no">{nameOf(p.id)}</b><small>{p.role && p.id !== me ? t(ROLES[p.role].name) : p.alive ? t('En vie') : t('Éliminé')}</small>{n > 0 && <span className="vx-tag">{f(n > 1 ? '{0} votes' : '{0} vote', n)}</span>}
            </button>
          ); })}
        </div>
      </div>
      <div className="wolf-side">
        {R && <div className="floor-card center"><Ic n={R.icon} /><b>{R.you}</b><small className="muted">{R.text}</small></div>}
        {d.phase === 'witch' && role === 'witch' && alive && d.potions && <div className="floor-card">
          <b>{d.prey ? f('{0} est visé cette nuit', nameOf(d.prey)) : "Personne n'est visé cette nuit"}</b>
          {d.prey && d.potions[0] && <button onClick={() => act('save')}>Sauver cette personne</button>}
          {d.potions[1] && <button aria-pressed={poison} className={poison ? 'primary' : ''} onClick={() => setPoison(!poison)}>Utiliser la potion qui élimine</button>}
          <button onClick={() => act('skip')}>Ne rien faire</button></div>}
        {role === 'seer' && <div className="floor-card"><b>Vos découvertes</b>{d.known.length ? d.known.map(([n, u, r]) => <small key={`${n}:${u}`} className="muted">{f('Nuit {0} : {1}, {2}', n, nameOf(u), t(ROLES[r]?.name ?? '').toLowerCase())}</small>) : <small className="muted">Rien pour le moment.</small>}</div>}
        {role === 'girl' && !!d.seen.length && <div className="floor-card"><b>Les loups regardent</b><small className="muted">{d.seen.map(nameOf).join(', ')}</small></div>}
      </div>
    </Shell>
  );
}
