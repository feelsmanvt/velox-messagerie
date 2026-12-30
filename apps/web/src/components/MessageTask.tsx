// « Créer une tâche » depuis un message : la tâche garde un lien vers lui.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { closeModal, displayName, hasPerm, loadMembers, openModal, PERMS, toast, useStore } from '../lib/store';
import { Modal, Toggle } from './ui';

export const projectsOf = (server: any) => (server?.channels ?? []).filter((c: any) => c.kind === 'project' && (hasPerm(server.server.id, PERMS.CREATE_TASKS, c.id) || hasPerm(server.server.id, PERMS.MANAGE_PROJECTS, c.id)));

export function MessageTask({ message: m, serverId, text }: { message: any; serverId: number; text: string }) {
  const server = useStore((s) => s.servers[serverId]);
  const members = useStore((s) => s.members[serverId]);
  const projects = projectsOf(server);
  const from = server?.channels.find((c: any) => c.id === m.channel_id)?.name;
  const [title, setTitle] = useState(text.split('\n')[0].slice(0, 120));
  const [pid, setPid] = useState<number>(projects[0]?.id ?? 0);
  const [cols, setCols] = useState<any[]>([]);
  const [col, setCol] = useState(0);
  const [who, setWho] = useState(0);
  const [due, setDue] = useState('');
  const [reply, setReply] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!members) void loadMembers(serverId).catch(() => {}); }, [serverId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (pid) void api(`/channels/${pid}/project`).then((b) => { setCols(b.columns); setCol(b.columns[0]?.id ?? 0); }, (e: any) => toast(e.message, 'error')); }, [pid]);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/channels/${pid}/project/tasks`, { body: { title, description: text.slice(0, 4000), column_id: col || undefined, due_date: due || null, assignees: who ? [who] : [], source_message_id: m.id } });
      closeModal();
      toast('Tâche créée');
      if (reply) await api(`/channels/${m.channel_id}/messages`, { body: { content: `Tâche créée : « ${title.trim()} » dans <#${pid}>`, reply_to_id: m.id } }).catch((e: any) => toast(`Tâche créée, mais la réponse n'est pas partie : ${e.message}`, 'error'));
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  if (!projects.length) return <Modal title="Créer une tâche"><p>Aucun projet où vous pouvez écrire sur ce serveur.</p>{hasPerm(serverId, PERMS.MANAGE_CHANNELS) && <button className="primary" onClick={() => openModal('channelEdit', { serverId })}>Créer un salon de projet</button>}</Modal>;
  return (
    <Modal title="Créer une tâche" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !title.trim() || !pid} onClick={() => void save()}>Créer la tâche</button></>}>
      <blockquote className="task-quote"><small>Message de {displayName(m.author)}{from && <> dans <span className="no-i18n">{from}</span></>}</small><span className="no-i18n">{text.slice(0, 300)}{text.length > 300 ? '…' : ''}</span></blockquote>
      <label>Titre<input autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <div className="vx-two"><label>Projet<select value={pid} onChange={(e) => setPid(Number(e.target.value))}>{projects.map((p: any) => <option translate="no" key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Colonne<select value={col} onChange={(e) => setCol(Number(e.target.value))}>{cols.map((c) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></label></div>
      <div className="vx-two"><label>Pour<select value={who} onChange={(e) => setWho(Number(e.target.value))}><option value={0}>Personne</option>{(members ?? []).filter((u: any) => !u.bot).slice(0, 500).map((u: any) => <option translate="no" key={u.id} value={u.id}>{displayName(u)}</option>)}</select></label><label>Date<input type="date" min="2000-01-01" max="2100-12-31" value={due} onChange={(e) => setDue(e.target.value)} /></label></div>
      <Toggle checked={reply} onChange={setReply} label="Répondre avec un lien vers la tâche" />
      <small className="hint">La tâche garde un lien vers le message. Seuls les projets où vous pouvez écrire sont proposés.</small>
    </Modal>
  );
}
