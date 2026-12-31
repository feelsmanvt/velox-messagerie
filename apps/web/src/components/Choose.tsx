// Barre affichée à la place de la zone d'écriture quand des messages sont choisis.
import { useEffect } from 'react';
import { api } from '../lib/api';
import { stopChoose, useChoose } from '../lib/choose';
import { uiConfirm } from '../lib/dialog';
import { readableText } from '../lib/send';
import { displayName, getUser, hasPerm, openModal, PERMS, S, toast } from '../lib/store';
import { Ic } from './Icon';
import { copy } from './ui';

export function ChooseBar({ channelId, serverId }: { channelId: number; serverId: number | null }) {
  const ids = useChoose((s) => s.ids);
  const n = ids.length;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !S().modal) stopChoose(); };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); stopChoose(); };
  }, []);
  // Dans l'ordre de la conversation, pas celui des clics.
  const chosen = () => (S().messages[channelId] ?? []).filter((m) => useChoose.getState().ids.includes(m.id));
  const all = !!serverId && hasPerm(serverId, PERMS.MANAGE_MESSAGES, channelId);
  const remove = async () => {
    const list = chosen().filter((m) => all || m.author_id === S().me?.id);
    if (!list.length) return toast('Vous pouvez supprimer seulement vos messages', 'error');
    if (!(await uiConfirm(list.length > 1 ? `Supprimer ${list.length} messages ?` : 'Supprimer ce message ?', { danger: true, ok: 'Supprimer' }))) return;
    try {
      const r = await api(`/channels/${channelId}/bulk-delete`, { body: { ids: list.map((m) => m.id) } });
      toast(r.deleted > 1 ? `${r.deleted} messages supprimés` : 'Message supprimé');
      stopChoose();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const copyAll = async () => {
    const lines: string[] = [];
    for (const m of chosen()) {
      const t = await readableText(m);
      if (t) lines.push(`${m.webhook?.name ?? displayName(getUser(m.author_id ?? 0) ?? m.author)} : ${t}`);
    }
    if (!lines.length) return toast('Aucun texte à copier', 'error');
    await copy(lines.join('\n'));
    stopChoose();
  };
  return (
    <div className="choose-wrap">
      <div className="choose-bar" role="toolbar" aria-label="Messages choisis">
        <b>{n > 1 ? `${n} messages choisis` : n ? '1 message choisi' : 'Aucun message choisi'}</b>
        <button disabled={!n} onClick={() => openModal('forward', { messages: chosen(), title: 'Transférer les messages' })}><Ic n="forward" /> <span>Transférer</span></button>
        <button disabled={!n} onClick={() => void copyAll()}><Ic n="copy" /> <span>Copier</span></button>
        <button disabled={!n} onClick={() => void remove()}><Ic n="trash" /> <span>Supprimer</span></button>
        <button className="icon-btn" aria-label="Annuler" title="Annuler" onClick={stopChoose}><Ic n="x" /></button>
      </div>
      <small className="hint">Supprimer enlève seulement vos messages, sauf si vous modérez ce salon. 100 messages au maximum.</small>
    </div>
  );
}
