// Écrans des activités d'un appel : menu, file de lecture, tableau, jeux, dessin à deviner et quiz.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ACTIVITIES, act, addFile, addLink, sendChat, startActivity, stopActivity, trackImage, useAct, type ActKind, type Track } from '../lib/callActivity';
import { useDests } from '../lib/dests';
import { uiConfirm } from '../lib/dialog';
import { sendMessage } from '../lib/send';
import { closeModal, displayName, EMPTY_ARR, getUser, openModal, S, toast, useStore } from '../lib/store';
import { useVoice } from '../lib/voice';
import { boardImage, Canvas } from './ActivityBoard';
import { noEmbed, playerFullscreen, PlayerSlot, setVolume, usePlayer } from './ActivityPlayer';
import { Bac, Battle, Chess, Wolf } from './Games';
import { Ic } from './Icon';
import { Avatar, fmtDuration, Modal, useOutsideClose } from './ui';
import { f, t } from '../lib/i18n';

const nameOf = (id: number) => displayName(getUser(id));
const meId = () => S().me?.id ?? 0;
const list = (ids: number[]) => ids.map(nameOf).join(', ').replace(/^(.*), ([^,]*)$/, (_, a, b) => f('{0} et {1}', a, b));
const kindOf = (k: ActKind) => ACTIVITIES.find((a) => a.kind === k)!;

/** Arrête l'activité ; demande d'abord si d'autres personnes sont dans l'appel. */
export async function askStop() {
  const a = useAct.getState().act;
  if (!a) return;
  const others = (S().voiceStates[a.channel_id] ?? []).some((p) => p.user_id !== meId());
  if (others && !(await uiConfirm(`Arrêter « ${t(kindOf(a.kind).label)} » pour tout le monde ?`))) return;
  stopActivity();
}
export const activityName = (k: ActKind) => kindOf(k).label;

export function ActivityMenu({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClose(ref, true, onClose);
  const running = useAct((s) => s.act?.kind);
  const people = useAct((s) => s.people);
  if (running) return (
    <div className="menu-act running" ref={ref} role="dialog" aria-label="Activité en cours">
      <b>Activité en cours : {t(kindOf(running).label)}</b>
      <button onClick={() => { onClose(); useAct.setState({ people: !people }); }}><Ic n={people ? kindOf(running).icon : 'users'} /> {people ? "Afficher l'activité" : 'Afficher les personnes'}</button>
      <button className="danger" onClick={() => { onClose(); void askStop(); }}><Ic n="stop" /> Arrêter l'activité</button>
    </div>
  );
  return (
    <div className="menu-act" ref={ref} role="dialog" aria-label="Lancer une activité">
      <b>Lancer une activité</b>
      <div className="menu-act-grid">
        {ACTIVITIES.map((a) => (
          <button key={a.kind} onClick={() => { onClose(); if (a.kind === 'quiz') openModal('quizzes'); else void startActivity(a.kind); }}>
            <Ic n={a.icon} /><span><b>{a.label}</b><small>{a.hint}</small></span>
          </button>
        ))}
      </div>
      <small className="muted">Une seule activité à la fois. Tout le monde dans l'appel peut la rejoindre ou l'arrêter.</small>
    </div>
  );
}

/** Temps restant jusqu'à une échéance du serveur, en secondes. */
function useLeft(deadline: number) {
  const skew = useAct((s) => s.skew);
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 250); return () => clearInterval(t); }, []);
  return Math.max(0, Math.ceil((deadline - Date.now() - skew) / 1000));
}

function Head({ kind, extra }: { kind: ActKind; extra?: ReactNode }) {
  const k = kindOf(kind);
  return (
    <div className="act-head">
      <Ic n={k.icon} /><b>{k.label}</b><span className="sp" />{extra}
      <button className="small danger" onClick={() => void askStop()}><Ic n="stop" /> Arrêter</button>
    </div>
  );
}

