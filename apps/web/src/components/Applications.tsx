// Candidatures : formulaire rempli par la personne, et onglet « Candidatures » des paramètres du serveur.
import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { closeModal, displayName, hasPerm, openModal, PERMS, toast, useStore } from '../lib/store';
import { openDm } from './Friends';
import { Ic } from './Icon';
import { Avatar, Empty, Modal, Spinner } from './ui';
import { loc, t } from '../lib/i18n';

type Question = { title: string; kind: 'long' | 'choice' | 'yesno'; required: boolean; choices: string[] };
type Form = { id?: number; title: string; purpose: 'join' | 'role'; role_id: number | null; reviewer_role_id: number | null; questions: Question[]; retry_days: number; open: boolean };

// ------------------------------------------------------------------ Remplir

export function ApplyModal({ formId, via }: { formId: number; via?: string }) {
  const [f, setF] = useState<any>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/application-forms/${formId}${via ? `?via=${encodeURIComponent(via)}` : ''}`).then((r) => { setF(r); setAnswers(r.questions.map(() => '')); }, (e) => setError(e.message));
  }, [formId, via]);
  if (!f) return <Modal title="Candidature">{error ? <div className="form-error" role="alert">{error}</div> : <Spinner />}</Modal>;
  const sv = f.server;
  const join = f.purpose === 'join';
  const set = (i: number, v: string) => setAnswers(answers.map((a, j) => (j === i ? v : a)));
  const missing = f.questions.some((q: Question, i: number) => q.required && !answers[i].trim());
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api(`/application-forms/${formId}`, { body: { answers, via } });
      setF({ ...f, state: r.state });
    } catch (e: any) {
      setError(e.message);
    } finally { setBusy(false); }
  };
  const head = (
    <div className="apply-head">
      <span className="sp-icon">{sv.icon_url ? <img src={mediaUrl(sv.icon_url)} alt="" /> : sv.name.slice(0, 2).toUpperCase()}</span>
      <div><b>{join ? 'Ce serveur demande une candidature' : f.title}</b><small>{join ? "L'équipe lit vos réponses avant de vous laisser entrer." : "L'équipe lit vos réponses, puis accepte ou refuse."}</small></div>
    </div>
  );
  const title = join ? `Entrer sur ${sv.name}` : sv.name;
  if (f.state === 'pending') return (
    <Modal title={title} footer={<button className="primary" onClick={closeModal}>Fermer</button>}>
      {head}
      <div className="vx-note"><Ic n="check" /><div><b>Candidature envoyée</b><small>Vous recevrez la réponse dans votre boîte de réception.</small></div></div>
    </Modal>
  );
  if (f.state === 'refused' || !f.open) return (
    <Modal title={title} footer={<button onClick={closeModal}>Fermer</button>}>
      {head}
      <div className="vx-note"><Ic n="clock" /><div><b>{f.open ? "Votre candidature n'a pas été retenue" : 'Les candidatures sont fermées pour le moment'}</b>{f.open && <small>Vous pourrez réessayer à partir du {new Date(f.until).toLocaleString(loc(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.</small>}</div></div>
    </Modal>
  );
  return (
    <Modal title={title} footer={(
      <div className="apply-foot">
        <button className="primary" disabled={busy || missing} onClick={() => void send()}>{busy ? 'Envoi…' : 'Envoyer ma candidature'}</button>
        <small className="hint">Seule l'équipe de {sv.name} verra vos réponses.</small>
      </div>
    )}>
      {head}
      {f.questions.map((q: Question, i: number) => (
        <fieldset key={i} className="apply-q">
          <legend>{i + 1}. {q.title}{!q.required && ' (facultatif)'}</legend>
          {q.kind === 'long' ? <textarea rows={4} maxLength={1500} aria-label={q.title} value={answers[i]} onChange={(e) => set(i, e.target.value)} />
            : q.kind === 'yesno' ? <div className="apply-yes">{['Oui', 'Non'].map((v) => <button key={v} type="button" aria-pressed={answers[i] === v} className={answers[i] === v ? 'primary' : ''} onClick={() => set(i, answers[i] === v && !q.required ? '' : v)}>{v}</button>)}</div>
              : q.choices.map((c) => <label key={c} className={`apply-choice ${answers[i] === c ? 'on' : ''}`}><input type="radio" name={`q${i}`} checked={answers[i] === c} onChange={() => set(i, c)} onClick={() => !q.required && answers[i] === c && set(i, '')} /> {c}</label>)}
        </fieldset>
      ))}
      {error && <div className="form-error" role="alert">{error}</div>}
    </Modal>
  );
}

// ------------------------------------------------------------------ Équipe

const since = (iso: string) => {
  const d = Math.floor((Date.now() - +new Date(iso)) / 86400_000);
  if (d < 1) return "aujourd'hui";
  if (d < 31) return `${d} jour${d > 1 ? 's' : ''}`;
  if (d < 365) return `${Math.floor(d / 30.4)} mois`;
  const y = Math.floor(d / 365);
  return `${y} an${y > 1 ? 's' : ''}`;
};
const about = (a: any) => {
  const from = a.joined_at ?? a.account_at;
  const t = since(from);
  return [`${a.joined_at ? 'Membre' : 'Compte créé'} ${t.startsWith('a') ? t : a.joined_at ? `depuis ${t}` : `il y a ${t}`}`, a.level ? `niveau ${a.level}` : '', a.cases ? `${a.cases} sanction${a.cases > 1 ? 's' : ''}` : 'aucune sanction'].filter(Boolean).join(' · ');
};

export function ApplicationsTab({ serverId }: { serverId: number }) {
  const count = useStore((s) => (s.servers[serverId] as any)?.applications?.pending ?? 0);
  const roles = useStore((s) => s.servers[serverId]?.roles ?? []) as any[];
  const manage = hasPerm(serverId, PERMS.MANAGE_SERVER);
  const [tab, setTab] = useState<'todo' | 'forms'>('todo');
  const [d, setD] = useState<{ pending: any[]; forms: Form[] | null } | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api(`/servers/${serverId}/applications`).then(setD, (e) => toast(e.message, 'error'));
  // `count` change quand une candidature arrive ou est traitée ailleurs.
  useEffect(() => void load(), [serverId, count]);
  if (!d) return <Spinner />;
  const cur = d.pending.find((a) => a.id === sel) ?? d.pending[0];
  const decide = async (accept: boolean) => {
    setBusy(true);
    try {
      await api(`/applications/${cur.id}/decide`, { body: { accept, message: msg } });
      toast(accept ? 'Candidature acceptée' : 'Candidature refusée');
      setMsg('');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      await load();
      setBusy(false);
    }
  };
  return (
    <div className="col">
      <div className="vx-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'todo'} className={tab === 'todo' ? 'active' : ''} onClick={() => setTab('todo')}>À traiter{d.pending.length > 0 && ` (${d.pending.length})`}</button>
        {manage && <button role="tab" aria-selected={tab === 'forms'} className={tab === 'forms' ? 'active' : ''} onClick={() => setTab('forms')}>Formulaires</button>}
      </div>
      {tab === 'forms' && d.forms ? <Forms serverId={serverId} forms={d.forms} reload={load} /> : !cur ? <Empty icon={<Ic n="inbox" />} title="Aucune candidature à traiter" /> : (
        <div className="appl-split">
          <div className="appl-list">
            {d.pending.map((a) => (
              <button key={a.id} className={a.id === cur.id ? 'on' : ''} onClick={() => { setSel(a.id); setMsg(''); }}>
                <Avatar user={a.user} size={34} /><span><b translate="no">{displayName(a.user)}</b><small>{a.form}</small></span>
              </button>
            ))}
          </div>
          <div className="appl-card">
            <button className="appl-who" onClick={() => openModal('profile', { userId: cur.user.id, serverId })}><Avatar user={cur.user} size={44} /><span><b translate="no">{displayName(cur.user)}</b><small>{about(cur)}</small></span></button>
            {cur.answers.map((x: any, i: number) => <div key={i} className="appl-answer"><small translate="no">{x.q}</small><p>{x.a || 'Sans réponse'}</p></div>)}
            <label>Message envoyé avec la réponse (facultatif)<input value={msg} maxLength={500} onChange={(e) => setMsg(e.target.value)} /></label>
            <div className="row">
              <button onClick={() => { closeModal(); void openDm(cur.user.id); }}><Ic n="message" /> Lui écrire</button>
              <span className="grow" />
              <button disabled={busy} onClick={() => void decide(false)}>Refuser</button>
              <button className="primary" disabled={busy} onClick={() => void decide(true)}>Accepter</button>
            </div>
            <small className="hint">{cur.purpose === 'join' ? "Accepter fait entrer la personne sur le serveur." : `Accepter donne le rôle ${roles.find((r) => r.id === cur.role_id)?.name ?? 'supprimé'}.`} La décision est notée dans le journal d'audit.</small>
          </div>
        </div>
      )}
    </div>
  );
}

const KIND: Record<Question['kind'], string> = { long: 'Réponse longue', choice: 'Choix', yesno: 'Oui ou non' };
const WAIT: [number, string][] = [[0, 'Réessayer tout de suite'], [1, 'Attendre 1 jour'], [7, 'Attendre 7 jours'], [30, 'Attendre 30 jours'], [90, 'Attendre 90 jours']];
const NEW: Form = { title: '', purpose: 'role', role_id: null, reviewer_role_id: null, questions: [], retry_days: 7, open: true };

function Forms({ serverId, forms, reload }: { serverId: number; forms: Form[]; reload: () => Promise<unknown> }) {
  const [edit, setEdit] = useState<Form | null>(null);
  if (edit) return <FormEditor key={edit.id ?? 'new'} serverId={serverId} form={edit} hasJoin={forms.some((f) => f.purpose === 'join' && f.id !== edit.id)} done={async () => { await reload(); setEdit(null); }} />;
  return (
    <>
      {!forms.length && <p className="hint">Un formulaire sert à entrer sur le serveur, ou à demander un rôle. L'équipe lit les réponses, puis accepte ou refuse.</p>}
      {forms.map((f) => (
        <button key={f.id} className="vx-line" onClick={() => setEdit(f)}>
          <span><b translate="no">{f.title}</b><small>{f.purpose === 'join' ? 'Entrer sur le serveur' : 'Obtenir un rôle'} · {f.questions.length} question{f.questions.length > 1 ? 's' : ''}</small></span>
          <span className="vx-tag">{f.open ? 'Ouvert' : 'Fermé'}</span><Ic n="right" />
        </button>
      ))}
      <div><button disabled={forms.length >= 10} onClick={() => setEdit(NEW)}><Ic n="plus" /> Créer un formulaire</button></div>
    </>
  );
}

function FormEditor({ serverId, form, hasJoin, done }: { serverId: number; form: Form; hasJoin: boolean; done: () => Promise<void> }) {
  const roles = (useStore((s) => s.servers[serverId]?.roles ?? []) as any[]).filter((r) => !r.is_default);
  const [d, setD] = useState<Form>(form);
  const [q, setQ] = useState<{ i: number; v: Question } | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (next: Form) => {
    setBusy(true);
    try {
      await api(`/servers/${serverId}/application-forms${form.id ? '/' + form.id : ''}`, { method: form.id ? 'PUT' : 'POST', body: next });
      toast('Formulaire enregistré');
      await done();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!(await uiConfirm(`Supprimer le formulaire « ${form.title} » et ses candidatures ?`))) return;
    await api(`/servers/${serverId}/application-forms/${form.id}`, { method: 'DELETE' }).then(done, (e) => toast(e.message, 'error'));
  };
  const questions = (list: Question[]) => setD({ ...d, questions: list });
  return (
    <div className="col form-edit">
      <div className="row"><button className="icon-btn" title="Retour" aria-label="Retour" onClick={() => void done()}><Ic n="back" /></button><input className="grow" autoFocus={!form.id} aria-label="Nom du formulaire" placeholder="Nom du formulaire" maxLength={60} value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} /><span className="vx-tag">{d.open ? 'Ouvert' : 'Fermé'}</span></div>
      <div className="vx-two">
        <label>Sert à<select value={d.purpose} disabled={!!form.id} onChange={(e) => setD({ ...d, purpose: e.target.value as Form['purpose'] })}><option value="role">Obtenir un rôle</option><option value="join" disabled={hasJoin}>Entrer sur le serveur</option></select></label>
        {d.purpose === 'role' && <label>Rôle donné si accepté<select value={d.role_id ?? ''} onChange={(e) => setD({ ...d, role_id: Number(e.target.value) || null })}><option value="">Choisir un rôle</option>{roles.map((r) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
      </div>
      <h4>Questions ({d.questions.length} sur 10)</h4>
      {d.questions.map((x, i) => (q?.i === i ? <QuestionEditor key={i} value={q.v} cancel={() => setQ(null)} save={(v) => { questions(d.questions.map((y, j) => (j === i ? v : y))); setQ(null); }} /> : (
        <div key={i} className="vx-line"><em>{i + 1}</em><span><b translate="no">{x.title}</b><small>{x.kind === 'choice' ? `Choix : ${x.choices.join(', ')}` : t(KIND[x.kind])}{x.required ? ', obligatoire' : ''}</small></span>
          <button className="icon-btn" title="Modifier" aria-label="Modifier la question" onClick={() => setQ({ i, v: x })}><Ic n="edit" /></button>
          <button className="icon-btn" title="Retirer" aria-label="Retirer la question" onClick={() => { setQ(null); questions(d.questions.filter((_, j) => j !== i)); }}><Ic n="trash" /></button></div>
      )))}
      {q?.i === -1 ? <QuestionEditor value={q.v} cancel={() => setQ(null)} save={(v) => { questions([...d.questions, v]); setQ(null); }} />
        : <div><button disabled={d.questions.length >= 10} onClick={() => setQ({ i: -1, v: { title: '', kind: 'long', required: true, choices: ['', ''] } })}><Ic n="plus" /> Ajouter une question</button></div>}
      <div className="vx-two">
        <label>Qui traite les demandes<select value={d.reviewer_role_id ?? ''} onChange={(e) => setD({ ...d, reviewer_role_id: Number(e.target.value) || null })}><option value="">Équipe (Gérer le serveur)</option>{roles.map((r) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>Après un refus<select value={d.retry_days} onChange={(e) => setD({ ...d, retry_days: Number(e.target.value) })}>{WAIT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      </div>
      {d.purpose === 'join' && <p className="hint">Personne n'entre sans être accepté, même avec une invitation. Fermer le formulaire ferme aussi les entrées ; supprimez-le pour les rouvrir à tous.</p>}
      <div className="row vx-foot">
        {form.id && <button className="danger" onClick={() => void remove()}>Supprimer</button>}
        <span className="grow" />
        {form.id && <button disabled={busy} onClick={() => void save({ ...d, open: !d.open })}>{d.open ? 'Fermer le formulaire' : 'Rouvrir le formulaire'}</button>}
        <button className="primary" disabled={busy || !!q || !d.title.trim() || !d.questions.length || (d.purpose === 'role' && !d.role_id)} onClick={() => void save(d)}>Enregistrer</button>
      </div>
    </div>
  );
}

function QuestionEditor({ value, save, cancel }: { value: Question; save: (q: Question) => void; cancel: () => void }) {
  const [d, setD] = useState<Question>({ ...value, choices: value.choices.length ? value.choices : ['', ''] });
  const choices = d.choices.map((c) => c.trim()).filter(Boolean);
  return (
    <div className="q-edit">
      <label>Question<input autoFocus maxLength={150} value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} /></label>
      <div className="vx-two">
        <label>Type de réponse<select value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as Question['kind'] })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="check-line"><input type="checkbox" checked={d.required} onChange={(e) => setD({ ...d, required: e.target.checked })} /> Réponse obligatoire</label>
      </div>
      {d.kind === 'choice' && d.choices.map((c, i) => <input key={i} aria-label={`Choix ${i + 1}`} placeholder={`Choix ${i + 1}`} maxLength={80} value={c} onChange={(e) => {
        const next = d.choices.map((x, j) => (j === i ? e.target.value : x));
        // Une ligne vide apparaît toute seule après la dernière.
        setD({ ...d, choices: next.every((x) => x.trim()) && next.length < 10 ? [...next, ''] : next });
      }} />)}
      <div className="row end"><button onClick={cancel}>Annuler</button><button className="primary" disabled={!d.title.trim() || (d.kind === 'choice' && choices.length < 2)} onClick={() => save({ ...d, title: d.title.trim(), choices: d.kind === 'choice' ? choices : [] })}>Valider</button></div>
    </div>
  );
}
