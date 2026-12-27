// Entrer sur un serveur, d'où que l'on vienne : serveur public, page publique, invitation ou lien court.
import { api } from './api';
import { closeModal, navigate, openModal, refreshServerList, S, setS } from './store';

/** Page publique affichée : '' pour la vitrine, sinon le nom du serveur ; null ailleurs. */
export const serverPage = (): string | null => {
  const m = /^\/server(?:\/([a-z0-9-]{1,40}))?\/?$/i.exec(location.pathname);
  return m ? (m[1] ?? '').toLowerCase() : null;
};

/** Entre puis ouvre le serveur. S'il demande une candidature, ouvre le formulaire et renvoie faux. */
export async function joinServer(path: string, via?: string): Promise<boolean> {
  try {
    const sp = await api(path, { body: {} });
    setS({ servers: { ...S().servers, [sp.server.id]: sp } });
    await refreshServerList();
    closeModal();
    navigate({ view: 'server', serverId: sp.server.id });
    return true;
  } catch (e: any) {
    if (e?.code !== 'application_required') throw e;
    openModal('apply', { formId: e.details?.form_id, via });
    return false;
  }
}

export const joinByCode = (code: string) => joinServer(`/invites/${encodeURIComponent(code)}/join`, code);
export const joinBySlug = (slug: string) => joinServer(`/server-pages/${encodeURIComponent(slug)}/join`);

/** « Rejoindre » choisi avant la connexion ou l'inscription : l'entrée se fait une fois dans l'application. */
const PENDING = 'velox.pendingServer';
export const rememberServer = (slug: string) => localStorage.setItem(PENDING, JSON.stringify({ slug, at: Date.now() }));
export function takePendingServer(): string | null {
  const raw = localStorage.getItem(PENDING);
  localStorage.removeItem(PENDING);
  try {
    const p = JSON.parse(raw ?? 'null');
    return p && Date.now() - p.at < 24 * 3600_000 && /^[a-z0-9-]{3,32}$/.test(p.slug) ? p.slug : null;
  } catch {
    return null;
  }
}
