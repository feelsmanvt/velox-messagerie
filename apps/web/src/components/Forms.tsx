// Formulaires d'un serveur : questions, réponses, résultats en graphiques et export.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { downloadFile } from '../lib/download';
import { uiConfirm } from '../lib/dialog';
import { closeModal, openModal, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Empty, Modal, Spinner, Toggle } from './ui';
import { loc } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');
type Kind = 'one' | 'many' | 'note' | 'text';
type Question = { title: string; kind: Kind; required: boolean; choices: string[] };
type Form = { id: number; server_id: number; title: string; intro: string; questions: Question[]; anonymous: boolean; role_id: number | null; closes_at: string | null; open: boolean; count: number; done?: boolean; locked?: string };
const KINDS: [Kind, string][] = [['one', 'Un seul choix'], ['many', 'Plusieurs choix'], ['note', 'Note de 1 à 5'], ['text', 'Texte libre']];
const NEW = { title: '', intro: '', anonymous: true, role_id: null, closes_at: null, open: true, count: 0, questions: [{ title: '', kind: 'one', required: false, choices: [] }] } as unknown as Form;
const day = (iso: string) => new Date(iso).toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' });

function Stars({ value, onChange }: { value: number; onChange?: (n: number) => void }) {
  return <div className="form-stars" role="radiogroup" aria-label="Note de 1 à 5">{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} role="radio" aria-checked={value === n} aria-label={`${n} sur 5`} disabled={!onChange} className={n <= value ? 'on' : ''} onClick={() => onChange?.(value === n ? 0 : n)}><Ic n="star" /></button>)}</div>;
}

// ------------------------------------------------------------------ Répondre

/** Les questions, avec les réponses en cours. Sans `onSend` : simple aperçu. */
function Fill({ form, onSend }: { form: Form; onSend?: (a: any[]) => Promise<any> }) {
  const [a, setA] = useState<any[]>(() => form.questions.map((q) => (q.kind === 'many' ? [] : q.kind === 'text' ? '' : null)));
  const [busy, setBusy] = useState(false);
  const set = (i: number, v: any) => setA(a.map((x, k) => (k === i ? v : x)));
  const empty = (v: any) => v === null || v === '' || (Array.isArray(v) && !v.length);
  const missing = form.questions.some((q, i) => q.required && empty(a[i]));
  return (
    <Modal title={form.title || 'Formulaire'} footer={onSend ? <><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || missing} onClick={() => { setBusy(true); void onSend(a).finally(() => setBusy(false)); }}>Envoyer mes réponses</button></> : <button onClick={closeModal}>Fermer l'aperçu</button>}>
      {form.intro && <p translate="no">{form.intro}</p>}
      {form.questions.map((q, i) => (
        <fieldset key={i} className="form-q">
          <legend><span translate="no">{q.title}</span>{q.required && <small> (obligatoire)</small>}</legend>
          {(q.kind === 'one' || q.kind === 'many') && q.choices.map((c, k) => {
            const on = q.kind === 'one' ? a[i] === k : a[i].includes(k);
            return <label key={k} className={`form-choice ${on ? 'on' : ''}`}><input type={q.kind === 'one' ? 'radio' : 'checkbox'} name={`q${i}`} checked={on} onChange={() => set(i, q.kind === 'one' ? k : on ? a[i].filter((x: number) => x !== k) : [...a[i], k])} /><span translate="no">{c}</span></label>;
          })}
          {q.kind === 'note' && <Stars value={a[i] ?? 0} onChange={(n) => set(i, n || null)} />}
          {q.kind === 'text' && <textarea rows={3} maxLength={2000} aria-label={q.title} value={a[i]} onChange={(e) => set(i, e.target.value)} />}
        </fieldset>
      ))}
      <small className="hint">{form.anonymous ? "Réponses anonymes : l'équipe du serveur ne voit pas votre nom." : "L'équipe du serveur voit votre nom avec vos réponses."} On ne répond qu'une fois.</small>
    </Modal>
  );
}

export function FormModal({ id, preview }: { id?: number; preview?: Form }) {
  const [d, setD] = useState<Form | null>(preview ?? null);
  useEffect(() => { if (id) void api(`/forms/${id}`).then(setD, (e) => { fail(e); closeModal(); }); }, [id]);
  if (!d) return <Modal title="Formulaire"><Spinner /></Modal>;
  return <Fill form={d} onSend={preview ? undefined : (answers) => api(`/forms/${d.id}`, { body: { answers } }).then(() => { toast('Merci, vos réponses sont envoyées'); window.dispatchEvent(new CustomEvent('velox:card', { detail: { kind: 'form', id: d.id } })); closeModal(); }, fail)} />;
}

