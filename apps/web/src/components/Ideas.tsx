// Boîte à idées et feuille de route : page /idees, lisible sans compte. Relecture par l'équipe Zouplin.
import { useCallback, useEffect, useState } from 'react';
import { api, API_BASE, getToken } from '../lib/api';
import { openExternal } from '../lib/external';
import { displayName, toast } from '../lib/store';
import { can } from '../lib/staff';
import { TemplatesTeam } from './AutoGallery';
import { TranslationsTeam } from './Translations';
import { Ic } from './Icon';
import { VeloxMark } from './ProfileIdCard';
import { Avatar, Empty, fmtDate, Spinner } from './ui';
import { loc, t } from '../lib/i18n';

/** Capture réservée à l'équipe : lue avec le compte, jamais par une adresse publique. */
const fetchBlobUrl = (path: string) => api<Response>(path, { raw: true }).then((r) => r.blob()).then((b) => { const u = URL.createObjectURL(b); setTimeout(() => URL.revokeObjectURL(u), 60_000); return u; });

type Idea = { id: number; title: string; content: string; state: string; reason: string; created_at: string; done_at: string | null; author: string | null; votes: number; comments: number };
type Mine = { voted: number[]; mine: Idea[]; team: boolean; owner: boolean };
export const IDEA_STATES: Record<string, string> = { pending: 'En relecture', open: 'Ouverte', planned: 'Prévu', doing: 'En cours', done: 'Fait', refused: 'Refusée' };
const plural = (n: number, s: string) => `${n.toLocaleString(loc())} ${s}${n > 1 ? 's' : ''}`;
export const isIdeasPage = () => /^\/idees\/?$/.test(location.pathname);
export const openIdeas = () => openExternal(new URL('/idees', API_BASE || location.origin).href);

