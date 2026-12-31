import { mediaUrl } from '../lib/api';
import { Ic, type IconName } from './Icon';
import { Avatar } from './ui';
import { loc } from '../lib/i18n';

// Éléments communs à Zouplin Connect : page d'accord, sites connectés, espace développeur, panel.

export const SCOPES: Record<string, [IconName, string]> = {
  username: ['at', 'Pseudo unique'],
  bio: ['fileText', 'Biographie'],
  banner: ['image', 'Bannière'],
  badges: ['medal', 'Badges'],
  achievements: ['trophy', 'Succès'],
  member_since: ['calendar', "Date d'inscription"],
  email: ['mail', 'Adresse e-mail'],
};

export const DURATIONS: [string, string][] = [
  ['forever', "Jusqu'à ce que je le retire"], ['year', '1 an'], ['month', '30 jours'], ['week', '7 jours'], ['hour', '1 heure'],
];

export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function SiteLogo({ app, size = 42 }: { app: { name: string; logo_url?: string | null }; size?: number }) {
  return app.logo_url
    ? <img className="vi-site" src={mediaUrl(app.logo_url)} width={size} height={size} alt="" />
    : <span className="vi-site vi-site-letter" style={{ width: size, height: size, fontSize: size * 0.45 }} aria-hidden="true">{app.name.slice(0, 1).toUpperCase()}</span>;
}

export function Verified({ app }: { app: { verified: boolean; status?: string } }) {
  if (app.status === 'suspended') return <span className="badge vi-bad"><Ic n="ban" /> Suspendu</span>;
  return app.verified ? <span className="badge vi-ok"><Ic n="badgeCheck" /> Vérifié</span> : <span className="badge vi-no"><Ic n="alert" /> Non vérifié</span>;
}

export function EventState({ status }: { status: string }) {
  if (status === 'confirmed') return <span className="badge vi-ok"><Ic n="check" /> Confirmé</span>;
  if (status === 'pending') return <span className="badge"><Ic n="clock" /> En attente</span>;
  if (status === 'unsupported') return <span className="badge">Non compatible</span>;
  return <span className="badge vi-no"><Ic n="clock" /> Sans réponse</span>;
}

export const ERASURE: Record<string, [string, string]> = {
  sent: ['Envoyée', 'vi-no'], received: ['Reçue', 'vi-no'], in_progress: ['En cours', 'vi-no'], completed: ['Confirmée', 'vi-ok'],
  partial: ['Partielle', 'vi-no'], refused: ['Refusée', 'vi-bad'], no_response: ['Sans réponse', 'vi-bad'],
};

export type ProfileChoice = { id: number | null; label: string; name: string; avatar_url?: string | null };

export function ProfilePicker({ profiles, value, onChange }: { profiles: ProfileChoice[]; value: number | null; onChange: (id: number | null) => void }) {
  return (
    <>
      {profiles.map((p) => (
        <label className="vi-prof" key={p.id ?? 0}>
          <input type="radio" name="vi-profile" checked={value === p.id} onChange={() => onChange(p.id)} />
          <Avatar user={{ id: p.id ?? 0, username: p.name, display_name: p.name, avatar_url: p.avatar_url } as any} size={36} noFrame />
          <span className="grow"><b translate="no">{p.name}</b><small className="hint">{p.label}</small></span>
          <span className="vi-tick"><Ic n="check" /></span>
        </label>
      ))}
    </>
  );
}

export function ScopeSwitch({ scope, checked, onChange, hint }: { scope: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  const [icon, label] = SCOPES[scope] ?? ['info', scope];
  return (
    <label className="vi-line">
      <Ic n={icon} />
      <span className="grow">{label}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export const dateTime = (iso: string) => new Date(iso).toLocaleString(loc(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const dayOf = (iso: string) => new Date(iso).toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' });
