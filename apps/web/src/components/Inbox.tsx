// Boîte de réception : mentions, réponses, invitations, demandes de contact et autres notifications.
import { openIdeas } from './Ideas';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { isConcealed } from '../lib/masked';
import { mentionsToText } from '../lib/markdown';
import { t } from '../lib/i18n';
import { openChannel } from '../lib/open';
import { closeModal, displayName, findChannel, navigate, type Notif, openModal, refreshServerList, S, setS, toast, useStore } from '../lib/store';
import { AchievementBadge, Medal } from './Badges';
import { Ic } from './Icon';
import { openTask } from './Project';
import { Avatar, Empty, fmtDate, fmtTime, Modal } from './ui';

type Cat = 'all' | 'mention' | 'reply' | 'invite' | 'contact';
const CATS: [Cat, string][] = [['all', 'Tout'], ['mention', 'Mentions'], ['reply', 'Réponses'], ['invite', 'Invitations'], ['contact', 'Contacts']];
const KIND_CAT: Record<string, Cat> = {
  mention: 'mention', reply: 'reply', server_invite: 'invite', flame_proposal: 'invite', friend_request: 'contact', friend_accepted: 'contact',
};

/** Marque des notifications comme lues (toutes si `ids` est absent). */
export function markRead(ids?: number[]) {
  const list = S().notifications;
  const hit = list.filter((n) => !n.read && (!ids || ids.includes(n.id)));
  if (!hit.length && ids) return;
  setS({ notifications: list.map((n) => (hit.includes(n) ? { ...n, read: true } : n)) });
  void api('/me/notifications', { body: ids ? { ids } : {} }).catch(() => {});
}

function notifText(n: any): [ReactNode, string] {
  const d = n.data ?? {};
  const who = d.username ?? d.author ?? "Quelqu'un";
  switch (n.kind) {
    case 'friend_request': return [<Ic n="userPlus" />, `${who} vous a envoyé une demande d'ami`];
    case 'friend_accepted': return [<Ic n="users" />, `${who} a accepté votre demande d'ami`];
    case 'flame_proposal': return [<Ic n="flame" />, `${who} vous propose une flamme`];
    case 'flame_lost': return [<Ic n="frozen" />, `Flamme perdue après ${d.count} jour(s) — conversation gelée 24 h`];
    case 'event_reminder': return [<Ic n="calendar" />, `« ${d.title} » commence bientôt`];
    case 'achievement': return [<AchievementBadge code={d.code} size={22} />, `Succès débloqué : ${t(d.name ?? d.code)}`];
    case 'plus_granted': return [<Ic n="gift" />, `Zouplin+ vous a été offert jusqu'au ${fmtDate(d.until)}`];
    case 'supporter': return [<Medal art="soutien" size={22} />, 'Merci pour votre soutien : vous avez reçu le badge Soutien'];
    case 'boosts_granted': return [<Ic n="rocket" />, `${d.count} boost${d.count > 1 ? 's' : ''} d'un mois vous ${d.count > 1 ? 'ont' : 'a'} été offert${d.count > 1 ? 's' : ''} : placez-les sur le serveur de votre choix`];
    case 'level_up': return [<Ic n="sparkles" />, `Niveau ${d.level} atteint !`];
    case 'server_invite': return [<Ic n="userPlus" />, `${who} vous invite sur « ${d.server_name} »`];
    case 'mention': return [<Ic n="at" />, `${who} vous a mentionné`];
    case 'reply': return [<Ic n="reply" />, `${who} a répondu à votre message`];
    case 'scheduled_failed': return [<Ic n="alert" />, `Message programmé non envoyé : ${d.reason}`];
    case 'nudge': return [<Ic n="alarm" />, 'Toujours pas de réponse à votre message : c\'est le moment de relancer.'];
    case 'reminder': return [<Ic n="alarm" />, `Rappel : ${d.note || d.preview || 'un message'}`];
    case 'server_notice': return [<Ic n={d.tab === 'allies' ? 'handshake' : 'users'} />, String(d.text ?? '')];
    case 'pause_chat': return [<Ic n="lock" />, String(d.text ?? '')];
    case 'identity': return [<Ic n="key" />, String(d.text ?? 'Zouplin Connect')];
    case 'task_assigned': return [<Ic n="kanban" />, `${who} vous a confié « ${d.title} »`];
    case 'reviewed': return [<Ic n={d.accepted ? 'check' : 'x'} />, `${d.what === 'translation' ? (d.accepted ? 'Traduction acceptée' : 'Traduction refusée') : d.accepted ? 'Modèle accepté' : 'Modèle refusé'} : « ${d.title} »${d.reason ? ` · ${d.reason}` : ''}`];
    case 'loan': return [<Ic n="handshake" />, d.what === 'new' ? `${who} vous a prêté « ${d.item} »` : d.what === 'ping' ? `${who} vous rappelle de rendre « ${d.item} »` : d.what === 'due_mine' ? `« ${d.item} » doit vous être rendu bientôt` : `« ${d.item} » est à rendre bientôt à ${who}`];
    case 'birthday': return [<Ic n="cake" />, `C'est l'anniversaire de ${n.actor ? displayName(n.actor) : who}`];
    case 'quest': return [<Ic n="target" />, d.effect ? `Quête terminée : ${d.title} (+${d.xp} XP et un effet de profil à choisir)` : `Quête terminée : ${d.title} (+${d.xp} XP)`];
    case 'idea': return [<Ic n="bulb" />, `« ${d.title} » : ${d.state === 'refused' ? `idée refusée${d.reason ? ` (${d.reason})` : ''}` : d.state === 'open' ? 'votre idée est en ligne' : d.state === 'planned' ? 'votre idée est prévue' : d.state === 'doing' ? 'votre idée est en cours' : 'votre idée est faite'}`];
    case 'bug_closed': return [<Ic n="bug" />, 'Le bug que vous avez signalé est traité. Merci !'];
    case 'referral': return [<Ic n="userPlus" />, `${who} a rejoint Zouplin grâce à vous`];
    case 'players_soon': return [<Ic n="game" />, `« ${d.title} » commence dans 10 minutes`];
    case 'task_due': return [<Ic n="alarm" />, `« ${d.title} » est à terminer ${d.today ? "aujourd'hui" : 'demain'}`];
    case 'banned': return [<Ic n="ban" />, `Vous avez été banni de ${d.server_name}${d.reason ? ` : ${d.reason}` : ''}`];
    case 'warn': return [<Ic n="alert" />, `Avertissement sur ${d.server_name} : ${d.reason}`];
    case 'new_login': return [<Ic n="shield" />, 'Nouvelle connexion à votre compte'];
    case 'gift': return [<Ic n="gift" />, `L'équipe Zouplin vous offre : ${d.name}${d.quantity > 1 ? ` × ${d.quantity}` : ''}${d.note ? ` — « ${d.note} »` : ''}`];
    default: return [<Ic n="bell" />, n.kind];
  }
}

