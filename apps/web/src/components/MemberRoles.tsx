// Attribution des rôles d'un membre : depuis le clic droit sur un membre ou son profil ouvert dans un serveur.
import { askReason } from './ModTools';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { appCommands, loadAppCommands, runAppCommand } from '../lib/botapps';
import { displayName, hasPerm, loadMembers, openModal, PERMS, S, toast, useStore, EMPTY_ARR } from '../lib/store';
import { Ic } from './Icon';
import { isolateMember } from './Moderation';
import { ContextMenu, copy, type MenuItem, RoleIcon } from './ui';

/** Rôles que je peux attribuer : ceux placés sous mon rôle le plus haut (tous si je suis propriétaire du serveur). */
export function useAssignable(serverId: number) {
  const roles = useStore((s) => s.servers[serverId]?.roles ?? EMPTY_ARR) as any[];
  const ownerId = useStore((s) => s.servers[serverId]?.server?.owner_id);
  const members = useStore((s) => s.members[serverId]);
  const meId = useStore((s) => s.me?.id);
  const mine = members?.find((m: any) => m.id === meId);
  const isOwner = ownerId === meId;
  const top = isOwner ? Infinity : Math.max(0, ...roles.filter((r) => mine?.roles?.includes(r.id)).map((r) => r.position));
  const list = roles.filter((r) => !r.is_default).sort((a, b) => b.position - a.position);
  return { list, canAssign: (r: any) => r.position < top };
}

