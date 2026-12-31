// Code d'urgence (Android) : Zouplin s'ouvre normalement, mais les conversations privées, les groupes et les
// amis paraissent vides. L'application décide, la page se recharge à chaque passage de l'un à l'autre.
const read = (): { decoy?: boolean; erase?: boolean } => {
  try { return JSON.parse((window as any).VeloxAndroid?.lockState?.() ?? '{}'); } catch { return {}; }
};
const at = read();
export const decoy = at.decoy === true;
/** « Cacher et effacer » : les messages gardés ici partent au démarrage. */
export const decoyErase = decoy && at.erase === true;

const EMPTY = /^\/(channels|stories|me\/(relationships|friend-lists|flames|bookmarks|scheduled|reminders|birthdays\/today|cards|labels|expenses|loans))(\?|$)/;
const inServer = (x: any) => !!(x?.server_id ?? x?.data?.server_id ?? x?.server?.id);

/** Réponse à donner sans demander au serveur, ou `undefined`. */
export function decoyAnswer(method: string, path: string): unknown {
  if (!decoy) return undefined;
  if (method === 'GET' && EMPTY.test(path)) return [];
  return undefined;
}
/** Conversation privée demandée quand même (ancien lien, notification) : refusée comme une panne ordinaire. */
export const decoyRefuses = (method: string, path: string) => decoy && method !== 'GET' && /^\/channels\/(dm|group)/.test(path);

/** Ce que le serveur a répondu, sans la partie privée. */
export function decoyClean(path: string, data: any): any {
  if (!decoy || !data) return data;
  if (/^\/me\/notifications(\?|$)/.test(path) && Array.isArray(data)) return data.filter(inServer);
  if (/^\/search\?/.test(path)) return { ...data, messages: (data.messages ?? []).filter((m: any) => data.channels?.[m.channel_id]?.server_id) };
  if (/^\/users\/\d+(\?|$)/.test(path)) return { ...data, relationship: null, mutual_friends: [], friends_since: null };
  return data;
}

const PRIVATE = new Set(['CALL_RING', 'CALL_DECLINED', 'RELATIONSHIP_UPDATE', 'FRIEND_LABELS', 'STORY_UPDATE', 'FLAME_UPDATE', 'CARD_UPDATE', 'EXPENSE_UPDATE', 'LOANS_UPDATE']);
/** Événement en direct à ignorer. */
export function decoyDrops(t: string, d: any, known: (channel: number) => boolean): boolean {
  if (!decoy) return false;
  if (PRIVATE.has(t)) return true;
  if (t === 'NOTIFICATION') return !inServer(d);
  if (t.startsWith('MESSAGE_') || t === 'TYPING_START' || t === 'READ_RECEIPT' || t.startsWith('CHANNEL_') || t.startsWith('REACTION_')) {
    return !d?.server_id && !known(Number(d?.channel_id ?? d?.id));
  }
  return false;
}
