import { Ic } from './Icon';
import { useState, ReactNode, useEffect, Component, type RefObject } from 'react';
import { mediaUrl } from '../lib/api';
import { extImg } from '../lib/extimg';
import { emojiUrl } from '../lib/markdown';
import { closeModal, displayName, User, useStore } from '../lib/store';
import { Medal, StaffBadge, ThanksBadge } from './Badges';
import { loc, t } from '../lib/i18n';

export const PRESENCE_LABEL: Record<string, string> = {
  online: 'En ligne',
  idle: 'Absent',
  dnd: 'Ne pas déranger',
  invisible: 'Invisible',
  offline: 'Hors ligne',
};

export function initials(name?: string | null) {
  return String(name ?? '').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?';
}

export function hue(id: number) {
  return (id * 47) % 360;
}

export function Avatar({ user, size = 36, presence, noFrame }: { user?: User | null; size?: number; presence?: boolean; noFrame?: boolean }) {
  const pres = useStore((s) => (user ? s.presences[user.id] : undefined)) ?? 'offline';
  const name = displayName(user);
  const frame = !noFrame && user?.frame && user.frame !== 'none' ? user.frame : null;
  return (
    <span className={`avatar ${frame ? 'frame-' + frame : ''}`} style={{ width: size, height: size, minWidth: size }}>
      {user?.avatar_url ? (
        <img {...extImg(user.avatar_url)} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="avatar-fallback" style={{ ['--avatar-color' as any]: `hsl(${hue(user?.id ?? 0)} 55% 42%)`, fontSize: size * 0.38 }}>
          {initials(name)}
        </span>
      )}
      {presence && <span className={`presence-dot ${pres}`} title={PRESENCE_LABEL[pres]} />}
    </span>
  );
}

