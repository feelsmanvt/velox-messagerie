// Temps de jeu (application PC) : un signal par minute pendant une partie, seulement si la personne l'a activé.
import { api } from './api';
import { t } from './i18n';
import { isDesktopApp } from './settings';
import { S, toast } from './store';

let on: boolean | null = null;
let timer: number | undefined;
export const setCounting = (v: boolean) => { on = v; };

export const hours = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}` : `${Math.round(s / 60)} min`);

async function beat() {
  if (!S().me) return;
  if (on === null) on = !!(await api('/me/playtime').catch(() => null))?.enabled;
  if (!on) return;
  const g = await (window as any).__TAURI_INTERNALS__.invoke('detect_activity').catch(() => null);
  if (g?.type !== 'playing' || !g.name) return;
  const r = await api('/me/playtime/beat', { body: { game: g.name } }).catch(() => null);
  if (r?.enabled === false) on = false;
  if (!r?.warn) return;
  const text = `${t('Vous jouez depuis un moment aujourd’hui :')} ${hours(r.today)}`;
  toast(text);
  if ('Notification' in window && Notification.permission === 'granted') new Notification(t('Temps de jeu'), { body: text, icon: '/icon-192.png', silent: true });
}

export function startPlaytime() {
  if (!isDesktopApp()) return;
  clearInterval(timer);
  on = null;
  timer = window.setInterval(() => void beat(), 60_000);
}
