// Organisation d'un appel : salle d'attente, tour de parole, petits groupes, autre appareil, réglages.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { BACKGROUNDS, canBlur, dressCamera, myImage, savedBg, saveBg, scene, setMyImage, type Bg, type Dressed } from '../lib/blur';
import { uiPrompt } from '../lib/dialog';
import { admit, floorSend, useFloor } from '../lib/floor';
import { f, t } from '../lib/i18n';
import { closeModal, displayName, EMPTY_ARR, getUser, hasPerm, navigate, openModal, PERMS, refreshServer, S, toast, useStore } from '../lib/store';
import { leaveVoice, setBackground, takeCall, useVoice } from '../lib/voice';
import { Ic } from './Icon';
import { ago } from './Moderation';
import { Avatar, Modal, Toggle, useOutsideClose } from './ui';

const nameOf = (id: number) => displayName(getUser(id));
const meId = () => S().me?.id ?? 0;
const fail = (e: any) => toast(e.message, 'error');
const spOf = (ch: number | null) => Object.values(S().servers).find((sp) => sp.channels.some((c) => c.id === ch));
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Secondes restantes jusqu'à une heure du serveur. */
function useLeft(until: number) {
  const skew = useFloor((s) => s.skew);
  const [, tick] = useState(0);
  useEffect(() => { const i = window.setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(i); }, []);
  return Math.max(0, Math.ceil((until - Date.now() - skew) / 1000));
}

// ------------------------------------------------------------------ Bouton « Organiser l'appel »

