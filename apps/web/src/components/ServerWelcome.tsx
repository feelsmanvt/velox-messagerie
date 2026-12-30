// Accueil guidé d'un serveur : questions posées au nouveau membre, et leurs réglages.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { renderMarkdown } from '../lib/markdown';
import { closeModal, navigate, openModal, S, setS, toast, useStore } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { Empty, Modal, Toggle } from './ui';
import { f, t } from '../lib/i18n';

type Answer = { id: string; label: string; icon: string; roles: any[]; channels: any[] };
type Question = { id: string; title: string; multiple: boolean; answers: Answer[] };

const ICONS: IconName[] = ['sparkles', 'camera', 'image', 'palette', 'game', 'music', 'video', 'code', 'globe', 'users', 'star', 'flame', 'trophy', 'calendar', 'bell', 'megaphone', 'help', 'compass'];
const iconOf = (n: string): IconName => ((ICONS as string[]).includes(n) ? (n as IconName) : 'sparkles');
const and = (l: string[]) => (l.length < 2 ? l.join('') : f('{0} et {1}', l.slice(0, -1).join(', '), l[l.length - 1]));

/** Ce qu'une réponse apporte : « Ouvre #a et #b · Donne le rôle X ». */
function gives(a: Answer) {
  const out: string[] = [];
  if (a.channels.length) out.push(`Ouvre ${and(a.channels.map((c) => '#' + c))}`);
  if (a.roles.length) out.push(`Donne ${a.roles.length > 1 ? 'les rôles' : 'le rôle'} ${and(a.roles)}`);
  return out.join(' · ');
}

// ------------------------------------------------------------------ Le nouveau membre

function Questions({ name, questions, required, initial, onDone, onSkip, onClose, busy }: {
  name: string; questions: Question[]; required: boolean; initial: Record<string, string[]>;
  onDone: (a: Record<string, string[]>) => void; onSkip?: () => void; onClose: () => void; busy?: boolean;
}) {
  const [i, setI] = useState(0);
  const [sel, setSel] = useState<Record<string, string[]>>(initial);
  const q = questions[i];
  if (!q) return null;
  const mine = sel[q.id] ?? [];
  const flip = (id: string) => setSel({ ...sel, [q.id]: mine.includes(id) ? mine.filter((x) => x !== id) : q.multiple ? [...mine, id] : [id] });
  const last = i === questions.length - 1;
  return (
    <Modal title={`Bienvenue dans ${name}`} onClose={onClose} footer={
      <div className="srv-welcome-foot">
        {i > 0 ? <button onClick={() => setI(i - 1)}>Retour</button> : onSkip ? <button onClick={onSkip} disabled={busy}>Passer</button> : <span />}
        <button className="primary" disabled={busy || (required && !mine.length)} onClick={() => (last ? onDone(sel) : setI(i + 1))}>{last ? 'Terminer' : 'Suivant'}</button>
      </div>}>
      <div className="srv-welcome">
        <div className="srv-welcome-steps" role="progressbar" aria-valuemin={1} aria-valuemax={questions.length} aria-valuenow={i + 1}>{questions.map((x, k) => <i key={x.id} className={k <= i ? 'on' : ''} />)}</div>
        <div>
          <h3 translate="no">{q.title}</h3>
          <small className="muted">Question {i + 1} sur {questions.length} · {q.multiple ? 'Plusieurs réponses possibles' : 'Une seule réponse'}</small>
        </div>
        {q.answers.map((a) => (
          <button key={a.id} className={`srv-welcome-answer ${mine.includes(a.id) ? 'on' : ''}`} aria-pressed={mine.includes(a.id)} onClick={() => flip(a.id)}>
            <Ic n={iconOf(a.icon)} />
            <span><b translate="no">{a.label}</b>{gives(a) && <small>{gives(a)}</small>}</span>
            {mine.includes(a.id) && <Ic n="check" />}
          </button>
        ))}
        <small className="muted">Vous pourrez changer vos réponses dans le menu du serveur.</small>
      </div>
    </Modal>
  );
}

/** Serveurs dont l'accueil facultatif a déjà été montré pendant cette session. */
const seen = new Set<number>();

/** Ouvre l'accueil à l'arrivée sur un serveur qui l'attend. */
export function useWelcome(serverId: number | null) {
  const state = useStore((s) => (serverId ? s.servers[serverId]?.me?.onboarding : undefined));
  const needRules = useStore((s) => {
    const sp = serverId ? s.servers[serverId] : null;
    return !!sp?.server.rules && !sp.me?.accepted_rules && sp.server.owner_id !== s.me?.id;
  });
  const busy = useStore((s) => !!s.modal);
  useEffect(() => {
    if (!serverId || busy || seen.has(serverId)) return;
    // Obligatoire : aucun salon n'est visible, le règlement est donc montré dans la même fenêtre.
    if (state === 'required' || (state === 'todo' && !needRules)) {
      seen.add(serverId);
      openModal('welcome', { serverId });
    }
  }, [serverId, state, needRules, busy]);
}

