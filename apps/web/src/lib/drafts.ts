// Brouillons suivis d'un appareil à l'autre : gardés sur le serveur, chiffrés par l'appareil dans les
// conversations privées. Un brouillon part deux secondes après la dernière lettre.
import { create } from 'zustand';
import { api, clientKind } from './api';
import { decryptPayload, encryptPayload } from './crypto';
import { channelInfo } from './send';
import { S } from './store';

export type Draft = { channel_id: number; content: string; encrypted?: boolean; device?: string; client_id?: string; updated_at?: string };

/** Cet onglet : ses propres brouillons lui reviennent, il ne les reprend pas. */
const CLIENT = crypto.randomUUID();
export const useDrafts = create<{ list: Record<number, Draft> }>(() => ({ list: {} }));

export async function loadDrafts() {
  const list = await api<Draft[]>('/me/drafts').catch(() => null);
  if (list) useDrafts.setState({ list: Object.fromEntries(list.map((d) => [d.channel_id, d])) });
}

export function onDraft(d: Draft) {
  const list = { ...useDrafts.getState().list };
  if (d.content) list[d.channel_id] = d;
  else delete list[d.channel_id];
  useDrafts.setState({ list });
}

export const isForeign = (d?: Draft) => !!d?.content && d.client_id !== CLIENT;

export async function readDraft(d: Draft): Promise<string> {
  if (!d.encrypted) return d.content;
  return (await decryptPayload(d.content, { author: S().me?.id, channel: d.channel_id })).text;
}

const kind = () => (clientKind() === 'desktop' ? 'desktop' : clientKind() === 'android' || matchMedia('(pointer: coarse) and (max-width: 768px)').matches ? 'phone' : 'web');

/** Enregistre le brouillon, ou l'efface s'il est vide. Sans réseau, il reste dans cet onglet. */
export async function saveDraft(channelId: number, text: string) {
  const known = useDrafts.getState().list[channelId];
  try {
    if (!text.trim()) {
      if (!known) return;
      onDraft({ channel_id: channelId, content: '' });
      await api(`/channels/${channelId}/draft`, { method: 'DELETE' });
      return;
    }
    const encrypted = channelInfo(channelId).e2ee;
    const content = encrypted ? await encryptPayload({ text }, [S().me!.id], channelId) : text;
    const d = { content, encrypted, device: kind(), client_id: CLIENT };
    onDraft({ channel_id: channelId, ...d });
    await api(`/channels/${channelId}/draft`, { method: 'PUT', body: d });
  } catch { /* le brouillon reste dans l'onglet */ }
}
