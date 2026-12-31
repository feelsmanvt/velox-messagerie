// Salon de révision : paquets de cartes et séance (retourner, puis Raté / Difficile / Bien / Facile).
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { closeModal, openModal, toast, useStore } from '../lib/store';
import { ExamBox } from './Exam';
import { Ic } from './Icon';
import { Empty, Modal, Spinner } from './ui';

const fail = (e: any) => toast(e.message, 'error');
type Card = { id: number; front: string; back: string; due: boolean; next: number[] };
const GRADES = ['Raté', 'Difficile', 'Bien', 'Facile'];
const delay = (d: number) => (d < 0.5 ? 'dans 1 min' : d === 1 ? 'demain' : d < 60 ? `dans ${d} jours` : `dans ${Math.round(d / 30)} mois`);

export function DecksView({ serverId, channelId }: { serverId: number; channelId: number }) {
  const channel = useStore((s) => s.servers[serverId]?.channels.find((c) => c.id === channelId));
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ id: number; all: boolean; exam?: boolean } | null>(null);
  const load = useCallback(() => void api(`/channels/${channelId}/decks`).then((x) => { setD(x); setError(''); }, (e: any) => setError(e.message)), [channelId]);
  useEffect(() => {
    load();
    const on = (e: Event) => { if ((e as CustomEvent).detail.channel_id === channelId) load(); };
    window.addEventListener('velox:decks', on);
    return () => window.removeEventListener('velox:decks', on);
  }, [channelId, load]);
  return (
    <div className="decks">
      <header className="chat-head">{open && <button className="icon-btn" aria-label="Retour aux paquets" onClick={() => { setOpen(null); load(); }}><Ic n="back" /></button>}<b><Ic n="layers" /> <span className="no-i18n">{channel?.name}</span></b></header>
      <div className="decks-body">
        {error ? <Empty icon={<Ic n="alert" />} title={error} /> : !d ? <Spinner /> : open ? <Study key={open.id + String(open.all)} {...open} onEnd={() => { setOpen(null); load(); }} /> : <>
          <div className="row"><h3 className="grow">Paquets du salon</h3>{d.create && <button className="primary" onClick={() => openModal('deckEdit', { channelId })}><Ic n="plus" /> Nouveau paquet</button>}</div>
          <ExamBox channelId={channelId} decks={d.decks} onStudy={() => setOpen({ id: channelId, all: false, exam: true })} />
          {!d.decks.length && <Empty icon={<Ic n="layers" />} title="Aucun paquet pour le moment">{d.create ? 'Créez un paquet : une question d’un côté, la réponse de l’autre.' : ''}</Empty>}
          {d.decks.map((k: any) => {
            const p = k.cards ? Math.round((k.known / k.cards) * 100) : 0;
            return (
              <div key={k.id} className="vx-line deck-line"><Ic n="layers" /><span><b className="no-i18n">{k.name}</b><small>{k.cards} carte{k.cards > 1 ? 's' : ''} · {k.due ? `${k.due} à revoir aujourd'hui` : "rien aujourd'hui"}</small></span>
                <span className="deck-progress" title="Cartes sues"><span className="inv-bar"><i style={{ width: `${p}%` }} /></span><small>{p} %</small></span>
                {k.edit && <button className="icon-btn" aria-label={`Modifier ${k.name}`} onClick={() => openModal('deckEdit', { channelId, id: k.id })}><Ic n="edit" /></button>}
                <button className={k.due ? 'primary' : ''} onClick={() => setOpen({ id: k.id, all: !k.due })}>{k.due ? 'Réviser' : 'Parcourir'}</button></div>
            );
          })}
          <small className="hint">Une carte ratée revient plus vite, une carte sue revient plus tard. Votre progression n'est visible que par vous.</small>
        </>}
      </div>
    </div>
  );
}

