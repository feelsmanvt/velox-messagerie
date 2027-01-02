// Journal d'audit d'un serveur : entrées regroupées par jour, phrases lisibles (qui a fait quoi, sur qui),
// détails en pastilles (rôles ajoutés/retirés, durée, raison…), filtres par catégorie, auteur et texte.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { displayName, toast } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { Avatar, RoleIcon } from './ui';
import { loc } from '../lib/i18n';

type Entry = { id: number; action: string; target_type: string; target_id: number | null; details: any; created_at: string; hash: string; actor: any };
type Data = { chain_intact: boolean; entries: Entry[]; users: Record<string, any>; roles: Record<string, any>; channels: Record<string, any> };
type Cat = 'membres' | 'moderation' | 'grades' | 'roles' | 'salons' | 'serveur' | 'bots' | 'messages';

const CATS: { id: Cat; label: string; icon: IconName; color: string }[] = [
  { id: 'membres', label: 'Membres', icon: 'users', color: '#60a5fa' },
  { id: 'moderation', label: 'Modération', icon: 'shield', color: '#f43f5e' },
  { id: 'grades', label: 'Grades', icon: 'medal', color: '#f5c542' },
  { id: 'roles', label: 'Rôles', icon: 'tag', color: '#c084fc' },
  { id: 'salons', label: 'Salons', icon: 'hash', color: '#2dd4bf' },
  { id: 'serveur', label: 'Serveur', icon: 'settings', color: '#a3a3a3' },
  { id: 'bots', label: 'Bots et intégrations', icon: 'bot', color: '#34d399' },
  { id: 'messages', label: 'Messages', icon: 'message', color: '#fb923c' },
];

const BOT_NAMES: Record<string, string> = {
  xp: 'Niveaux', tickets: 'Tickets', giveaway: 'Giveaway', autothread: 'Fils automatiques', roles: 'Rôles par réaction',
  boost: 'Remerciements de boost', grades: 'Grades', autorole: "Rôle d'arrivée", quarantine: 'Quarantaine', appeals: 'Contestation', birthdays: 'Anniversaires', replies: 'Réponses automatiques', economy: 'Économie', github: 'GitHub',
};

const fmtDur = (s: number) => {
  if (!s) return '';
  if (s >= 86400) return `${Math.round(s / 86400)} j`;
  if (s >= 3600) return `${Math.round(s / 3600)} h`;
  return `${Math.max(1, Math.round(s / 60))} min`;
};

function catOf(action: string): Cat {
  if (/^member_(rankup|derank|rank_expire)$/.test(action)) return 'grades';
  if (/^member_(ban|unban|kick|timeout|untimeout|quarantine|unquarantine)$/.test(action) || /^(message_purge|report_update|sanctions_update|appeal_refuse)$/.test(action)) return 'moderation';
  if (action === 'member_roles_update' || action === 'member_update' || action === 'invite_create' || action === 'invite_delete') return 'membres';
  if (action.startsWith('application')) return 'membres';
  if (action.startsWith('auto_role') || action.startsWith('role') || action === 'autorole_apply') return 'roles';
  if (action.startsWith('channel') || action.startsWith('category')) return 'salons';
  if (action.startsWith('message') || action === 'reaction_remove' || action === 'ticket_close') return 'messages';
  if (/^(bot_|github_|mc_|automation_|economy_|giveaway|webhook|hook_|feed_|role_menu)/.test(action)) return 'bots';
  return 'serveur';
}