export function Modal({ title, children, onClose, onBack, wide, footer, border }: { border?: ReactNode; title?: ReactNode; children: ReactNode; onClose?: () => void; onBack?: () => void; wide?: boolean; footer?: ReactNode }) {
  const close = onClose ?? closeModal;
  const type = useStore((s) => s.modal?.type);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [close]);
  const box = (
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        {title && (
          <div className="modal-head">
            {onBack && <button className="icon-btn modal-back" onClick={onBack} aria-label="Retour"><Ic n="back" /></button>}
            <h2>{title}</h2>
            <button className="icon-btn" onClick={close} aria-label="Fermer"><Ic n="x" /></button>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
  );
  return (
    <div className="modal-backdrop" data-modal={type} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      {border ? <div className="modal-framed">{box}{border}</div> : box}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="toggle-row">
      <span>
        <span className="toggle-label">{label}</span>
        {hint && <span className="hint">{hint}</span>}
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Spinner() {
  return <span className="spinner" aria-label="Chargement" />;
}

export function fmtTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Aujourd'hui à ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Hier à ${time}`;
  return `${d.toLocaleDateString(loc())} ${time}`;
}

export function fmtDate(iso?: string | null) {
  return iso ? new Date(iso).toLocaleString(loc(), { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

export function fmtBytes(n: number) {
  if (n < 1024) return n + ' o';
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' Ko';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' Mo';
  return (n / 1024 ** 3).toFixed(2) + ' Go';
}

export function fmtDuration(s: number) {
  if (!isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

export function Badge({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <span className="badge" style={color ? { background: color, color: color === 'var(--accent)' ? 'var(--accent-fg)' : undefined } : undefined}>
      {children}
    </span>
  );
}

export function OwnerBadge() {
  return <span className="owner-badge" title="Fondateur de Zouplin"><Medal art="owner" size={16} />Owner</span>;
}

/** Badge d'identité à côté du nom : un seul, le plus important. Owner, puis grade de l'équipe, Soutien, Testeur. */
export function UserBadges({ user }: { user: any }) {
  if (!user) return null;
  if (user.is_owner) return <OwnerBadge />;
  if (user.staff) return <StaffBadge role={user.staff} />;
  return <ThanksBadge user={user} />;
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    useStore.getState().set({ toast: { text: 'Copié dans le presse-papiers', kind: 'ok' } });
    setTimeout(() => useStore.getState().set({ toast: null }), 2000);
  } catch {
    /* refusé */
  }
}

/** Ferme un menu ou un panneau quand on touche ou clique en dehors (ou avec Échap). */
export function useOutsideClose(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const down = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const t = window.setTimeout(() => document.addEventListener('pointerdown', down), 0);
    document.addEventListener('keydown', key);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open]);
}

export type MenuItem = { label: string; onClick: () => void; danger?: boolean; hidden?: boolean } | 'sep';

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    const down = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.ctx-menu')) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    // Différé : le clic qui ouvre le menu ne doit pas le refermer aussitôt.
    const t = window.setTimeout(() => {
      window.addEventListener('click', close);
      window.addEventListener('blur', close);
      document.addEventListener('pointerdown', down);
      document.addEventListener('keydown', key);
    }, 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const visible = items.filter((i) => i === 'sep' || !i.hidden);
  const left = Math.min(x, window.innerWidth - 230);
  const top = Math.max(8, Math.min(y, window.innerHeight - visible.length * 34 - 16));
  return (
    <div className="ctx-menu" style={{ left, top, maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {visible.map((it, i) =>
        it === 'sep' ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <button key={i} className={it.danger ? 'danger' : ''} onClick={() => { onClose(); it.onClick(); }}>
            {it.label}
          </button>
        ),
      )}
    </div>
  );
}

/**
 * Garde-fou d'affichage : une erreur dans une zone (message, panneau, fenêtre) n'efface plus
 * toute l'application ; la zone affiche un message et peut être réessayée.
 */
export class Boundary extends Component<{ children: ReactNode; label?: string; resetKey?: unknown; compact?: boolean }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('Erreur d\'affichage', this.props.label ?? '', error);
  }
  componentDidUpdate(prev: { resetKey?: unknown }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.compact) {
      return <div className="boundary-line">Ce {t(this.props.label ?? 'élément')} n'a pas pu s'afficher ({this.state.error.message}).</div>;
    }
    return (
      <div className="boundary">
        <b>Cette zone n'a pas pu s'afficher.</b>
        <small>{this.state.error.message}</small>
        <button onClick={() => this.setState({ error: null })}>Réessayer</button>
      </div>
    );
  }
}

/** Emoji d'un statut personnalisé : emoji classique, ou emoji de serveur <:nom:id> affiché en image. */
export function StatusEmoji({ value }: { value?: string | null }) {
  if (!value) return null;
  const m = /^<a?:([A-Za-z0-9_]{2,32}):(\d+)>$/.exec(value);
  if (!m) return <>{value}</>;
  return <img className="emoji status-emoji" src={emojiUrl(Number(m[2])) ?? ''} alt={`:${m[1]}:`} title={`:${m[1]}:`} />;
}

/** Vrai sur un écran de téléphone. */
export function useMedia(query: string) {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [query]);
  return on;
}
/** Vrai dès que l'élément est apparu à l'écran (pour ne charger que ce qui est regardé). */
export function useSeen(ref: { current: Element | null }, enabled: boolean) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!enabled || seen || !ref.current) return;
    const io = new IntersectionObserver((l) => l.some((e) => e.isIntersecting) && setSeen(true));
    io.observe(ref.current);
    return () => io.disconnect();
  }, [enabled, seen]);
  return seen;
}
export const useNarrow = () => useMedia('(max-width: 720px)');

/** Icône d'un rôle : l'image choisie, sinon l'émoji. */
export function RoleIcon({ role, className }: { role?: { name?: string; icon?: string | null; icon_url?: string | null } | null; className?: string }) {
  if (!role?.icon_url && !role?.icon) return null;
  return (
    <span className={(className ?? 'role-icon') + (role.icon_url ? ' img' : '')} title={role.name} translate="no">
      {role.icon_url ? <img src={mediaUrl(role.icon_url)} alt="" loading="lazy" draggable={false} /> : role.icon}
    </span>
  );
}