export default function IdeasPage() {
  const [tab, setTab] = useState<'top' | 'new' | 'roadmap'>(location.hash === '#feuille-de-route' ? 'roadmap' : 'top');
  const [q, setQ] = useState('');
  const [list, setList] = useState<Idea[] | null>(null);
  const [more, setMore] = useState(false);
  const [me, setMe] = useState<Mine | null>(null);
  const [form, setForm] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const logged = !!getToken();
  const mineLoad = useCallback(() => { if (getToken()) api<Mine>('/me/ideas').then(setMe, () => {}); }, []);
  useEffect(mineLoad, [mineLoad]);
  useEffect(() => { document.title = t('Boîte à idées · Zouplin'); }, []);
  const load = useCallback((from = 0) => api<Idea[]>(`/ideas?${new URLSearchParams({ sort: tab, q, before: String(from) })}`).then((l) => { setList((o) => (from ? [...(o ?? []), ...l] : l)); setMore(l.length === 50); setError(''); }, (e) => { setList((o) => o ?? []); setError(e.message); }), [tab, q]);
  useEffect(() => { const t = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(t); }, [load]);
  const needAccount = () => { location.href = '/?inscription'; };
  const vote = async (i: Idea) => {
    if (!logged) return needAccount();
    const on = me?.voted.includes(i.id);
    try {
      const r = await api<{ votes: number }>(`/ideas/${i.id}/vote`, { method: on ? 'DELETE' : 'PUT' });
      setMe((m) => m && { ...m, voted: on ? m.voted.filter((x) => x !== i.id) : [...m.voted, i.id] });
      setList((l) => l?.map((x) => (x.id === i.id ? { ...x, votes: r.votes } : x)) ?? null);
    } catch (e: any) { setError(e.message); }
  };
  const state = async (i: Idea, s: string) => { await api(`/ideas/${i.id}`, { method: 'PATCH', body: { state: s } }).then(() => load(), (e) => setError(e.message)); };
  const row = (i: Idea) => (
    <article key={i.id} className="idea">
      <button className={`idea-vote ${me?.voted.includes(i.id) ? 'primary' : ''}`} aria-pressed={!!me?.voted.includes(i.id)} aria-label={`Voter pour « ${i.title} », ${plural(i.votes, 'vote')}`} onClick={() => void vote(i)}><Ic n="up" /><b>{i.votes}</b></button>
      <div className="idea-text">
        <button className="linklike" aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? null : i.id)}><b translate="no">{i.title}</b></button>
        <small>{i.author ? `Proposée par ${i.author}` : 'Auteur parti'} · {plural(i.comments, 'commentaire')}</small>
        {open === i.id && <>{i.content && <p translate="no">{i.content}</p>}<Comments idea={i.id} logged={logged} team={!!me?.team} /></>}
      </div>
      {me?.owner ? <select aria-label={`État de « ${i.title} »`} value={i.state} onChange={(e) => void state(i, e.target.value)}>{['open', 'planned', 'doing', 'done'].map((s) => <option key={s} value={s}>{IDEA_STATES[s]}</option>)}</select> : <span className="vx-tag">{IDEA_STATES[i.state]}</span>}
    </article>
  );
  return (
    <div className="sp-page">
      <header className="sp-top"><a className="sp-logo" href="/"><VeloxMark />Zouplin</a><a className="sp-link" href="/server">Serveurs</a><span className="grow" /><button className={logged ? '' : 'primary'} onClick={() => (logged ? (location.href = '/') : needAccount())}>{logged ? 'Ouvrir Zouplin' : 'Créer un compte'}</button></header>
      <main className="sp-main ideas">
        <div className="row"><h1 className="grow">{tab === 'roadmap' ? 'Feuille de route' : 'Boîte à idées'}</h1><button className="primary" onClick={() => (logged ? setForm(!form) : needAccount())}><Ic n="plus" /> Proposer une idée</button></div>
        {form && <Propose onDone={() => { setForm(false); mineLoad(); }} />}
        <div className="row wrap"><div className="vx-tabs grow" role="tablist">{([['top', 'Populaires'], ['new', 'Récentes'], ['roadmap', 'Feuille de route']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => { setTab(k); setList(null); }}>{l}</button>)}</div>
          {tab !== 'roadmap' && <input className="idea-search" value={q} placeholder="Rechercher une idée" aria-label="Rechercher une idée" onChange={(e) => setQ(e.target.value)} />}</div>
        {error && <p className="error" role="alert">{error}</p>}
        {!list ? <Spinner /> : tab === 'roadmap' ? (
          <div className="roadmap">{['planned', 'doing', 'done'].map((s) => { const l = list.filter((i) => i.state === s).sort((a, b) => (b.done_at ?? '').localeCompare(a.done_at ?? '')); return <section key={s}><h2>{IDEA_STATES[s]}</h2>{l.map((i) => <div key={i.id} className="road-item"><b translate="no">{i.title}</b><small>{i.done_at ? new Date(i.done_at).toLocaleDateString(loc(), { month: 'long', year: 'numeric' }) : plural(i.votes, 'vote')}</small></div>)}{!l.length && <small className="hint">Rien pour le moment</small>}</section>; })}</div>
        ) : list.length ? list.map(row) : <Empty icon={<Ic n="bulb" />} title={q ? 'Aucune idée trouvée' : 'Aucune idée pour le moment'} />}
        {more && <button onClick={() => void load(list!.length)}>Voir plus</button>}
        {!!me?.mine.some((i) => i.state === 'pending' || i.state === 'refused') && tab !== 'roadmap' && <section className="col"><h2>Mes idées en attente</h2>{me.mine.filter((i) => i.state === 'pending' || i.state === 'refused').map((i) => <div key={i.id} className="vx-line"><span><b translate="no">{i.title}</b><small>{i.state === 'refused' ? `Refusée${i.reason ? ` : ${i.reason}` : ''}` : "L'équipe Zouplin la relit avant de l'afficher"}</small></span><button className="small" onClick={() => void api(`/ideas/${i.id}`, { method: 'DELETE' }).then(mineLoad, (e) => setError(e.message))}>Retirer</button></div>)}</section>}
        <small className="hint">{tab === 'roadmap' ? "Aucune date promise. Seul le propriétaire de Zouplin change l'état d'une idée." : "Tout le monde peut lire. Il faut un compte pour proposer et voter. L'équipe Zouplin relit chaque idée avant de l'afficher."}</small>
      </main>
    </div>
  );
}

