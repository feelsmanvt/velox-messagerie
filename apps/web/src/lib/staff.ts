// Droits de l'équipe Zouplin reçus du serveur (server/core/auth/staff.rs). Ici, ils ne servent qu'à montrer ou
// cacher des menus : le serveur vérifie chaque action de son côté.
import { S } from './store';

export type Right = 'pause' | 'unpause' | 'pause_chat' | 'reports' | 'reviews' | 'idea_comments' | 'ideas' | 'bugs' | 'translations' | 'automations' | 'pause_any';

export const can = (r: Right) => !!(S().me as any)?.staff_rights?.includes(r);

/** La couronne : l'Owner, et chaque grade qui a au moins une page dans l'Administration. */
export const seesAdmin = () => !!S().me?.is_owner || (['pause', 'unpause', 'pause_chat', 'reports', 'ideas', 'bugs', 'translations', 'automations'] as Right[]).some(can);