function Chat() {
  const chat = useAct((s) => s.chat);
  const [t, setT] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => void end.current?.scrollIntoView({ block: 'nearest' }), [chat.length]);
  return (
    <>
      <div className="act-list">
        {!chat.length && <p className="hint">Les messages d'ici ne sont pas enregistrés.</p>}
        {chat.map((c) => <Line key={c.id} by={c.by}>{c.t}</Line>)}
        <div ref={end} />
      </div>
      <form className="act-add" onSubmit={(e) => { e.preventDefault(); if (t.trim()) void sendChat(t.trim()); setT(''); }}>
        <input value={t} maxLength={300} placeholder="Écrire pendant l'activité" aria-label="Message" onChange={(e) => setT(e.target.value)} />
        <button className="icon-btn" title="Envoyer" aria-label="Envoyer" disabled={!t.trim()}><Ic n="send" /></button>
      </form>
    </>
  );
}
const Line = ({ by, children }: { by: number; children: ReactNode }) => (
  <div className="act-it top"><Avatar user={getUser(by)} size={28} /><div><b translate="no">{nameOf(by)}</b><span>{children}</span></div></div>
);

function Side({ first, children }: { first: string; children: ReactNode }) {
  const [tab, setTab] = useState(0);
  const chat = useAct((s) => s.chat);
  const seen = useRef(0);
  if (tab === 1) seen.current = chat.length;
  return (
    <aside className="act-side">
      <div className="act-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 0} className={tab ? '' : 'on'} onClick={() => setTab(0)}>{first}</button>
        <button role="tab" aria-selected={tab === 1} className={tab ? 'on' : ''} onClick={() => setTab(1)}>Discussion{chat.length > seen.current ? ` (${chat.length - seen.current})` : ''}</button>
      </div>
      {tab ? <Chat /> : children}
    </aside>
  );
}

// ------------------------------------------------------------------ Regarder et écouter

const NOTES: Record<string, string> = { pause: 'a mis en pause', resume: 'a repris la lecture', seek: 'a changé le moment', next: 'a passé un titre', prev: 'a relancé un titre', play: 'a choisi un titre', add: 'a ajouté un titre', remove: 'a retiré un titre' };

function Bar() {
  const { pos, dur } = usePlayer();
  const [drag, setDrag] = useState<number | null>(null);
  const v = Math.min(drag ?? pos, dur || 0);
  const go = () => { if (drag != null) { act('seek', { pos: drag }); usePlayer.setState({ pos: drag }); setDrag(null); } };
  return (
    <>
      <span className="act-time">{fmtDuration(v)}</span>
      <input type="range" className="act-range" min={0} max={dur || 1} step={0.5} value={v} disabled={!dur} aria-label="Position" style={{ '--p': `${dur ? (v / dur) * 100 : 0}%` } as any}
        onChange={(e) => setDrag(Number(e.target.value))} onPointerUp={go} onKeyUp={go} />
      <span className="act-time">{fmtDuration(dur)}</span>
    </>
  );
}

function Volume() {
  const vol = usePlayer((s) => s.vol);
  const last = useRef(vol || 0.6);
  return (
    <span className="act-vol">
      <button className="icon-btn" title={vol ? 'Couper chez moi' : 'Remettre le son'} aria-label={vol ? 'Couper chez moi' : 'Remettre le son'} onClick={() => { if (vol) last.current = vol; setVolume(vol ? 0 : last.current); }}><Ic n={vol ? 'volume' : 'mute'} /></button>
      <input type="range" className="act-range" min={0} max={1} step={0.02} value={vol} aria-label="Volume chez moi" style={{ '--p': `${vol * 100}%` } as any} onChange={(e) => setVolume(Number(e.target.value))} />
    </span>
  );
}

const sub = (t: Track) => (t.t === 'yt' ? 'YouTube' : t.t === 'file' ? 'Fichier' : 'Illisible') + ` · ajouté par ${nameOf(t.by)}`;