function Propose({ onDone }: { onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [msg, setMsg] = useState('');
  const send = () => api('/ideas', { body: { title, content } }).then(onDone, (e) => setMsg(e.message));
  return (
    <form className="col idea-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label>Votre idée en une phrase<input autoFocus value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} /></label>
      <label>À quoi cela servirait<textarea rows={3} value={content} maxLength={1000} onChange={(e) => setContent(e.target.value)} /></label>
      {msg && <p className="error" role="alert">{msg}</p>}
      <div className="row"><button className="primary" disabled={title.trim().length < 6}>Envoyer</button><small className="hint">Votre pseudo sera visible avec l'idée.</small></div>
    </form>
  );
}

function Comments({ idea, logged, team }: { idea: number; logged: boolean; team: boolean }) {
  const [list, setList] = useState<any[] | null>(null);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => void api(`/ideas/${idea}/comments`).then(setList, (e) => setMsg(e.message)), [idea]);
  useEffect(load, [load]);
  return (
    <div className="idea-comments">
      {list?.map((c) => <div key={c.id}><b translate="no">{c.author}</b>{c.team && <span className="vx-tag">Équipe Zouplin</span>} <small>{fmtDate(c.created_at)}</small>{team && <button className="icon-btn" aria-label="Supprimer ce commentaire" onClick={() => void api(`/idea-comments/${c.id}`, { method: 'DELETE' }).then(load, (e) => setMsg(e.message))}><Ic n="trash" /></button>}<p translate="no">{c.content}</p></div>)}
      {msg && <p className="error" role="alert">{msg}</p>}
      {logged && <form className="row" onSubmit={(e) => { e.preventDefault(); void api(`/ideas/${idea}/comments`, { body: { content: text } }).then(() => { setText(''); setMsg(''); load(); }, (x) => setMsg(x.message)); }}><input className="grow" value={text} maxLength={500} placeholder="Ajouter un commentaire" aria-label="Ajouter un commentaire" onChange={(e) => setText(e.target.value)} /><button disabled={!text.trim()}>Publier</button></form>}
    </div>
  );
}

/** Équipe Zouplin : idées à relire et bugs signalés. */
const TEAM_TABS = [['ideas', 'Idées à relire', 'ideas'], ['open', 'Bugs signalés', 'bugs'], ['closed', 'Bugs traités', 'bugs'], ['templates', 'Automatisations', 'automations'], ['translations', 'Traductions', 'translations']] as const;
export function HelpTeam({ start }: { start?: (typeof TEAM_TABS)[number][0] }) {
  const tabs = TEAM_TABS.filter(([, , r]) => can(r));
  const [tab, setTab] = useState(start ?? tabs[0]?.[0]);
  const [list, setList] = useState<any[] | null>(null);
  const load = useCallback(() => !tab || tab === 'templates' || tab === 'translations' ? undefined : void api<any[]>(tab === 'ideas' ? '/ideas/review' : `/bugs?status=${tab}`).then(setList, (e) => { setList([]); toast(e.message, 'error'); }), [tab]);
  useEffect(() => { setList(null); load(); }, [load]);
  const act = (p: Promise<unknown>) => void p.then(load, (e) => toast(e.message, 'error'));
  return (
    <div className="col">
      <div className="vx-tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'templates' ? <TemplatesTeam /> : tab === 'translations' ? <TranslationsTeam /> : !list ? <Spinner /> : !list.length ? <Empty icon={<Ic n="check" />} title="Rien à traiter" /> : tab === 'ideas' ? (list as Idea[]).map((i) => <ReviewRow key={i.id} i={i} act={act} />)
        : list.map((b) => (
          <article key={b.id} className="bug-row">
            <div className="row">{b.user && <Avatar user={b.user} size={26} />}<b className="grow">{b.user ? displayName(b.user) : 'Compte supprimé'}</b><small className="hint">{fmtDate(b.created_at)}</small></div>
            <p>{b.what}</p>{b.how && <p className="hint">{b.how}</p>}{b.device && <small className="mono">{b.device}</small>}
            <div className="row wrap">{b.image && <button onClick={() => void fetchBlobUrl(`/bugs/${b.id}/image`).then((u) => window.open(u, '_blank'), (e) => toast(e.message, 'error'))}><Ic n="image" /> Voir la capture</button>}
              <button className="primary" onClick={() => act(api(`/bugs/${b.id}`, { method: 'PATCH', body: { status: b.status === 'open' ? 'closed' : 'open' } }))}>{b.status === 'open' ? 'Marquer comme traité' : 'Rouvrir'}</button>
              <button className="danger" onClick={() => act(api(`/bugs/${b.id}`, { method: 'DELETE' }))}>Supprimer</button></div>
          </article>
        ))}
    </div>
  );
}

function ReviewRow({ i, act }: { i: Idea; act: (p: Promise<unknown>) => void }) {
  const [reason, setReason] = useState('');
  const answer = (accept: boolean) => act(api(`/ideas/${i.id}/review`, { body: { accept, reason } }));
  return <article className="bug-row"><b translate="no">{i.title}</b>{i.content && <p translate="no">{i.content}</p>}<small className="hint">Proposée par {i.author ?? 'un compte supprimé'} · {fmtDate(i.created_at)}</small><div className="row wrap"><input className="grow" value={reason} maxLength={300} placeholder="Raison d'un refus, envoyée à l'auteur" aria-label="Raison d'un refus" onChange={(e) => setReason(e.target.value)} /><button onClick={() => answer(false)}>Refuser</button><button className="primary" onClick={() => answer(true)}>Afficher</button></div></article>;
}
