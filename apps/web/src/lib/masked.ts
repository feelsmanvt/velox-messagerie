// Discussions masquées : absentes de la liste, de la recherche et des derniers messages tant que leur code
// n'a pas été tapé dans « Rechercher une conversation ». Le code est vérifié par le serveur (essais limités)
// et n'est jamais gardé sur l'appareil. Ce n'est pas un chiffrement de plus : les messages le sont déjà.
import { api, ApiError } from './api';
import { uiPrompt } from './dialog';
import { settings } from './settings';
import { navigate, S, setS, toast, useStore } from './store';

let code = '';

export const maskedIds = (): number[] => settings().maskedDms ?? [];
export const isMasked = (id?: number | null) => id != null && maskedIds().includes(id);
/** Masquée, et le code n'a pas été tapé. */
export const isConcealed = (id?: number | null) => isMasked(id) && !S().maskedOpen;
/** Conversations à montrer dans les listes habituelles. */
export const withoutMasked = <T extends { id: number }>(list: T[]): T[] => {
  const ids = maskedIds();
  return ids.length ? list.filter((c) => !ids.includes(c.id)) : list;
};
export const maskedCode = () => code;

/** Essaie un code tapé dans la recherche. Rien n'indique qu'il est faux : la recherche reste vide. */
export async function openMasked(typed: string): Promise<boolean> {
  if (!/^\d{6}$/.test(typed) || !maskedIds().length) return false;
  try {
    await api('/me/masked/open', { body: { code: typed } });
    code = typed;
    setS({ maskedOpen: true });
    return true;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 429 || e.status === 0)) toast(e.message, 'error');
    return false;
  }
}

export function closeMasked() {
  code = '';
  if (!S().maskedOpen) return;
  setS({ maskedOpen: false });
  leaveConcealed();
}

/** Quitte la conversation affichée si elle vient d'être cachée. */
function leaveConcealed() {
  const r = S().route;
  if (r.view === 'home' && isConcealed(r.channelId)) navigate({ view: 'home' });
}

export async function maskChannel(id: number, typed: string) {
  await api(`/me/masked/${id}`, { method: 'PUT', body: { code: typed } });
  if (S().me) setS({ me: { ...S().me!, masked_code: true } as any });
  leaveConcealed();
}

export async function unmaskChannel(id: number) {
  const typed = code || (await uiPrompt('Code des discussions masquées', '', { title: 'Ne plus masquer' }));
  if (!typed) return;
  try {
    await api(`/me/masked/${id}/show`, { body: { code: typed } });
    toast('La conversation est de retour dans votre liste');
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

// Zouplin quitté (onglet ou application en arrière-plan) plus d'une minute : tout se cache de nouveau.
let left = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') left = Date.now();
  else if (left && Date.now() - left > 60_000) closeMasked();
});
window.addEventListener('velox:locked', closeMasked);
useStore.subscribe((s, p) => {
  if (!s.me && p.me) { code = ''; if (s.maskedOpen) setS({ maskedOpen: false }); }
  // Lien, notification ou autre appareil : jamais affichée sans le code.
  else if (s.route !== p.route || s.me?.settings !== p.me?.settings) leaveConcealed();
});
