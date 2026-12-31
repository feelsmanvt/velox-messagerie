// Planning de révision d'un salon de cartes : la date d'examen, les cartes du jour et les jours qui viennent.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { loc } from '../lib/i18n';
import { closeModal, openModal, toast } from '../lib/store';
import { Ic } from './Icon';
import { Modal } from './ui';

const fail = (e: any) => toast(e.message, 'error');
const at = (d: string) => new Date(`${d}T12:00:00`);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const date = (d: string, o: Intl.DateTimeFormatOptions) => at(d).toLocaleDateString(loc(), o);

export function ExamBox({ channelId, decks, onStudy }: { channelId: number; decks: any[]; onStudy: () => void }) {
  const [p, setP] = useState<any>(undefined);
  useEffect(() => {
    const load = () => void api(`/channels/${channelId}/exam`).then(setP, () => setP(null));
    load();
    window.addEventListener('velox:exam', load);
    return () => window.removeEventListener('velox:exam', load);
  }, [channelId, decks]);
  if (p === undefined || !decks.length) return null;
  const edit = () => openModal('exam', { channelId, decks, plan: p });
  if (!p) return <div className="vx-line"><Ic n="calendar" /><span><b>Un examen approche ?</b><small>Donnez la date : Zouplin répartit les cartes jour par jour.</small></span><button onClick={edit}>Préparer un examen</button></div>;
  const over = p.days_left <= 0;
  return (
    <section className="exam-box">
      <div className="row"><span className="grow"><b translate="no" className="exam-title">{p.title}</b><small className="muted"><span className="no-i18n">{date(p.exam_on, { weekday: 'long', day: 'numeric', month: 'long' })}</span> · <span>{over ? (p.days_left ? 'examen passé' : "c'est aujourd'hui") : p.days_left === 1 ? 'demain' : `dans ${p.days_left} jours`}</span></small></span><button onClick={edit}><Ic n="edit" /> Modifier</button></div>
      <div className="inv-tiles"><div><b className="no-i18n">{p.cards ? Math.round((p.known / p.cards) * 100) : 0} %</b><small>des cartes connues</small></div><div><b>{p.today}</b><small>{p.today === 1 ? "carte à revoir aujourd'hui" : "cartes à revoir aujourd'hui"}</small></div><div><b className="no-i18n">{p.minutes} min</b><small>par jour environ</small></div></div>
      {!over && <><b>Les prochains jours</b>
        <div className="exam-days">{p.next.map((d: any) => <div key={d.day} data-off={d.off || undefined}><small className="no-i18n">{date(d.day, { weekday: 'short', day: 'numeric' })}</small><b>{d.cards}</b><small>{d.off ? 'repos' : d.cards > 1 ? 'cartes' : 'carte'}</small></div>)}</div>
        <small className="hint">Un jour manqué ? Zouplin répartit tout seul les cartes sur les jours qui restent.</small>
        {p.today > 0 ? <button className="primary big" onClick={onStudy}>{p.today > 1 ? `Réviser les ${p.today} cartes` : 'Réviser la carte'}</button> : <small className="exam-ok"><Ic n="check" /> {p.done_today ? "C'est fait pour aujourd'hui." : "Rien à revoir aujourd'hui."}</small>}</>}
    </section>
  );
}

export function ExamEdit({ channelId, decks, plan }: { channelId: number; decks: any[]; plan: any }) {
  const [title, setTitle] = useState(plan?.title ?? '');
  const [on, setOn] = useState(plan?.exam_on ?? '');
  const [pick, setPick] = useState<number[]>(plan?.decks ?? []);
  const [off, setOff] = useState<string[]>(plan?.off_days ?? []);
  const [busy, setBusy] = useState(false);
  const min = new Date(); min.setDate(min.getDate() + 1);
  const done = () => { window.dispatchEvent(new Event('velox:exam')); closeModal(); };
  const save = async () => {
    setBusy(true);
    await api(`/channels/${channelId}/exam`, { method: 'PUT', body: { title, exam_on: on, decks: pick, off_days: off } }).then(done, fail);
    setBusy(false);
  };
  return (
    <Modal title="Préparer un examen" footer={<>{plan && <button className="danger" onClick={async () => { if (await uiConfirm('Supprimer cet examen ? Votre progression sur les cartes est gardée.', { danger: true, ok: 'Supprimer' })) void api(`/channels/${channelId}/exam`, { method: 'DELETE' }).then(done, fail); }}>Supprimer</button>}<span className="grow" /><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !title.trim() || !on} onClick={() => void save()}>Enregistrer</button></>}>
      <div className="vx-two"><label>Examen<input autoFocus maxLength={80} value={title} placeholder="Histoire de la photo" onChange={(e) => setTitle(e.target.value)} /></label><label>Date<input type="date" min={iso(min)} value={on} onChange={(e) => setOn(e.target.value)} /></label></div>
      <b>Paquets à réviser</b>
      <label className="check"><input type="checkbox" checked={!pick.length} onChange={() => setPick([])} /> Tous les paquets du salon</label>
      {decks.map((k) => <label key={k.id} className="check"><input type="checkbox" checked={pick.includes(k.id)} onChange={(e) => setPick(e.target.checked ? [...pick, k.id] : pick.filter((x) => x !== k.id))} /> <span className="no-i18n">{k.name}</span></label>)}
      <b>Jours sans révision</b>
      <div className="vx-chips">{[...off].sort().map((d) => <button key={d} className="on" title="Retirer" onClick={() => setOff(off.filter((x) => x !== d))}><span className="no-i18n">{date(d, { weekday: 'short', day: 'numeric', month: 'short' })}</span> <Ic n="x" /></button>)}</div>
      <label>Ajouter un jour<input type="date" min={iso(new Date())} max={on || undefined} value="" onChange={(e) => { const v = e.target.value; if (v && !off.includes(v)) setOff([...off, v]); }} /></label>
      <small className="hint">Ce planning n'est visible que par vous.</small>
    </Modal>
  );
}
