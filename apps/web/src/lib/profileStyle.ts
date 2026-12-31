// Personnalisation visuelle du profil : couleur ou dégradé du nom et du fond, police, halo.
import type { CSSProperties } from 'react';
import { readableColor } from './settings';
import { useStore, type User } from './store';

export type Fill = { colors: string[]; angle?: number };
export type ProfileStyle = { name?: Fill; bg?: Fill; font?: string; glow?: boolean };

export const NAME_FONTS: { id: string; label: string; css: string }[] = [
  { id: 'default', label: 'Par défaut', css: 'inherit' },
  { id: 'rounded', label: 'Arrondie', css: '"Nunito", "Varela Round", "Segoe UI", system-ui, sans-serif' },
  { id: 'serif', label: 'Élégante', css: 'Georgia, "Times New Roman", serif' },
  { id: 'mono', label: 'Code', css: '"JetBrains Mono", Consolas, "Courier New", monospace' },
  { id: 'display', label: 'Impact', css: 'Impact, "Arial Black", "Segoe UI Black", sans-serif' },
  { id: 'hand', label: 'Manuscrite', css: '"Segoe Script", "Comic Sans MS", cursive' },
];

/** Dégradés prêts à l'emploi. */
export const PRESETS: { label: string; colors: string[] }[] = [
  { label: 'Aurore', colors: ['#ff6a88', '#ff99ac', '#fcb69f'] },
  { label: 'Océan', colors: ['#2193b0', '#6dd5ed'] },
  { label: 'Néon', colors: ['#f72585', '#7209b7', '#4cc9f0'] },
  { label: 'Feu', colors: ['#f12711', '#f5af19'] },
  { label: 'Forêt', colors: ['#11998e', '#38ef7d'] },
  { label: 'Or', colors: ['#bf953f', '#fcf6ba', '#b38728'] },
  { label: 'Glace', colors: ['#e0eafc', '#9fb8d9'] },
  { label: 'Nuit', colors: ['#141e30', '#243b55'] },
];

export function styleOf(u?: { style?: unknown } | null): ProfileStyle {
  const s = u?.style;
  return s && typeof s === 'object' ? (s as ProfileStyle) : {};
}

const okHex = (c: unknown): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

export function fillCss(f?: Fill | null): string | undefined {
  const cols = (f?.colors ?? []).filter(okHex);
  if (!cols.length) return undefined;
  if (cols.length === 1) return cols[0];
  return `linear-gradient(${f?.angle ?? 90}deg, ${cols.join(', ')})`;
}

/**
 * Style du nom d'un utilisateur. Priorité : style personnalisé > couleur du rôle > couleur d'accent.
 * Les dégradés passent par background-clip: text.
 */
export function nameStyle(u?: User | null, roleColor?: string | null, roleGradient?: string[] | null): CSSProperties | undefined {
  const st = styleOf(u);
  const font = NAME_FONTS.find((f) => f.id === st.font && f.id !== 'default')?.css;
  const out: CSSProperties = {};
  if (font) out.fontFamily = font;
  const cols = (st.name?.colors ?? []).filter(okHex);
  if (cols.length > 1) {
    out.backgroundImage = fillCss(st.name);
    out.WebkitBackgroundClip = 'text';
    out.backgroundClip = 'text';
    out.color = 'transparent';
    out.WebkitTextFillColor = 'transparent';
  } else if (cols.length === 1) {
    out.color = cols[0];
  } else if ((roleGradient ?? []).filter(okHex).length > 1) {
    // Rôle en dégradé (serveur boosté) : appliqué comme un dégradé de pseudo.
    out.backgroundImage = fillCss({ colors: roleGradient!, angle: 90 });
    out.WebkitBackgroundClip = 'text';
    out.backgroundClip = 'text';
    out.color = 'transparent';
    out.WebkitTextFillColor = 'transparent';
  } else {
    const c = readableColor(roleColor) ?? readableColor(u?.accent_color);
    if (c) out.color = c;
  }
  if (st.glow) out.filter = `drop-shadow(0 0 6px ${cols[0] ?? readableColor(u?.accent_color) ?? 'rgba(255,255,255,0.6)'})`;
  return Object.keys(out).length ? out : undefined;
}

/** Carte de profil : fond en couleur/dégradé (voilé pour rester lisible) et bordure à la couleur d'accent. */
export function profileCardStyle(u?: User | null): CSSProperties | undefined {
  const out: CSSProperties = {};
  const bg = fillCss(styleOf(u).bg);
  if (bg) out.background = `linear-gradient(rgb(0 0 0 / 0.35), rgb(0 0 0 / 0.6)), ${bg.startsWith('#') ? `linear-gradient(${bg}, ${bg})` : bg}`;
  const acc = u?.accent_color && okHex(u.accent_color) ? u.accent_color : undefined;
  if (acc) {
    out.borderColor = acc;
    out.boxShadow = `0 0 0 1px ${acc}, 0 8px 32px ${acc}33`;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Bannière : image, sinon dégradé de fond, sinon couleur d'accent. */
export function bannerStyle(u: User | null | undefined, url: (p: string) => string): CSSProperties {
  if (u?.banner_url) return { backgroundImage: `url(${url(u.banner_url)})` };
  return { background: fillCss(styleOf(u).bg) ?? u?.accent_color ?? 'var(--bg3)' };
}

export type TopRole = { id: number; name: string; color?: string | null; icon?: string | null; icon_url?: string | null; gradient?: string[] | null; icon_anim?: string | null; badge?: string | null };

/** Rôle le plus haut (avec couleur ou icône) d'un membre dans un serveur, si la liste des membres est chargée. */
export function useTopRole(serverId: number | null | undefined, userId: number | null | undefined): TopRole | undefined {
  return useStore((s) => {
    if (!serverId || !userId) return undefined;
    return topRoles(s.members[serverId], s.servers[serverId]?.roles)?.get(userId);
  });
}

type RoleRow = TopRole & { position: number; is_default?: boolean };
/** Rôle affiché de chaque membre, calculé une fois par liste : chaque message affiché le demande à chaque
 *  changement (présence, « écrit… »), et chercher dans tous les membres à chaque fois ralentissait les téléphones. */
const topCache = new WeakMap<object, { roles: unknown; map: Map<number, TopRole> }>();
function topRoles(members: { id: number; roles?: number[] }[] | undefined, roles: RoleRow[] | undefined): Map<number, TopRole> | undefined {
  if (!members || !roles) return undefined;
  const hit = topCache.get(members);
  if (hit && hit.roles === roles) return hit.map;
  const shown = roles.filter((r) => !r.is_default && (r.color || r.icon || r.icon_url || r.gradient?.length)).sort((a, b) => b.position - a.position);
  const map = new Map<number, TopRole>();
  for (const m of members) {
    const r = m.roles?.length ? shown.find((x) => m.roles!.includes(x.id)) : undefined;
    if (r) map.set(m.id, r);
  }
  topCache.set(members, { roles, map });
  return map;
}

/** Classe CSS de l'icône d'un rôle (animation débloquée par le boost). */
export function roleIconClass(r?: TopRole | null): string {
  return r?.icon_anim ? `role-icon ranim-${r.icon_anim}` : 'role-icon';
}
