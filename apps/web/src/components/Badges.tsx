// Badges de profil : succès, Soutien, Testeur, Owner et grades de l'équipe. Dessins à plat construits avec les formes du logo
// (voir lib/badgeArt.ts). Vert = succès, or = les plus durs, violet = Soutien, blanc = équipe.
import { BADGE_ART } from '../lib/badgeArt';

/** Un badge dessiné. `art` inconnu : médaille par défaut. */
export function Medal({ art, size = 18, title }: { art: string; size?: number; title?: string }) {
  const [viewBox, svg] = BADGE_ART[art] ?? BADGE_ART.grade;
  return (
    <span className={`medal medal-${art}`} style={{ width: size, height: size }} title={title} role="img" aria-label={title} aria-hidden={title ? undefined : true}>
      <svg viewBox={viewBox} width={size} height={size} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
    </span>
  );
}

export function AchievementBadge({ code, size, title }: { code: string; size?: number; title?: string }) {
  return <Medal art={code} size={size} title={title} />;
}

/** Badges donnés par le projet, du plus important au moins important : champ de la personne, dessin, nom, raison. */
const THANKS = [
  ['supporter', 'soutien', 'Soutien', 'A donné au projet'],
  ['tester', 'testeur', 'Testeur', 'A essayé Zouplin dès ses débuts'],
] as const;

/** Le plus important de ces badges que la personne possède. */
export const topThanks = (user: any) => THANKS.find(([k]) => user?.[k]);

export function ThanksBadge({ user }: { user: any }) {
  const found = topThanks(user);
  if (!found) return null;
  const [, art, name, why] = found;
  return <span className="staff-badge" title={`${name} : ${why}`}><Medal art={art} size={16} />{name}</span>;
}

const STAFF = ['support', 'moderateur', 'administrateur', 'developpeur', 'partenaire'];

export const STAFF_PRESETS = ['Support', 'Modérateur', 'Administrateur', 'Développeur', 'Partenaire'];

/** Dessin d'un grade : « Modérateur » → moderateur ; un nom libre prend le badge « Autre grade ». */
export function staffArt(role: string) {
  const k = role.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return STAFF.includes(k) ? k : 'grade';
}

/** Grade de l'équipe Zouplin donné par l'Owner : badge + nom du grade. */
export function StaffBadge({ role }: { role?: string | null }) {
  if (!role) return null;
  return (
    <span className="staff-badge" title={`Équipe Zouplin : ${role}`}>
      <Medal art={staffArt(role)} size={16} />
      {role}
    </span>
  );
}
