// Listes d'amis et surnoms privés (visibles seulement par soi), stories et lien de parrainage.
import { api } from './api';
import { S, setS } from './store';

export type FriendList = { id: number; name: string; members: number[] };
export type StoryItem = { id: number; photo: boolean; text: string; style: number; replies: boolean; created_at: string; expires_at: string; list: string | null; views: number | null; seen: boolean };
export type StoryGroup = { user: any; items: StoryItem[]; fresh: boolean };

/** Range la réponse du serveur ; la copie des personnes est renouvelée pour que leur nom change partout. */
export function setLabels(d: { lists: FriendList[]; names: Record<string, string> }) {
  setS({ friendLists: d.lists, privateNames: d.names, users: { ...S().users } });
}

export function loadSocial() {
  void api('/me/friend-lists').then(setLabels).catch(() => {});
  loadStories();
  void api<number[]>('/me/birthdays/today').then((birthdays) => setS({ birthdays })).catch(() => {});
}

export const loadStories = () => void api<StoryGroup[]>('/stories').then((stories) => setS({ stories })).catch(() => {});

// ------------------------------------------------------------------ Parrainage : /parrain/<code>

const KEY = 'velox.referral';

/** À l'ouverture du lien : garde le code le temps de s'inscrire, puis nettoie l'adresse. */
export function catchReferral(loggedIn: boolean): boolean {
  const m = /^\/parrain\/([a-z0-9-]{4,45})\/?$/i.exec(location.pathname);
  if (!m) return false;
  history.replaceState(null, '', '/');
  if (!loggedIn) localStorage.setItem(KEY, JSON.stringify({ code: m[1].toLowerCase(), at: Date.now() }));
  return true;
}

export function pendingReferral(): string {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return p && Date.now() - p.at < 30 * 86400_000 && /^[a-z0-9-]{4,45}$/.test(p.code) ? p.code : '';
  } catch {
    return '';
  }
}
export const forgetReferral = () => localStorage.removeItem(KEY);