function Media({ people }: { people: ReactNode }) {
  const a = useAct((s) => s.act)!;
  const tracks = useAct((s) => s.tracks);
  const d = a.data as { current: number | null; playing: boolean; note: { by: number; what: string } | null };
  const cur = tracks.find((t) => t.id === d.current);
  const listen = a.kind === 'listen';
  const [link, setLink] = useState('');
  const [sending, setSending] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const upload = async (f?: File | null) => {
    if (!f || sending != null) return;
    setSending(0);
    await addFile(f, setSending);
    setSending(null);
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!link.trim() || adding) return;
    setAdding(true);
    if (await addLink(link)) setLink('');
    setAdding(false);
  };
  const buttons = (
    <>
      {listen && <button className="icon-btn" title="Précédent" aria-label="Précédent" disabled={!cur} onClick={() => act('prev', { id: d.current })}><Ic n="skipBack" /></button>}
      <button className={listen ? 'act-play' : 'icon-btn'} title={d.playing ? 'Pause pour tous' : 'Lecture pour tous'} aria-label={d.playing ? 'Pause pour tous' : 'Lecture pour tous'} disabled={!cur} onClick={() => act(d.playing ? 'pause' : 'resume')}><Ic n={d.playing ? 'pause' : 'play'} /></button>
      <button className="icon-btn" title="Titre suivant" aria-label="Titre suivant" disabled={!cur || tracks[tracks.length - 1]?.id === d.current} onClick={() => act('next', { id: d.current })}><Ic n="skipForward" /></button>
    </>
  );
  const sound = listen && !!cur && cur.t === 'file' && !cur.mime?.startsWith('video/');
  return (
    <div className="act" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); void upload(e.dataTransfer.files[0]); }}>
      <div className="act-main">
        <Head kind={a.kind} extra={d.note && <small className="muted act-note">{nameOf(d.note.by)} {NOTES[d.note.what]}</small>} />
        {sound ? (
          <div className="act-stage act-sound">
            <span className="act-cover"><Ic n="music" /></span>
            <div className="act-song">
              <div><h3>{cur!.title.replace(/\.\w{2,4}$/, '')}</h3><span className="muted">{sub(cur!)}</span></div>
              <div className="act-ctl"><Bar /></div>
              <div className="act-ctl">{buttons}<span className="sp" /><Volume /></div>
              <small className="muted">Le volume ne change que chez vous. La musique baisse quand quelqu'un parle.</small>
            </div>
          </div>
        ) : (
          <>
            <div className="act-stage"><PlayerSlot track={cur} /></div>
            {cur && !(cur.t === 'yt' && noEmbed()) && <div className="act-ctl act-bar">{buttons}<Bar /><Volume /><button className="icon-btn" title="Plein écran" aria-label="Plein écran" onClick={playerFullscreen}><Ic n="expand" /></button></div>}
          </>
        )}
        {people}
      </div>
      <Side first={`File (${tracks.length})`}>
        <div className="act-list">
          {!tracks.length && <p className="hint">Collez un lien YouTube, ou envoyez un fichier {listen ? 'audio' : 'vidéo'}.</p>}
          {tracks.map((t) => (
            <div key={t.id} className={`act-it ${t.id === d.current ? 'on' : ''}`}>
              <button className="act-pick" title="Lire pour tous" onClick={() => act('play', { id: t.id })}>
                <span className="th">{t.img ? <img src={trackImage(t)} alt="" /> : <Ic n={t.id === d.current ? 'play' : t.mime?.startsWith('video/') || t.t === 'yt' ? 'video' : 'music'} />}</span>
                <span><b translate="no">{t.title}</b><small>{sub(t)}</small></span>
              </button>
              <button className="icon-btn" title="Retirer" aria-label={`Retirer ${t.title}`} onClick={() => act('remove', { id: t.id })}><Ic n="x" /></button>
            </div>
          ))}
        </div>
        <form className="act-add" onSubmit={add}>
          {sending != null ? <span className="act-sending"><i style={{ width: `${sending * 100}%` }} />Envoi… {Math.round(sending * 100)} %</span> : (
            <>
              <input value={link} placeholder="Lien YouTube" aria-label="Lien YouTube" onChange={(e) => setLink(e.target.value)} />
              <button className="small" disabled={!link.trim() || adding}>Ajouter</button>
              <button type="button" className="icon-btn" title="Envoyer un fichier" aria-label="Envoyer un fichier" onClick={() => file.current?.click()}><Ic n="upload" /></button>
              <input ref={file} type="file" hidden accept={listen ? 'audio/*,video/mp4,video/webm' : 'video/*,audio/*'} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
            </>
          )}
        </form>
      </Side>
    </div>
  );
}

