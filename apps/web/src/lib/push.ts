// Notifications hors application :
//  * Web : service worker + Web Push (VAPID), le serveur pousse quand aucun onglet n'est connecté ;
//  * Android : le jeton de session est confié au service natif d'arrière-plan
//    (connexion WebSocket légère « background ») qui affiche les notifications système.
// Le client Windows reste dans la zone de notification et garde sa connexion : rien à faire.

import { api, clientKind, getToken } from './api';
import { settings } from './settings';

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !window.isSecureContext) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch (e) {
    console.warn('service worker', e);
    return null;
  }
}

/** Abonne (ou désabonne) ce navigateur selon les réglages et l'autorisation système. */
export async function syncPush() {
  const kind = clientKind();
  if (kind === 'android') return syncAndroid();
  if (kind !== 'web') return;
  const reg = await registration();
  if (!reg) return;
  const want = settings().desktopNotifications && Notification.permission === 'granted';
  const current = await reg.pushManager.getSubscription();
  if (!want) {
    if (current) await unsubscribe(current);
    return;
  }
  try {
    let sub = current;
    if (!sub) {
      const { public_key } = await api<{ public_key: string }>('/push/vapid-key');
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(public_key) });
    }
    const json = sub.toJSON();
    await api('/me/push', { method: 'POST', body: { endpoint: json.endpoint, keys: json.keys } });
  } catch (e) {
    console.warn('abonnement push', e);
  }
}

async function unsubscribe(sub: PushSubscription) {
  await api('/me/push', { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** À la déconnexion : plus aucune notification pour ce compte sur cet appareil. */
export async function stopPush() {
  const android = (window as any).VeloxAndroid;
  if (android?.clearSession) android.clearSession();
  if (clientKind() !== 'web' || !('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (sub) await unsubscribe(sub);
}

function syncAndroid() {
  const android = (window as any).VeloxAndroid;
  const token = getToken();
  if (!android?.setSession || !token) return;
  const s = settings();
  android.setSession(token);
  android.setBackground(!!(s.androidBackground && s.desktopNotifications));
}

/** Clic sur une notification push alors qu'un onglet était déjà ouvert. */
export function listenPushClicks(open: (channelId: number, serverId: number) => void) {
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'velox-open' && e.data.channel_id) open(Number(e.data.channel_id), Number(e.data.server_id) || 0);
  });
}

/** Ouverture depuis une notification push sans onglet (`/?open=<salon>&server=<serveur>`). */
export function consumeOpenParam(open: (channelId: number, serverId: number) => void) {
  const p = new URLSearchParams(location.search);
  const ch = Number(p.get('open'));
  if (!ch) return;
  history.replaceState(null, '', location.pathname);
  open(ch, Number(p.get('server')) || 0);
}
