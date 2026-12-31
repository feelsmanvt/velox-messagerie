// Quiz : choisir, écrire et garder ses propres quiz.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { startActivity } from '../lib/callActivity';
import { uiConfirm } from '../lib/dialog';
import { closeModal, toast } from '../lib/store';
import { Ic } from './Icon';
import { Modal, Spinner } from './ui';

type Question = { q: string; a: string[]; c: number };
type Mine = { id: number; title: string; questions: Question[] };
type Edit = { id?: number; title: string; questions: Question[] };
const blank = (): Question => ({ q: '', a: ['', ''], c: 0 });
const count = (n: number) => `${n} question${n > 1 ? 's' : ''}`;

export function QuizModal({ manage }: { manage?: boolean }) {
  const [data, setData] = useState<{ mine: Mine[]; ready: { id: string; title: string; count: number }[] } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const load = () => api('/me/quizzes').then(setData, (e) => toast(e.message, 'error'));
  useEffect(() => void load(), []);
  if (edit) return <Editor first={edit} onDone={() => { setEdit(null); void load(); }} />;
  const start = (id: number | string) => { closeModal(); void startActivity('quiz', id); };
  const remove = async (m: Mine) => {
    if (!(await uiConfirm(`Supprimer le quiz « ${m.title} » ?`))) return;
    await api(`/me/quizzes/${m.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
    void load();
  };
  return (
    <Modal title={manage ? 'Mes quiz' : 'Choisir un quiz'}>
      {!data ? <Spinner /> : (
        <div className="quiz-list">
          {!manage && <><h4>Fournis par Zouplin</h4>{data.ready.map((r) => <div key={r.id}><span><b translate="no">{r.title}</b><small className="muted">{count(r.count)}</small></span><button className="small primary" onClick={() => start(r.id)}>Lancer</button></div>)}<h4>Mes quiz</h4></>}
          {!data.mine.length && <p className="hint">Vous n'avez pas encore de quiz.</p>}
          {data.mine.map((m) => (
            <div key={m.id}>
              <span><b translate="no">{m.title}</b><small className="muted">{count(m.questions.length)}</small></span>
              <button className="icon-btn" title="Modifier" aria-label={`Modifier ${m.title}`} onClick={() => setEdit(structuredClone(m))}><Ic n="edit" /></button>
              <button className="icon-btn" title="Supprimer" aria-label={`Supprimer ${m.title}`} onClick={() => void remove(m)}><Ic n="trash" /></button>
              {!manage && <button className="small primary" onClick={() => start(m.id)}>Lancer</button>}
            </div>
          ))}
          <button disabled={data.mine.length >= 30} onClick={() => setEdit({ title: '', questions: [blank()] })}><Ic n="plus" /> Créer un quiz</button>
        </div>
      )}
    </Modal>
  );
}

function Editor({ first, onDone }: { first: Edit; onDone: () => void }) {
  const [e, setE] = useState(first);
  const [busy, setBusy] = useState(false);
  const set = (i: number, q: Partial<Question>) => setE({ ...e, questions: e.questions.map((x, n) => (n === i ? { ...x, ...q } : x)) });
  const save = async () => {
    setBusy(true);
    try {
      await api(e.id ? `/me/quizzes/${e.id}` : '/me/quizzes', { method: e.id ? 'PUT' : 'POST', body: { title: e.title, questions: e.questions } });
      toast('Quiz enregistré');
      onDone();
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  };
  const leave = async () => { if (JSON.stringify(e) === JSON.stringify(first) || (await uiConfirm('Quitter sans enregistrer ce quiz ?'))) onDone(); };
  return (
    <Modal wide title={first.id ? 'Modifier le quiz' : 'Créer un quiz'} onClose={() => void leave()}
      footer={<><button onClick={() => void leave()}>Retour</button><button className="primary" disabled={busy} onClick={() => void save()}>Enregistrer</button></>}>
      <label>Titre<input autoFocus={!first.id} value={e.title} maxLength={60} onChange={(x) => setE({ ...e, title: x.target.value })} /></label>
      {e.questions.map((q, i) => (
        <fieldset key={i} className="quiz-q">
          <legend>Question {i + 1}</legend>
          <div className="quiz-row"><input value={q.q} maxLength={200} placeholder="Votre question" aria-label={`Question ${i + 1}`} onChange={(x) => set(i, { q: x.target.value })} />
            {e.questions.length > 1 && <button className="icon-btn" title="Retirer la question" aria-label={`Retirer la question ${i + 1}`} onClick={() => setE({ ...e, questions: e.questions.filter((_, n) => n !== i) })}><Ic n="trash" /></button>}</div>
          {q.a.map((a, n) => (
            <div key={n} className="quiz-row">
              <input type="radio" name={`good-${i}`} checked={q.c === n} title="Bonne réponse" aria-label={`Réponse ${n + 1} : bonne réponse`} onChange={() => set(i, { c: n })} />
              <input value={a} maxLength={100} placeholder={`Réponse ${n + 1}`} aria-label={`Réponse ${n + 1}`} onChange={(x) => set(i, { a: q.a.map((y, m) => (m === n ? x.target.value : y)) })} />
              {q.a.length > 2 && <button className="icon-btn" title="Retirer" aria-label={`Retirer la réponse ${n + 1}`} onClick={() => set(i, { a: q.a.filter((_, m) => m !== n), c: q.c === n ? 0 : q.c > n ? q.c - 1 : q.c })}><Ic n="x" /></button>}
            </div>
          ))}
          {q.a.length < 4 && <button className="small" onClick={() => set(i, { a: [...q.a, ''] })}><Ic n="plus" /> Ajouter une réponse</button>}
        </fieldset>
      ))}
      <p className="hint">Cochez la bonne réponse. L'ordre des réponses est mélangé pendant la partie.</p>
      {e.questions.length < 30 && <button onClick={() => setE({ ...e, questions: [...e.questions, blank()] })}><Ic n="plus" /> Ajouter une question</button>}
    </Modal>
  );
}
