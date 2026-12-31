import { AutomationsTab } from './Automations';
import { EconomyTab } from './Economy';
import { cropImage, type CropKind } from '../lib/crop';
import { Ic, type IconName } from './Icon';
import { SettingsShell, type SettingsGroup, type SettingsItem } from './SettingsShell';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { BotsTab } from './Bots';
import { AlliesTab } from './Allies';
import { ApplicationsTab } from './Applications';
import { PageTab } from './ServerPageSettings';
import { AutoRolesTab } from './ServerRoles2';
import { WelcomeSettings } from './ServerWelcome';
import { AuditLog } from './AuditLog';
import { BackupsTab } from './Backups';
import { InviteStats } from './InviteStats';
import { ReviewsTab } from './Reviews';
import { useSounds } from './Voice2';
import { StatsTab } from './Features';
import { BoostTab, IntegrationsTab, RoleBoostFields } from './Boost';
import { applyMove, useLongPressSort } from '../lib/sortable';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MediaViewer } from './MediaViewer';
import { FormsTab } from './Forms';
import { askReason, AutoModTab, ReasonsSection } from './ModTools';
import { DutyTab, ReportsTab, SanctionsTab } from './Moderation';
import { api, mediaUrl, publicBase, uploadFile } from '../lib/api';
import {
  closeModal, displayName, hasPerm, loadMembers, navigate, openModal, PERM_LABELS, PERMS, refreshServer, refreshServerList, S, toast, useStore, EMPTY_ARR } from '../lib/store';
import { Avatar, Badge, ContextMenu, copy, Empty, fmtDate, Modal, Toggle, type MenuItem, RoleIcon } from './ui';
import { loc, t } from '../lib/i18n';

type Tab = 'overview' | 'stats' | 'boost' | 'integrations' | 'welcome' | 'bots' | 'roles' | 'members' | 'bans' | 'invites' | 'emojis' | 'audit' | 'danger' | 'page' | 'autoroles' | 'applications' | 'allies' | 'reviews' | 'backup' | 'automations' | 'economy' | 'reports' | 'sanctions' | 'duty' | 'forms' | 'automod';