/** Carte publiée dans un salon. */
export function FormCard({ id }: { id: number }) {
  const [d, setD] = useState<Form | null | undefined>(undefined);
  useEffect(() => {
    const load = () => void api(`/forms/${id}`).then(setD, () => setD((x) => x ?? null));
    load();
    const h = (e: Event) => { const x = (e as CustomEvent).detail; if (x.kind === 'form' && x.id === id) load(); };
    window.addEventListener('velox:card', h);
    return () => window.removeEventListener('velox:card', h);
  }, [id]);
  if (!d) return <div className={`bot-panel ${d === undefined ? 'loading' : 'muted'}`}>{d === null && "Ce formulaire n'existe plus."}</div>;
  const n = d.questions.length;
  return (
    <div className="bot-panel">
      <div className="row"><Ic n="checklist" /><span className="grow"><b translate="no">{d.title}</b>{d.intro && <small translate="no" className="muted">{d.intro}</small>}</span></div>
      {d.locked ? <small className="muted">{d.locked}</small> : <>
        <div className="card-facts"><span>{n} question{n > 1 ? 's' : ''}</span><span>{d.anonymous ? 'Réponses anonymes' : 'Réponses avec votre nom'}</span>{d.closes_at && <span><Ic n="clock" /> jusqu'au {day(d.closes_at)}</span>}</div>
        <div className="bot-actions"><button className={d.open && !d.done ? 'primary' : ''} disabled={!d.open || d.done} onClick={() => openModal('form', { id })}>{d.done ? 'Réponse envoyée' : d.open ? 'Répondre' : 'Fermé'}</button></div>
      </>}
    </div>
  );
}

// ------------------------------------------------------------------ Réglages du serveur

export function FormsTab({ serverId }: { serverId: number }) {
  const [list, setList] = useState<Form[] | null>(null);
  const [edit, setEdit] = useState<Form | null>(null);
  const [see, setSee] = useState<Form | null>(null);
  const load = () => void api(`/servers/${serverId}/forms`).then(setList, fail);
  useEffect(load, [serverId]);
  if (edit) return <Edit serverId={serverId} form={edit} onBack={() => { setEdit(null); load(); }} />;
  if (see) return <Results serverId={serverId} form={see} onBack={() => { setSee(null); load(); }} />;
  return (
    <div className="col">
      <div className="row"><h3 className="grow">Formulaires</h3><button className="primary" onClick={() => setEdit(NEW)}><Ic n="plus" /> Créer</button></div>
      {!list ? <Spinner /> : !list.length ? <Empty icon={<Ic n="checklist" />} title="Aucun formulaire">Posez plusieurs questions à vos membres et lisez les résultats en graphiques.</Empty> : list.map((x) => (
        <div key={x.id} className="vx-line"><button className="vx-line-main" onClick={() => setSee(x)}><Ic n="checklist" /><span><b translate="no">{x.title}</b><small>{x.count} réponse{x.count > 1 ? 's' : ''} · {x.open ? (x.closes_at ? `ouvert jusqu'au ${day(x.closes_at)}` : 'ouvert') : 'fermé'}</small></span></button>
          <button className="icon-btn" title="Publier dans un salon" aria-label="Publier dans un salon" onClick={() => openModal('formSend', { serverId, form: x })}><Ic n="send" /></button>
          <button className="icon-btn" title="Modifier" aria-label="Modifier" onClick={() => setEdit(x)}><Ic n="edit" /></button>
          <button className="icon-btn" title="Supprimer" aria-label="Supprimer" onClick={async () => { if (await uiConfirm(`Supprimer « ${x.title} » et ses ${x.count} réponses ?`, { danger: true, ok: 'Supprimer' })) void api(`/servers/${serverId}/forms/${x.id}`, { method: 'DELETE' }).then(load, fail); }}><Ic n="trash" /></button></div>
      ))}
      <small className="hint">Différent des candidatures, qui servent à entrer sur le serveur ou à obtenir un rôle.</small>
    </div>
  );
}

export function FormSend({ serverId, form }: { serverId: number; form: Form }) {
  const list = useStore((s) => s.servers[serverId].channels).filter((c: any) => (c.kind === 'text' || c.kind === 'announcement') && !c.ticket_owner);
  const [ch, setCh] = useState(list[0]?.id ?? 0);
  return <Modal title="Publier le formulaire" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={!ch} onClick={() => void api(`/servers/${serverId}/forms/${form.id}/send`, { body: { channel_id: ch } }).then(() => { toast('Formulaire publié'); closeModal(); }, fail)}>Publier</button></>}>
    <label>Salon<select value={ch} onChange={(e) => setCh(Number(e.target.value))}>{list.map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></label></Modal>;
}

function Edit({ serverId, form, onBack }: { serverId: number; form: Form; onBack: () => void }) {
  const roles = useStore((s) => s.servers[serverId].roles).filter((r: any) => !r.is_default);
  const [d, setD] = useState<Form>(form);
  const [add, setAdd] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const locked = form.count > 0;
  const q = (i: number, p: Partial<Question>) => setD({ ...d, questions: d.questions.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  const move = (i: number, by: number) => { const l = [...d.questions]; [l[i], l[i + by]] = [l[i + by], l[i]]; setD({ ...d, questions: l }); setAdd({}); };
  const more = (i: number) => { const v = (add[i] ?? '').trim(); if (!v || d.questions[i].choices.includes(v)) return; q(i, { choices: [...d.questions[i].choices, v] }); setAdd({ ...add, [i]: '' }); };
  const save = async () => {
    setBusy(true);
    try {
      await api(form.id ? `/servers/${serverId}/forms/${form.id}` : `/servers/${serverId}/forms`, { method: form.id ? 'PUT' : 'POST', body: d });
      toast('Formulaire enregistré');
      onBack();
    } catch (e) { fail(e); setBusy(false); }
  };
  return (
    <div className="col form-edit">
      <div className="row"><button className="icon-btn" title="Retour" aria-label="Retour" onClick={onBack}><Ic n="left" /></button><h3 className="grow">{form.id ? 'Modifier le formulaire' : 'Nouveau formulaire'}</h3><button onClick={() => openModal('form', { preview: d })}><Ic n="eye" /> Aperçu</button></div>
      <label>Titre<input maxLength={80} value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} /></label>
      <label>Présentation (facultatif)<textarea rows={2} maxLength={600} value={d.intro} onChange={(e) => setD({ ...d, intro: e.target.value })} /></label>
      {locked && <p className="hint">Des personnes ont déjà répondu : les questions et l'anonymat ne changent plus.</p>}
      {d.questions.map((x, i) => (
        <section key={i} className="form-block">
          <div className="row"><small className="grow muted">Question {i + 1}</small>
            <select aria-label="Genre de réponse" disabled={locked} value={x.kind} onChange={(e) => q(i, { kind: e.target.value as Kind })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <button className="icon-btn" disabled={locked || !i} title="Monter" aria-label="Monter" onClick={() => move(i, -1)}><Ic n="up" /></button>
            <button className="icon-btn" disabled={locked || i === d.questions.length - 1} title="Descendre" aria-label="Descendre" onClick={() => move(i, 1)}><Ic n="down" /></button>
            <button className="icon-btn" disabled={locked || d.questions.length < 2} title="Retirer la question" aria-label="Retirer la question" onClick={() => { setD({ ...d, questions: d.questions.filter((_, k) => k !== i) }); setAdd({}); }}><Ic n="trash" /></button></div>
          <input disabled={locked} maxLength={200} placeholder="Votre question" aria-label="Votre question" value={x.title} onChange={(e) => q(i, { title: e.target.value })} />
          {(x.kind === 'one' || x.kind === 'many') && <div className="vx-chips">{x.choices.map((c) => <button key={c} translate="no" disabled={locked} title="Retirer ce choix" onClick={() => q(i, { choices: x.choices.filter((y) => y !== c) })}>{c} <Ic n="x" /></button>)}
            {!locked && x.choices.length < 20 && <><input className="form-add" maxLength={100} placeholder="Un choix" aria-label="Un choix" value={add[i] ?? ''} onChange={(e) => setAdd({ ...add, [i]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); more(i); } }} /><button onClick={() => more(i)}><Ic n="plus" /> Ajouter</button></>}</div>}
          {x.kind === 'note' && <Stars value={4} />}
          <Toggle checked={x.required} onChange={(required) => !locked && q(i, { required })} label="Réponse obligatoire" />
        </section>
      ))}
      {!locked && d.questions.length < 30 && <div><button onClick={() => setD({ ...d, questions: [...d.questions, { title: '', kind: 'text', required: false, choices: [] }] })}><Ic n="plus" /> Ajouter une question</button></div>}
      <div className="vx-two">
        <label>Ouvert à<select value={d.role_id ?? 0} onChange={(e) => setD({ ...d, role_id: Number(e.target.value) || null })}><option value={0}>Tous les membres</option>{roles.map((r: any) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>Se ferme le<input type="date" value={d.closes_at ? new Date(new Date(d.closes_at).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) : ''} onChange={(e) => setD({ ...d, closes_at: e.target.value ? new Date(`${e.target.value}T23:59:00`).toISOString() : null })} /></label>
      </div>
      <Toggle checked={d.anonymous} onChange={(anonymous) => !locked && setD({ ...d, anonymous })} label="Réponses anonymes" hint="Aucun nom n'est gardé avec les réponses, dans l'export non plus." />
      <Toggle checked={d.open} onChange={(open) => setD({ ...d, open })} label="Ouvert aux réponses" />
      <div><button className="primary" disabled={busy || !d.title.trim()} onClick={() => void save()}>Enregistrer</button></div>
    </div>
  );
}

function Results({ serverId, form, onBack }: { serverId: number; form: Form; onBack: () => void }) {
  const [d, setD] = useState<any>(null);
  const [all, setAll] = useState<number[]>([]);
  useEffect(() => void api(`/servers/${serverId}/forms/${form.id}/results`).then(setD, fail), [form.id]);
  const save = () => void api<Response>(`/servers/${serverId}/forms/${form.id}/export`, { raw: true }).then((r) => r.blob()).then((b) => {
    const url = URL.createObjectURL(b);
    return downloadFile(url, `${form.title}.csv`, 'text/csv').finally(() => setTimeout(() => URL.revokeObjectURL(url), 60_000));
  }).catch(fail);
  const notes = d?.items.filter((x: any) => x.kind === 'note' && x.average !== null) ?? [];
  const mean = notes.length ? notes.reduce((n: number, x: any) => n + x.average, 0) / notes.length : null;
  return (
    <div className="col">
      <div className="row"><button className="icon-btn" title="Retour" aria-label="Retour" onClick={onBack}><Ic n="left" /></button><h3 className="grow" translate="no">{form.title}</h3><button disabled={!d?.total} onClick={save}><Ic n="download" /> Exporter en CSV</button></div>
      {!d ? <Spinner /> : <>
        <div className="inv-tiles"><div><b>{d.total}</b><small>{d.total > 1 ? 'réponses' : 'réponse'}</small></div><div><b>{d.can_answer ? Math.min(100, Math.round((d.total / d.can_answer) * 100)) : 0} %</b><small>{form.role_id ? 'du rôle' : 'des membres'}</small></div>{mean !== null && <div><b>{mean.toLocaleString(loc(), { maximumFractionDigits: 1 })}</b><small>note moyenne</small></div>}</div>
        {d.items.map((x: any, i: number) => {
          const top = Math.max(1, ...(x.counts ?? []).map((c: any) => c.n));
          return (
            <section key={i} className="form-block">
              <b translate="no">{x.title}</b>
              {x.counts?.map((c: any) => <div key={c.label} className="form-bar"><span translate="no">{c.label}</span><i><u style={{ width: `${(c.n / top) * 100}%` }} /></i><b>{c.n}</b></div>)}
              {x.texts && (x.texts.length ? (all.includes(i) ? x.texts : x.texts.slice(0, 2)).map((s: any, k: number) => <p key={k} translate="no">{s.by && <small className="muted">{s.by} : </small>}{s.text}</p>) : <small className="muted">Aucune réponse</small>)}
              {x.texts?.length > 2 && !all.includes(i) && <button className="full" onClick={() => setAll([...all, i])}>Lire les {x.texts.length} réponses</button>}
            </section>
          );
        })}
        <small className="hint">{form.anonymous ? "Réponses anonymes : aucun nom n'est gardé, l'export non plus." : 'Réponses avec les noms : ne les partagez pas en dehors de votre équipe.'}</small>
      </>}
    </div>
  );
}
