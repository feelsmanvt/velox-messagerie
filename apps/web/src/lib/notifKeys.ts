// Notifications Android : l'interface confie au téléphone de quoi afficher le contenu des messages
// chiffrés (clé de lecture par contact) et le nom des groupes et salons. Tout reste sur l'appareil :
// l'application native range ces données chiffrées par le coffre d'Android, et les efface à la déconnexion.
import { api } from './api';
import { contactKeys } from './crypto';
import { displayName, S, useStore } from './store';

type Bridge = { setContactKeys?: (json: string) => void };
const bridge = () => (window as unknown as { VeloxAndroid?: Bridge }).VeloxAndroid;

let last = '';
let known = '';
let cached: Awaited<ReturnType<typeof contactKeys>> = null;
let friends: any[] | null = null;

async function push() {
  const st = S();
  if (!st.me || !bridge()?.setContactKeys) return;
  // Les amis aussi : leur tout premier message doit être lisible.
  friends ??= (await api<any[]>('/me/relationships').catch(() => [])).filter((r) => r.status === 'friend').map((r) => r.user);
  const users = new Map<number, any>();
  for (const u of [...friends, ...st.privateChannels.flatMap((c: any) => c.members ?? [])]) if (u?.id) users.set(u.id, u);
  const ids = [...users.keys()].sort((a, b) => a - b);
  const sign = `${st.me.id}:${ids.join()}`;
  if (!cached || sign !== known) {
    cached = await contactKeys(ids);
    known = sign;
  }
  if (!cached || cached.user !== S().me?.id) return;
  const titles: Record<string, string> = {};
  for (const c of st.privateChannels) if (c.kind === 'group') titles[c.id] = c.name || 'Groupe';
  for (const sp of Object.values(st.servers)) for (const c of sp.channels) titles[c.id] = `#${c.name} · ${sp.server.name}`;
  const names = Object.fromEntries([...users].map(([id, u]) => [id, displayName(u)]));
  const json = JSON.stringify({ ...cached, titles, names });
  if (json === last) return;
  last = json;
  try { bridge()?.setContactKeys?.(json); } catch { /* ancienne application */ }
}

let timer: number | undefined;
let started = false;
/** Démarre la synchronisation (sans effet hors de l'application Android 0.1.15+). */
export function startNotifKeySync() {
  if (!bridge()?.setContactKeys || started) return;
  started = true;
  const schedule = () => { clearTimeout(timer); timer = window.setTimeout(() => void push().catch(() => {}), 1000); };
  const reset = () => { cached = null; schedule(); };
  window.addEventListener('velox:keys', reset);
  window.addEventListener('velox:relationships', () => { friends = null; schedule(); });
  useStore.subscribe((s, p) => {
    if (s.me?.id !== p.me?.id) { friends = null; reset(); }
    else if (s.privateChannels !== p.privateChannels || s.servers !== p.servers) schedule();
  });
  schedule();
}