export default function ServerSettings({ serverId, tab: initialTab, userId }: { serverId: number; tab?: Tab; userId?: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const me = useStore((s) => s.me);
  const [tab, setTab] = useState<Tab>(initialTab ?? 'overview');
  if (!sp) return null;
  const isOwner = sp.server.owner_id === me?.id;
  const pending = sp.applications?.pending ?? 0;
  const can = (p: (typeof PERMS)[keyof typeof PERMS]) => hasPerm(serverId, p);
  const manage = can(PERMS.MANAGE_SERVER);
  const item = (key: Tab, icon: IconName, label: string, ok: boolean, more?: Partial<SettingsItem<Tab>>) => (ok ? [{ key, icon, label, ...more }] : []);
  const groups: SettingsGroup<Tab>[] = [
    ['Serveur', [
      ...item('overview', 'settings', "Vue d'ensemble", manage, { words: 'nom icone banniere description absence' }),
      ...item('page', 'globe', 'Page publique', manage, { words: 'adresse lien' }),
      ...item('stats', 'chart', 'Statistiques', manage || can(PERMS.VIEW_AUDIT_LOG)),
      ...item('boost', 'gem', 'Boost', manage),
      ...item('emojis', 'smile', 'Emojis, autocollants & sons', can(PERMS.MANAGE_EMOJIS)),
    ]],
    ['Membres', [
      ...item('members', 'users', 'Membres', true),
      ...item('roles', 'shield', 'Rôles', can(PERMS.MANAGE_ROLES), { words: 'permission' }),
      ...item('autoroles', 'clock', 'Rôles automatiques', can(PERMS.MANAGE_ROLES)),
      ...item('invites', 'userPlus', 'Invitations', manage || can(PERMS.CREATE_INVITES), { words: 'lien' }),
      ...item('applications', 'inbox', 'Candidatures', !!sp.applications?.review || manage, { badge: pending, words: 'formulaire' }),
      ...item('forms', 'checklist', 'Formulaires', manage, { words: 'question sondage reponse' }),
      ...item('welcome', 'door', 'Accueil guidé', manage, { words: 'question bienvenue regles' }),
    ]],
    ['Modération', [
      ...item('reports', 'flag', 'Signalements', can(PERMS.MANAGE_MESSAGES)),
      ...item('sanctions', 'gavel', 'Sanctions', manage, { words: 'avertissement exclusion raison' }),
      ...item('duty', 'calendarDays', 'Équipe', can(PERMS.MANAGE_MESSAGES), { words: 'planning garde' }),
      ...item('automod', 'shieldCheck', 'AutoMod', manage, { words: 'essayer phrase image supprimee' }),
      ...item('bans', 'ban', 'Bannissements', can(PERMS.BAN_MEMBERS)),
      ...item('audit', 'rules', "Journal d'audit", can(PERMS.VIEW_AUDIT_LOG)),
    ]],
    ['Outils', [
      ...item('bots', 'bot', 'Bots', manage),
      ...item('automations', 'zap', 'Automatisations', manage),
      ...item('economy', 'coins', 'Économie', manage, { words: 'monnaie boutique' }),
      ...item('integrations', 'plug', 'Intégrations', manage, { words: 'webhook' }),
    ]],
    ['Communauté', [
      ...item('allies', 'link2', 'Alliés', manage),
      ...item('reviews', 'star', 'Avis', manage),
    ]],
    ['Avancé', [
      ...item('backup', 'download', 'Sauvegarde', isOwner),
      ...item('danger', isOwner ? 'trash' : 'logout', isOwner ? 'Supprimer' : 'Quitter', !sp.server.is_official || !isOwner, { danger: true }),
    ]],
  ];
  return (
    <SettingsShell title={`Paramètres — ${sp.server.name}`} tab={tab} setTab={setTab} direct={!!initialTab} groups={groups}>
      {tab === 'overview' && <Overview serverId={serverId} />}
      {tab === 'page' && <PageTab serverId={serverId} />}
      {tab === 'autoroles' && <AutoRolesTab serverId={serverId} />}
      {tab === 'applications' && <ApplicationsTab serverId={serverId} />}
      {tab === 'allies' && <AlliesTab serverId={serverId} />}
      {tab === 'stats' && <StatsTab serverId={serverId} />}
      {tab === 'boost' && <BoostTab serverId={serverId} />}
      {tab === 'integrations' && <IntegrationsTab serverId={serverId} />}
      {tab === 'roles' && <Roles serverId={serverId} />}
      {tab === 'welcome' && <WelcomeSettings serverId={serverId} />}
      {tab === 'bots' && <BotsTab serverId={serverId} />}
      {tab === 'automations' && <AutomationsTab serverId={serverId} />}
      {tab === 'economy' && <EconomyTab serverId={serverId} />}
      {tab === 'members' && <Members serverId={serverId} initialUser={userId} />}
      {tab === 'reports' && <ReportsTab serverId={serverId} />}
      {tab === 'sanctions' && <><SanctionsTab serverId={serverId} /><ReasonsSection serverId={serverId} /></>}
      {tab === 'automod' && <AutoModTab serverId={serverId} />}
      {tab === 'forms' && <FormsTab serverId={serverId} />}
      {tab === 'duty' && <DutyTab serverId={serverId} />}
      {tab === 'bans' && <Bans serverId={serverId} />}
      {tab === 'invites' && <Invites serverId={serverId} />}
      {tab === 'reviews' && <ReviewsTab serverId={serverId} />}
      {tab === 'backup' && isOwner && <BackupsTab serverId={serverId} />}
      {tab === 'emojis' && <Emojis serverId={serverId} />}
      {tab === 'audit' && <AuditLog serverId={serverId} />}
      {tab === 'danger' && <Danger serverId={serverId} isOwner={isOwner} />}
    </SettingsShell>
  );
}

async function pickUpload(accept: string, crop?: CropKind): Promise<string | null> {
  return new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.onchange = async () => {
      const picked = i.files?.[0];
      const f = picked && crop ? await cropImage(picked, crop) : picked;
      if (!f) return resolve(null);
      try {
        resolve((await uploadFile(f, f.name)).url);
      } catch (e: any) {
        toast(e.message, 'error');
        resolve(null);
      }
    };
    i.click();
  });
}