/** Où cela se passe : « Atelier, salon général », « Message privé »… */
function where(n: any): string {
  const d = n.data ?? {};
  if (n.kind === 'friend_request' || n.kind === 'friend_accepted') return 'Demande de contact';
  if (n.kind === 'server_invite') return 'Invitation';
  if (n.kind === 'new_login') return 'Sécurité';
  if (n.kind === 'pause_chat') return 'Équipe Zouplin';
  if (n.kind === 'server_notice') return d.server_name ?? 'Serveur';
  const c: any = d.channel_id ? findChannel(d.channel_id) : null;
  if (d.server_id) {
    const s = S().servers[d.server_id]?.server.name ?? d.server_name ?? 'Serveur';
    return c?.name ? `${s}, salon ${c.name}` : d.channel_id && !c ? `${s}, discussion` : s;
  }
  if (c?.kind === 'self') return 'Mon espace';
  if (c?.kind === 'group') return c.name || 'Groupe';
  if (d.channel_id) return 'Message privé';
  return 'Zouplin';
}

function detail(n: any): string {
  const d = n.data ?? {};
  if (n.kind === 'server_invite') return n.members ? `${n.members} membre${n.members > 1 ? 's' : ''}` : '';
  if (n.kind === 'friend_request') return n.common ? `${n.common} serveur${n.common > 1 ? 's' : ''} en commun` : '';
  if (n.kind === 'new_login') return `${d.device}, ${d.place}. Si c'était vous, vous n'avez rien à faire.`;
  if (n.kind === 'mention' || n.kind === 'reply') return d.preview ? mentionsToText(d.preview) : '';
  if (n.kind === 'warn') return d.next ?? '';
  return '';
}

const DONE: Record<string, string> = { accepted: 'Acceptée', declined: 'Refusée', closed: 'N\'est plus disponible' };

