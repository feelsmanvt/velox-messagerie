// Améliorer une traduction (tout le monde) et relecture des propositions (équipe Zouplin).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { currentLang, LANGUAGES, loadDict, shownPhrases } from '../lib/i18n';
import { closeModal, toast } from '../lib/store';
import { Ic } from './Icon';
import { Empty, Modal, Spinner } from './ui';

const fail = (e: any) => toast(e.message, 'error');
const OTHERS = LANGUAGES.filter((l) => l.code !== 'fr');
type Row = { id: number; lang: string; source: string; before: string; proposal: string; reason: string; state: string; author: string | null; votes: number; voted: boolean };
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

export function TranslateFix() {
  const [lang, setLang] = useState(currentLang() === 'fr' ? 'en' : currentLang());
  const [where, setWhere] = useState<'screen' | 'all'>('screen');
  const [dict, setDict] = useState<Record<string, string> | null>(null);
  const [q, setQ] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const [others, setOthers] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { let on = true; setDict(null); setKey(null); void loadDict(lang).then((d) => on && setDict(d)); return () => { on = false; }; }, [lang]);
  const list = useMemo(() => {
    if (!dict) return [];
    const base = where === 'screen' ? shownPhrases(dict) : Object.keys(dict);
    const w = plain(q.trim());
    return (w ? base.filter((k) => plain(k).includes(w) || plain(dict[k]).includes(w)) : base).slice(0, 40);
  }, [dict, where, q]);
  const choose = (k: string) => {
    setKey(k); setText(dict![k]); setWhy(''); setOthers([]);
    void api<Row[]>(`/translations?${new URLSearchParams({ lang, source: k })}`).then(setOthers, () => {});
  };
  const send = async () => {
    setBusy(true);
    await api('/translations', { body: { lang, source: key, before: dict![key!], proposal: text, reason: why } }).then(() => { toast('Merci ! L’équipe Zouplin va relire votre proposition.'); closeModal(); }, fail);
    setBusy(false);
  };
  const vote = (r: Row) => void api<{ votes: number }>(`/translations/${r.id}/vote`, { method: r.voted ? 'DELETE' : 'PUT' }).then((v) => setOthers((l) => l.map((x) => (x.id === r.id ? { ...x, votes: v.votes, voted: !r.voted } : x))), fail);
  return (
    <Modal title="Améliorer une traduction" onBack={key ? () => setKey(null) : undefined} footer={key ? <><button onClick={() => setKey(null)}>Annuler</button><button className="primary" disabled={busy || !text.trim() || text.trim() === dict?.[key]} onClick={() => void send()}>Proposer</button></> : undefined}>
      <div className="col">
        <div className="vx-two">
          <label>Langue<select value={lang} onChange={(e) => setLang(e.target.value)}>{OTHERS.map((l) => <option translate="no" key={l.code} value={l.code}>{l.label}</option>)}</select></label>
          <label>Où ?<select value={where} disabled={!!key} onChange={(e) => setWhere(e.target.value as 'screen')}><option value="screen">Écran actuel</option><option value="all">Toute l'application</option></select></label>
        </div>
        {!dict ? <Spinner /> : !key ? <>
          <input autoFocus value={q} placeholder="Rechercher une phrase" aria-label="Rechercher une phrase" onChange={(e) => setQ(e.target.value)} />
          <div className="tr-list">{list.map((k) => <button key={k} className="vx-line no-i18n" onClick={() => choose(k)}><span><b>{dict[k]}</b><small lang="fr">{k}</small></span></button>)}</div>
          {!list.length && <Empty icon={<Ic n="translate" />} title="Aucune phrase trouvée">Essayez dans toute l'application.</Empty>}
        </> : <>
          <div><small className="muted">Français</small><p className="tr-text no-i18n" lang="fr">{key}</p></div>
          <div><small className="muted">Actuellement</small><p className="tr-text no-i18n" lang={lang}>{dict[key]}</p></div>
          <label>Votre proposition<textarea autoFocus rows={2} maxLength={1500} lang={lang} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <label>Pourquoi ? (facultatif)<input maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
          {others.length > 0 && <><b>Déjà proposé</b>{others.map((r) => <div key={r.id} className="vx-line"><span><b className="no-i18n" lang={lang}>{r.proposal}</b>{r.reason && <small className="no-i18n">{r.reason}</small>}</span><button className={r.voted ? 'primary' : ''} aria-pressed={r.voted} aria-label={`Voter pour « ${r.proposal} »`} onClick={() => vote(r)}><Ic n="up" /> {r.votes}</button></div>)}</>}
          <small className="hint">{"L'équipe Zouplin relit avant de changer. Les mots entre accolades, comme {0}, doivent rester."}</small>
        </>}
      </div>
    </Modal>
  );
}

/** Équipe Zouplin : propositions à relire. */
export function TranslationsTeam() {
  const [state, setState] = useState('pending');
  const [lang, setLang] = useState('');
  const [d, setD] = useState<{ pending: number; list: Row[] } | null>(null);
  const load = useCallback(() => void api<any>(`/translations/review?${new URLSearchParams({ state, lang })}`).then(setD, fail), [state, lang]);
  useEffect(() => { setD(null); load(); }, [load]);
  const answer = (r: Row, accept: boolean) => void api(`/translations/${r.id}/review`, { body: { accept } }).then(load, fail);
  return (
    <div className="col">
      <div className="row wrap"><div className="vx-tabs grow" role="tablist">{[['pending', d ? `À relire (${d.pending})` : 'À relire'], ['accepted', 'Acceptées'], ['refused', 'Refusées']].map(([k, l]) => <button key={k} role="tab" aria-selected={state === k} className={state === k ? 'active' : ''} onClick={() => setState(k)}>{l}</button>)}</div>
        <select aria-label="Langue" value={lang} onChange={(e) => setLang(e.target.value)}><option value="">Toutes les langues</option>{OTHERS.map((l) => <option translate="no" key={l.code} value={l.code}>{l.label}</option>)}</select></div>
      {!d ? <Spinner /> : !d.list.length ? <Empty icon={<Ic n="check" />} title="Rien à traiter" /> : d.list.map((r) => (
        <article key={r.id} className="bug-row">
          <div className="row wrap"><span className="vx-tag no-i18n">{OTHERS.find((l) => l.code === r.lang)?.label}</span><small className="hint grow">Proposé par {r.author ?? 'un compte supprimé'} · {r.votes > 1 ? `${r.votes} votes pour` : `${r.votes} vote pour`}</small>
            {state !== 'refused' && <button onClick={() => answer(r, false)}>{state === 'accepted' ? 'Retirer' : 'Refuser'}</button>}{state !== 'accepted' && <button className="primary" onClick={() => answer(r, true)}>Accepter</button>}</div>
          <small className="muted no-i18n" lang="fr">{r.source}</small>
          <div className="tr-diff no-i18n" lang={r.lang}><del>{r.before}</del><ins>{r.proposal}</ins></div>
          {r.reason && <small className="no-i18n">{r.reason}</small>}
        </article>
      ))}
      <small className="hint">Une proposition acceptée est affichée à tout le monde sans attendre la prochaine version. Son auteur reçoit le badge « Traduction ».</small>
    </div>
  );
}
