// Automatisations (« quand…, seulement si…, alors… ») et bot Réponses automatiques.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { displayName, EMPTY_ARR, openModal, toast, useStore } from '../lib/store';
import { AutoGallery } from './AutoGallery';
import { Ic, type IconName } from './Icon';
import { Empty, fmtTime, Spinner, Toggle } from './ui';
import { t } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');
type Rule = { id?: number; template?: number; name: string; enabled: boolean; trigger: any; conditions: any[]; actions: any[] };

const TRIGGERS: Record<string, [IconName, string]> = {
  join: ['userPlus', 'Un membre arrive'],
  leave: ['logout', 'Un membre part'],
  'message:any': ['message', 'Un message est envoyé'],
  'message:link': ['link', 'Un message contient un lien'],
  'message:image': ['image', 'Une image ou une vidéo est envoyée'],
  'message:words': ['search', 'Un message contient ces mots'],
  'message:exact': ['message', 'Un message est exactement'],
  reaction: ['smile', 'Une réaction est ajoutée'],
  voice_join: ['volume', 'Un membre rejoint un vocal'],
};
const CONDS: Record<string, string> = { joined_within: 'La personne est arrivée il y a moins de', account_within: 'Son compte a moins de', has_role: 'Elle a le rôle', not_role: "Elle n'a pas le rôle" };
const ACTIONS: Record<string, [IconName, string, 'message' | 'member' | '']> = {
  message: ['send', 'Envoyer un message', ''],
  notify: ['bell', "Prévenir l'équipe", ''],
  role_add: ['shield', 'Donner un rôle', 'member'],
  role_remove: ['shield', 'Retirer un rôle', 'member'],
  delete: ['trash', 'Supprimer le message', 'message'],
  react: ['smile', 'Ajouter une réaction', 'message'],
  thread: ['thread', 'Ouvrir une discussion', 'message'],
  pin: ['pin', 'Épingler le message', 'message'],
  warn: ['alert', 'Avertir la personne', 'member'],
  timeout: ['clock', 'Exclure temporairement', 'member'],
  quarantine: ['shield', 'Mettre en quarantaine', 'member'],
  kick: ['userMinus', 'Expulser la personne', 'member'],
  ban: ['ban', 'Bannir la personne', ''],
};
const NEW: Record<string, any> = { message: { channel_id: null, text: '' }, notify: { text: '' }, react: { emoji: '👍' }, thread: { name: '' }, role_add: { role_id: 0 }, role_remove: { role_id: 0 }, warn: { reason: '' }, timeout: { seconds: 600, reason: '' }, quarantine: { reason: '' }, ban: { reason: '', delete_messages: false } };
const LENGTHS: [number, string][] = [[60, '1 minute'], [600, '10 minutes'], [3600, '1 heure'], [86400, '1 jour'], [604800, '7 jours'], [2419200, '28 jours']];
const keyOf = (t: any) => (t.type === 'message' ? `message:${t.what}` : t.type);

