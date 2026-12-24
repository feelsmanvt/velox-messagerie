// Ouvrir une conversation, une discussion ou un message précis, d'où que l'on vienne.
import { api } from './api';
import { closeModal, findChannel, navigate, S, setS } from './store';

export async function openChannel(channelId: number, serverId?: number | null, messageId?: number) {
  closeModal();
  const known: any = findChannel(channelId);
  let info: any = S().threadInfo[channelId];
  // Ni salon ni conversation connus : c'est une discussion ouverte depuis un message.
  if (!known && !info?.parent) {
    info = await api(`/channels/${channelId}`).then((c: any) => (c.parent_channel_id ? { ...c, parent: c.parent_channel_id } : null)).catch(() => null);
    if (info) setS({ threadInfo: { ...S().threadInfo, [channelId]: info } });
  }
  const target = known ? channelId : info?.parent ?? channelId;
  const sid = serverId ?? known?.server_id ?? info?.server_id;
  navigate(sid ? { view: 'server', serverId: sid, channelId: target } : { view: 'home', channelId: target });
  if (target !== channelId) setS({ threadId: channelId });
  if (messageId) setTimeout(() => window.dispatchEvent(new CustomEvent('velox:jump', { detail: { channelId, messageId } })), 60);
}
