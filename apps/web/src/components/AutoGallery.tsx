// Galerie d'automatisations : modèles à installer, proposition de la sienne, relecture par l'équipe Zouplin.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { t } from '../lib/i18n';
import { openModal, toast } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { Empty, Modal, Spinner } from './ui';

const fail = (e: any) => toast(e.message, 'error');
export type Template = { id: number; name: string; description: string; trigger: any; conditions: any[]; actions: any[]; state: string; reason: string; official: boolean; mine: boolean; author: string | null; servers: number };
const ICONS: Record<string, IconName> = { join: 'userPlus', leave: 'logout', message: 'message', reaction: 'smile', voice_join: 'volume' };
const by = (x: Template) => (x.official ? 'Zouplin' : x.author ?? t('Compte supprimé'));
/** Les modèles de Zouplin sont dans la langue de l'interface, ceux des membres restent comme ils les ont écrits. */
const cls = (x: Template) => (x.official ? undefined : 'no-i18n');

export function AutoGallery({ onInstall }: { onInstall: (x: Template) => void }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('top');
  const [list, setList] = useState<Template[] | null>(null);
  const load = useCallback(() => void api<Template[]>(`/automation-templates?${new URLSearchParams({ q, sort })}`).then(setList, fail), [q, sort]);
  useEffect(() => { const id = setTimeout(load, q ? 250 : 0); return () => clearTimeout(id); }, [load]);
  return (
    <div className="col">
      <div className="row wrap"><input className="grow" value={q} placeholder="Rechercher un modèle" aria-label="Rechercher un modèle" onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Trier" value={sort} onChange={(e) => setSort(e.target.value)}><option value="top">Les plus utilisés</option><option value="new">Les plus récents</option></select></div>
      {!list ? <Spinner /> : !list.length && <Empty icon={<Ic n="zap" />} title="Aucun modèle trouvé" />}
      {list?.map((x) => (
        <div key={x.id} className="vx-line" data-template={x.id}><Ic n={ICONS[x.trigger.type] ?? 'zap'} /><span><b className={cls(x)}>{x.name}</b><small className={cls(x)}>{x.description}</small>
          <small><span className="no-i18n">{by(x)}</span> · {x.servers > 1 ? `${x.servers} serveurs` : `${x.servers} serveur`}{x.state === 'refused' && x.reason && <> · <span className="no-i18n">{x.reason}</span></>}</small></span>
          {x.state !== 'shown' && <span className="vx-tag">{x.state === 'pending' ? 'En relecture' : 'Refusé'}</span>}
          {x.mine && <button className="icon-btn" aria-label={`Retirer ${x.name} de la galerie`} onClick={() => void api(`/automation-templates/${x.id}`, { method: 'DELETE' }).then(load, fail)}><Ic n="trash" /></button>}
          {x.state === 'shown' && <button className="primary" onClick={() => onInstall(x)}>Installer</button>}</div>
      ))}
      <small className="hint">Chaque modèle est relu par l'équipe Zouplin avant d'apparaître. À l'installation, vous choisissez vos salons et vos rôles, et il reste éteint tant que vous ne l'activez pas.</small>
    </div>
  );
}

/** Proposer une de ses automatisations. */
export function ShareAutomation({ serverId, rules }: { serverId: number; rules: { id: number; name: string }[] }) {
  const back = () => openModal('serverSettings', { serverId, tab: 'automations' });
  const [id, setId] = useState(rules[0]?.id);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => { setBusy(true); await api(`/servers/${serverId}/automations/${id}/share`, { body: { description: text } }).then(() => { toast('Modèle envoyé à la relecture'); back(); }, fail); setBusy(false); };
  return (
    <Modal title="Proposer une automatisation" onClose={back} footer={<><button onClick={back}>Annuler</button><button className="primary" disabled={busy || !id || text.trim().length < 10} onClick={() => void send()}>Proposer</button></>}>
      <div className="col">
        <label>Automatisation<select value={id} onChange={(e) => setId(Number(e.target.value))}>{rules.map((r) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>Ce qu'elle fait, en une phrase<textarea autoFocus rows={2} maxLength={160} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <small className="hint">Vos salons et vos rôles sont retirés. Les messages et les mots choisis restent : vérifiez qu'ils ne contiennent rien de privé. Votre pseudo sera affiché.</small>
      </div>
    </Modal>
  );
}

/** Équipe Zouplin : modèles à relire. */
export function TemplatesTeam() {
  const [list, setList] = useState<Template[] | null>(null);
  const [reason, setReason] = useState<Record<number, string>>({});
  const load = useCallback(() => void api<Template[]>('/automation-templates/review').then(setList, fail), []);
  useEffect(load, [load]);
  const answer = (x: Template, accept: boolean) => void api(`/automation-templates/${x.id}/review`, { body: { accept, reason: reason[x.id] ?? '' } }).then(load, fail);
  if (!list) return <Spinner />;
  if (!list.length) return <Empty icon={<Ic n="check" />} title="Rien à traiter" />;
  return <>{list.map((x) => (
    <article key={x.id} className="bug-row">
      <div className="row"><b className="grow no-i18n">{x.name}</b><small className="hint no-i18n">{by(x)}</small></div>
      <p className="no-i18n">{x.description}</p>
      <pre className="mono tr-text">{JSON.stringify({ quand: x.trigger, si: x.conditions, alors: x.actions }, null, 1)}</pre>
      <div className="row wrap"><input className="grow" maxLength={300} placeholder="Raison (facultative)" aria-label="Raison" value={reason[x.id] ?? ''} onChange={(e) => setReason({ ...reason, [x.id]: e.target.value })} /><button onClick={() => answer(x, false)}>Refuser</button><button className="primary" onClick={() => answer(x, true)}>Accepter</button></div>
    </article>
  ))}</>;
}
