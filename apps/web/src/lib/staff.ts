// Droits de l'équipe Zouplin reçus du serveur (server/core/auth/staff.rs). Ici, ils ne servent qu'à montrer ou
// cacher des menus : le serveur vérifie chaque action de son côté.
import { S } from './store';

export type Right = 'pause' | 'unpause' | 'pause_chat' | 'reviews' | 'idea_comments' | 'ideas' | 'bugs' | 'translations' | 'automations' | 'pause_any';

export const can = (r: Right) => !!(S().me as any)?.staff_rights?.includes(r);