export function WelcomeModal({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/servers/${serverId}/onboarding`).then(setD).catch((e) => { toast(e.message, 'error'); closeModal(); });
  }, [serverId]);
  if (!sp) return null;
  if (sp.server.rules && !sp.me?.accepted_rules && sp.server.owner_id !== S().me?.id)
    return (
      <Modal title={`Bienvenue dans ${sp.server.name}`} footer={
        <button className="primary" onClick={async () => {
          try {
            await api(`/servers/${serverId}/accept-rules`, { method: 'POST' });
            const cur = S().servers[serverId];
            if (cur) setS({ servers: { ...S().servers, [serverId]: { ...cur, me: { ...cur.me, accepted_rules: true } } } });
          } catch (e: any) {
            toast(e.message, 'error');
          }
        }}>J'accepte les règles</button>}>
        <div className="msg-content rules" dangerouslySetInnerHTML={{ __html: renderMarkdown(sp.server.rules) }} />
      </Modal>
    );
  if (!d) return <Modal title={`Bienvenue dans ${sp.server.name}`}><p className="hint">Chargement…</p></Modal>;
  const answer = async (answers: Record<string, string[]>) => {
    setBusy(true);
    try {
      const p: any = await api(`/servers/${serverId}/onboarding/answer`, { body: { answers } });
      setS({ servers: { ...S().servers, [serverId]: p } });
      closeModal();
      const r = S().route as any;
      // Premier salon ouvert : plus rien n'était affiché avant la réponse.
      if (r.view === 'server' && r.serverId === serverId && !r.channelId) navigate({ view: 'server', serverId });
      toast(d.state === 'done' ? 'Réponses enregistrées' : `Bienvenue dans ${sp.server.name}`);
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  const skip = async () => {
    try {
      await api(`/servers/${serverId}/onboarding/skip`, { body: {} });
      const cur = S().servers[serverId];
      if (cur && cur.me?.onboarding === 'todo') setS({ servers: { ...S().servers, [serverId]: { ...cur, me: { ...cur.me, onboarding: 'skipped' } } } });
    } catch { /* reproposé à la prochaine ouverture */ }
    closeModal();
  };
  return <Questions name={sp.server.name} questions={d.questions} required={d.required} initial={d.answers ?? {}} busy={busy}
    onDone={(a) => void answer(a)} onSkip={d.state === 'required' ? undefined : d.state === 'todo' ? () => void skip() : closeModal} onClose={closeModal} />;
}

/** Accueil obligatoire pas encore rempli : rien d'autre n'est visible. */
export function WelcomeGate({ serverId }: { serverId: number }) {
  const name = useStore((s) => s.servers[serverId]?.server.name);
  return (
    <div className="center-msg srv-welcome-gate">
      <Ic n="sparkles" />
      <h3>Bienvenue dans {name}</h3>
      <p className="muted">Répondez à quelques questions pour voir les salons.</p>
      <button className="primary" onClick={() => openModal('welcome', { serverId })}>Commencer</button>
    </div>
  );
}

// ------------------------------------------------------------------ Réglages

const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12);

export function WelcomeSettings({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const [d, setD] = useState<{ enabled: boolean; required: boolean; questions: Question[] } | null>(null);
  const [saved, setSaved] = useState('');
  const [edit, setEdit] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = (r: any) => { setD(r); setSaved(JSON.stringify(r)); };
  useEffect(() => {
    api(`/servers/${serverId}/onboarding/settings`).then(load).catch((e) => toast(e.message, 'error'));
  }, [serverId]);
  if (!d || !sp) return <Empty icon={<Ic n="sparkles" />} title="Chargement…" />;
  const dirty = JSON.stringify(d) !== saved;
  const channels = (sp.channels ?? []).filter((c: any) => !c.ticket_owner && !c.is_ticket);
  const roles = (sp.roles ?? []).filter((r: any) => !r.is_default);
  const names = (ids: number[], from: any[], pre = '') => ids.map((i) => from.find((x: any) => x.id === i)).filter(Boolean).map((x: any) => pre + x.name);
  const setQ = (qid: string, patch: Partial<Question>) => setD({ ...d, questions: d.questions.map((q) => (q.id === qid ? { ...q, ...patch } : q)) });
  const setA = (q: Question, aid: string, patch: Partial<Answer>) => setQ(q.id, { answers: q.answers.map((a) => (a.id === aid ? { ...a, ...patch } : a)) });
  const save = async () => {
    setBusy(true);
    try {
      load(await api(`/servers/${serverId}/onboarding/settings`, { method: 'PUT', body: d }));
      setEdit(null);
      toast('Accueil guidé enregistré');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const addQuestion = () => {
    const a = newId();
    setD({ ...d, questions: [...d.questions, { id: newId(), title: '', multiple: true, answers: [{ id: a, label: '', icon: 'sparkles', roles: [], channels: [] }] }] });
    setEdit(a);
  };
  const flip = (l: number[], id: number) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]);
  return (
    <div className="srv-welcome-settings">
      <h3>Accueil guidé</h3>
      <Toggle checked={d.enabled} onChange={(enabled) => setD({ ...d, enabled })} label="Activer l'accueil guidé" hint="Les nouveaux membres répondent à quelques questions en arrivant." />
      <Toggle checked={d.required} onChange={(required) => setD({ ...d, required })} label="Réponse obligatoire" hint="Aucun salon n'est visible avant d'avoir répondu. Sinon, un bouton « Passer » est affiché." />
      {d.questions.map((q, i) => (
        <section key={q.id} className="srv-welcome-q">
          <div className="srv-welcome-q-head">
            <b>{i + 1}.</b>
            <input aria-label={`Question ${i + 1}`} placeholder="Votre question" maxLength={120} value={q.title} onChange={(e) => setQ(q.id, { title: e.target.value })} />
            <button className="icon-btn" title="Supprimer la question" onClick={async () => {
              if (q.title && !(await uiConfirm(`Supprimer la question « ${q.title} » ?`, { danger: true, ok: 'Supprimer' }))) return;
              setD((x) => x && { ...x, questions: x.questions.filter((y) => y.id !== q.id) });
            }}><Ic n="trash" /></button>
          </div>
          <button className="link-btn" title="Changer" onClick={() => setQ(q.id, { multiple: !q.multiple })}>{q.multiple ? 'Plusieurs réponses possibles' : 'Une seule réponse'}</button>
          {q.answers.map((a) => (
            <div key={a.id} className="srv-welcome-a">
              <div className="row">
                <Ic n={iconOf(a.icon)} />
                <span className="grow"><b>{a.label || 'Nouvelle réponse'}</b>
                  <small className="muted">{[a.channels.length && `Salons : ${names(a.channels, channels, '#').join(', ')}`, a.roles.length && `Rôle${a.roles.length > 1 ? 's' : ''} : ${names(a.roles, roles).join(', ')}`].filter(Boolean).join(' · ') || 'Ne donne rien pour le moment'}</small></span>
                <button onClick={() => setEdit(edit === a.id ? null : a.id)}>{edit === a.id ? 'Fermer' : 'Modifier'}</button>
              </div>
              {edit === a.id && (
                <div className="srv-welcome-edit">
                  <label>Réponse<input autoFocus={!!q.title} maxLength={60} value={a.label} onChange={(e) => setA(q, a.id, { label: e.target.value })} /></label>
                  <div className="srv-welcome-icons" role="group" aria-label="Icône">{ICONS.map((n) => <button key={n} className={`icon-btn ${iconOf(a.icon) === n ? 'active' : ''}`} aria-label={n} onClick={() => setA(q, a.id, { icon: n })}><Ic n={n} /></button>)}</div>
                  <b>Salons ouverts</b>
                  <div className="tag-row">{channels.map((c: any) => <button translate="no" key={c.id} className={`forum-tag ${a.channels.includes(c.id) ? 'active' : ''}`} onClick={() => setA(q, a.id, { channels: flip(a.channels, c.id) })}>#{c.name}</button>)}</div>
                  <small className="muted">Pour qu'un salon ne s'ouvre qu'avec cette réponse, rendez-le d'abord privé dans ses permissions.</small>
                  <b>Rôles donnés</b>
                  <div className="tag-row">{roles.map((r: any) => <button translate="no" key={r.id} className={`forum-tag ${a.roles.includes(r.id) ? 'active' : ''}`} onClick={() => setA(q, a.id, { roles: flip(a.roles, r.id) })}>{r.name}</button>)}</div>
                  {q.answers.length > 1 && <div><button className="danger" onClick={() => setQ(q.id, { answers: q.answers.filter((x) => x.id !== a.id) })}><Ic n="trash" /> Supprimer la réponse</button></div>}
                </div>
              )}
            </div>
          ))}
          {q.answers.length < 10 && <div><button onClick={() => { const id = newId(); setQ(q.id, { answers: [...q.answers, { id, label: '', icon: 'sparkles', roles: [], channels: [] }] }); setEdit(id); }}><Ic n="plus" /> Ajouter une réponse</button></div>}
        </section>
      ))}
      <div className="row wrap">
        {d.questions.length < 5 && <button onClick={addQuestion}><Ic n="plus" /> Ajouter une question</button>}
        {d.questions.length > 0 && <button onClick={() => setPreview(true)}><Ic n="eye" /> Voir comme un nouveau</button>}
        <span className="muted">{d.questions.length} sur 5</span>
        {dirty && <button className="primary" disabled={busy} onClick={() => void save()}>Enregistrer</button>}
      </div>
      {preview && createPortal(
        <Questions name={sp.server.name} required={d.required} initial={{}} onClose={() => setPreview(false)} onDone={() => setPreview(false)} onSkip={d.required ? undefined : () => setPreview(false)}
          questions={d.questions.map((q) => ({ ...q, title: q.title || 'Votre question', answers: q.answers.map((a) => ({ ...a, label: a.label || 'Nouvelle réponse', roles: names(a.roles, roles), channels: names(a.channels, channels) })) }))} />,
        document.body,
      )}
    </div>
  );
}
