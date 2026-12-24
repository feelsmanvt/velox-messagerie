// Badges de profil : petites icônes dessinées (médaillon hexagonal + pictogramme Lucide),
// à la place des emojis. Utilisés pour les succès, VELOX+ et les grades de l'équipe.
import {
  BadgeCheck, CalendarDays, Camera, Castle, Compass, Crown, Flame, Gem, Headset, Heart, KeyRound, Mail, MessageCircle, Mic, Moon,
  PenLine, Rocket, Shield, Smile, Sparkles, Star, Trophy, UserPlus, Users, Wrench, type LucideIcon,
} from 'lucide-react';

type Look = { icon: LucideIcon; from: string; to: string };

const ACH: Record<string, Look> = {
  first_message: { icon: MessageCircle, from: '#60a5fa', to: '#2563eb' },
  messages_100: { icon: MessageCircle, from: '#38bdf8', to: '#0e7490' },
  messages_1000: { icon: Mail, from: '#818cf8', to: '#4338ca' },
  messages_10000: { icon: Mail, from: '#c084fc', to: '#6d28d9' },
  days_100: { icon: CalendarDays, from: '#34d399', to: '#047857' },
  days_365: { icon: CalendarDays, from: '#fcd34d', to: '#b45309' },
  flames_30: { icon: Flame, from: '#fb923c', to: '#c2410c' },
  first_flame: { icon: Sparkles, from: '#fbbf24', to: '#d97706' },
  first_server: { icon: Castle, from: '#a78bfa', to: '#5b21b6' },
  level_10: { icon: Star, from: '#facc15', to: '#a16207' },
  level_25: { icon: Star, from: '#f472b6', to: '#9d174d' },
  level_50: { icon: Trophy, from: '#fde047', to: '#b45309' },
  twofa: { icon: KeyRound, from: '#4ade80', to: '#15803d' },
  first_friend: { icon: UserPlus, from: '#f9a8d4', to: '#be185d' },
  friends_10: { icon: Users, from: '#fb7185', to: '#9f1239' },
  first_reaction: { icon: Smile, from: '#fde68a', to: '#ca8a04' },
  first_voice: { icon: Mic, from: '#5eead4', to: '#0f766e' },
  servers_5: { icon: Compass, from: '#93c5fd', to: '#1d4ed8' },
  avatar: { icon: Camera, from: '#cbd5e1', to: '#475569' },
  bio: { icon: PenLine, from: '#d8b4fe', to: '#7e22ce' },
  night_owl: { icon: Moon, from: '#6366f1', to: '#1e1b4b' },
  pioneer: { icon: Rocket, from: '#f87171', to: '#7f1d1d' },
};

const FALLBACK: Look = { icon: Trophy, from: '#a3a3a3', to: '#404040' };

/** Médaillon : hexagone arrondi en dégradé, liseré clair, pictogramme blanc. */
export function Medal({ look, size = 18, title }: { look: Look; size?: number; title?: string }) {
  const Icon = look.icon;
  const id = `m${look.from.slice(1)}${look.to.slice(1)}`;
  return (
    <span className="medal" style={{ width: size, height: size }} title={title} role="img" aria-label={title}>
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={look.from} />
            <stop offset="1" stopColor={look.to} />
          </linearGradient>
        </defs>
        <path d="M12 1.6 20.6 6.5Q21.4 7 21.4 8v8q0 1-.8 1.5L12 22.4 3.4 17.5Q2.6 17 2.6 16V8q0-1 .8-1.5Z" fill={`url(#${id})`} stroke="rgba(255,255,255,.55)" strokeWidth="1" />
      </svg>
      <Icon className="medal-glyph" size={Math.round(size * 0.52)} strokeWidth={2.4} color="#fff" aria-hidden="true" />
    </span>
  );
}

export function AchievementBadge({ code, size, title }: { code: string; size?: number; title?: string }) {
  return <Medal look={ACH[code] ?? FALLBACK} size={size} title={title} />;
}

export const PLUS_LOOK: Look = { icon: Gem, from: '#e879f9', to: '#7c3aed' };

/** Badge VELOX+ (en plus du badge de succès choisi). */
export function PlusBadge({ size = 18 }: { size?: number }) {
  return <Medal look={PLUS_LOOK} size={size} title="Abonné VELOX+" />;
}

const STAFF: Record<string, Look> = {
  support: { icon: Headset, from: '#38bdf8', to: '#0369a1' },
  modérateur: { icon: Shield, from: '#4ade80', to: '#166534' },
  moderateur: { icon: Shield, from: '#4ade80', to: '#166534' },
  administrateur: { icon: Crown, from: '#f87171', to: '#991b1b' },
  développeur: { icon: Wrench, from: '#a78bfa', to: '#4c1d95' },
  developpeur: { icon: Wrench, from: '#a78bfa', to: '#4c1d95' },
  partenaire: { icon: Heart, from: '#f472b6', to: '#9d174d' },
};

export const STAFF_PRESETS = ['Support', 'Modérateur', 'Administrateur', 'Développeur', 'Partenaire'];

/** Grade de l'équipe VELOX donné par l'Owner : médaillon + nom du grade. */
export function StaffBadge({ role }: { role?: string | null }) {
  if (!role) return null;
  const look = STAFF[role.toLowerCase()] ?? { icon: BadgeCheck, from: '#94a3b8', to: '#334155' };
  return (
    <span className="staff-badge" title={`Équipe VELOX : ${role}`}>
      <Medal look={look} size={14} />
      {role}
    </span>
  );
}