export function AutomationsTab({ serverId }: { serverId: number }) {
  const [d, setD] = useState<any>(null);
  const [edit, setEdit] = useState<Rule | null>(null);
  const [gallery, setGallery] = useState(false);
  const channels = useStore((s) => s.servers[serverId]?.channels ?? EMPTY_ARR) as any[];
  const load = useCallback(() => void api(`/servers/${serverId}/automations`).then(setD, fail), [serverId]);
  useEffect(load, [load]);
  if (!d) return <Spinner />;
  if (edit) return <Editor serverId={serverId} rule={edit} onClose={() => { setEdit(null); load(); }} />;
  const where = (t: any) => (t.channels?.length ? ` dans ${t.channels.map((id: number) => channels.find((c) => c.id === id)?.name ?? 'un salon supprimé').join(', ')}` : '');
  return (
    <div className="col">
      <div className="row"><h3 className="grow">Automatisations ({d.list.length} sur {d.max})</h3><button className="primary" disabled={d.list.length >= d.max} onClick={() => setEdit({ name: '', enabled: true, trigger: { type: 'join' }, conditions: [], actions: [{ type: 'message', ...NEW.message }] })}><Ic n="plus" /> Créer</button></div>
      <div className="row wrap"><div className="vx-tabs grow" role="tablist">{[[false, 'Les miennes'], [true, 'Galerie']].map(([k, l]) => <button key={String(k)} role="tab" aria-selected={gallery === k} className={gallery === k ? 'active' : ''} onClick={() => setGallery(k as boolean)}>{l}</button>)}</div>
        <button disabled={!d.list.length} onClick={() => openModal('shareAutomation', { serverId, rules: d.list })}>Proposer la mienne</button></div>
      {gallery ? <AutoGallery onInstall={(x) => setEdit({ template: x.id, name: x.name, enabled: false, trigger: x.trigger, conditions: x.conditions, actions: x.actions })} /> : <>
      {!d.list.length && <Empty icon={<Ic n="zap" />} title="Aucune automatisation">Accueillir les nouveaux, ranger les photos, bloquer les liens : tout se choisit ici, sans code.</Empty>}
      {d.list.map((r: any) => (
        <div key={r.id} className="vx-line"><Ic n={TRIGGERS[keyOf(r.trigger)]?.[0] ?? 'zap'} /><span><b className="no-i18n">{r.name}</b><small>{t(TRIGGERS[keyOf(r.trigger)]?.[1] ?? '')}{where(r.trigger)} · {r.runs} fois ce mois-ci · avec les droits de {displayName(r.creator)}</small></span>
          <Toggle checked={r.enabled} label="" onChange={(enabled) => void api(`/servers/${serverId}/automations/${r.id}`, { method: 'PATCH', body: { enabled } }).then(load, fail)} />
          <button className="icon-btn" aria-label={`Modifier ${r.name}`} onClick={() => setEdit(r)}><Ic n="edit" /></button>
          <button className="icon-btn danger" aria-label={`Supprimer ${r.name}`} onClick={async () => { if (await uiConfirm(`Supprimer « ${r.name} » ?`, { ok: 'Supprimer', danger: true })) void api(`/servers/${serverId}/automations/${r.id}`, { method: 'DELETE' }).then(load, fail); }}><Ic n="trash" /></button></div>
      ))}
      {d.runs.length > 0 && <><b>Dernières exécutions</b>{d.runs.map((r: any) => <div key={r.id} className="vx-line"><Ic n={r.error ? 'alert' : 'check'} /><span><b className="no-i18n">{r.name}</b><small>{fmtTime(r.at)}{r.user && <> · {displayName(r.user)}</>}{r.error && ` : ${r.error}`}</small></span></div>)}</>}
      </>}
    </div>
  );
}