export function FloorMenu({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClose(ref, true, onClose);
  const ch = useVoice((v) => v.channelId);
  const turn = useFloor((s) => !!s.turn), groups = useFloor((s) => !!s.groups);
  const isVoice = spOf(ch)?.channels.find((c) => c.id === ch)?.kind === 'voice';
  const row = (icon: any, label: string, hint: string, go: () => void) => <button key={label} onClick={() => { onClose(); go(); }}><Ic n={icon} /><span><b>{label}</b><small>{hint}</small></span></button>;
  return (
    <div className="menu-act" ref={ref} role="dialog" aria-label="Organiser l'appel">
      <b>Organiser l'appel</b>
      <div className="menu-act-grid">
        {row('timer', 'Tour de parole', turn ? 'En cours' : 'Chacun parle à son tour', () => { if (!turn) floorSend('VOICE_TURN', 'open'); useFloor.setState({ panel: 'turn' }); })}
        {isVoice && row('users', 'Petits groupes', groups ? 'En cours' : 'Discuter à part, puis se retrouver', () => useFloor.setState({ panel: 'groups' }))}
        {row('switch', 'Autre appareil', "Continuer l'appel sur votre téléphone", () => openModal('handoff'))}
        {canBlur() && row('blur', 'Arrière-plan', 'Flouter ou changer le décor', () => openModal('background'))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Salle d'attente

export function WaitingScreen({ channelId }: { channelId: number }) {
  const w = useFloor((s) => s.waiting)!;
  const sp = spOf(channelId);
  const name = sp?.channels.find((c) => c.id === channelId)?.name ?? '';
  const text = sp?.channels.find((c) => c.kind === 'text');
  return (
    <div className="floor-wait" role="status">
      <span className="floor-ic"><Ic n="hourglass" /></span>
      <h3>Vous êtes dans la salle d'attente</h3>
      <p>{w.someone ? "Une personne de l'appel va vous faire entrer." : "Personne ne peut vous faire entrer pour le moment. Vous entrerez dès qu'une personne de l'équipe vous acceptera."}</p>
      <small className="muted">Salon « <span translate="no">{name}</span> ». Vous ne voyez pas et n'entendez pas l'appel, et personne ne vous entend.</small>
      <div className="row center">
        {!w.someone && text && <button onClick={() => navigate({ view: 'server', serverId: sp!.server.id, channelId: text.id })}><Ic n="message" /> Laisser un message</button>}
        <button onClick={() => void leaveVoice()}>Ne plus attendre</button>
      </div>
    </div>
  );
}

export function WaitersPanel() {
  const list = useFloor((s) => s.waiters);
  const skew = useFloor((s) => s.skew);
  useStore((s) => s.users);
  if (!list.length) return null;
  const since = (at: number) => { const m = Math.floor((Date.now() + skew - at) / 60_000); return m < 1 ? "À l'instant" : f('Depuis {0} min', m); };
  return (
    <aside className="floor-waiters" aria-label="Salle d'attente">
      <div className="row"><b className="grow">{list.length === 1 ? '1 personne attend' : `${list.length} personnes attendent`}</b>{list.length > 1 && <button className="small" onClick={() => admit(0, true)}>Tout accepter</button>}</div>
      {list.map((w) => (
        <div key={w.user_id} className="vx-line"><Avatar user={getUser(w.user_id)} size={30} /><span><b translate="no">{nameOf(w.user_id)}</b><small>{since(w.since)}</small></span>
          <button className="icon-btn" title="Refuser" aria-label={f('Refuser {0}', nameOf(w.user_id))} onClick={() => admit(w.user_id, false)}><Ic n="x" /></button>
          <button className="icon-btn floor-yes" title="Accepter" aria-label={f('Accepter {0}', nameOf(w.user_id))} onClick={() => admit(w.user_id, true)}><Ic n="check" /></button></div>
      ))}
    </aside>
  );
}

// ------------------------------------------------------------------ Tour de parole

const useLeads = (host: number, ch: number) => {
  const inside = useStore((s) => (s.voiceStates[ch] ?? EMPTY_ARR).some((p: any) => p.user_id === host));
  const sp = spOf(ch);
  return host === meId() || !inside || (!!sp && hasPerm(sp.server.id, PERMS.MANAGE_CHANNELS, ch));
};
const TIMES: [number, string][] = [[30, '30 secondes'], [60, '1 minute'], [120, '2 minutes'], [180, '3 minutes'], [300, '5 minutes'], [600, '10 minutes']];

export function TurnPanel({ channelId }: { channelId: number }) {
  const turn = useFloor((s) => s.turn);
  const left = useLeft(turn?.until ?? 0);
  const speaking = useVoice((v) => (turn?.current ? v.speaking[turn.current] : false));
  const lead = useLeads(turn?.host ?? 0, channelId);
  if (!turn) return null;
  const me = meId(), cur = turn.current;
  const inIt = cur === me || turn.queue.includes(me);
  const wait = (i: number) => { const s = left + i * turn.secs; return i === 0 ? t('Ensuite') : f('Dans environ {0} min', Math.max(1, Math.round(s / 60))); };
  const send = (a: string, d?: Record<string, unknown>) => floorSend('VOICE_TURN', a, d);
  return (
    <div className="floor-panel turn">
      <div className={`turn-now ${speaking ? 'speaking' : ''}`}>
        {cur ? <><b className={`turn-time ${left <= 10 ? 'late' : ''}`} role="timer">{clock(left)}</b><Avatar user={getUser(cur)} size={96} /><span className="vtile-name">{nameOf(cur)} {cur === me && '(vous)'}</span></>
          : <p className="hint">Personne n'a demandé la parole.</p>}
      </div>
      <div className="turn-side">
        <b>Liste d'attente</b>
        {turn.queue.map((u, i) => <div key={u} className="vx-line"><Avatar user={getUser(u)} size={30} /><span><b translate="no">{nameOf(u)}</b><small>{wait(i)}</small></span>{u === me && <button className="small" onClick={() => send('quit')}>Me retirer</button>}</div>)}
        {!turn.queue.length && <small className="muted">La liste est vide.</small>}
        {!inIt && <button className="primary" onClick={() => send('join')}><Ic n="hand" /> Demander la parole</button>}
        {cur === me && <button onClick={() => send('quit')}><Ic n="check" /> J'ai fini</button>}
        {lead && (
          <div className="floor-card">
            <b>Vous animez</b>
            <label>Temps par personne<select value={turn.secs} onChange={(e) => send('set', { secs: Number(e.target.value) })}>{TIMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <Toggle checked={turn.cut} onChange={(v) => send('set', { cut: v })} label="Couper le micro à la fin" hint="Sinon, un signal prévient seulement." />
            <div className="row wrap"><button disabled={!cur} onClick={() => send('next', { user_id: cur })}><Ic n="skipForward" /> Passer</button><button disabled={!cur} onClick={() => send('more')}>+ 1 minute</button><button onClick={() => send('close')}>Terminer</button></div>
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Petits groupes

export function GroupsPanel({ channelId }: { channelId: number }) {
  const g = useFloor((s) => s.groups);
  const [n, setN] = useState(2);
  const [min, setMin] = useState(15);
  const left = useLeft(g?.until ?? 0);
  const people = useStore((s) => s.voiceStates[channelId] ?? EMPTY_ARR).length;
  const lead = useLeads(g?.host ?? 0, channelId);
  const send = (a: string, d?: Record<string, unknown>) => floorSend('VOICE_GROUPS', a, d);
  const say = async () => { const text = await uiPrompt('Message pour tous les groupes', '', { title: 'Écrire à tous' }); if (text?.trim()) send('say', { text: text.trim() }); };
  const setup = (
    <>
      <label>Nombre de groupes<select value={g ? g.sets.length : n} disabled={!!g} onChange={(e) => setN(Number(e.target.value))}>{[2, 3, 4, 5, 6, 7, 8].map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
      <label>Durée<select value={min} disabled={!!g} onChange={(e) => setMin(Number(e.target.value))}>{[5, 10, 15, 30, 60].map((x) => <option key={x} value={x}>{f('{0} minutes', x)}</option>)}<option value={0}>Sans fin prévue</option></select></label>
    </>
  );
  return (
    <div className="floor-panel groups">
      <div className="row wrap">
        <span className="grow"><b>Petits groupes</b><small className="muted">{!g ? 'Chacun est placé au hasard, puis tout le monde se retrouve.' : g.until ? `Retour de tout le monde dans ${clock(left)}` : 'Sans fin prévue'}</small></span>
        {g && lead && <><button onClick={() => send('shuffle')}><Ic n="sync" /> Mélanger</button><button onClick={() => void say()}><Ic n="message" /> Écrire à tous</button><button className="primary" onClick={() => send('close')}><Ic n="undo" /> Ramener tout le monde</button></>}
        {!g && <button className="icon-btn" title="Fermer" aria-label="Fermer" onClick={() => useFloor.setState({ panel: null })}><Ic n="x" /></button>}
      </div>
      {g && <div className="groups-grid">
        {g.sets.map((s, i) => { const here = s.includes(meId()); return (
          <div key={i} className={`floor-card ${here ? 'on' : ''}`}>
            <div className="row"><b className="grow">Groupe {i + 1}</b><small className="muted">{s.length}</small></div>
            {s.map((u) => <span key={u} className="row"><Avatar user={getUser(u)} size={24} /><span translate="no">{nameOf(u)}</span></span>)}
            {here ? <span className="vx-tag">Vous êtes ici</span> : lead && <button className="small" onClick={() => send('move', { user_id: meId(), i })}>Rejoindre</button>}
          </div>
        ); })}
      </div>}
      {!g && <div className="vx-two">{setup}</div>}
      <small className="muted">Chaque groupe s'entend seulement entre soi. La personne qui a créé les groupes peut passer de l'un à l'autre.</small>
      {!g && <button className="primary" disabled={people < n} onClick={() => send('open', { n, minutes: min })}>Créer les groupes</button>}
      {!g && people < n && <small className="muted">Il faut au moins une personne par groupe.</small>}
    </div>
  );
}

// ------------------------------------------------------------------ Autre appareil

export function HandoffModal() {
  const [list, setList] = useState<any[] | null>(null);
  const [busy, setBusy] = useState('');
  const v = useVoice();
  useEffect(() => {
    const load = () => void api('/me/call-devices').then(setList, fail);
    load();
    const i = window.setInterval(load, 5000);
    return () => clearInterval(i);
  }, []);
  // L'autre appareil a repris l'appel : celui-ci n'y est plus.
  useEffect(() => { if (!v.channelId) closeModal(); }, [v.channelId]);
  const pass = (id: string) => { setBusy(id); void api(`/me/call-devices/${id}`, { body: { muted: v.muted, video: v.video } }).then(() => toast("Acceptez l'appel sur l'autre appareil"), (e) => { setBusy(''); fail(e); }); };
  return (
    <Modal title="Continuer sur un autre appareil">
      <div className="col">
        {list?.map((d) => (
          <div key={d.id} className="vx-line"><Ic n={/android|iphone|téléphone|ipad/i.test(`${d.client} ${d.device}`) ? 'phoneDevice' : 'laptop'} />
            <span><b translate="no">{d.device || d.client || 'Appareil'}</b><small>{d.online ? (d.same_network ? 'En ligne, sur le même réseau' : 'En ligne') : `Vu ${ago(d.last_seen)}`}</small></span>
            {d.online ? <button className="primary" disabled={!!busy} onClick={() => pass(d.id)}>{busy === d.id ? 'En attente…' : "Passer l'appel"}</button> : <button disabled>Indisponible</button>}</div>
        ))}
        {list && !list.length && <p className="hint">Connectez-vous à Zouplin sur votre téléphone ou un autre ordinateur pour y passer vos appels.</p>}
        <small className="muted">L'appel reste ouvert ici jusqu'à ce que l'autre appareil le reprenne.</small>
      </div>
    </Modal>
  );
}

/** Sur l'autre appareil : « Continuer l'appel ici ? » */
export function HandoffScreen() {
  const h = useFloor((s) => s.handoff);
  const [mic, setMic] = useState(true);
  const [cam, setCam] = useState(false);
  useEffect(() => { if (h) { setMic(!h.muted); setCam(h.video); } }, [h]);
  if (!h) return null;
  const sp = spOf(h.channel_id);
  const others = h.users.filter((u) => u !== meId());
  const names = others.slice(0, 3).map(nameOf).join(', ');
  const close = () => useFloor.setState({ handoff: null });
  const go = () => { close(); navigate(sp ? { view: 'server', serverId: sp.server.id, channelId: h.channel_id } : { view: 'home', channelId: h.channel_id }); void takeCall(h, mic, cam); };
  return (
    <div className="floor-handoff" role="dialog" aria-modal="true" aria-label="Continuer l'appel ici ?">
      <div className="floor-handoff-top">
        <Ic n="switch" /><h2>Continuer l'appel ici ?</h2>
        {sp && <p>{f('{0}, dans {1}', sp.channels.find((c) => c.id === h.channel_id)?.name ?? '', sp.server.name)}</p>}
        {!!others.length && <p>{f('avec {0}', names)}</p>}
        <div className="row center">{others.slice(0, 5).map((u) => <Avatar key={u} user={getUser(u)} size={40} />)}</div>
      </div>
      <div className="floor-handoff-end">
        <Toggle checked={mic} onChange={setMic} label="Micro allumé" />
        <Toggle checked={cam} onChange={setCam} label="Caméra" />
        <button className="primary big" onClick={go}>Continuer ici</button>
        <button className="big" onClick={close}>Rester sur l'autre appareil</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Réglages d'un salon vocal

export function VoiceOptionsModal({ serverId, channel }: { serverId: number; channel: any }) {
  const roles = useStore((s) => s.servers[serverId]?.roles ?? EMPTY_ARR).filter((r: any) => !r.is_default);
  const o = channel.voice_options ?? {};
  const [d, setD] = useState({ priority_role: (o.priority_role ?? null) as number | null, priority_level: o.priority_role ? o.priority_level : 20, waiting: !!o.waiting, direct: (o.direct ?? []) as number[] });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await api(`/servers/${serverId}/channels/${channel.id}/voice-options`, { method: 'PUT', body: d }); await refreshServer(serverId); toast('Réglages enregistrés'); closeModal(); } catch (e) { fail(e); setBusy(false); }
  };
  return (
    <Modal title={f('Régler « {0} »', channel.name)} footer={<><button onClick={() => closeModal()}>Annuler</button><button className="primary" disabled={busy} onClick={() => void save()}>Enregistrer</button></>}>
      <div className="col">
        <b>Voix prioritaire</b>
        <Toggle checked={d.priority_role != null} onChange={(v) => setD({ ...d, priority_role: v ? roles[0]?.id ?? null : null })} label="Baisser les autres voix quand un rôle parle" hint={roles.length ? undefined : "Créez d'abord un rôle dans les paramètres du serveur."} />
        {d.priority_role != null && <div className="vx-two">
          <label>Rôle<select translate="no" value={d.priority_role} onChange={(e) => setD({ ...d, priority_role: Number(e.target.value) })}>{roles.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label>Les autres baissent à<select value={d.priority_level} onChange={(e) => setD({ ...d, priority_level: Number(e.target.value) })}>{[0, 10, 20, 35, 50].map((x) => <option key={x} value={x}>{x} %</option>)}</select></label>
        </div>}
        <b>Salle d'attente</b>
        <Toggle checked={d.waiting} onChange={(v) => setD({ ...d, waiting: v })} label="Accepter chaque entrée" hint="Les personnes attendent sans voir ni entendre l'appel." />
        {d.waiting && <><span>Entrent directement</span>
          <div className="vx-chips" role="group" aria-label="Entrent directement">{roles.map((r: any) => { const on = d.direct.includes(r.id); return <button key={r.id} type="button" translate="no" className={on ? 'on' : ''} aria-pressed={on} onClick={() => setD({ ...d, direct: on ? d.direct.filter((x) => x !== r.id) : [...d.direct, r.id].slice(0, 25) })}>{r.name}</button>; })}</div>
          <small className="muted">Les personnes qui gèrent les salons entrent toujours directement. Si personne ne peut accepter, la personne qui attend est prévenue et peut laisser un message.</small></>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Arrière-plan de la caméra

export function BackgroundModal() {
  const [bg, setBg] = useState<Bg>(savedBg());
  const [state, setState] = useState<'load' | 'ok' | 'error'>('load');
  const [, redraw] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const cam = useRef<MediaStream | null>(null);
  const live = useRef<Dressed | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const run = useRef(0);
  const show = async (b: Bg) => {
    const n = ++run.current;
    setBg(b);
    try {
      cam.current ??= await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 360 } } });
      if (n !== run.current) return;
      if (b === 'none') { live.current?.stop(); live.current = null; }
      else if (live.current) await live.current.set(b);
      else {
        setState('load');
        const d = await dressCamera(cam.current, b, () => {});
        if (n !== run.current) return d.stop();
        live.current = d;
      }
      if (video.current) video.current.srcObject = live.current?.stream ?? cam.current;
      setState('ok');
    } catch (e: any) {
      if (n !== run.current) return;
      setState('error');
      toast(e?.name === 'NotAllowedError' ? 'Accès à la caméra refusé' : e?.name === 'NotFoundError' ? 'Aucune caméra détectée' : e?.message || 'Caméra inaccessible', 'error');
    }
  };
  useEffect(() => {
    void show(bg);
    return () => { run.current = -1; live.current?.stop(); cam.current?.getTracks().forEach((x) => x.stop()); };
  }, []);
  const pick = async (fl?: File) => { if (!fl) return; try { await setMyImage(fl); redraw((n) => n + 1); await show('mine'); } catch { toast("Cette image n'a pas pu être ouverte", 'error'); } };
  const apply = () => { void (useVoice.getState().cameraStream ? setBackground(bg) : Promise.resolve(saveBg(bg))); toast(bg === 'none' ? 'Arrière-plan normal' : "Arrière-plan enregistré pour vos appels"); closeModal(); };
  return (
    <Modal title="Arrière-plan" wide footer={<><button onClick={() => closeModal()}>Annuler</button><button className="primary" disabled={state !== 'ok'} onClick={apply}>Appliquer</button></>}>
      <div className="bg-modal">
        <div className="bg-view"><video ref={video} autoPlay playsInline muted className="mirror" />{state === 'load' && <span className="spin"><Ic n="loader" /></span>}<small>Aperçu, pas encore envoyé</small></div>
        <div className="col">
          <div className="bg-grid">
            {BACKGROUNDS.map(([k, l]) => <button key={k} className={bg === k ? 'on' : ''} aria-pressed={bg === k} onClick={() => (k === 'mine' && (!myImage() || bg === 'mine') ? file.current?.click() : void show(k))}><Thumb k={k} />{l}</button>)}
          </div>
          <input ref={file} type="file" hidden accept="image/*" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
          <small className="muted">Calculé sur votre appareil : la vidéo d'origine n'est jamais envoyée. Si l'appareil ralentit, Zouplin passe tout seul au flou léger.</small>
        </div>
      </div>
    </Modal>
  );
}
function Thumb({ k }: { k: Bg }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const img = k === 'mine' ? myImage() : null;
  useEffect(() => { if (k === 'studio' || k === 'lake') void scene(k).then((s) => ref.current?.getContext('2d')?.drawImage(s, 0, 0, 160, 90)); }, [k]);
  return k === 'studio' || k === 'lake' ? <canvas ref={ref} width={160} height={90} /> : img ? <img src={img} alt="" /> : <span><Ic n={k === 'none' ? 'ban' : k === 'mine' ? 'image' : 'blur'} /></span>;
}