/** Salon d'absence : personnes inactives en vocal. Enregistré tout de suite. */
function Absence({ serverId }: { serverId: number }) {
  const voices = useStore((s) => s.servers[serverId])!.channels.filter((c) => c.kind === 'voice');
  const [d, setD] = useState<{ channel_id: number | null; minutes: number } | null>(null);
  useEffect(() => void api(`/servers/${serverId}/absence`).then(setD, () => {}), [serverId]);
  if (!d) return null;
  const save = async (n: Partial<typeof d>) => {
    const next = { ...d, ...n };
    setD(next);
    try { setD(await api(`/servers/${serverId}/absence`, { method: 'PUT', body: next })); } catch (e: any) { setD(d); toast(e.message, 'error'); }
  };
  return (
    <>
      <Toggle checked={!!d.channel_id} onChange={(on) => (on && !voices.length ? toast("Créez d'abord un salon vocal, par exemple « Pause »", 'error') : void save({ channel_id: on ? voices[voices.length - 1].id : null }))} label="Salon d'absence" hint="Les personnes inactives en vocal sont déplacées dans ce salon, micro coupé." />
      {!!d.channel_id && (
        <div className="absence-set">
          <label>Salon<select value={d.channel_id} onChange={(e) => void save({ channel_id: Number(e.target.value) })}>{voices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>Déplacer après<select value={d.minutes} onChange={(e) => void save({ minutes: Number(e.target.value) })}>{[5, 15, 30, 60].map((m) => <option key={m} value={m}>{m} minutes sans activité</option>)}</select></label>
          <small className="hint">Parler, écrire, toucher l'écran ou jouer compte comme une activité. Une personne qui partage son écran ou sa caméra, ou qui participe à une activité, n'est jamais déplacée.</small>
        </div>
      )}
    </>
  );
}

function Overview({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId])!;
  const sv = sp.server;
  const [d, setD] = useState({
    name: sv.name, description: sv.description ?? '', icon_url: sv.icon_url ?? '', banner_url: sv.banner_url ?? '',
    is_public: !!sv.is_public, tags: (sv.tags ?? []).join(', '), welcome_message: sv.welcome_message ?? '',
    welcome_channel_id: sv.welcome_channel_id ?? null, rules: sv.rules ?? '',
  });
  const [viewBanner, setViewBanner] = useState(false);
  const save = async () => {
    try {
      await api(`/servers/${serverId}`, { method: 'PATCH', body: { ...d, tags: d.tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 5) } });
      await refreshServer(serverId);
      await refreshServerList();
      toast('Serveur mis à jour');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="col">
      <div className="row">
        <div className="server-icon-edit" onClick={async () => { const u = await pickUpload('image/*', 'icon'); if (u) setD({ ...d, icon_url: u }); }}>
          {d.icon_url ? <img src={mediaUrl(d.icon_url)} alt="" /> : <span>{d.name.slice(0, 2)}</span>}
          <small>Changer</small>
        </div>
        <div className="col grow">
          <label>Nom du serveur<input value={d.name} maxLength={64} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
          {!d.banner_url && (
            <button onClick={async () => { const u = await pickUpload('image/*', 'server-banner'); if (u) setD({ ...d, banner_url: u }); }}><Ic n="image" /> Ajouter la bannière</button>
          )}
        </div>
      </div>
      {d.banner_url && (
        <div className="banner-edit">
          <div className="banner-edit-view" style={{ backgroundImage: `url(${mediaUrl(d.banner_url)})` }} role="img" aria-label="Aperçu de la bannière" />
          <div className="row">
            <button onClick={() => setViewBanner(true)}><Ic n="expand" /> Voir</button>
            <button onClick={async () => { const u = await pickUpload('image/*', 'server-banner'); if (u) setD({ ...d, banner_url: u }); }}><Ic n="image" /> Changer</button>
            <button className="danger" onClick={() => setD({ ...d, banner_url: '' })}><Ic n="trash" /> Retirer la bannière</button>
          </div>
          {d.banner_url !== (sv.banner_url ?? '') && <small className="hint">Pensez à enregistrer pour appliquer la nouvelle bannière.</small>}
          {viewBanner && createPortal(<MediaViewer url={mediaUrl(d.banner_url)} name="banniere.png" onClose={() => setViewBanner(false)} />, document.body)}
        </div>
      )}
      {!d.banner_url && sv.banner_url && <small className="hint">La bannière sera retirée à l'enregistrement.</small>}
      <label>Description<textarea rows={2} maxLength={300} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      <Toggle checked={d.is_public} onChange={(v) => setD({ ...d, is_public: v })} label="Serveur public" hint="Visible dans « Découvrir » et accessible sans invitation." />
      <VerificationLevel serverId={serverId} />
      <Absence serverId={serverId} />
      <label>Tags (séparés par des virgules, 5 max.)<input value={d.tags} onChange={(e) => setD({ ...d, tags: e.target.value })} placeholder="jeux, communauté" /></label>
      <label>Message de bienvenue (utilisez {'{user}'} pour mentionner le nouveau membre)
        <input value={d.welcome_message} onChange={(e) => setD({ ...d, welcome_message: e.target.value })} placeholder="Bienvenue {user} !" />
      </label>
      <label>Salon de bienvenue
        <select value={d.welcome_channel_id ?? ''} onChange={(e) => setD({ ...d, welcome_channel_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Aucun</option>
          {sp.channels.filter((c) => c.kind === 'text' || c.kind === 'announcement').map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
      </label>
      <label>Règles du serveur (Markdown) — les nouveaux membres doivent les accepter avant de pouvoir écrire
        <textarea rows={6} value={d.rules} onChange={(e) => setD({ ...d, rules: e.target.value })} />
      </label>
      <button className="primary" onClick={() => void save()}>Enregistrer</button>
    </div>
  );
}

function Roles({ serverId }: { serverId: number }) {
  const roles = useStore((s) => s.servers[serverId]?.roles ?? EMPTY_ARR);
  const boostLevel: number = useStore((s) => s.servers[serverId]?.server.boost_level ?? 0);
  const sorted = [...roles].sort((a: any, b: any) => b.position - a.position);
  const [selId, setSelId] = useState<number | null>(sorted[0]?.id ?? null);
  const sel = roles.find((r: any) => r.id === selId);
  const [draft, setDraft] = useState<any>(sel);
  useEffect(() => setDraft(sel), [selId, sel?.permissions, sel?.name, sel?.gradient?.join(), sel?.icon_anim, sel?.icon_url, sel?.icon]);
  const create = async () => {
    const r = await api(`/servers/${serverId}/roles`, { body: { name: 'Nouveau rôle', color: '#99aab5', permissions: PERMS.VIEW_CHANNELS | PERMS.SEND_MESSAGES } });
    await refreshServer(serverId);
    setSelId(r.id);
  };
  const save = async () => {
    try {
      await api(`/servers/${serverId}/roles/${draft.id}`, { method: 'PATCH', body: { name: draft.name, color: draft.color, icon: draft.icon, icon_url: draft.icon_url ?? '', permissions: draft.permissions, hoist: draft.hoist, ...(boostLevel >= 2 ? { gradient: draft.gradient ?? [], icon_anim: draft.icon_anim ?? '' } : {}) } });
      await refreshServer(serverId);
      toast('Rôle enregistré');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  // Ordre complet (du plus haut au plus bas) envoyé d'un coup : flèches ou appui long + glisser.
  const reorder = async (ids: number[]) => {
    await api(`/servers/${serverId}/roles-order`, { method: 'PUT', body: { ids } }).catch((e) => toast(e.message, 'error'));
    await refreshServer(serverId);
  };
  const movable = sorted.filter((r: any) => !r.is_default).map((r: any) => r.id as number);
  const move = async (r: any, dir: number) => {
    const i = movable.indexOf(r.id);
    const j = i - dir;
    if (j < 0 || j >= movable.length) return;
    const next = [...movable];
    [next[i], next[j]] = [next[j], next[i]];
    await reorder(next);
  };
  const { bind } = useLongPressSort(({ id, overId, before }) => void reorder(applyMove(movable, Number(id), Number(overId), before)));
  const [roleMenu, setRoleMenu] = useState<{ x: number; y: number; role: any } | null>(null);
  const removeRole = async (r: any) => {
    if (!(await uiConfirm(`Supprimer le rôle ${r.name} ?`))) return;
    await api(`/servers/${serverId}/roles/${r.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
    await refreshServer(serverId);
    if (selId === r.id) setSelId(null);
  };
  const roleItems = (r: any): MenuItem[] => [
    { label: 'Modifier le rôle', onClick: () => setSelId(r.id) },
    { label: "Copier l'identifiant", onClick: () => void copy(String(r.id)) },
    { label: 'Copier la mention', onClick: () => void copy(`<@&${r.id}>`), hidden: !!r.is_default },
    { label: 'Copier le nom', onClick: () => void copy(r.name) },
    ...(r.is_default ? [] : ['sep' as const, { label: 'Supprimer le rôle', danger: true, onClick: () => void removeRole(r) }]),
  ];
  return (
    <div className="roles-editor">
      <div className="roles-list">
        <button className="primary" onClick={() => void create()}><Ic n="plus" /> Créer un rôle</button>
        {sorted.map((r: any) => (
          <div key={r.id} {...(r.is_default ? {} : bind(r.id, 'roles'))} className={`role-item ${selId === r.id ? 'active' : ''} ${r.is_default ? '' : bind(r.id, 'roles').className}`} onClick={() => setSelId(r.id)} onContextMenu={(e) => { e.preventDefault(); setRoleMenu({ x: e.clientX, y: e.clientY, role: r }); }}>
            <span className="role-dot" style={{ background: r.color ?? '#99aab5' }} /> <RoleIcon role={r} /> <span translate="no">{r.name}</span>
            {!r.is_default && (
              <span className="role-move">
                <button className="icon-btn" title="Monter" onClick={(e) => { e.stopPropagation(); void move(r, 1); }}>▲</button>
                <button className="icon-btn" title="Descendre" onClick={(e) => { e.stopPropagation(); void move(r, -1); }}>▼</button>
              </span>
            )}
          </div>
        ))}
      </div>
      {roleMenu && <ContextMenu x={roleMenu.x} y={roleMenu.y} items={roleItems(roleMenu.role)} onClose={() => setRoleMenu(null)} />}
      {draft && (
        <div className="col grow">
          <div className="row">
            <input value={draft.name} disabled={draft.is_default} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <input type="color" value={draft.color ?? '#99aab5'} onChange={(e) => setDraft({ ...draft, color: e.target.value })} />
          </div>
          <div className="field role-icon-edit">
            <b>Icône du rôle</b>
            <span className="rie-now">{draft.icon_url || draft.icon ? <RoleIcon role={draft} /> : <Ic n="image" />}</span>
            <button type="button" onClick={() => void pickUpload('image/png,image/jpeg,image/gif,image/webp', 'role').then((url) => url && setDraft((d: any) => ({ ...d, icon_url: url })))}>
              <Ic n="upload" /> {draft.icon_url ? "Changer l'image" : 'Choisir une image'}
            </button>
            {draft.icon_url
              ? <button type="button" onClick={() => setDraft({ ...draft, icon_url: '' })}>Retirer l'image</button>
              : <><span className="muted">ou un emoji</span><input className="emoji-input" aria-label="Emoji du rôle" value={draft.icon ?? ''} maxLength={8} placeholder="🛡️" onChange={(e) => setDraft({ ...draft, icon: e.target.value })} /></>}
            <small className="hint">Affichée à côté du pseudo des membres. Une image carrée à fond transparent rend le mieux ; les GIF restent animés avec « Garder tel quel ».</small>
          </div>
          <Toggle checked={!!draft.hoist} onChange={(v) => setDraft({ ...draft, hoist: v })} label="Afficher séparément dans la liste des membres" />
          {!draft.is_default && <RoleBoostFields level={boostLevel} draft={draft} setDraft={setDraft} />}
          <h4>Permissions</h4>
          <div className="perm-grid">
            {PERM_LABELS.map(([k, label]) => (
              <Toggle key={k} checked={(draft.permissions & PERMS[k]) !== 0} onChange={(v) => setDraft({ ...draft, permissions: v ? draft.permissions | PERMS[k] : draft.permissions & ~PERMS[k] })} label={label} />
            ))}
          </div>
          <div className="row">
            <button className="primary" onClick={() => void save()}>Enregistrer</button>
            {!draft.is_default && (
              <button className="danger" onClick={() => void removeRole(draft)}>Supprimer</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Members({ serverId, initialUser }: { serverId: number; initialUser?: number }) {
  const members = useStore((s) => s.members[serverId]);
  const roles = useStore((s) => s.servers[serverId]?.roles ?? EMPTY_ARR);
  const ownerId = useStore((s) => s.servers[serverId]?.server.owner_id);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<any>(initialUser ?? null);
  useEffect(() => void loadMembers(serverId), [serverId]);
  const list = (members ?? []).filter((m) => !q || displayName(m).toLowerCase().includes(q.toLowerCase()) || String(m.id) === q);
  const update = async (m: any, body: any) => {
    try {
      await api(`/servers/${serverId}/members/${m.id}`, { method: 'PATCH', body });
      await loadMembers(serverId);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const selected = sel ? members?.find((m) => m.id === sel) : null;
  return (
    <div className="col">
      <input autoComplete="off" placeholder="Rechercher un membre" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="admin-split">
        <div className="member-table">
          {list.map((m) => (
            <div key={m.id} className={`friend-row ${sel === m.id ? 'sel' : ''}`} onClick={() => setSel(m.id)}>
              <Avatar user={m} size={30} />
              <div className="row-info"><b>{m.nickname || displayName(m)} {m.id === ownerId && <Ic n="crown" />}</b><small>@{m.username} · arrivé le {fmtDate(m.joined_at)}</small></div>
              <div className="member-roles">{roles.filter((r: any) => m.roles.includes(r.id) && !r.is_default).map((r: any) => <Badge key={r.id} color={r.color}>{r.name}</Badge>)}</div>
            </div>
          ))}
        </div>
        {selected && (
          <div className="admin-detail col">
            <h4>{displayName(selected)}</h4>
            {hasPerm(serverId, PERMS.MANAGE_NICKNAMES) && (
              <label>Surnom<input defaultValue={selected.nickname ?? ''} onBlur={(e) => e.target.value !== (selected.nickname ?? '') && void update(selected, { nickname: e.target.value })} /></label>
            )}
            {hasPerm(serverId, PERMS.MANAGE_ROLES) && (
              <>
                <div className="row"><b className="grow">Rôles</b><button onClick={() => openModal('memberRoles', { serverId, userId: selected.id })}><Ic n="hourglass" /> Pour une durée…</button></div>
                {roles.filter((r: any) => !r.is_default).map((r: any) => (
                  <Toggle key={r.id} checked={selected.roles.includes(r.id)} label={<span style={{ color: r.color }}>{r.name}</span>}
                    onChange={(v) => void update(selected, { roles: v ? [...selected.roles, r.id] : selected.roles.filter((x: number) => x !== r.id) })} />
                ))}
              </>
            )}
            {selected.id !== ownerId && selected.id !== S().me?.id && (
              <div className="row">
                {hasPerm(serverId, PERMS.KICK_MEMBERS) && (
                  <button className="danger" onClick={async () => {
                    if (!(await uiConfirm(`Expulser ${displayName(selected)} ?`))) return;
                    await api(`/servers/${serverId}/members/${selected.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
                    setSel(null);
                    await loadMembers(serverId);
                  }}>Expulser</button>
                )}
                {hasPerm(serverId, PERMS.BAN_MEMBERS) && (
                  <button className="danger" onClick={async () => {
                    const reason = await askReason(serverId, `Motif du bannissement de ${displayName(selected)} :`);
                    if (reason === null) return;
                    const purge = (await uiConfirm('Supprimer aussi ses messages des dernières 24 h ?', { ok: 'Oui', cancel: 'Non' }));
                    await api(`/servers/${serverId}/bans`, { body: { user_id: selected.id, reason, delete_messages: purge } }).catch((e) => toast(e.message, 'error'));
                    setSel(null);
                    await loadMembers(serverId);
                  }}>Bannir</button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Bans({ serverId }: { serverId: number }) {
  const [list, setList] = useState<any[] | null>(null);
  const load = () => api(`/servers/${serverId}/bans`).then(setList).catch(() => setList([]));
  useEffect(() => void load(), []);
  if (list && !list.length) return <Empty icon={<Ic n="unlock" />} title="Aucun membre banni" />;
  return (
    <div className="col">
      {list?.map((b) => (
        <div key={b.user.id} className="friend-row">
          <Avatar user={b.user} size={30} />
          <div className="row-info"><b>{displayName(b.user)}</b><small>{b.reason || 'Aucun motif'} · {fmtDate(b.created_at)}</small></div>
          <button onClick={async () => { await api(`/servers/${serverId}/bans/${b.user.id}`, { method: 'DELETE' }); void load(); }}>Révoquer</button>
        </div>
      ))}
    </div>
  );
}

export function inviteLink(code: string) {
  const base = publicBase(S().config?.public_url as string | undefined);
  return `${base.replace(/\/$/, '')}/invite/${code}`;
}

function Invites({ serverId }: { serverId: number }) {
  const [tab, setTab] = useState<'links' | 'stats'>('links');
  if (!hasPerm(serverId, PERMS.MANAGE_SERVER)) return <InviteLinks serverId={serverId} />;
  return (
    <div className="col">
      <div className="vx-tabs" role="tablist">{([['links', 'Liens actifs'], ['stats', 'Statistiques']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'links' ? <InviteLinks serverId={serverId} /> : <InviteStats serverId={serverId} />}
    </div>
  );
}

function InviteLinks({ serverId }: { serverId: number }) {
  const [list, setList] = useState<any[]>([]);
  const load = () => api(`/servers/${serverId}/invites`).then(setList).catch(() => {});
  useEffect(() => void load(), []);
  return (
    <div className="col">
      <table className="table">
        <thead><tr><th>Code</th><th>Utilisations</th><th>Expire</th><th /></tr></thead>
        <tbody>
          {list.map((i) => (
            <tr key={i.code}>
              <td className="mono">{i.code}</td>
              <td>{i.uses}{i.max_uses ? ` / ${i.max_uses}` : ''}</td>
              <td>{i.expires_at ? new Date(i.expires_at).toLocaleString(loc()) : 'Jamais'}</td>
              <td className="row">
                <button className="icon-btn" onClick={() => copy(inviteLink(i.code))}><Ic n="copy" /></button>
                <button className="icon-btn danger" onClick={async () => { await api(`/invites/${i.code}`, { method: 'DELETE' }); void load(); }}><Ic n="trash" /></button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.length && <p className="hint">Aucune invitation active.</p>}
    </div>
  );
}

function Emojis({ serverId }: { serverId: number }) {
  const emojis = useStore((s) => s.servers[serverId]?.emojis ?? EMPTY_ARR);
  const sounds = useSounds(serverId);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'emoji' | 'sticker' | 'sound'>('emoji');
  const [busy, setBusy] = useState(false);
  const soundsFull = !!sounds && sounds.sounds.length >= sounds.slots;
  const addImage = async () => {
    const url = await pickUpload('image/png,image/gif,image/webp,image/jpeg');
    if (!url) return;
    await api(`/servers/${serverId}/emojis`, { body: { name: name.trim().replace(/[^\w]/g, '_') || 'emoji', url, kind } });
    await refreshServer(serverId);
  };
  const addSound = async () => {
    const f = await pickFile('audio/mpeg,audio/ogg,audio/wav,audio/mp4,audio/webm');
    if (!f) return;
    if (f.size > 1024 * 1024) throw new Error('Un son fait 1 Mo au maximum (environ 5 secondes)');
    const up = await uploadFile(f, f.name);
    await api(`/servers/${serverId}/sounds`, { body: { name: name.trim() || f.name.replace(/\.[^.]+$/, ''), url: up.url, size: f.size } });
    toast('Son ajouté');
  };
  const add = async () => {
    setBusy(true);
    try {
      await (kind === 'sound' ? addSound() : addImage());
      setName('');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const listen = (url: string) => { const a = new Audio(mediaUrl(url)); a.volume = 0.8; void a.play(); };
  const delSound = async (s: any) => {
    if (await uiConfirm(`Supprimer le son « ${s.name} » ?`)) await api(`/servers/${serverId}/sounds/${s.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
  };
  return (
    <div className="col">
      <p className="hint">
        Emojis : 256 Ko max, utilisables avec :nom:. Autocollants : 512 Ko max. Sons : MP3, OGG ou WAV, 1 Mo max, joués dans les salons vocaux
        {sounds ? ` (${sounds.sounds.length}/${sounds.slots}, plus d'emplacements avec les boosts)` : ''}.
      </p>
      <div className="row">
        <input placeholder={kind === 'sound' ? 'nom du son' : 'nom'} value={name} onChange={(e) => setName(e.target.value)} maxLength={32} />
        <select value={kind} onChange={(e) => setKind(e.target.value as any)}>
          <option value="emoji">Emoji</option>
          <option value="sticker">Autocollant</option>
          <option value="sound">Son</option>
        </select>
        <button className="primary" disabled={busy || (kind !== 'sound' && !name.trim()) || (kind === 'sound' && soundsFull)} onClick={() => void add()}>
          {busy && <Ic n="loader" className="spin-ic" />} {kind === 'sound' ? 'Importer un son' : 'Importer une image'}
        </button>
      </div>
      <div className="emoji-admin">
        {emojis.map((e: any) => (
          <div key={e.id} className="emoji-admin-item">
            <img src={mediaUrl(e.url)} alt={e.name} />
            <small>:{e.name}:</small>
            <Badge>{e.kind === 'sticker' ? 'autocollant' : 'emoji'}</Badge>
            <button className="icon-btn danger" onClick={async () => { await api(`/servers/${serverId}/emojis/${e.id}`, { method: 'DELETE' }); await refreshServer(serverId); }}><Ic n="trash" /></button>
          </div>
        ))}
        {sounds?.sounds.map((s: any) => (
          <div key={`s${s.id}`} className="emoji-admin-item">
            <button className="sound-tile" title="Écouter" onClick={() => listen(s.url)}>{s.emoji ? <span>{s.emoji}</span> : <Ic n="volume" />}</button>
            <small>{s.name}</small>
            <Badge>son</Badge>
            <button className="icon-btn danger" title="Supprimer" onClick={() => void delSound(s)}><Ic n="trash" /></button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Choisir un fichier sans l'envoyer. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.onchange = () => resolve(i.files?.[0] ?? null);
    i.click();
  });
}

function Danger({ serverId, isOwner }: { serverId: number; isOwner: boolean }) {
  const name = useStore((s) => s.servers[serverId]?.server.name);
  const [confirmName, setConfirmName] = useState('');
  const leave = async () => {
    if (!(await uiConfirm(`Quitter ${name} ?`))) return;
    await api(`/servers/${serverId}/leave`, { body: {} }).catch((e) => toast(e.message, 'error'));
    closeModal();
    navigate({ view: 'home' });
    await refreshServerList();
  };
  const del = async () => {
    try {
      await api(`/servers/${serverId}`, { method: 'DELETE' });
      closeModal();
      navigate({ view: 'home' });
      await refreshServerList();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  if (!isOwner) return <button className="danger" onClick={() => void leave()}><Ic n="logout" /> Quitter le serveur</button>;
  return (
    <div className="card danger-zone col">
      <b>Supprimer le serveur</b>
      <p className="hint">Tous les salons, messages, rôles et invitations seront définitivement supprimés.</p>
      <input placeholder={`Tapez « ${name} » pour confirmer`} value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
      <button className="danger" disabled={confirmName !== name} onClick={() => void del()}>Supprimer définitivement</button>
    </div>
  );
}

const VERIF_LEVELS = [
  ['Aucune', 'Tout le monde peut écrire dès son arrivée.'],
  ['Faible', "Adresse e-mail vérifiée."],
  ['Moyenne', 'E-mail vérifié et compte créé il y a plus de 10 minutes.'],
  ['Élevée', 'E-mail vérifié et membre du serveur depuis plus de 10 minutes.'],
];

/** Vérification à l'entrée : conditions pour écrire (les membres avec un rôle en sont dispensés). */
function VerificationLevel({ serverId }: { serverId: number }) {
  const lvl = useStore((s) => s.servers[serverId]?.server.verification_level ?? 0);
  const set = async (level: number) => {
    try {
      await api(`/servers/${serverId}/verification`, { method: 'PUT', body: { level } });
      await refreshServer(serverId);
      toast(`Vérification : ${t(VERIF_LEVELS[level][0])}`);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <label>
      Niveau de vérification à l'entrée
      <select value={lvl} onChange={(e) => void set(Number(e.target.value))}>
        {VERIF_LEVELS.map(([n, h], i) => <option key={i} value={i}>{n} — {h}</option>)}
      </select>
      <small className="hint">Les membres qui ont un rôle, et le propriétaire, ne sont jamais bloqués.</small>
    </label>
  );
}