// ------------------------------------------------------------------ Tableau blanc

function Board({ people }: { people: ReactNode }) {
  const svg = useRef<SVGSVGElement>(null);
  const empty = useAct((s) => !s.items.length);
  const ch = useAct((s) => s.act!.channel_id);
  const image = async (f: (b: Blob) => void | Promise<void>) => {
    try { await f(await boardImage(svg.current!)); } catch (e: any) { toast(e.message, 'error'); }
  };
  const name = () => `tableau-${new Date().toISOString().slice(0, 10)}.png`;
  const save = () => image((b) => {
    const u = URL.createObjectURL(b);
    const l = document.createElement('a');
    l.href = u; l.download = name(); l.click();
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
  });
  const share = () => image(async (blob) => {
    // Appel privé : dans la conversation de l'appel. Salon vocal : au choix, il n'a pas de discussion.
    if (!S().privateChannels.some((c) => c.id === ch)) return openModal('boardSend', { blob, name: name() });
    await sendMessage(ch, { text: '', files: [{ blob, name: name(), mime: 'image/png', width: 1600, height: 900 }] });
    toast('Tableau envoyé dans la discussion');
  });
  return (
    <div className="act">
      <div className="act-main">
        <Head kind="board" extra={<>
          <button className="small" disabled={empty} onClick={save} title="Enregistrer en image"><Ic n="imageDown" /> <span className="wide-only">Enregistrer en image</span></button>
          <button className="small" disabled={empty} onClick={share} title="Envoyer dans la discussion"><Ic n="send" /> <span className="wide-only">Envoyer dans la discussion</span></button>
        </>} />
        <div className="act-stage"><Canvas svgRef={svg} /><small className="board-info">Effacé quand tout le monde a quitté l'appel</small></div>
        {people}
      </div>
    </div>
  );
}