export function Inbox() {
  const all = useStore((s) => s.notifications) as (Notif & { state?: string })[];
  const list = all.filter((n) => !isConcealed(n.data?.channel_id));
  const [cat, setCat] = useState<Cat>('all');
  const [busy, setBusy] = useState(false);
  useEffect(() => void api('/me/notifications').then((l) => setS({ notifications: l })).catch(() => {}), []);
  const inCat = (n: Notif, c: Cat) => c === 'all' || KIND_CAT[n.kind] === c;
  const shown = list.filter((n) => inCat(n, cat));

  const open = (n: any) => {
    const d = n.data ?? {};
    markRead([n.id]);
    if (n.kind === 'friend_request' || n.kind === 'friend_accepted') return openModal('profile', { userId: d.from });
    if (n.kind === 'gift') return openModal('shop');
    if (n.kind === 'birthday' || n.kind === 'referral') return openModal('profile', { userId: d.from });
    if (n.kind === 'loan') return openModal('settings', { tab: 'loans' });
    if (n.kind === 'idea') return openIdeas();
    if (n.kind === 'quest') { closeModal(); return navigate({ view: 'home', page: 'quests' }); }
    if (n.kind === 'pause_chat') { closeModal(); return navigate({ view: 'home', pause: d.chat_id }); }
    if (d.channel_id) {
      void openChannel(d.channel_id, d.server_id, d.message_id).then(() => {
        if (d.task_id) openTask(d.task_id);
        if (n.kind.startsWith('flame')) setS({ rightPanel: 'flame' });
      });
    } else if (n.kind === 'server_notice' && !S().serverList.some((s: any) => s.id === d.server_id)) {
      toast("Vous n'êtes pas sur ce serveur");
    } else if (n.kind === 'server_notice' && d.tab) {
      if (d.tab === 'tournaments') openModal('tournaments', { serverId: d.server_id });
      else openModal('serverSettings', { serverId: d.server_id, tab: d.tab });
    } else if (d.server_id) {
      closeModal();
      navigate({ view: 'server', serverId: d.server_id });
      if (n.kind === 'event_reminder') setS({ rightPanel: 'events' });
    }
  };
  const answer = async (n: any, yes: boolean) => {
    setBusy(true);
    try {
      if (n.kind === 'friend_request') await api(`/me/relationships/${n.data.from}`, { method: yes ? 'PUT' : 'DELETE' });
      else if (yes) {
        const sp = await api(`/invites/${encodeURIComponent(n.data.code)}/join`, { body: {} });
        setS({ servers: { ...S().servers, [sp.server.id]: sp } });
        await refreshServerList();
      } else await api(`/me/notifications/${n.id}/decline`, { body: {} });
      markRead([n.id]);
      setS({ notifications: S().notifications.map((x) => (x.id === n.id ? { ...x, state: yes ? 'accepted' : 'declined' } : x)) });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal wide title="Boîte de réception">
      <div className="inbox-top">
        <div className="inbox-filters" role="group" aria-label="Filtrer">
          {CATS.map(([c, label]) => {
            const n = list.filter((x) => !x.read && inCat(x, c)).length;
            return <button key={c} aria-pressed={cat === c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{label}{n > 0 && <span> ({n})</span>}</button>;
          })}
        </div>
        <button className="inbox-all" disabled={!list.some((n) => !n.read)} onClick={() => markRead()}><Ic n="check" /> Tout marquer comme lu</button>
      </div>
      {!shown.length && <Empty icon={<Ic n="inbox" />} title="Rien à voir ici, vous êtes à jour." />}
      <div className="inbox-list">
        {shown.map((n: any) => {
          const [icon, text] = notifText(n);
          const ask = n.kind === 'friend_request' || n.kind === 'server_invite';
          const state = n.state ?? 'pending';
          const d = n.data ?? {};
          const more = detail(n);
          return (
            <article key={n.id} className={`notif inbox-row ${n.read ? '' : 'unread'}`} data-kind={n.kind}>
              <span className="inbox-dot" aria-label={n.read ? undefined : 'Non lue'} />
              {n.actor ? <span className="notif-avatar"><Avatar user={n.actor} size={40} noFrame /><span className="notif-kind">{icon}</span></span> : <span className="inbox-icon">{icon}</span>}
              <div className="inbox-main">
                <small>{where(n)} · {fmtTime(n.created_at)}</small>
                <div className="inbox-title">{text}</div>
                {more && <div className="inbox-text">{more}</div>}
                {ask && state !== 'pending' && <small>{DONE[state]}</small>}
              </div>
              {n.kind === 'new_login' ? (!n.read && (
                <div className="inbox-actions">
                  <button onClick={() => { markRead([n.id]); openModal('loginAlert', { data: d }); }}>Ce n'est pas moi</button>
                  <button className="primary" onClick={() => markRead([n.id])}>C'était moi</button>
                </div>
              )) : n.kind === 'banned' ? (d.appeal && (
                <div className="inbox-actions"><button onClick={() => { markRead([n.id]); openModal('appeal', { serverId: d.server_id }); }}>Demander à revenir</button></div>
              )) : ask && state === 'pending' ? (
                <div className="inbox-actions">
                  <button className="primary" disabled={busy} onClick={() => void answer(n, true)}>Accepter</button>
                  <button disabled={busy} onClick={() => void answer(n, false)}>Refuser</button>
                </div>
              ) : !ask && (d.channel_id || d.server_id || n.kind === 'gift' || n.kind === 'friend_accepted') ? (
                <div className="inbox-actions"><button onClick={() => open(n)}>Voir</button></div>
              ) : !n.read ? (
                <div className="inbox-actions"><button className="icon-btn" title="Marquer comme lue" aria-label="Marquer comme lue" onClick={() => markRead([n.id])}><Ic n="check" /></button></div>
              ) : null}
            </article>
          );
        })}
      </div>
    </Modal>
  );
}