function Editor({ serverId, rule, onClose }: { serverId: number; rule: Rule; onClose: () => void }) {
  const [r, setR] = useState<Rule>(rule);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ text: string; image: boolean; out: any } | null>(null);
  const sp = useStore((s) => s.servers[serverId]) as any;
  const roles = (sp?.roles ?? []).filter((x: any) => !x.is_default);
  const texts = (sp?.channels ?? []).filter((c: any) => c.kind === 'text' || c.kind === 'announcement');
  const voices = (sp?.channels ?? []).filter((c: any) => c.kind === 'voice' || c.kind === 'stage');
  const t = r.trigger;
  const isMsg = t.type === 'message' || t.type === 'reaction';
  const can = (k: string) => (ACTIONS[k][2] === 'message' ? isMsg : ACTIONS[k][2] === 'member' ? t.type !== 'leave' : true);
  const up = (p: Partial<Rule>) => { setR({ ...r, ...p }); setTest(null); };
  const setT = (k: string) => {
    const [type, what] = k.split(':');
    const trigger = type === 'message' ? { type, what, words: t.words ?? [], channels: t.type === 'voice_join' ? [] : t.channels ?? [] } : type === 'reaction' ? { type, emoji: '', channels: [] } : type === 'voice_join' ? { type, channels: [] } : { type };
    up({ trigger, actions: r.actions.filter((a) => (ACTIONS[a.type][2] === 'message' ? type === 'message' || type === 'reaction' : ACTIONS[a.type][2] === 'member' ? type !== 'leave' : true)) });
  };
  const setA = (i: number, p: any) => up({ actions: r.actions.map((a, x) => (x === i ? { ...a, ...p } : a)) });
  const setC = (i: number, p: any) => up({ conditions: r.conditions.map((c, x) => (x === i ? { ...c, ...p } : c)) });
  const roleSelect = (v: number, on: (n: number) => void) => <select aria-label="Rôle" value={v} onChange={(e) => on(Number(e.target.value))}><option value={0}>Choisir un rôle</option>{roles.map((x: any) => <option translate="no" key={x.id} value={x.id}>{x.name}</option>)}</select>;
  const incomplete = !r.name.trim() || !r.actions.length || r.actions.some((a) => ('role_id' in a && !a.role_id) || ('text' in a && !a.text.trim()) || (a.type === 'message' && !a.channel_id && !isMsg)) || r.conditions.some((c) => 'role_id' in c && !c.role_id) || ((t.what === 'words' || t.what === 'exact') && !t.words?.length);
  const save = async () => {
    setBusy(true);
    await api(`/servers/${serverId}/automations${r.id ? `/${r.id}` : ''}`, { method: r.id ? 'PUT' : 'POST', body: r }).then(() => { toast('Automatisation enregistrée'); onClose(); }, fail);
    setBusy(false);
  };
  const tryIt = async () => { const base = test ?? { text: '', image: false, out: null }; await api(`/servers/${serverId}/automations/test`, { body: { draft: r, text: base.text, image: base.image } }).then((out) => setTest({ ...base, out }), fail); };
  return (
    <div className="col auto-edit">
      <div className="row"><button className="icon-btn" aria-label="Retour" onClick={onClose}><Ic n="back" /></button><h3 className="grow">{r.id ? 'Modifier' : 'Créer'} une automatisation</h3></div>
      {r.template && <div className="vx-note"><Ic n="info" /><div>Choisissez vos salons et vos rôles, puis enregistrez. Elle restera éteinte tant que vous ne l'activez pas.</div></div>}
      <label>Nom<input autoFocus maxLength={60} value={r.name} placeholder="Accueillir les nouveaux" onChange={(e) => up({ name: e.target.value })} /></label>
      <section className="auto-step"><Ic n="zap" /><div className="col"><small>Quand</small>
        <select aria-label="Déclencheur" value={keyOf(t)} onChange={(e) => setT(e.target.value)}>{Object.entries(TRIGGERS).map(([k, v]) => <option key={k} value={k}>{v[1]}</option>)}</select>
        {(t.what === 'words' || t.what === 'exact') && <Words value={t.words} onChange={(words) => up({ trigger: { ...t, words } })} />}
        {t.type === 'reaction' && <input maxLength={80} value={t.emoji} placeholder="Emoji (vide : n'importe lequel)" aria-label="Emoji" onChange={(e) => up({ trigger: { ...t, emoji: e.target.value } })} />}
        {'channels' in t && <ChannelPick list={t.type === 'voice_join' ? voices : texts} value={t.channels} onChange={(channels) => up({ trigger: { ...t, channels } })} />}
      </div></section>
      {r.conditions.map((c, i) => (
        <section key={i} className="auto-step"><Ic n="filter" /><div className="col"><small>Seulement si</small><div className="row wrap">
          <select aria-label="Condition" value={c.type} onChange={(e) => up({ conditions: r.conditions.map((x, y) => (y === i ? (e.target.value.endsWith('role') ? { type: e.target.value, role_id: 0 } : e.target.value === 'joined_within' ? { type: 'joined_within', days: 7 } : { type: 'account_within', hours: 24 }) : x)) })}>{Object.entries(CONDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {'role_id' in c ? roleSelect(c.role_id, (role_id) => setC(i, { role_id })) : 'days' in c ? <><input type="number" className="num" min={1} max={3650} value={c.days} aria-label="Jours" onChange={(e) => setC(i, { days: Number(e.target.value) })} /> jours</> : <><input type="number" className="num" min={1} max={87600} value={c.hours} aria-label="Heures" onChange={(e) => setC(i, { hours: Number(e.target.value) })} /> heures</>}
        </div></div><button className="icon-btn" aria-label="Retirer cette condition" onClick={() => up({ conditions: r.conditions.filter((_, x) => x !== i) })}><Ic n="x" /></button></section>
      ))}
      {r.actions.map((a, i) => (
        <section key={i} className="auto-step" data-state={test?.out ? (test.out.steps[i]?.ok ? 'ok' : 'ko') : undefined}><Ic n={ACTIONS[a.type][0]} /><div className="col"><small>{i ? 'Puis' : 'Alors'}</small>
          <select aria-label="Action" value={a.type} onChange={(e) => up({ actions: r.actions.map((x, y) => (y === i ? { type: e.target.value, ...NEW[e.target.value] } : x)) })}>{Object.entries(ACTIONS).filter(([k]) => can(k)).map(([k, v]) => <option key={k} value={k}>{v[1]}</option>)}</select>
          {a.type === 'message' && <><select aria-label="Salon du message" value={a.channel_id ?? 0} onChange={(e) => setA(i, { channel_id: Number(e.target.value) || null })}><option value={0}>{isMsg ? "Là où c'est arrivé" : 'Choisir un salon'}</option>{texts.map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select>
            <textarea rows={3} maxLength={1500} value={a.text} placeholder="Bienvenue {user} sur {server} !" aria-label="Message" onChange={(e) => setA(i, { text: e.target.value })} /><small className="muted">{'{user}'} : la personne. {'{server}'} : le nom du serveur.</small></>}
          {a.type === 'notify' && <input maxLength={300} value={a.text} placeholder="{user} a envoyé un lien" aria-label="Alerte" onChange={(e) => setA(i, { text: e.target.value })} />}
          {a.type === 'react' && <><input maxLength={80} value={a.emoji} aria-label="Emoji" onChange={(e) => setA(i, { emoji: e.target.value })} /><small className="muted">La réaction est ajoutée à votre nom.</small></>}
          {a.type === 'thread' && <input maxLength={80} value={a.name} placeholder="Nom (vide : début du message)" aria-label="Nom de la discussion" onChange={(e) => setA(i, { name: e.target.value })} />}
          {'role_id' in a && roleSelect(a.role_id, (role_id) => setA(i, { role_id }))}
          {a.type === 'timeout' && <select aria-label="Durée" value={a.seconds} onChange={(e) => setA(i, { seconds: Number(e.target.value) })}>{LENGTHS.map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select>}
          {'reason' in a && <input maxLength={300} value={a.reason} placeholder="Raison" aria-label="Raison" onChange={(e) => setA(i, { reason: e.target.value })} />}
          {a.type === 'ban' && <Toggle checked={a.delete_messages} onChange={(delete_messages) => setA(i, { delete_messages })} label="Supprimer aussi ses messages des 7 derniers jours" />}
          {test?.out && !test.out.steps[i]?.ok && <small className="error-text">Impossible : {test.out.steps[i]?.why}</small>}
        </div><button className="icon-btn" aria-label="Retirer cette action" onClick={() => up({ actions: r.actions.filter((_, x) => x !== i) })}><Ic n="x" /></button></section>
      ))}
      <div className="row wrap"><button disabled={r.actions.length >= 10} onClick={() => up({ actions: [...r.actions, { type: 'message', ...NEW.message }] })}><Ic n="plus" /> Ajouter une action</button>{t.type !== 'leave' && <button disabled={r.conditions.length >= 5} onClick={() => up({ conditions: [...r.conditions, { type: 'joined_within', days: 7 }] })}><Ic n="plus" /> Ajouter une condition</button>}<span className="grow" />
        <button disabled={incomplete} onClick={() => void tryIt()}><Ic n="flask" /> Essayer sans agir</button><button className="primary" disabled={busy || incomplete} onClick={() => void save()}>Enregistrer</button></div>
      {test && <section className="auto-test" role="status">
        {t.type === 'message' && <div className="row"><input className="grow" value={test.text} placeholder="Écrivez un message d'essai" aria-label="Message d'essai" onChange={(e) => setTest({ ...test, text: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && void tryIt()} /><label className="check"><input type="checkbox" checked={test.image} onChange={(e) => setTest({ ...test, image: e.target.checked })} /> avec une image</label></div>}
        <b>{!test.out.trigger ? 'Ce message ne déclenche rien' : !test.out.conditions ? 'Rien ne se passe : vous ne remplissez pas les conditions' : test.out.steps.every((x: any) => x.ok) ? 'Toutes les actions seraient faites' : 'Certaines actions ne marcheraient pas'}</b>
        <small className="muted">Essai fait sur vous. Rien n'a été envoyé ni changé.</small></section>}
      <small className="hint">Toutes les actions sont possibles, y compris bannir. Une automatisation ne peut jamais faire plus que la personne qui l'a enregistrée.</small>
    </div>
  );
}

function Words({ value, onChange }: { value: string[]; onChange: (w: string[]) => void }) {
  const [text, setText] = useState((value ?? []).join(', '));
  return <input value={text} placeholder="mot, autre expression" aria-label="Mots à repérer, séparés par des virgules" onChange={(e) => { setText(e.target.value); onChange(e.target.value.split(',').map((w) => w.trim()).filter(Boolean).slice(0, 30)); }} />;
}

function ChannelPick({ list, value, onChange }: { list: any[]; value: number[]; onChange: (v: number[]) => void }) {
  return (
    <div className="vx-chips">{value.map((id) => <button key={id} className="on" aria-label="Retirer ce salon" onClick={() => onChange(value.filter((x) => x !== id))}>{list.find((c) => c.id === id)?.name ?? 'Salon supprimé'} <Ic n="x" /></button>)}
      <select aria-label="Limiter à un salon" value={0} onChange={(e) => onChange([...value, Number(e.target.value)])}><option value={0}>{value.length ? 'Ajouter un salon' : 'Dans tous les salons'}</option>{list.filter((c) => !value.includes(c.id)).map((c) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></div>
  );
}

export function RepliesSettings({ state, channels, onSave }: { state: { enabled: boolean; config: any }; channels: any[]; onSave: (s: any) => void }) {
  const c = { replies: [], channels: [], cooldown: 30, ...state.config };
  const [d, setD] = useState<{ i: number; when: string; reply: string; exact: boolean } | null>(null);
  const set = (p: any) => onSave({ ...state, config: { ...c, ...p } });
  const put = () => { if (!d) return; const l = [...c.replies]; const v = { when: d.when, reply: d.reply, exact: d.exact }; if (d.i < 0) l.push(v); else l[d.i] = v; set({ replies: l }); setD(null); };
  return (
    <section className="bot-card" data-bot="replies">
      <header><Ic n="message" /><div><b>Réponses automatiques</b><small>Répond tout seul quand un message contient des mots choisis.</small></div><Toggle checked={state.enabled} onChange={(v) => onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && <div className="bot-body">
        {c.replies.map((r: any, i: number) => <div key={i} className="vx-line"><Ic n="message" /><span><b className="no-i18n">« {r.when} »</b><small>{r.exact ? 'Message exact' : 'Contient ces mots'} · <span className="no-i18n">{r.reply.slice(0, 80)}</span></small></span><button className="icon-btn" aria-label={`Modifier ${r.when}`} onClick={() => setD({ i, ...r })}><Ic n="edit" /></button><button className="icon-btn" aria-label={`Supprimer ${r.when}`} onClick={() => set({ replies: c.replies.filter((_: any, x: number) => x !== i) })}><Ic n="trash" /></button></div>)}
        {d ? <div className="auto-test"><label>Quand le message {d.exact ? 'est exactement' : 'contient'}<input autoFocus maxLength={100} value={d.when} onChange={(e) => setD({ ...d, when: e.target.value })} /></label><Toggle checked={d.exact} onChange={(exact) => setD({ ...d, exact })} label="Message exact seulement" />
          <label>Répondre<textarea rows={3} maxLength={1000} value={d.reply} onChange={(e) => setD({ ...d, reply: e.target.value })} /></label><div className="row"><button onClick={() => setD(null)}>Annuler</button><button className="primary" disabled={!d.when.trim() || !d.reply.trim()} onClick={put}>Enregistrer</button></div></div>
          : <button disabled={c.replies.length >= 30} onClick={() => setD({ i: -1, when: '', reply: '', exact: false })}><Ic n="plus" /> Ajouter une réponse</button>}
        <label>Attendre entre deux réponses<select value={c.cooldown} onChange={(e) => set({ cooldown: Number(e.target.value) })}>{[[5, '5 secondes'], [30, '30 secondes'], [120, '2 minutes'], [600, '10 minutes'], [3600, '1 heure']].map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select></label>
        <ChannelPick list={channels} value={c.channels} onChange={(v) => set({ channels: v })} />
      </div>}
    </section>
  );
}
