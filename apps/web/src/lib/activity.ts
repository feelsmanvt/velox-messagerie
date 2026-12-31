// Activité en temps réel (Rich Presence).
// - Web : « Utilise Zouplin » ou activité saisie manuellement.
// - Windows (Tauri) : détection automatique des jeux / lecteurs via la commande native `detect_activity`.

import { api, clientKind } from './api';
import { settings, updateSettings } from './settings';
import { S } from './store';

let timer: number | undefined;
let last = '';

async function detectNative(): Promise<any | null> {
  const w = window as any;
  const invoke = w.__TAURI_INTERNALS__?.invoke ?? w.__TAURI__?.core?.invoke;
  if (!invoke) return null;
  try {
    return (await invoke('detect_activity')) ?? null;
  } catch {
    return null;
  }
}

async function report() {
  const me = S().me;
  if (!me) return;
  // Partage coupé : rien n'est détecté, et l'activité encore affichée est effacée.
  if (!settings().shareActivity || !me.activity_visible) {
    if (last !== 'null' && (last || (me as any).activity)) {
      last = 'null';
      await api('/me/activity', { method: 'PUT', body: { activity: null } }).catch(() => {});
    }
    return;
  }
  const manual = me.settings?.manualActivity;
  let activity: any = manual ?? null;
  if (!activity && clientKind() === 'desktop') activity = await detectNative();
  if (!activity) activity = { type: 'velox', name: 'Zouplin', details: clientKind() === 'web' ? 'Sur le Web' : clientKind() === 'desktop' ? 'Sur Windows' : 'Sur Android' };
  const key = JSON.stringify(activity);
  if (key === last) return;
  last = key;
  await api('/me/activity', { method: 'PUT', body: { activity } }).catch(() => {});
}

export function startActivityReporter() {
  clearInterval(timer);
  last = '';
  void report();
  timer = window.setInterval(report, 30000);
}

/** Applique tout de suite un changement de réglage. */
export function refreshActivity() {
  void report();
}

export async function setManualActivity(activity: any | null) {

  await updateSettings({ manualActivity: activity } as any);
  last = '';
  await report();
}
