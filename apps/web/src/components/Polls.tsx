// Sondages : création, vote, résultats et message automatique de fin.
// Conversation chiffrée : la question et les réponses viennent de l'enveloppe du message (`secret`),
// le serveur ne connaît que le nombre de réponses.
import { useEffect, useState } from 'react';
import { Ic } from './Icon';
import { Avatar, Modal, Toggle } from './ui';
import { api } from '../lib/api';
import { decryptPayload, encryptPayload, type SecretPoll } from '../lib/crypto';
import { uiConfirm } from '../lib/dialog';
import { channelInfo } from '../lib/send';
import { closeModal, displayName, hasPerm, type Message, patchMessage, PERMS, toast, useStore } from '../lib/store';
import { loc, f } from '../lib/i18n';

const when = (iso: string) => {
  const d = new Date(iso);
  const day = d.toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  return f('{0} à {1}', day, d.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' }));
};
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Se redessine à la date de fermeture, pour bloquer les votes sans attendre le serveur. */
function useClosed(p: any): boolean {
  const [, tick] = useState(0);
  useEffect(() => {
    if (p.closed_at || !p.ends_at) return;
    const ms = new Date(p.ends_at).getTime() - Date.now();
    if (ms <= 0 || ms > 2 ** 31 - 1) return;
    const t = setTimeout(() => tick((n) => n + 1), ms + 50);
    return () => clearTimeout(t);
  }, [p.closed_at, p.ends_at]);
  return !!p.closed_at || (!!p.ends_at && new Date(p.ends_at) <= new Date());
}

export function Poll({ m, secret, serverId }: { m: Message; secret?: SecretPoll; serverId?: number | null }) {
  const p = m.poll;
  const me = useStore((s) => s.me);
  const closed = useClosed(p);
  const mine: number[] = p.my_votes ?? [];
  const question = secret?.question ?? p.question;
  const options: string[] = (secret?.options ?? p.options).slice(0, p.options.length);
  const hidden = p.counts == null;
  const voters: number = p.total_voters ?? 0;
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<Record<string, any[]> | null>(null);
  const [busy, setBusy] = useState(false);
  const canClose = !!me && (p.author_id === me.id || (!!serverId && hasPerm(serverId, PERMS.MANAGE_MESSAGES, m.channel_id)));
  const showWho = !p.anonymous && !hidden && voters > 0;

  // Liste ouverte : relue à chaque nouveau vote.
  const key = JSON.stringify(p.counts ?? null) + voters;
  useEffect(() => {
    if (!open || !showWho) return;
    let alive = true;
    api(`/polls/${p.id}/votes`).then((r) => alive && setWho(r)).catch((e) => alive && toast(e.message, 'error'));
    return () => { alive = false; };
  }, [open, showWho, key, p.id]);

  const vote = async (i: number) => {
    if (closed || busy) return;
    const next = p.multiple ? (mine.includes(i) ? mine.filter((x) => x !== i) : [...mine, i]) : mine.includes(i) ? [] : [i];
    setBusy(true);
    patchMessage(m.channel_id, m.id, (x) => ({ poll: { ...x.poll, my_votes: next } }));
    try {
      const res = await api(`/polls/${p.id}/vote`, { body: { options: next } });
      patchMessage(m.channel_id, m.id, (x) => ({ poll: { ...x.poll, counts: res.counts, total_voters: res.total_voters, my_votes: res.my_votes } }));
    } catch (e: any) {
      patchMessage(m.channel_id, m.id, (x) => ({ poll: { ...x.poll, my_votes: mine } }));
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const toggleClosed = async () => {
    if (!closed && !(await uiConfirm('Fermer ce sondage ? Plus personne ne pourra voter et le résultat sera publié dans le salon.'))) return;
    await api(`/polls/${p.id}/${closed ? 'reopen' : 'close'}`, { method: 'POST' }).catch((e) => toast(e.message, 'error'));
  };

  return (
    <div className="poll" role="group" aria-label="Sondage">
      <div className="poll-q no-i18n">{question}</div>
      <small className="poll-info">
        {p.anonymous ? 'Vote anonyme' : 'Vote public'} · {p.multiple ? 'plusieurs choix' : 'un seul choix'}
        {closed ? ' · fermé' : p.ends_at ? ` · ferme ${when(p.ends_at)}` : ''}
      </small>
      {options.map((o, i) => {
        const c = p.counts?.[i] ?? 0;
        const pct = voters ? Math.round((c / voters) * 100) : 0;
        const on = mine.includes(i);
        return (
          <button key={i} className={`poll-opt ${on ? 'chosen' : ''}`} aria-pressed={on} onClick={() => void vote(i)} disabled={closed}>
            {!hidden && <span className="poll-fill" style={{ width: pct + '%' }} />}
            <span className={`poll-mark ${p.multiple ? '' : 'round'}`}>{on && p.multiple && <Ic n="check" />}</span>
            <span className="poll-label no-i18n">{o}</span>
            {!hidden && <span className="poll-pct">{c} · {pct} %</span>}
          </button>
        );
      })}
      {hidden && <small className="poll-info"><Ic n="eyeOff" /> Votez pour voir les résultats</small>}
      <div className="poll-foot">
        <small className="poll-info">{voters ? plural(voters, 'personne a voté', 'personnes ont voté') : 'Aucun vote pour le moment'}</small>
        {showWho && <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Masquer les votes' : 'Voir les votes'}</button>}
        {canClose && m.id > 0 && <button onClick={() => void toggleClosed()}>{closed ? 'Rouvrir' : 'Fermer le sondage'}</button>}
      </div>
      {open && showWho && who && (
        <div className="poll-who">
          {options.map((o, i) => (
            <div key={i} className="poll-who-row">
              <span className="poll-who-opt no-i18n">{o}</span>
              <span className="poll-who-list no-i18n">
                {(who[i] ?? []).map((u) => <span key={u.id}><Avatar user={u} size={18} noFrame /> {u.id === me?.id ? 'Vous' : displayName(u)}</span>)}
                {!who[i]?.length && '–'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Message automatique publié à la fermeture. */
export function PollResult({ m }: { m: Message }) {
  const p = m.poll;
  const src = p.source;
  const [secret, setSecret] = useState<SecretPoll | null>(null);
  useEffect(() => {
    if (!src?.encrypted) return;
    let alive = true;
    decryptPayload(src.content, { author: src.author_id, channel: m.channel_id }).then((x) => alive && x.poll && setSecret(x.poll)).catch(() => {});
    return () => { alive = false; };
  }, [src?.content]);
  const question = secret?.question ?? (p.question || 'Sondage');
  const voters: number = p.total_voters ?? 0;
  const rows = (p.options as string[])
    .map((o, i) => ({ o: secret?.options[i] ?? (o || `Réponse ${i + 1}`), c: (p.counts?.[i] ?? 0) as number, i }))
    .sort((a, b) => b.c - a.c || a.i - b.i);
  const best = rows[0]?.c ?? 0;
  const win = rows.filter((r) => r.c === best);
  const show = () => {
    const el = document.getElementById('msg-' + src?.id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else toast('Ce sondage est plus haut dans la conversation');
  };
  return (
    <div className="poll poll-result" role="group" aria-label="Résultat du sondage">
      <div className="poll-q no-i18n">{question}</div>
      <small className="poll-info">Fermé {when(p.closed_at ?? m.created_at)} · {voters ? plural(voters, 'personne a voté', 'personnes ont voté') : 'aucun vote'}</small>
      {rows.map((r) => {
        const pct = voters ? Math.round((r.c / voters) * 100) : 0;
        return (
          <div key={r.i} className={`poll-bar ${best > 0 && r.c === best ? 'win' : ''}`}>
            <span className="no-i18n">{r.o}</span><span>{pct} %</span>
            <i><b style={{ width: pct + '%' }} /></i>
          </div>
        );
      })}
      <div className="poll-foot">
        <span className="grow">
          {!best ? 'Personne n’a voté' : win.length === 1
            ? <><b className="no-i18n">{win[0].o}</b> l’emporte avec {plural(best, 'vote', 'votes')}</>
            : <>Égalité entre <b className="no-i18n">{win.map((w) => w.o).join(', ')}</b> ({plural(best, 'vote', 'votes')})</>}
        </span>
        {src?.id && <button onClick={show}>Voir le sondage</button>}
      </div>
    </div>
  );
}

const DURATIONS: [string, number][] = [['1 heure', 1], ['1 jour', 24], ['1 semaine', 168], ['Date précise', -1], ['Sans limite', 0]];

export function PollModal({ channelId }: { channelId: number }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [anonymous, setAnonymous] = useState(false);
  const [multiple, setMultiple] = useState(false);
  const [hide, setHide] = useState(false);
  const [hours, setHours] = useState(24);
  const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [date, setDate] = useState(() => local(Date.now() + 7 * 24 * 3600_000));
  const [busy, setBusy] = useState(false);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  const create = async () => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = { multiple, anonymous, hide_results: hide };
      if (hours === -1) {
        const at = new Date(date);
        if (!(at.getTime() > Date.now() + 60_000)) throw new Error('Choisissez une date dans le futur');
        body.ends_at = at.toISOString();
      } else body.duration_hours = hours || null;
      const info = channelInfo(channelId);
      if (info.e2ee) {
        const poll: SecretPoll = { question: question.trim(), options: filled };
        // `text` : aperçu des notifications et applications qui ne connaissent pas encore les sondages chiffrés.
        body.encrypted_content = await encryptPayload({ text: `Sondage : ${poll.question}`, poll }, info.recipients, channelId);
        body.option_count = filled.length;
      } else Object.assign(body, { question, options: filled });
      await api(`/channels/${channelId}/polls`, { body });
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title="Créer un sondage" footer={<><button onClick={() => closeModal()}>Annuler</button><button className="primary" disabled={busy || !question.trim() || filled.length < 2} onClick={() => void create()}>Publier le sondage</button></>}>
      <label>Question<input autoFocus value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} /></label>
      <div className="field">
        <span className="field-label">Réponses (2 à 10)</span>
        {options.map((o, i) => (
          <div key={i} className="row">
            <input className="grow" aria-label={`Réponse ${i + 1}`} placeholder={`Réponse ${i + 1}`} value={o} maxLength={100} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} />
            {options.length > 2 && <button className="icon-btn" aria-label="Retirer cette réponse" onClick={() => setOptions(options.filter((_, j) => j !== i))}><Ic n="x" /></button>}
          </div>
        ))}
        {options.length < 10 && <button className="poll-add" onClick={() => setOptions([...options, ''])}><Ic n="plus" /> Ajouter une réponse</button>}
      </div>
      <div className="field">
        <span className="field-label">Qui voit les votes</span>
        <div className="poll-choice">
          <button className={anonymous ? '' : 'on'} aria-pressed={!anonymous} onClick={() => setAnonymous(false)}><b>Public</b><small>Chacun voit qui a voté quoi</small></button>
          <button className={anonymous ? 'on' : ''} aria-pressed={anonymous} onClick={() => setAnonymous(true)}><b>Anonyme</b><small>Seuls les totaux sont visibles</small></button>
        </div>
      </div>
      <div className="field">
        <span className="field-label">Fermeture</span>
        <div className="poll-pills">
          {DURATIONS.map(([l, h]) => <button key={h} className={hours === h ? 'on' : ''} aria-pressed={hours === h} onClick={() => setHours(h)}>{l}</button>)}
        </div>
        {hours === -1 && <input type="datetime-local" aria-label="Date de fermeture" value={date} min={local(Date.now())} max={local(Date.now() + 365 * 24 * 3600_000)} onChange={(e) => setDate(e.target.value)} />}
      </div>
      <Toggle checked={multiple} onChange={setMultiple} label="Autoriser plusieurs réponses" />
      <Toggle checked={hide} onChange={setHide} label="Cacher les résultats jusqu’au vote" />
    </Modal>
  );
}