export function AuditLog({ serverId }: { serverId: number }) {
  const [data, setData] = useState<Data | null>(null);
  const [cat, setCat] = useState<Cat | ''>('');
  const [actor, setActor] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => void api<Data>(`/servers/${serverId}/audit-logs`).then(setData).catch((e) => toast(e.message, 'error')), [serverId]);

  // Pastilles réutilisées dans les phrases.
  const ctx = useMemo(() => {
    const users = data?.users ?? {};
    const roles = data?.roles ?? {};
    const channels = data?.channels ?? {};
    const user = (id: any, fallback = 'un membre'): ReactNode => {
      const u = id != null ? users[String(id)] : null;
      return u ? <span className="au-user"><Avatar user={u} size={16} />{displayName(u)}</span> : <span className="au-user">{fallback}</span>;
    };
    const role = (id: any, name?: string): ReactNode => {
      const r = id != null ? roles[String(id)] : null;
      const n = r?.name ?? name;
      if (!n) return <span className="au-role">rôle supprimé</span>;
      return <span className="au-role" style={{ ['--rc' as any]: r?.color || 'var(--muted)' }}><RoleIcon role={r} /> {n}</span>;
    };
    const chan = (id: any, name?: string): ReactNode => {
      const c = id != null ? channels[String(id)] : null;
      const n = c?.name ?? name;
      return <span className="au-chan">{c?.kind === 'voice' ? <Ic n="speaker" /> : '#'}{n ?? 'salon supprimé'}</span>;
    };
    return { user, role, chan };
  }, [data]);

  if (!data) return <p className="hint">Chargement…</p>;

  // Phrase et détails d'une entrée.
  const describe = (e: Entry): { text: ReactNode; chips: ReactNode[] } => {
    const d = e.details ?? {};
    const chips: ReactNode[] = [];
    const reason = () => d.reason && chips.push(<span key="r" className="au-chip">Raison : {d.reason}</span>);
    const t = e.target_id;
    switch (e.action) {
      case 'server_create': return { text: <>a créé le serveur{d.name ? <> <b translate="no">{d.name}</b></> : null}</>, chips };
      case 'server_update': {
        if (d.name) chips.push(<span key="n" className="au-chip">Nom : {d.name}</span>);
        if (d.description != null) chips.push(<span key="d" className="au-chip">Description</span>);
        if (d.is_public != null) chips.push(<span key="p" className="au-chip">{d.is_public ? 'Public' : 'Privé'}</span>);
        if (d.rules) chips.push(<span key="ru" className="au-chip">Règles</span>);
        if (d.icon_url !== undefined) chips.push(<span key="i" className="au-chip">Icône</span>);
        if (d.banner_url !== undefined) chips.push(<span key="b" className="au-chip">Bannière</span>);
        if (Array.isArray(d.tags)) chips.push(<span key="t" className="au-chip">Tags : {d.tags.join(', ')}</span>);
        return { text: <>a modifié les paramètres du serveur</>, chips };
      }
      case 'server_delete': return { text: <>a supprimé le serveur</>, chips };
      case 'server_boost':
        chips.push(<span key="b" className="au-chip">{d.boosts} boost{d.boosts > 1 ? 's' : ''}</span>);
        return { text: <>a changé le nombre de boosts</>, chips };
      case 'server_perks':
        if (d.vanity) chips.push(<span key="v" className="au-chip">Lien court : /{d.vanity}</span>);
        if (d.icon_effect) chips.push(<span key="i" className="au-chip">Effet d'icône : {d.icon_effect}</span>);
        if (d.banner_effect) chips.push(<span key="b" className="au-chip">Effet de bannière : {d.banner_effect}</span>);
        return { text: <>a modifié l'apparence du serveur</>, chips };
      case 'role_create': return { text: <>a créé le rôle {ctx.role(t ?? d.id, d.name)}</>, chips };
      case 'role_update':
        if (d.color) chips.push(<span key="c" className="au-chip"><span className="au-swatch" style={{ background: d.color }} />{d.color}</span>);
        if (Array.isArray(d.gradient) && d.gradient.length) chips.push(<span key="g" className="au-chip"><span className="au-swatch" style={{ background: `linear-gradient(90deg, ${d.gradient.join(',')})` }} />Dégradé</span>);
        if (d.icon) chips.push(<span key="i" className="au-chip">Icône {d.icon}</span>);
        return { text: <>a modifié le rôle {ctx.role(t ?? d.id, d.name)}</>, chips };
      case 'role_delete': return { text: <>a supprimé le rôle <b>{d.name ?? ''}</b></>, chips };
      case 'roles_reorder': {
        const ids: number[] = d.ids ?? [];
        ids.slice(0, 8).forEach((id, i) => chips.push(<span key={id}>{i > 0 && <Ic n="right" />}{ctx.role(id)}</span>));
        if (ids.length > 8) chips.push(<span key="more" className="au-chip">+{ids.length - 8}</span>);
        return { text: <>a changé l'ordre des rôles</>, chips };
      }
      case 'autorole_apply': return { text: <>a donné le rôle d'arrivée {ctx.role(t)} à <b>{d.count}</b> membre{d.count > 1 ? 's' : ''} actuel{d.count > 1 ? 's' : ''}</>, chips };
      case 'channel_create':
        chips.push(<span key="k" className="au-chip">{d.kind === 'voice' ? 'Vocal' : d.kind === 'announcement' ? 'Annonces' : d.kind === 'project' ? 'Projet' : d.kind === 'sheet' ? 'Tableur' : d.kind === 'cards' ? 'Révision' : d.kind === 'counter' ? 'Compteur' : 'Texte'}</span>);
        return { text: <>a créé le salon {ctx.chan(t, d.name)}</>, chips };
      case 'channel_update':
        if (d.topic) chips.push(<span key="t" className="au-chip">Sujet : {d.topic}</span>);
        if (d.slowmode) chips.push(<span key="s" className="au-chip">Mode lent : {d.slowmode} s</span>);
        return { text: <>a modifié le salon {ctx.chan(t, d.name)}</>, chips };
      case 'channel_delete': return { text: <>a supprimé le salon <b>#{d.name ?? ''}</b></>, chips };
      case 'channel_permissions':
        if (d.count != null) chips.push(<span key="c" className="au-chip">{d.count} règle{d.count > 1 ? 's' : ''}</span>);
        return { text: <>a modifié les permissions du salon {ctx.chan(t)}</>, chips };
      case 'channels_reorder': return { text: <>a réorganisé les salons</>, chips };
      case 'category_create': return { text: <>a créé la catégorie <b translate="no">{d.name}</b></>, chips };
      case 'category_update': return { text: <>a modifié la catégorie <b>{d.name ?? ''}</b></>, chips };
      case 'category_delete': return { text: <>a supprimé la catégorie <b>{d.name ?? ''}</b></>, chips };
      case 'member_kick': reason(); return { text: <>a expulsé {ctx.user(t)}</>, chips };
      case 'member_ban': reason(); return { text: <>a banni {ctx.user(t)}</>, chips };
      case 'member_unban': return { text: <>a débanni {ctx.user(t)}</>, chips };
      case 'member_timeout':
        chips.push(<span key="d" className="au-chip"><Ic n="clock" /> {fmtDur(d.seconds)}</span>);
        reason();
        return { text: <>a exclu temporairement {ctx.user(t)}</>, chips };
      case 'member_quarantine': reason(); return { text: <>a mis {ctx.user(t)} en quarantaine</>, chips };
      case 'member_unquarantine': return { text: <>a fait sortir {ctx.user(t)} de quarantaine</>, chips };
      case 'appeal_refuse': return { text: <>a refusé la demande de retour de {ctx.user(t)}</>, chips };
      case 'sanctions_update': return { text: d.enabled ? <>a réglé les sanctions progressives</> : <>a coupé les sanctions progressives</>, chips };
      case 'report_update': return { text: <>{({ take: 'a pris en charge', pass: "a passé à quelqu'un", delete: 'a supprimé le message signalé dans', velox: "a transmis à l'équipe Zouplin", done: 'a donné une sanction depuis', close: d.handled ? 'a fermé' : 'a fermé sans suite' } as Record<string, string>)[d.action] ?? 'a modifié'} le cas <b>{t}</b></>, chips };
      case 'member_untimeout': return { text: <>a levé l'exclusion de {ctx.user(t)}</>, chips };
      case 'member_roles_update': {
        const added: number[] = d.added ?? [];
        const removed: number[] = d.removed ?? [];
        added.forEach((id) => chips.push(<span key={'a' + id} className="au-diff add">+ {ctx.role(id)}</span>));
        removed.forEach((id) => chips.push(<span key={'r' + id} className="au-diff del">− {ctx.role(id)}</span>));
        if (!d.added && Array.isArray(d.roles)) d.roles.forEach((id: number) => chips.push(<span key={id}>{ctx.role(id)}</span>));
        return { text: <>a modifié les rôles de {ctx.user(t)}</>, chips };
      }
      case 'member_rankup':
      case 'member_derank':
      case 'member_rank_expire':
        chips.push(<span key="g" className="au-chip">{ctx.role(d.from, d.from_name ?? 'aucun grade')} <Ic n="right" /> {ctx.role(d.to, d.to_name ?? 'aucun grade')}</span>);
        if (d.seconds) chips.push(<span key="d" className="au-chip"><Ic n="clock" /> pendant {fmtDur(d.seconds)}</span>);
        reason();
        return {
          text: e.action === 'member_rank_expire' ? <>fin du grade temporaire de {ctx.user(t)}</>
            : e.action === 'member_rankup' ? <>a fait monter {ctx.user(t)} de grade</> : <>a fait descendre {ctx.user(t)} de grade</>,
          chips,
        };
      case 'invite_create': return { text: <>a créé l'invitation <code>{d.code}</code></>, chips };
      case 'invite_delete': return { text: <>a supprimé l'invitation <code>{d.code ?? ''}</code></>, chips };
      case 'emoji_create': return { text: <>a ajouté l'{d.kind === 'sticker' ? 'autocollant' : 'emoji'} <b translate="no">:{d.name}:</b></>, chips };
      case 'emoji_delete': return { text: <>a supprimé un emoji{d.name ? <> <b translate="no">:{d.name}:</b></> : null}</>, chips };
      case 'event_create': return { text: <>a créé l'événement <b>{d.title ?? d.name ?? ''}</b></>, chips };
      case 'event_update': return { text: <>a modifié l'événement <b>{d.title ?? d.name ?? ''}</b></>, chips };
      case 'event_delete': return { text: <>a supprimé l'événement <b>{d.title ?? d.name ?? ''}</b></>, chips };
      case 'message_delete': return { text: <>a supprimé un message de {ctx.user(d.author_id)} dans {ctx.chan(d.channel_id)}</>, chips };
      case 'message_purge': return { text: <>a supprimé <b>{d.count}</b> message{d.count > 1 ? 's' : ''}{d.user_id ? <> de {ctx.user(d.user_id)}</> : null} dans {ctx.chan(t)}</>, chips };
      case 'message_pin': return { text: <>a épinglé un message dans {ctx.chan(d.channel_id)}</>, chips };
      case 'message_unpin': return { text: <>a désépinglé un message dans {ctx.chan(d.channel_id)}</>, chips };
      case 'reaction_remove': return { text: <>a retiré une réaction</>, chips };
      case 'ticket_close':
        if (d.transcript) chips.push(<span key="t" className="au-chip">Transcript enregistré</span>);
        return { text: <>a fermé le ticket <b translate="no">{d.name}</b></>, chips };
      case 'bot_update': {
        const n = BOT_NAMES[d.bot] ?? d.bot;
        return { text: d.enabled === false ? <>a désactivé le bot <b>{n}</b></> : <>a activé ou réglé le bot <b>{n}</b></>, chips };
      }
      case 'giveaway_create':
        if (d.winners) chips.push(<span key="w" className="au-chip">{d.winners} gagnant{d.winners > 1 ? 's' : ''}</span>);
        return { text: <>a lancé un giveaway : <b>{d.prize}</b></>, chips };
      case 'page_update': return { text: d.enabled ? <>a réglé la page publique <b>/server/{d.slug}</b></> : <>a désactivé la page publique</>, chips };
      case 'application_form':
        chips.push(<span key="o" className="au-chip">{d.open ? 'Ouvert' : 'Fermé'}</span>);
        return { text: <>a enregistré le formulaire <b translate="no">{d.name}</b></>, chips };
      case 'application_form_delete': return { text: <>a supprimé le formulaire <b translate="no">{d.name}</b></>, chips };
      case 'application_accept':
      case 'application_refuse': return { text: <>a {e.action === 'application_accept' ? 'accepté' : 'refusé'} la candidature de {ctx.user(t)} pour <b translate="no">{d.name}</b></>, chips };
      case 'role_give':
        if (d.until) chips.push(<span key="u" className="au-chip"><Ic n="hourglass" /> jusqu'au {new Date(d.until).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' })}</span>);
        return { text: <>a donné le rôle {ctx.role(d.role_id, d.name)} à {ctx.user(t)}</>, chips };
      case 'role_take': return { text: <>a retiré le rôle {ctx.role(d.role_id, d.name)} à {ctx.user(t)}</>, chips };
      case 'auto_role':
        chips.push(<span key="k" className="au-chip">{d.kind === 'active' ? `${d.days} jours actifs` : `Membre depuis ${d.days} jours`}</span>);
        if (!d.enabled) chips.push(<span key="e" className="au-chip">En pause</span>);
        return { text: <>a réglé le rôle automatique {ctx.role(t)}</>, chips };
      case 'automation_create': return { text: <>a créé l'automatisation <b translate="no">{d.name}</b></>, chips };
      case 'automation_update': return { text: <>{d.enabled === true ? 'a activé' : d.enabled === false ? 'a coupé' : 'a modifié'} l'automatisation <b translate="no">{d.name}</b></>, chips };
      case 'automation_delete': return { text: <>a supprimé l'automatisation <b translate="no">{d.name}</b></>, chips };
      case 'economy_item': return { text: <>a mis le rôle {ctx.role(t)} en vente pour <b>{d.price}</b> pièces</>, chips };
      case 'economy_buy': return { text: <>a acheté le rôle {ctx.role(t)} pour <b>{d.price}</b> pièces</>, chips };
      case 'auto_role_delete': return { text: <>a supprimé la règle du rôle automatique {ctx.role(t)}</>, chips };
      case 'follow_add': return { text: <>a suivi le salon <b translate="no">{d.name}</b> dans {ctx.chan(t)}</>, chips };
      case 'follow_remove': return { text: <>a mis fin au suivi avec <b translate="no">{d.name}</b> ({ctx.chan(t)})</>, chips };
      case 'allies_channel': return { text: t ? <>a choisi {ctx.chan(t)} comme canal des alliés</> : <>a retiré le canal des alliés</>, chips };
      case 'alliance_propose': return { text: <>a proposé une alliance à <b translate="no">{d.name}</b></>, chips };
      case 'alliance_accept': return { text: <>a accepté l'alliance avec <b translate="no">{d.name}</b></>, chips };
      case 'alliance_refuse': return { text: <>a refusé l'alliance de <b translate="no">{d.name}</b></>, chips };
      case 'alliance_end': return { text: <>a mis fin à l'alliance avec <b translate="no">{d.name}</b></>, chips };
      case 'backup_create': return { text: <>a fait une copie du serveur : <b translate="no">{d.name}</b></>, chips };
      case 'backup_delete': return { text: <>a supprimé une copie du serveur</>, chips };
      case 'backup_restore': return { text: <>a restauré une copie du serveur</>, chips };
      case 'review_reply': return { text: d.removed ? <>a retiré la réponse à un avis</> : <>a répondu à un avis</>, chips };
      case 'showcase_removed': return { text: <>a retiré le serveur de la vitrine : <b translate="no">{d.reason}</b></>, chips };
      case 'showcase_restored': return { text: <>a remis le serveur dans la vitrine</>, chips };
      case 'channel_season': return { text: d.removed ? <>a retiré les dates d'ouverture de {ctx.chan(t)}</> : <>a réglé les dates d'ouverture de {ctx.chan(t)}</>, chips };
      case 'role_menu_create': return { text: <>a publié un menu de rôles dans {ctx.chan(d.channel_id)}</>, chips };
    }
    if (e.action.startsWith('mc_')) {
      const verb: Record<string, string> = {
        mc_link: 'a relié un serveur Minecraft', mc_unlink: 'a coupé le lien avec le serveur Minecraft', mc_settings: 'a modifié le panneau Minecraft', mc_host: "a enregistré la clé de l'hébergeur Minecraft", mc_host_remove: "a retiré la clé de l'hébergeur Minecraft",
        mc_inventory: "a regardé l'inventaire Minecraft de", mc_kick: 'a expulsé du serveur Minecraft', mc_ban: 'a banni du serveur Minecraft', mc_unban: 'a levé le bannissement Minecraft de', mc_message: 'a écrit dans le jeu à',
        mc_whitelist_add: 'a ajouté à la liste blanche', mc_whitelist_remove: 'a retiré de la liste blanche', mc_whitelist_on: 'a activé la liste blanche', mc_whitelist_off: 'a désactivé la liste blanche', mc_command: 'a envoyé une commande au serveur Minecraft',
        mc_power: ({ start: 'a démarré le serveur Minecraft', stop: 'a arrêté le serveur Minecraft', restart: 'a redémarré le serveur Minecraft' } as any)[d.action],
      };
      if (d.text) chips.push(<span key="r" className="au-chip no-i18n">{d.text}</span>);
      if (d.command) chips.push(<code key="c" className="au-chip no-i18n">{d.command}</code>);
      if (d.software) chips.push(<span key="s" className="au-chip no-i18n">{d.software}</span>);
      return { text: <><span>{verb[e.action] ?? e.action}</span> {d.name && <b translate="no">{d.name}</b>}</>, chips };
    }
    if (e.action.startsWith('github_')) {
      const verb: Record<string, string> = { github_add: 'a relié le dépôt GitHub', github_update: 'a modifié les nouvelles du dépôt GitHub', github_remove: 'a retiré le dépôt GitHub', github_token: "a changé l'adresse du dépôt GitHub" };
      return { text: <>{verb[e.action]} <b translate="no">{d.repo}</b></>, chips };
    }
    // Webhooks, flux RSS et actions futures : phrase générique.
    const m = /^(webhook|hook|feed)_(create|update|delete|token|secret)$/.exec(e.action);
    if (m) {
      const what = m[1] === 'feed' ? 'le flux RSS' : m[1] === 'hook' ? 'le webhook sortant' : 'le webhook';
      const verb = { create: 'a créé', update: 'a modifié', delete: 'a supprimé', token: 'a régénéré le jeton de', secret: 'a régénéré le secret de' }[m[2]];
      return { text: <>{verb} {what} <b>{d.name ?? d.title ?? d.url ?? ''}</b></>, chips };
    }
    return { text: <>{e.action.replace(/_/g, ' ')}</>, chips };
  };

  const actors = new Map<string, any>();
  for (const e of data.entries) actors.set(e.actor ? String(e.actor.id) : '0', e.actor);
  const rows = data.entries
    .map((e) => ({ e, cat: catOf(e.action), ...describe(e) }))
    .filter((r) => (!cat || r.cat === cat) && (!actor || (r.e.actor ? String(r.e.actor.id) : '0') === actor))
    .filter((r) => {
      if (!q.trim()) return true;
      const hay = `${r.e.action} ${JSON.stringify(r.e.details)} ${r.e.actor ? displayName(r.e.actor) : 'velox'} ${r.e.target_id != null ? displayName(data.users[String(r.e.target_id)]) ?? '' : ''}`;
      return hay.toLowerCase().includes(q.trim().toLowerCase());
    });

  const dayLabel = (iso: string) => {
    const d = new Date(iso);
    const today = new Date();
    const y = new Date();
    y.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
    if (d.toDateString() === y.toDateString()) return 'Hier';
    return d.toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  };
  let lastDay = '';

  return (
    <div className="audit">
      <div className={`audit-chain ${data.chain_intact ? 'ok' : 'bad'}`}>
        <Ic n={data.chain_intact ? 'lock' : 'alert'} />
        <span>{data.chain_intact
          ? "Journal intact : chaque entrée est scellée à la précédente, aucune n'a été modifiée ni supprimée."
          : "Attention : la chaîne d'intégrité est rompue, une entrée a été modifiée ou supprimée."}</span>
      </div>
      <div className="audit-tools">
        <div className="audit-search"><Ic n="search" /><input placeholder="Rechercher (membre, rôle, salon, raison…)" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select value={actor} onChange={(e) => setActor(e.target.value)} title="Filtrer par auteur">
          <option value="">Tous les auteurs</option>
          {[...actors.entries()].map(([id, u]) => <option key={id} value={id}>{u ? displayName(u) : 'Zouplin (automatique)'}</option>)}
        </select>
      </div>
      <div className="audit-cats">
        <button className={!cat ? 'on' : ''} onClick={() => setCat('')}>Tout <small>{data.entries.length}</small></button>
        {CATS.map((c) => {
          const n = data.entries.filter((e) => catOf(e.action) === c.id).length;
          return n ? <button key={c.id} className={cat === c.id ? 'on' : ''} style={{ ['--cc' as any]: c.color }} onClick={() => setCat(cat === c.id ? '' : c.id)}><Ic n={c.icon} /> {c.label} <small>{n}</small></button> : null;
        })}
      </div>
      {!rows.length && <p className="hint">Aucune entrée ne correspond à ces filtres.</p>}
      <div className="audit-list">
        {rows.map(({ e, cat: c, text, chips }) => {
          const day = dayLabel(e.created_at);
          const head = day !== lastDay ? <div className="audit-day" key={'d' + e.id}>{day}</div> : null;
          lastDay = day;
          const meta = CATS.find((x) => x.id === c)!;
          return (
            <div key={e.id}>
              {head}
              <div className={`audit-entry ${open === e.id ? 'open' : ''}`} onClick={() => setOpen(open === e.id ? null : e.id)}>
                <span className="audit-ico" style={{ ['--cc' as any]: meta.color }} title={meta.label}><Ic n={meta.icon} /></span>
                <div className="audit-main">
                  <div className="audit-text">
                    {e.actor ? <span className="au-actor"><Avatar user={e.actor} size={18} /><b translate="no">{displayName(e.actor)}</b></span> : <span className="au-actor"><Ic n="bot" /><b>Zouplin</b></span>}{' '}
                    {text}
                  </div>
                  {chips.length > 0 && <div className="audit-chips">{chips}</div>}
                  {open === e.id && (
                    <div className="audit-more" onClick={(ev) => ev.stopPropagation()}>
                      <div><span>Date</span>{new Date(e.created_at).toLocaleString(loc())}</div>
                      <div><span>Action</span><code>{e.action}</code></div>
                      <div><span>Sceau</span><code className="mono">{e.hash}</code></div>
                    </div>
                  )}
                </div>
                <time title={new Date(e.created_at).toLocaleString(loc())}>{new Date(e.created_at).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })}</time>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
