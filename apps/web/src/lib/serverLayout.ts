import { settings, updateSettings } from './settings';

// Barre des serveurs : ordre choisi par l'utilisateur et dossiers (comme les favoris d'un navigateur).
export type ServerFolder = { id: string; name: string; servers: number[] };
export type LayoutItem = number | ServerFolder;

/** Disposition effective : serveurs quittés retirés, nouveaux serveurs ajoutés à la fin, dossiers vides supprimés. */
export function resolveLayout(layout: LayoutItem[] | undefined, ids: number[]): LayoutItem[] {
  const known = new Set(ids);
  const used = new Set<number>();
  const out: LayoutItem[] = [];
  for (const it of layout ?? []) {
    if (typeof it === 'number') {
      if (known.has(it) && !used.has(it)) {
        used.add(it);
        out.push(it);
      }
    } else if (it && Array.isArray(it.servers)) {
      const sv = it.servers.filter((x) => known.has(x) && !used.has(x));
      sv.forEach((x) => used.add(x));
      if (sv.length) out.push({ id: it.id, name: it.name || 'Dossier', servers: sv });
    }
  }
  for (const id of ids) if (!used.has(id)) out.push(id);
  return out;
}

export const itemKey = (it: LayoutItem) => (typeof it === 'number' ? 's' + it : 'f' + it.id);

const save = (layout: LayoutItem[]) => updateSettings({ serverLayout: layout });
const current = (ids: number[]) => resolveLayout(settings().serverLayout, ids);
const newId = () => Math.random().toString(36).slice(2, 10);

/** Glisser-déposer dans la barre : avant / après un élément, ou dans un dossier (ou sur un serveur : crée un dossier). */
export function moveInRail(ids: number[], dragKey: string, overKey: string, before: boolean, into?: boolean) {
  let layout = current(ids);
  if (dragKey === overKey) return;
  let dragged: LayoutItem;
  const from = layout.findIndex((it) => itemKey(it) === dragKey);
  if (from >= 0) [dragged] = layout.splice(from, 1);
  else {
    // Serveur glissé depuis un dossier ouvert : il quitte son dossier (supprimé s'il devient vide).
    const sid = Number(dragKey.slice(1));
    if (!dragKey.startsWith('s') || !layout.some((it) => typeof it !== 'number' && it.servers.includes(sid))) return;
    dragged = sid;
    layout = layout
      .map((it) => (typeof it === 'number' ? it : { ...it, servers: it.servers.filter((x) => x !== sid) }))
      .filter((it) => typeof it === 'number' || it.servers.length);
  }
  const to = layout.findIndex((it) => itemKey(it) === overKey);
  if (to < 0) return;
  const target = layout[to];
  if (into && typeof dragged === 'number') {
    if (typeof target === 'number') layout[to] = { id: newId(), name: 'Dossier', servers: [target, dragged] };
    else layout[to] = { ...target, servers: [...target.servers, dragged] };
  } else {
    layout.splice(before ? to : to + 1, 0, dragged);
  }
  void save(layout);
}

/** Réordonne les serveurs à l'intérieur d'un dossier. */
export function moveInFolder(ids: number[], folderId: string, dragId: number, overId: number, before: boolean) {
  const layout = current(ids).map((it) => {
    if (typeof it === 'number' || it.id !== folderId) return it;
    const list = it.servers.filter((x) => x !== dragId);
    const i = list.indexOf(overId);
    if (i < 0) return it;
    list.splice(before ? i : i + 1, 0, dragId);
    return { ...it, servers: list };
  });
  void save(layout);
}

export function folderOf(ids: number[], serverId: number): ServerFolder | undefined {
  return current(ids).find((it): it is ServerFolder => typeof it !== 'number' && it.servers.includes(serverId));
}

export function folders(ids: number[]): ServerFolder[] {
  return current(ids).filter((it): it is ServerFolder => typeof it !== 'number');
}

/** Range un serveur dans un dossier existant, ou dans un nouveau dossier (name donné) à sa place. */
export function putInFolder(ids: number[], serverId: number, folderId: string | null, name = 'Dossier') {
  let layout = current(ids).map((it) => (typeof it === 'number' ? it : { ...it, servers: it.servers.filter((x) => x !== serverId) }));
  if (folderId) {
    layout = layout.filter((it) => it !== serverId).map((it) => (typeof it !== 'number' && it.id === folderId ? { ...it, servers: [...it.servers, serverId] } : it));
  } else {
    const i = layout.indexOf(serverId);
    const f: ServerFolder = { id: newId(), name, servers: [serverId] };
    if (i >= 0) layout[i] = f;
    else layout.push(f);
  }
  void save(resolveLayout(layout, ids));
}

/** Sort un serveur de son dossier : il se place juste après le dossier. */
export function takeOutOfFolder(ids: number[], serverId: number) {
  const layout: LayoutItem[] = [];
  for (const it of current(ids)) {
    if (typeof it !== 'number' && it.servers.includes(serverId)) {
      const rest = it.servers.filter((x) => x !== serverId);
      if (rest.length) layout.push({ ...it, servers: rest });
      layout.push(serverId);
    } else layout.push(it);
  }
  void save(layout);
}

export function renameFolder(ids: number[], folderId: string, name: string) {
  void save(current(ids).map((it) => (typeof it !== 'number' && it.id === folderId ? { ...it, name: name.trim().slice(0, 40) || 'Dossier' } : it)));
}

/** Supprime le dossier : ses serveurs reviennent dans la barre, à sa place. */
export function dissolveFolder(ids: number[], folderId: string) {
  void save(current(ids).flatMap((it) => (typeof it !== 'number' && it.id === folderId ? it.servers : [it])));
}