/** Liste des rôles avec cases à cocher (ou simple liste si l'on n'a pas la permission). */
export function MemberRoles({ serverId, userId, compact }: { serverId: number; userId: number; compact?: boolean }) {
  const members = useStore((s) => s.members[serverId]);
  const member = members?.find((m: any) => m.id === userId);
  const { list, canAssign } = useAssignable(serverId);
  const manage = hasPerm(serverId, PERMS.MANAGE_ROLES);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    if (!members) void loadMembers(serverId);
  }, [serverId, members]);

  if (!member) return null;
  const has = (id: number) => member.roles?.includes(id);
  const toggle = async (r: any) => {
    setBusy(r.id);
    const next = has(r.id) ? member.roles.filter((x: number) => x !== r.id) : [...member.roles, r.id];
    try {
      await api(`/servers/${serverId}/members/${userId}`, { method: 'PATCH', body: { roles: next } });
      await loadMembers(serverId);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const shown = manage ? list : list.filter((r) => has(r.id));
  if (!shown.length) return compact ? <p className="hint mr-empty">Aucun rôle sur ce serveur</p> : null;
  return (
    <div className={`member-roles ${compact ? 'compact' : ''}`}>
      {shown.map((r) => {
        const on = has(r.id);
        const locked = !manage || !canAssign(r);
        return (
          <button
            key={r.id}
            className={`mr-role ${on ? 'on' : ''}`}
            disabled={locked || busy === r.id}
            title={manage && !canAssign(r) ? 'Rôle égal ou supérieur au vôtre' : undefined}
            onClick={() => void toggle(r)}
          >
            {manage && <span className="mr-box">{on && <Ic n="check" />}</span>}
            <span className="mr-dot" style={{ background: r.color || 'var(--muted)' }} />
            <RoleIcon role={r} />
            <span translate="no" className="mr-name">{r.name}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Version profil : rôles attribués en pastilles ; le bouton + (gestion des rôles requise) ouvre la liste à cocher. */
export function MemberRoleChips({ serverId, userId }: { serverId: number; userId: number }) {
  const members = useStore((s) => s.members[serverId]);
  const member = members?.find((m: any) => m.id === userId);
  const { list, canAssign } = useAssignable(serverId);
  const manage = hasPerm(serverId, PERMS.MANAGE_ROLES);
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; role: any } | null>(null);
  useEffect(() => {
    if (!members) void loadMembers(serverId);
  }, [serverId, members]);
  if (!member) return null;
  const mine = list.filter((r) => member.roles?.includes(r.id));
  const chipItems = (r: any): MenuItem[] => [
    { label: "Copier l'identifiant", onClick: () => void copy(String(r.id)) },
    { label: 'Copier la mention', onClick: () => void copy(`<@&${r.id}>`) },
    { label: 'Copier le nom', onClick: () => void copy(r.name) },
    ...(manage && canAssign(r)
      ? ['sep' as const, { label: 'Retirer ce rôle', danger: true, onClick: () => void api(`/servers/${serverId}/members/${userId}`, { method: 'PATCH', body: { roles: member.roles.filter((x: number) => x !== r.id) } }).then(() => loadMembers(serverId)).catch((e) => toast(e.message, 'error')) }]
      : []),
  ];
  if (!mine.length && !manage) return null;
  return (
    <div className="role-chips-wrap">
      <div className="role-chips">
        {mine.map((r) => (
          <span key={r.id} className="role-chip" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, role: r }); }}>
            <span className="mr-dot" style={{ background: r.color || 'var(--muted)' }} />
            <RoleIcon role={r} />
            <span translate="no">{r.name}</span>
          </span>
        ))}
        {!mine.length && <span className="hint">Aucun rôle</span>}
        {manage && (
          <button className={`role-chip add ${open ? 'on' : ''}`} title={open ? 'Fermer' : 'Gérer les rôles'} onClick={() => setOpen(!open)}>
            <Ic n={open ? 'x' : 'plus'} />
          </button>
        )}
      </div>
      {open && manage && <MemberRoles serverId={serverId} userId={userId} compact />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={chipItems(menu.role)} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Menu du clic droit sur un membre d'un serveur : profil, rôles (pastilles + bouton +) et modération. */
export function MemberMenu({ serverId, userId, x, y, onClose }: { serverId: number; userId: number; x: number; y: number; onClose: () => void }) {
  const user = useStore((s) => s.users[userId]) ?? S().members[serverId]?.find((m: any) => m.id === userId);
  const meId = useStore((s) => s.me?.id);
  const ownerId = useStore((s) => s.servers[serverId]?.server?.owner_id);
  const quarantine = useStore((s) => s.servers[serverId]?.server?.bots?.quarantine);
  const isMe = userId === meId;
  useStore((s) => s.appCmds[serverId]);
  useEffect(() => loadAppCommands(serverId), [serverId]);
  const appCmds = appCommands(serverId, 'user');
  const canKick = !isMe && userId !== ownerId && hasPerm(serverId, PERMS.KICK_MEMBERS);
  const canBan = !isMe && userId !== ownerId && hasPerm(serverId, PERMS.BAN_MEMBERS);
  const canModView = hasPerm(serverId, PERMS.KICK_MEMBERS) || hasPerm(serverId, PERMS.BAN_MEMBERS) || hasPerm(serverId, PERMS.MANAGE_ROLES) || hasPerm(serverId, PERMS.MANAGE_NICKNAMES);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.('.member-menu')) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const t = window.setTimeout(() => {
      window.addEventListener('mousedown', close);
      window.addEventListener('keydown', esc);
    }, 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  const name = user ? displayName(user) : 'ce membre';
  const run = async (fn: () => Promise<any>, ok: string) => {
    onClose();
    try {
      await fn();
      toast(ok);
      await loadMembers(serverId);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  // Placement d'après la vraie taille du menu (il grandit avec les rôles, la modération et les applications) :
  // il reste entier à l'écran, avec défilement s'il est plus haut que la fenêtre.
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: Math.min(x, window.innerWidth - 250), top: y, ready: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = Math.min(el.scrollHeight, window.innerHeight - 16);
    const w = el.offsetWidth || 240;
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - w - 8)), top: Math.max(8, Math.min(y, window.innerHeight - h - 8)), ready: true });
  }, [x, y, appCmds.length]);
  return (
    <div ref={ref} className="ctx-menu member-menu" style={{ left: pos.left, top: pos.top, maxHeight: 'calc(100vh - 16px)', overflowY: 'auto', visibility: pos.ready ? 'visible' : 'hidden' }} onContextMenu={(e) => e.preventDefault()}>
      <div className="mm-head">{user ? displayName(user) : 'Membre'}</div>
      <button onClick={() => { onClose(); openModal('profile', { userId, serverId }); }}><Ic n="user" /> Voir le profil</button>
      {!isMe && <button onClick={() => { onClose(); void import('./Friends').then((m) => m.openDm(userId)); }}><Ic n="message" /> Message</button>}
      {appCmds.length > 0 && <>
        <div className="ctx-sep" />
        <div className="mm-title">Applications</div>
        {appCmds.map((c) => (
          <button key={`${c.bot_id}:${c.name}`} onClick={() => { onClose(); const ch = (S().route as any).channelId; if (ch) void runAppCommand(ch, c, userId); else toast('Ouvrez un salon du serveur', 'error'); }}>
            <Ic n="bot" /> {c.name} <small translate="no" style={{ opacity: 0.6 }}>· {c.bot?.username}</small>
          </button>
        ))}
      </>}
      <div className="ctx-sep" />
      <div className="mm-title">Rôles</div>
      <div className="mm-roles"><MemberRoleChips serverId={serverId} userId={userId} /></div>
      {hasPerm(serverId, PERMS.MANAGE_ROLES) && <button onClick={() => { onClose(); openModal('memberRoles', { serverId, userId }); }}><Ic n="hourglass" /> Donner un rôle pour une durée…</button>}
      {(canModView || canKick || canBan || !isMe) && <div className="ctx-sep" />}
      {canModView && <button onClick={() => { onClose(); openModal('serverSettings', { serverId, tab: 'members', userId }); }}><Ic n="shield" /> Vue modérateur</button>}
      {!isMe && (
        <button onClick={async () => (await uiConfirm(`Bloquer ${name} ?`)) && void run(() => api(`/me/relationships/${userId}/block`, { body: {} }), 'Utilisateur bloqué')}><Ic n="alert" /> Bloquer</button>
      )}
      {canKick && quarantine && <button onClick={() => { onClose(); void isolateMember(serverId, userId, name); }}><Ic n="lock" /> Isoler</button>}
      {canKick && (
        <button className="danger" onClick={async () => (await uiConfirm(`Expulser ${name} du serveur ?`)) && void run(() => api(`/servers/${serverId}/members/${userId}`, { method: 'DELETE' }), 'Membre expulsé')}><Ic n="logout" /> Expulser</button>
      )}
      {canBan && (
        <button className="danger" onClick={async () => {
          const reason = await askReason(serverId, `Bannir ${name} : motif (facultatif)`);
          if (reason === null) return;
          void run(() => api(`/servers/${serverId}/bans`, { body: { user_id: userId, reason, delete_messages: false } }), 'Membre banni');
        }}><Ic n="ban" /> Bannir</button>
      )}
    </div>
  );
}
