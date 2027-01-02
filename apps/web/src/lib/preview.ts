// « Voir comme un membre » : l'interface se comporte comme pour une personne qui n'aurait que ce rôle.
// Rien ne change côté serveur : la personne garde ses droits, et toute modification est bloquée ici.
import { setWriteGuard } from './api';
import { PERMS, S, setPermView, setS, useStore, type Route, type ServerPayload } from './store';

type Seen = { perms: number; channels: Map<number, number> };
let cache: { sp: ServerPayload; roleId: number; seen: Seen } | null = null;

const ALL = 1073741823;

/** Même calcul que `channel_perms` sur le serveur, pour une personne qui n'a que ce rôle. */
export function roleView(sp: ServerPayload, roleId: number): Seen {
  if (cache?.sp === sp && cache.roleId === roleId) return cache.seen;
  const base = sp.roles.find((r) => r.is_default);
  const role = sp.roles.find((r) => r.id === roleId);
  let perms = (base?.permissions ?? 0) | (role?.permissions ?? 0);
  if (perms & PERMS.ADMINISTRATOR) perms = ALL;
  const channels = new Map<number, number>();
  for (const c of sp.channels as any[]) {
    let p = perms;
    if (perms !== ALL) {
      if (c.season_closed && !(perms & (PERMS.MANAGE_CHANNELS | PERMS.MANAGE_SERVER))) p = 0;
      else for (const id of new Set([base?.id, role?.id])) {
        const o = (c.overwrites ?? []).find((x: any) => x.kind === 'role' && x.target_id === id);
        if (o) p = (p & ~o.deny) | o.allow;
      }
      if (!(p & PERMS.VIEW_CHANNELS)) p = 0;
    }
    channels.set(c.id, p);
  }
  cache = { sp, roleId, seen: { perms, channels } };
  return cache.seen;
}

export const usePreview = (serverId?: number | null) => useStore((s) => (s.preview && s.preview.serverId === serverId ? s.preview.roleId : null));

/** Reste sur le salon ouvert s'il est visible avec ce rôle, sinon va au premier salon visible. */
function land(serverId: number, roleId: number) {
  const sp = S().servers[serverId];
  const seen = roleView(sp, roleId).channels;
  const r = S().route;
  const here = r.view === 'server' ? r.channelId : undefined;
  if (here && seen.get(here)) return;
  const next = (sp.channels as any[]).find((c) => seen.get(c.id) && ['text', 'announcement', 'note', 'project', 'sheet', 'cards', 'minecraft'].includes(c.kind));
  setS({ route: { view: 'server', serverId, channelId: next?.id }, threadId: null });
}

export function startPreview(serverId: number, roleId?: number) {
  const sp = S().servers[serverId];
  const id = roleId ?? sp?.roles.find((r) => r.is_default)?.id;
  if (!sp || !id) return;
  const wide = !window.matchMedia('(max-width: 1000px)').matches;
  setS({ preview: { serverId, roleId: id }, modal: null, ...(wide ? { rightPanel: 'members' as const, threadId: null } : {}) });
  land(serverId, id);
}
export const stopPreview = () => setS({ preview: null });

const onServer = (r: Route, id: number) => r.view === 'server' && r.serverId === id;

// Quitter le serveur (ou perdre le rôle choisi) termine l'aperçu.
useStore.subscribe((s) => {
  const p = s.preview;
  if (p && (!onServer(s.route, p.serverId) || !s.servers[p.serverId]?.roles.some((r) => r.id === p.roleId))) stopPreview();
});

setPermView((serverId, channelId) => {
  const v = roleView(S().servers[serverId], S().preview!.roleId);
  return (channelId ? v.channels.get(channelId) : undefined) ?? v.perms;
});

// Marquer un salon comme lu reste permis ; tout le reste attend la fin de l'aperçu.
setWriteGuard((path) => (S().preview && /^\/(servers|channels|messages|invites|reviews|threads|notes|projects|tasks|polls)\b/.test(path) && !/\/read$/.test(path)
  ? "Aperçu d'un rôle en cours : quittez-le pour écrire ou modifier" : null));
