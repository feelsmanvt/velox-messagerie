// Avis sur les serveurs : note, liste, avis à laisser, réponse de l'équipe. Utilisé aussi par la page publique.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { closeModal, displayName, openModal, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { can } from '../lib/staff';
import { Avatar, Modal, Spinner } from './ui';
import { loc, t } from '../lib/i18n';

const LABELS = ['', 'Décevant', 'Moyen', 'Correct', 'Bien', 'Excellent'];
const note = (n: number) => Number(n).toLocaleString(loc(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const count = (n: number) => `${n.toLocaleString(loc())} avis`;

export function Stars({ n }: { n: number }) {
  return <span className="stars" role="img" aria-label={`${n} sur 5`}>{[1, 2, 3, 4, 5].map((i) => <Ic key={i} n="star" className={i <= Math.round(n) ? 'on' : ''} />)}</span>;
}

/** « ★ 4,6 », ou « Nouveau » tant qu'il y a moins de 5 avis. */
export function RatingTag({ rating }: { rating?: { avg: number | null; count: number } | null }) {
  if (!rating) return null;
  return rating.avg == null ? <span className="rating-tag">Nouveau</span> : <span className="rating-tag" title={count(rating.count)}><Ic n="star" className="on" /> {note(rating.avg)}</span>;
}

export function RatingSummary({ s, bars }: { s: any; bars?: boolean }) {
  const max = Math.max(1, s.count);
  return (
    <div className="rating">
      <div className="rating-head">
        {s.avg == null ? <b className="rating-new">Nouveau</b> : <b>{note(s.avg)}</b>}
        <span>{s.avg != null && <Stars n={s.avg} />}<small>{s.count ? count(s.count) : "Aucun avis pour l'instant"}{s.avg == null && s.count > 0 ? ' · note affichée à partir de 5' : ''}</small></span>
      </div>
      {bars && s.count > 0 && s.dist.map((n: number, i: number) => (
        <div key={i} className="rating-bar" title={count(n)}><span>{5 - i}</span><i><i style={{ width: `${(n / max) * 100}%` }} /></i></div>
      ))}
    </div>
  );
}

/** Page publique : pas d'identifiant, la couleur de la photo vient du pseudo. */
const tint = (name: string) => -[...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7);

function ago(at: string) {
  const d = Math.floor((Date.now() - new Date(at).getTime()) / 86400_000);
  if (d < 1) return "aujourd'hui";
  if (d < 7) return `il y a ${d} jour${d > 1 ? 's' : ''}`;
  const x = new Date(at);
  return x.toLocaleDateString(loc(), { day: 'numeric', month: 'long', ...(x.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}) });
}

/** `path` : route de la liste. `manage` : l'équipe du serveur peut répondre et signaler. */
export function ReviewList({ path, manage, reload = 0, onSummary }: { path: string; manage?: boolean; reload?: number; onSummary?: (s: any) => void }) {
  const [sort, setSort] = useState('recent');
  const [d, setD] = useState<{ items: any[]; more: boolean } | null>(null);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  const [edit, setEdit] = useState<{ id: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    api(`${path}?sort=${sort}`).then((r) => { if (on) { setD(r); onSummary?.(r.summary); } }, (e) => on && setError(e.message));
    return () => { on = false; };
  }, [path, sort, reload, again]);
  if (error) return <p className="hint">{error}</p>;
  if (!d) return <Spinner />;
  const more = async () => {
    setBusy(true);
    try {
      const r = await api(`${path}?sort=${sort}&offset=${d.items.length}`);
      setD({ more: r.more, items: [...d.items, ...r.items.filter((x: any) => !d.items.some((y) => y.id === x.id))] });
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const run = async (p: Promise<any>, ok: string) => {
    setBusy(true);
    try { await p; toast(ok); setEdit(null); setAgain((n) => n + 1); } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <div className="review-list">
      <div className="review-top"><h2>Avis des membres</h2>
        <select aria-label="Trier les avis" value={sort} onChange={(e) => setSort(e.target.value)}><option value="recent">Les plus récents</option><option value="best">Les meilleures notes</option><option value="worst">Les moins bonnes notes</option></select>
      </div>
      {!d.items.length && <p className="hint">Aucun avis pour l'instant.</p>}
      {d.items.map((r) => (
        <article key={r.id} className="review">
          <header>
            <Avatar user={r.user.id ? r.user : { ...r.user, id: tint(r.user.username) }} size={34} />
            <div><b translate="no">{displayName(r.user)}</b><small>Membre depuis {new Date(r.since).toLocaleDateString(loc(), { month: 'long', year: 'numeric' })}</small></div>
            <div className="review-note"><Stars n={r.stars} /><small>{ago(r.at)}</small></div>
          </header>
          {r.content && <p translate="no">{r.content}</p>}
          {edit?.id === r.id ? (
            <div className="review-edit">
              <textarea autoFocus rows={3} maxLength={1000} aria-label="Réponse de l'équipe" value={edit!.text} onChange={(e) => setEdit({ id: r.id, text: e.target.value })} />
              <div className="row end"><button onClick={() => setEdit(null)}>Annuler</button><button className="primary" disabled={busy || (!edit!.text.trim() && !r.reply)} onClick={() => void run(api(`/reviews/${r.id}/reply`, { method: 'PUT', body: { text: edit!.text } }), edit!.text.trim() ? 'Réponse publiée' : 'Réponse retirée')}>{edit!.text.trim() || !r.reply ? 'Répondre' : 'Retirer la réponse'}</button></div>
            </div>
          ) : r.reply && <div className="review-reply"><b>Réponse de l'équipe</b><p>{r.reply}</p></div>}
          {manage && edit?.id !== r.id && (
            <div className="row">
              <button onClick={() => setEdit({ id: r.id, text: r.reply ?? '' })}><Ic n="reply" /> {r.reply ? 'Modifier la réponse' : 'Répondre'}</button>
              <button onClick={() => openModal('report', { targetType: 'review', targetId: r.id })}><Ic n="flag" /> Signaler</button>
              {can('reviews') && <button className="danger" disabled={busy} onClick={async () => { if (await uiConfirm('Retirer cet avis ? Son auteur est prévenu et ne pourra pas en publier un autre sur ce serveur.')) void run(api(`/reviews/${r.id}`, { method: 'DELETE' }), 'Avis retiré'); }}>Retirer (équipe Zouplin)</button>}
            </div>
          )}
        </article>
      ))}
      {d.more && <button disabled={busy} onClick={() => void more()}>Voir plus d'avis</button>}
    </div>
  );
}

/** Paramètres du serveur → Avis. */
export function ReviewsTab({ serverId }: { serverId: number }) {
  const [s, setS] = useState<any>(null);
  return (
    <div className="col">
      <p className="hint">Les membres peuvent donner leur avis après 7 jours dans le serveur. Vous pouvez y répondre ou le signaler à l'équipe Zouplin, mais pas le supprimer.</p>
      {s && <RatingSummary s={s} bars />}
      <ReviewList path={`/servers/${serverId}/reviews`} manage onSummary={setS} />
    </div>
  );
}

/** Menu du serveur → Avis : la liste, puis « Donner mon avis ». */
export function ReviewsModal({ serverId }: { serverId: number }) {
  const name = useStore((s) => s.servers[serverId]?.server.name ?? '');
  const [s, setS] = useState<any>(null);
  const [mine, setMine] = useState<any>(null);
  useEffect(() => void api(`/servers/${serverId}/review`).then(setMine, () => {}), [serverId]);
  return (
    <Modal title={`Avis sur ${name}`} wide footer={mine && (mine.can || mine.review
      ? <button className="primary grow" onClick={() => openModal('review', { serverId })}>{mine.review ? 'Modifier mon avis' : 'Donner mon avis'}</button>
      : <span translate="no" className="hint grow">{mine.reason}</span>)}>
      <div className="col reviews-modal">
        {s && <RatingSummary s={s} />}
        <ReviewList path={`/servers/${serverId}/reviews`} onSummary={setS} />
      </div>
    </Modal>
  );
}

export function ReviewModal({ serverId }: { serverId: number }) {
  const name = useStore((s) => s.servers[serverId]?.server.name ?? '');
  const [d, setD] = useState<any>(null);
  const [stars, setStars] = useState(0);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => void api(`/servers/${serverId}/review`).then((r) => { setD(r); setStars(r.review?.stars ?? 0); setText(r.review?.content ?? ''); }, (e) => { toast(e.message, 'error'); closeModal(); }), [serverId]);
  const back = () => openModal('reviews', { serverId });
  const run = async (p: Promise<any>, ok: string) => {
    setBusy(true);
    try { await p; toast(ok); back(); } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  if (!d) return <Modal title={`Votre avis sur ${name}`}><Spinner /></Modal>;
  return (
    <Modal title={`Votre avis sur ${name}`} footer={<>
      {d.review && <button disabled={busy} onClick={() => void run(api(`/servers/${serverId}/review`, { method: 'DELETE' }), 'Avis retiré')}>Retirer mon avis</button>}
      <span className="grow" />
      <button onClick={back}>Annuler</button>
      <button className="primary" disabled={busy || !d.can || !stars} onClick={() => void run(api(`/servers/${serverId}/review`, { method: 'PUT', body: { stars, content: text } }), 'Merci pour votre avis !')}>Publier</button>
    </>}>
      <div className="star-pick" role="radiogroup" aria-label="Note">
        {[1, 2, 3, 4, 5].map((i) => <button key={i} role="radio" aria-checked={stars === i} aria-label={`${i} sur 5, ${t(LABELS[i])}`} onClick={() => setStars(i)}><Ic n="star" className={i <= stars ? 'on' : ''} /></button>)}
        <small>{LABELS[stars] || 'Choisissez une note'}</small>
      </div>
      <label>Commentaire<textarea rows={4} maxLength={1000} placeholder="Facultatif" value={text} onChange={(e) => setText(e.target.value)} /></label>
      {!d.can && <p translate="no" className="hint">{d.reason}</p>}
      <p className="hint">Votre pseudo est affiché avec l'avis. L'équipe du serveur peut y répondre ou le signaler, mais pas le supprimer.</p>
    </Modal>
  );
}
