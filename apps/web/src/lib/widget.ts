// Widget Android : l'interface transmet au téléphone les non-lus et les flammes du jour.
// Rien n'est envoyé hors de l'appareil : l'application native les garde pour son widget d'écran d'accueil.
import { api } from './api';
import { withoutMasked } from './masked';
import { S, useStore } from './store';

type Bridge = { setWidgetData?: (json: string) => void };
let last = '';
let flames: any[] = [];
let flamesAt = 0;

async function push() {
  const android = (window as unknown as { VeloxAndroid?: Bridge }).VeloxAndroid;
  if (!android?.setWidgetData) return;
  const st = S();
  if (!st.me) return;
  if (Date.now() - flamesAt > 5 * 60_000) {
    flamesAt = Date.now();
    flames = await api<any[]>('/me/flames').catch(() => flames);
  }
  const dms = withoutMasked(st.privateChannels).filter((c: any) => c.last_message_id && c.last_message_id > (c.last_read_id ?? 0)).length;
  const mentions = Object.entries(st.pings).reduce((n, [, ids]) => n + (ids as number[]).length, 0);
  const servers = Object.values(st.servers).filter((sp) => sp.channels.some((c) => c.last_message_id && c.last_message_id > (sp.read_states[c.id] ?? 0))).length;
  const active = flames.filter((f) => f.status === 'active');
  const data = {
    dms, mentions, servers,
    flames: active.length,
    flames_todo: active.filter((f) => !f.submitted_today).length,
    best: active.reduce((m, f) => Math.max(m, f.count ?? 0), 0),
  };
  const json = JSON.stringify(data);
  if (json === last) return;
  last = json;
  try { android.setWidgetData(json); } catch { /* ancienne application sans widget */ }
}

let timer: number | undefined;
/** Démarre la mise à jour du widget (sans effet hors de l'application Android). */
export function startWidgetSync() {
  if (!(window as unknown as { VeloxAndroid?: Bridge }).VeloxAndroid?.setWidgetData || timer) return;
  const schedule = () => { clearTimeout(timer); timer = window.setTimeout(() => void push(), 1500); };
  useStore.subscribe((s, p) => { if (s.privateChannels !== p.privateChannels || s.servers !== p.servers || s.pings !== p.pings) schedule(); });
  window.setInterval(() => { flamesAt = 0; void push(); }, 15 * 60_000);
  schedule();
}
