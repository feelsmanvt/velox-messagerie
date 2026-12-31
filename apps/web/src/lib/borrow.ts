// Ordinateur prêté : la session se ferme au bout d'une heure et rien ne reste sur la machine. Le jeton vit
// dans l'onglet seulement (voir api.ts) : fermer le navigateur suffit déjà à sortir du compte.
import { useSyncExternalStore } from 'react';
import { api, BORROWED, setToken } from './api';

const subs = new Set<() => void>();
const read = () => Number(sessionStorage.getItem(BORROWED)) || 0;
const write = (at: string) => { sessionStorage.setItem(BORROWED, String(Date.parse(at))); subs.forEach((f) => f()); };
export const borrowedUntil = () => read();
export const useBorrowed = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, read);

/** Juste après la connexion, avant d'ouvrir la messagerie. */
export async function borrow(token: string) {
  // Écrit d'abord : le jeton ne passe jamais par le stockage permanent.
  sessionStorage.setItem(BORROWED, '1');
  localStorage.setItem(BORROWED, '1');
  setToken(token);
  write((await api('/me/session/borrow', { method: 'POST' })).expires_at);
}
export const extend = async () => write((await api('/me/session/extend', { method: 'POST' })).expires_at);
export function endBorrow() {
  sessionStorage.removeItem(BORROWED);
  localStorage.removeItem(BORROWED);
  subs.forEach((f) => f());
}
/** Navigateur fermé sans se déconnecter : des traces restent, sans session pour les ouvrir. */
export const leftovers = () => localStorage.getItem(BORROWED) !== null && !sessionStorage.getItem(BORROWED);