export function BoardSendModal({ blob, name }: { blob: Blob; name: string }) {
  const dests = useDests();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(0);
  const t = q.trim().toLowerCase();
  const found = [...dests].sort((a, b) => b.last - a.last).filter((d) => !t || `${d.label} ${d.sub}`.toLowerCase().includes(t)).slice(0, 30);
  const send = async (id: number) => {
    setBusy(id);
    try {
      await sendMessage(id, { text: '', files: [{ blob, name, mime: 'image/png', width: 1600, height: 900 }] });
      toast('Tableau envoyé');
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); setBusy(0); }
  };
  return (
    <Modal title="Envoyer le tableau">
      <input autoFocus value={q} placeholder="Rechercher un ami ou un salon" aria-label="Rechercher" onChange={(e) => setQ(e.target.value)} />
      <div className="act-dests">
        {found.map((d) => <button key={d.id} disabled={!!busy} onClick={() => void send(d.id)}>{d.avatar ? <Avatar user={d.avatar} size={32} /> : <Ic n={d.icon} />}<span><b>{d.label}</b><small className="muted">{d.sub}</small></span>{busy === d.id && <small>Envoi…</small>}</button>)}
        {!found.length && <p className="hint">Aucune conversation trouvée.</p>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Puissance 4 et morpion

function Duel({ people }: { people: ReactNode }) {
  const a = useAct((s) => s.act)!;
  const d = a.data as { cells: number[]; seats: (number | null)[]; turn: number; last: number | null; over: number | null; line: number[]; wins: Record<string, number>; queue: number[] };
  const me = meId();
  const four = a.kind === 'connect4';
  const seat = d.seats.indexOf(me);
  const ready = d.seats.every((s) => s != null);
  const mine = ready && d.over == null && d.seats[d.turn] === me;
  const watching = useStore((s) => s.voiceStates[a.channel_id] ?? EMPTY_ARR).map((p) => p.user_id).filter((u) => !d.seats.includes(u));
  const cell = (c: number) => (
    <button key={c} className={`c${d.cells[c]} ${d.last === c ? 'last' : ''} ${d.line.includes(c) ? 'win' : ''}`} disabled={!mine || (!four && !!d.cells[c]) || (four && !!d.cells[c % 7])}
      aria-label={four ? `Colonne ${(c % 7) + 1}, ligne ${Math.floor(c / 7) + 1}${d.cells[c] ? (d.cells[c] === 1 ? ', rouge' : ', jaune') : ''}` : `Case ${c + 1}${d.cells[c] ? (d.cells[c] === 1 ? ', croix' : ', rond') : ''}`}
      onClick={() => act('move', { c: four ? c % 7 : c })}>
      {!four && d.cells[c] === 1 && <Ic n="x" />}{!four && d.cells[c] === 2 && <Ic n="circle" />}
    </button>
  );
  const state = (i: number) => {
    const w = d.wins[String(d.seats[i])] ?? 0;
    const won = w ? `${w} partie${w > 1 ? 's' : ''} gagnée${w > 1 ? 's' : ''}` : '';
    if (d.over === i) return 'Partie gagnée';
    if (d.over == null && ready && d.turn === i) return d.seats[i] === me ? 'À vous de jouer' : 'Réfléchit…';
    return won || 'Prêt';
  };
  return (
    <div className="act">
      <div className="act-main">
        <Head kind={a.kind} />
        <div className="act-stage duel">
          <div className={four ? 'duel-four' : 'duel-three'}>{d.cells.map((_, i) => cell(i))}</div>
          <div className="duel-side">
            {d.seats.map((s, i) => (
              <div key={i} className={`duel-seat ${d.over == null ? (ready && d.turn === i ? 'now' : '') : d.over === i ? 'now' : ''}`}>
                {s == null ? <span className="duel-free"><Ic n="user" /></span> : <Avatar user={getUser(s)} size={36} />}
                <span><b>{s == null ? 'Place libre' : nameOf(s)}</b><small className="muted">{s == null ? 'En attente' : state(i)}</small></span>
                <i className={`c${i + 1}`} />
              </div>
            ))}
            {d.over != null && <b className="duel-end" role="status">{d.over === 2 ? 'Égalité' : `${nameOf(d.seats[d.over]!)} gagne`}</b>}
            {d.over != null && <button className="primary" onClick={() => act('again')}>{d.queue.length ? 'Partie suivante' : 'Rejouer'}</button>}
            {seat < 0 && !d.queue.includes(me) && <button className={ready ? '' : 'primary'} onClick={() => act('join')}>{ready ? 'Jouer ensuite' : 'Prendre la place'}</button>}
            {d.queue.includes(me) && <button onClick={() => act('leave')}>Quitter la file</button>}
            {seat >= 0 && <button onClick={() => act('leave')}>{d.over == null && d.last != null ? 'Abandonner' : 'Laisser la place'}</button>}
            <small className="muted">{d.queue.length ? `Ensuite : ${list(d.queue)}. ` : watching.length ? `${list(watching)} regarde${watching.length > 1 ? 'nt' : ''}. ` : ''}Qui gagne reste, la personne suivante prend la place.</small>
          </div>
        </div>
        {people}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Dessin à deviner

function Podium({ scores, title }: { scores: Record<string, number>; title: string }) {
  const rows = Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 5);
  return (
    <div className="act-podium">
      <Ic n="trophy" /><h3>{title}</h3>
      {rows.map(([u, p], i) => <div key={u}><b>{i + 1}</b><Avatar user={getUser(Number(u))} size={30} /><span translate="no">{nameOf(Number(u))}</span><b>{p}</b></div>)}
      {!rows.length && <p className="hint">Personne n'a marqué de point.</p>}
    </div>
  );
}

function Draw({ people }: { people: ReactNode }) {
  const d = useAct((s) => s.act)!.data as { phase: string; players: number[]; scores: Record<string, number>; round: number; rounds: number; drawer: number | null; word: string | null; hint: string; deadline: number; found: number[]; guesses: { by: number; t: string; p: number }[] };
  const me = meId();
  const left = useLeft(d.deadline);
  const [t, setT] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => void end.current?.scrollIntoView({ block: 'nearest' }), [d.guesses.length]);
  const plays = d.players.includes(me), drawing = d.drawer === me;
  const canGuess = d.phase === 'play' && plays && !drawing && !d.found.includes(me);
  const lobby = d.phase === 'lobby' || d.phase === 'end';
  return (
    <div className="act">
      <div className="act-main">
        <Head kind="draw" extra={!lobby && <span className="badge">Manche {d.round} sur {d.rounds}</span>} />
        <div className={`act-stage ${lobby ? 'act-lobby' : ''}`}>
          {lobby ? (
            <>
              {d.phase === 'end' ? <Podium scores={d.scores} title="Partie terminée" /> : <><h3>Dessin à deviner</h3><p className="muted">Chaque personne dessine un mot, les autres le devinent. {d.rounds} manches, 80 secondes par dessin.</p></>}
              <div className="act-faces">{d.players.map((p) => <span key={p} title={nameOf(p)}><Avatar user={getUser(p)} size={44} />{nameOf(p)}</span>)}</div>
              <div className="row center">
                {plays ? <button onClick={() => act('leave')}>Ne plus jouer</button> : <button className="primary" disabled={d.players.length >= 12} onClick={() => act('join')}>Jouer</button>}
                {plays && <button className="primary" disabled={d.players.length < 2} onClick={() => act('begin')}>{d.phase === 'end' ? 'Rejouer' : 'Commencer'}</button>}
              </div>
              {d.players.length < 2 && <small className="muted">Il faut au moins deux personnes.</small>}
            </>
          ) : (
            <>
              <Canvas key={`${d.round}:${d.drawer}`} light readOnly={!drawing || d.phase !== 'play'} />
              <div className="draw-top">
                <span>{drawing ? 'À vous de dessiner' : `${nameOf(d.drawer ?? 0)} dessine`}</span>
                <b className={d.word ? 'word' : ''} aria-label={d.word ?? `Mot de ${d.hint.length} lettres`}>{d.word ?? [...d.hint].map((c) => (c === ' ' ? '\u2003' : c)).join(' ')}</b>
                <b>{d.phase === 'play' ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : `Suite dans ${left} s`}</b>
              </div>
            </>
          )}
        </div>
        {people}
      </div>
      <Side first="Réponses">
        <div className="act-list">
          {d.guesses.map((g, i) => (g.p ? <div key={i} className="act-it ok"><Ic n="check" /><b>{nameOf(g.by)} a trouvé (+{g.p})</b></div> : <Line key={i} by={g.by}>{g.t}</Line>))}
          {!d.guesses.length && <p className="hint">{lobby ? 'Les réponses s’affichent ici.' : 'Aucune réponse pour le moment.'}</p>}
          <div ref={end} />
        </div>
        {!lobby && !plays && <div className="act-add"><button className="grow" disabled={d.players.length >= 12} onClick={() => act('join')}>Rejoindre la partie</button></div>}
        {plays && !lobby && (
          <form className="act-add" onSubmit={(e) => { e.preventDefault(); if (t.trim()) act('guess', { t }); setT(''); }}>
            <input value={t} maxLength={60} disabled={!canGuess} placeholder={drawing ? 'Vous dessinez' : d.found.includes(me) ? 'Mot trouvé' : 'Votre réponse'} aria-label="Votre réponse" onChange={(e) => setT(e.target.value)} />
            <button className="small primary" disabled={!canGuess || !t.trim()}>Proposer</button>
          </form>
        )}
      </Side>
    </div>
  );
}

// ------------------------------------------------------------------ Quiz

function Quiz({ people }: { people: ReactNode }) {
  const d = useAct((s) => s.act)!.data as { phase: string; title: string; author: number | null; i: number; n: number; deadline: number; scores: Record<string, number>; q: string | null; a: string[] | null; c: number | null; mine: number | null; answered: number[] };
  const left = useLeft(d.deadline);
  const reveal = d.phase === 'reveal';
  const wait = d.phase === 'lobby' || d.phase === 'end';
  return (
    <div className="act">
      <div className="act-main">
        <Head kind="quiz" extra={!wait && <span className="badge">Question {d.i + 1} sur {d.n}</span>} />
        <div className={`act-stage ${wait ? 'act-lobby' : 'quiz'}`}>
          {wait ? (
            <>
              {d.phase === 'end' ? <Podium scores={d.scores} title={d.title} /> : <><h3 translate="no">{d.title}</h3><p className="muted">{d.n} question{d.n > 1 ? 's' : ''}, 20 secondes chacune. Plus vous répondez vite, plus vous marquez de points.</p></>}
              <button className="primary" onClick={() => act('begin')}>{d.phase === 'end' ? 'Rejouer' : 'Commencer'}</button>
            </>
          ) : (
            <>
              <h3 translate="no">{d.q}</h3>
              <div className="quiz-a">
                {d.a?.map((x, i) => (
                  <button key={i} className={`${reveal && d.c === i ? 'good' : ''} ${d.mine === i ? 'mine' : ''} ${reveal && d.mine === i && d.c !== i ? 'bad' : ''}`} disabled={reveal || d.mine != null} aria-pressed={d.mine === i} onClick={() => act('answer', { c: i })}>
                    {x}{reveal && d.c === i && <Ic n="check" />}{reveal && d.mine === i && d.c !== i && <Ic n="x" />}
                  </button>
                ))}
              </div>
              <p className="muted" role="status">
                {reveal ? `${d.mine == null ? 'Pas de réponse.' : d.mine === d.c ? 'Bonne réponse.' : 'Mauvaise réponse.'} ${d.i + 1 < d.n ? 'Question suivante' : 'Résultats'} dans ${left} s` : d.mine != null ? `Réponse enregistrée. ${left} s` : `${left} s`}
              </p>
            </>
          )}
        </div>
        {people}
      </div>
      <Side first="Questions">
        <div className="act-list act-about">
          <b translate="no">{d.title}</b>
          <span className="muted">{d.n} question{d.n > 1 ? 's' : ''} {d.author ? `écrite${d.n > 1 ? 's' : ''} par ${nameOf(d.author)}` : `fournie${d.n > 1 ? 's' : ''} par Zouplin`}.</span>
          <span className="muted">Chaque personne peut créer son quiz et le garder pour une prochaine fois.</span>
          <button onClick={() => openModal('quizzes', { manage: true })}><Ic n="edit" /> Mes quiz</button>
        </div>
      </Side>
    </div>
  );
}

// ------------------------------------------------------------------ Écran complet

export function ActivityStage() {
  const a = useAct((s) => s.act);
  const v = useVoice();
  const states = useStore((s) => (a ? s.voiceStates[a.channel_id] ?? EMPTY_ARR : EMPTY_ARR));
  if (!a) return null;
  const scores = (a.kind === 'draw' || a.kind === 'quiz' || a.kind === 'bac') && a.data.phase !== 'lobby' ? (a.data.scores as Record<string, number>) : null;
  const done: number[] = a.kind === 'quiz' && a.data.phase === 'play' ? a.data.answered : [];
  const people = (
    <div className="act-people">
      {states.map((p) => (
        <div key={p.user_id} className={`act-p ${v.speaking[p.user_id] ? 's' : ''}`}>
          <Avatar user={getUser(p.user_id)} size={26} /><span translate="no">{nameOf(p.user_id)}</span>
          {scores && <b>{scores[p.user_id] ?? 0}</b>}
          {done.includes(p.user_id) && <Ic n="check" />}{p.state?.muted && <Ic n="micOff" />}
        </div>
      ))}
    </div>
  );
  switch (a.kind) {
    case 'watch': case 'listen': return <Media people={people} />;
    case 'board': return <Board people={people} />;
    case 'connect4': case 'tictactoe': return <Duel people={people} />;
    case 'battleship': return <Battle people={people} head={<Head kind="battleship" />} />;
    case 'chess': return <Chess people={people} head={<Head kind="chess" />} />;
    case 'bac': return <Bac people={people} head={<Head kind="bac" />} />;
    case 'werewolf': return <Wolf people={people} head={<Head kind="werewolf" />} />;
    case 'draw': return <Draw people={people} />;
    default: return <Quiz people={people} />;
  }
}
