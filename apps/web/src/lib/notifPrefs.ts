import { settings, updateSettings } from './settings';
import { S } from './store';

// Notifications réglables par serveur, par salon et par conversation privée.
// Un salon suit son serveur tant qu'il n'a pas son propre réglage.
export type NotifLevel = 'all' | 'mentions' | 'none';
export type NotifPref = { level?: NotifLevel; sound?: boolean };

export const LEVEL_LABEL: Record<NotifLevel, string> = {
  all: 'Tous les messages',
  mentions: 'Mentions uniquement',
  none: 'Aucune',
};

export const serverKey = (id: number) => 's' + id;
export const channelKey = (id: number) => 'c' + id;

/** Réglage par défaut quand rien n'est choisi : tout en MP, mentions seulement dans les serveurs. */
export const defaultLevel = (serverId: number | null): NotifLevel => (serverId ? 'mentions' : 'all');

function prefsWithLegacy(): Record<string, NotifPref> {
  const s = settings();
  const p: Record<string, NotifPref> = { ...(s.notifPrefs ?? {}) };
  // Ancien « Couper les notifications » : équivaut à « Aucune ».
  for (const id of s.mutedChannels ?? []) if (!p[channelKey(id)]?.level) p[channelKey(id)] = { ...p[channelKey(id)], level: 'none' };
  return p;
}

export function getPref(key: string): NotifPref {
  return prefsWithLegacy()[key] ?? {};
}

/** Réglage appliqué à un salon : le sien, sinon celui du serveur, sinon le défaut. */
export function effectivePref(channelId: number, serverId: number | null): { level: NotifLevel; sound: boolean } {
  const p = prefsWithLegacy();
  const c = p[channelKey(channelId)];
  const sv = serverId ? p[serverKey(serverId)] : undefined;
  return { level: c?.level ?? sv?.level ?? defaultLevel(serverId), sound: c?.sound ?? sv?.sound ?? true };
}

/** Enregistre un réglage (null = revenir au défaut) et tient à jour la liste des salons coupés. */
export async function setPref(key: string, pref: NotifPref | null) {
  const next = prefsWithLegacy();
  if (!pref || (pref.level === undefined && pref.sound === undefined)) delete next[key];
  else next[key] = pref;
  // Liste lue par le service Android d'arrière-plan : tous les salons connus réglés sur « Aucune ».
  const muted = new Set<number>();
  const st = S();
  const levelOf = (cid: number, sid: number | null) => next[channelKey(cid)]?.level ?? (sid ? next[serverKey(sid)]?.level : undefined);
  for (const sp of Object.values(st.servers)) for (const c of sp.channels) if (levelOf(c.id, sp.server.id) === 'none') muted.add(c.id);
  for (const c of st.privateChannels) if (levelOf(c.id, null) === 'none') muted.add(c.id);
  for (const [k, v] of Object.entries(next)) if (k.startsWith('c') && v.level === 'none') muted.add(+k.slice(1));
  await updateSettings({ notifPrefs: next, mutedChannels: [...muted] });
}