function Study({ id, all, exam, onEnd }: { id: number; all: boolean; /** Cartes du jour d'un examen : `id` est le salon. */ exam?: boolean; onEnd: () => void }) {
  const [name, setName] = useState('');
  const [cards, setCards] = useState<Card[] | null>(null);
  const [total, setTotal] = useState(0);
  const [done, setDone] = useState(0);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api(exam ? `/channels/${id}/exam/study` : `/decks/${id}`).then((d) => { const l = d.cards.filter((c: Card) => all || c.due); setName(d.name); setCards(l); setTotal(l.length); }, (e: any) => { fail(e); onEnd(); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const card = cards?.[0];
  const grade = async (g: number) => {
    if (!card || busy) return;
    if (all) { setCards(cards!.slice(1)); setDone(done + 1); setShown(false); return; }
    setBusy(true);
    try {
      await api(`/deck-cards/${card.id}/review`, { body: { grade: g } });
      // Une carte ratée revient à la fin de la séance.
      setCards(g === 0 ? [...cards!.slice(1), { ...card, next: [card.next[0], 1, 3, 7] }] : cards!.slice(1));
      if (g > 0) setDone(done + 1);
      setShown(false);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, button, [role=dialog]')) return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (all && shown) void grade(2); else setShown(true); } else if (shown && !all && /^[1-4]$/.test(e.key)) void grade(+e.key - 1);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });
  if (!cards) return <Spinner />;
  if (!card) return <Empty icon={<Ic n="check" />} title={total ? 'Séance terminée' : 'Rien à revoir'}><p>{total ? `${total} carte${total > 1 ? 's' : ''} ${all ? 'parcourue' : 'revue'}${total > 1 ? 's' : ''}.` : 'Revenez demain.'}</p><button className="primary" onClick={onEnd}>Retour aux paquets</button></Empty>;
  return (
    <div className="study">
      <div className="row"><span className="grow muted no-i18n">{name}</span><b>{Math.min(done + 1, total)} sur {total}</b></div>
      <div className="inv-bar"><i style={{ width: `${(done / total) * 100}%` }} /></div>
      <button className="study-card" onClick={() => setShown(true)} aria-live="polite">
        <span className={shown ? 'study-q small' : 'study-q'}>{card.front}</span>{shown ? <b className="study-a">{card.back}</b> : <small>Touchez la carte pour la retourner</small>}
      </button>
      {!shown ? <button className="primary big" onClick={() => setShown(true)}>Voir la réponse</button> : all ? <button className="primary big" onClick={() => void grade(2)}>Carte suivante</button>
        : <div className="study-grades">{GRADES.map((g, i) => <button key={g} className={i === 2 ? 'primary' : ''} disabled={busy} onClick={() => void grade(i)}><b>{g}</b><small>{delay(card.next[i])}</small></button>)}</div>}
    </div>
  );
}

/** Écrire un paquet : une carte par ligne de deux champs, ou un collage « question ; réponse ». */
export function DeckEdit({ channelId, id }: { channelId: number; id?: number }) {
  const [name, setName] = useState('');
  const [cards, setCards] = useState<{ id?: number; front: string; back: string }[] | null>(id ? null : [{ front: '', back: '' }]);
  const [bulk, setBulk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (id) void api(`/decks/${id}`).then((d) => { setName(d.name); setCards(d.cards); }, (e: any) => { fail(e); closeModal(); }); }, [id]);
  if (!cards) return <Modal title="Modifier le paquet"><Spinner /></Modal>;
  const set = (i: number, p: any) => setCards(cards.map((c, x) => (x === i ? { ...c, ...p } : c)));
  const good = cards.filter((c) => c.front.trim() && c.back.trim());
  const half = cards.filter((c) => !!c.front.trim() !== !!c.back.trim()).length;
  const save = async () => {
    setBusy(true);
    const body = { name, cards: good.map((c) => ({ id: c.id, front: c.front, back: c.back })) };
    await api(id ? `/decks/${id}` : `/channels/${channelId}/decks`, { method: id ? 'PUT' : 'POST', body }).then(() => { closeModal(); toast('Paquet enregistré'); }, fail);
    setBusy(false);
  };
  const add = () => {
    const l = (bulk ?? '').split('\n').map((x) => x.split(/\t|;/)).filter((x) => x[0]?.trim() && x.slice(1).join(';').trim()).map((x) => ({ front: x[0].trim().slice(0, 500), back: x.slice(1).join(';').trim().slice(0, 1000) }));
    if (!l.length) return toast('Écrivez une carte par ligne : question ; réponse', 'error');
    setCards([...cards.filter((c) => c.front.trim() || c.back.trim()), ...l].slice(0, 500));
    setBulk(null);
  };
  return (
    <Modal title={id ? 'Modifier le paquet' : 'Nouveau paquet'} wide footer={<>
      {id && <button className="danger" onClick={async () => { if (await uiConfirm(`Supprimer « ${name} » et la progression de tout le monde ?`, { ok: 'Supprimer', danger: true })) await api(`/decks/${id}`, { method: 'DELETE' }).then(closeModal, fail); }}>Supprimer</button>}
      <span className="grow" /><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !name.trim() || !good.length || half > 0} onClick={() => void save()}>Enregistrer {good.length} carte{good.length > 1 ? 's' : ''}</button></>}>
      <label>Nom du paquet<input autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
      {cards.map((c, i) => (
        <div key={c.id ?? 'n' + i} className="deck-row"><textarea rows={2} maxLength={500} placeholder="Question" aria-label={`Question ${i + 1}`} value={c.front} onChange={(e) => set(i, { front: e.target.value })} /><textarea rows={2} maxLength={1000} placeholder="Réponse" aria-label={`Réponse ${i + 1}`} value={c.back} onChange={(e) => set(i, { back: e.target.value })} />
          <button className="icon-btn" aria-label={`Supprimer la carte ${i + 1}`} onClick={() => setCards(cards.filter((_, x) => x !== i))}><Ic n="trash" /></button></div>
      ))}
      <div className="row wrap"><button disabled={cards.length >= 500} onClick={() => setCards([...cards, { front: '', back: '' }])}><Ic n="plus" /> Ajouter une carte</button><button onClick={() => setBulk(bulk == null ? '' : null)}>Coller une liste</button>{half > 0 && <small className="hint">Une carte n'a pas sa question ou sa réponse.</small>}</div>
      {bulk != null && <div className="col"><textarea rows={5} aria-label="Liste à coller" placeholder={'Capitale du Portugal ; Lisbonne\nCapitale du Japon ; Tokyo'} value={bulk} onChange={(e) => setBulk(e.target.value)} /><button onClick={add}>Ajouter ces cartes</button></div>}
    </Modal>
  );
}
