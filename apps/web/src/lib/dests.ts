// Conversations où l'on peut écrire : messages privés, groupes et salons de serveur.
import { useEffect, useState } from 'react';
import { withoutMasked } from './masked';
import { displayName, PERMS, refreshServer, S, useStore } from './store';

export type Dest = { id: number; label: string; sub: string; icon: 'user' | 'users' | 'hash' | 'megaphone' | 'notebook'; avatar?: any; last: number; e2ee: boolean };

export function useDests(): Dest[] {
  const [, setTick] = useState(0);
  const pcs = useStore((s) => s.privateChannels);
  const servers = useStore((s) => s.servers);
  const serverList = useStore((s) => s.serverList);
  const me = useStore((s) => s.me);
  // Les salons des serveurs pas encore ouverts sont chargés pour pouvoir y écrire.
  useEffect(() => {
    void Promise.all(serverList.filter((sv: any) => !S().servers[sv.id]).map((sv: any) => refreshServer(sv.id))).then(() => setTick((t) => t + 1));
  }, []);
  const dests: Dest[] = [];
  for (const c of withoutMasked(pcs) as any[]) {
    const others = c.members.filter((m: any) => m.id !== me?.id);
    const more = { last: c.last_message_id ?? 0, e2ee: !!c.e2ee };
    if (c.kind === 'self') dests.push({ id: c.id, label: 'Mon espace', sub: 'Visible par vous seul', icon: 'notebook', ...more });
    else if (c.kind === 'group') dests.push({ id: c.id, label: c.name || others.map(displayName).join(', ') || 'Groupe', sub: 'Groupe', icon: 'users', ...more });
    else dests.push({ id: c.id, label: displayName(others[0] ?? c.members[0]), sub: 'Message privé', icon: 'user', avatar: others[0], ...more });
  }
  for (const sv of serverList as any[]) {
    const sp = servers[sv.id];
    if (!sp) continue;
    const can = (f: number) => (sp.permissions & f) === f || (sp.permissions & PERMS.ADMINISTRATOR) === PERMS.ADMINISTRATOR;
    if (!can(PERMS.SEND_MESSAGES)) continue;
    for (const c of [...sp.channels].sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0)) as any[]) {
      if (c.gallery || c.kind === 'counter' || c.kind === 'voice' || c.kind === 'stage' || c.kind === 'note' || c.kind === 'project' || c.kind === 'minecraft' || c.kind === 'sheet' || c.kind === 'cards' || c.kind === 'category' || c.kind === 'forum' || c.ticket_owner) continue;
      if (c.kind === 'announcement' && !can(PERMS.MANAGE_MESSAGES)) continue;
      dests.push({ id: c.id, label: c.name, sub: sp.server.name, icon: c.kind === 'announcement' ? 'megaphone' : 'hash', last: c.last_message_id ?? 0, e2ee: false });
    }
  }
  return dests;
}
