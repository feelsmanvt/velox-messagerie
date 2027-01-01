// Passerelle temps réel : connexion WebSocket, reconnexion, latence et répartition des événements.

import { loadDrafts, onDraft } from './drafts';
import { startPhone } from './phone';
import { loadSocial, loadStories, setLabels } from './social';
import { isConcealed, isMasked } from './masked';
import { openChannel } from './open';
import { botAudioState, playBotAudio, showEphemeral, showModal, stopBotAudio } from './botapps';
import { playSound } from './soundboard';
import { decoyDrops } from './decoy';
import { startWidgetSync } from './widget';
import { api, clientKind, getToken, mediaUrl, wsUrl } from './api';
import { decryptPayload, invalidatePublicKey, refreshKeysOnline } from './crypto';
import { backOnline, forgetMessage } from './offline';
import { startNotifKeySync } from './notifKeys';
import { logNet, recordLatency, setWsState } from './devtools';
import { plainPreview } from './markdown';
import { flash } from './flash';
import { showInGame } from './gameReply';
import { keyNames, keysOf } from './shortcuts';
import { settings } from './settings';
import { consumeOpenParam, listenPushClicks } from './push';
import { alive, initCallActivity, onAbsent, onActivity, onActOp, onAnnot } from './callActivity';
import { loadPauseChats } from '../components/PauseChats';
import { playNotify, startRinging, stopRinging } from './sounds';
import { effectivePref } from './notifPrefs';
import {
  cacheUsers, isViewing, displayName, loadMessages, findChannel, getUser, loadMembers, navigate, patchMessage,
  refreshPrivateChannels, refreshServer, refreshServerList, removeMessage, S, setS, toast, upsertMessage,
  openModal,
} from './store';
import { onFloorEvent, onVoiceJoined, onVoiceSignal, onVoiceStateUpdate, useVoice } from './voice';
import { loc, t as tr } from './i18n';

let ws: WebSocket | null = null;
let retry = 0;
let pingTimer: number | undefined;
/** Dernière trame reçue : sert à détecter une connexion morte (téléphone en veille, changement de réseau). */
let lastSeen = Date.now();
let everReady = false;
let stopped = false;
let onLogout: ((wipe?: boolean) => void) | null = null;

/**
 * Rattrapage de sonnerie : un appel privé a commencé pendant que l'app était en arrière-plan ou
 * déconnectée (sonnerie manquée). À la reconnexion, s'il est récent (< 2 min) et qu'on n'y est pas,
 * on affiche l'appel entrant pour pouvoir décrocher.
 */
function catchUpRing(voiceStates: Record<number, any[]>, meId: number | undefined, current: number | null) {
  const st = S();
  if (!meId || st.incomingCall || st.presences[meId] === 'dnd') return;
  const now = Date.now();
  for (const pc of st.privateChannels) {
    if (pc.id === current) continue;
    const parts = voiceStates[pc.id] ?? [];
    if (!parts.length || parts.some((p) => p.user_id === meId)) continue;
    const first = [...parts].sort((a, b) => (a.state?.joined_at ?? 0) - (b.state?.joined_at ?? 0))[0];
    if (!first?.state?.joined_at || now - first.state.joined_at > 120_000) continue;
    const u = getUser(first.user_id);
    setS({ incomingCall: { channel_id: pc.id, from: first.user_id, username: u?.username ?? '', video: !!first.state.video } });
    startRinging(first.user_id);
    return;
  }
}

/** La connexion temps réel au serveur est ouverte. */
export function gatewayOpen(): boolean {
  return ws?.readyState === WebSocket.OPEN;
}

export function gatewaySend(op: string, d: unknown) {
  if (ws?.readyState === WebSocket.OPEN) {
    const text = JSON.stringify({ op, d });
    ws.send(text);
    if (op !== 'PING') logNet({ kind: 'ws-out', url: op, size: text.length, body: d });
  }
}

export function connectGateway(logout: (wipe?: boolean) => void) {
  onLogout = logout;
  initCallActivity();
  stopped = false;
  open();
}

export function disconnectGateway() {
  stopped = true;
  clearInterval(pingTimer);
  clearTimeout(reconnectTimer);
  clearTimeout(offlineTimer);
  offlineTimer = 0;
  dropSocket();
}

/** Ferme la socket courante sans déclencher de reconnexion (une seule socket à la fois). */
function dropSocket() {
  const old = ws;
  ws = null;
  if (old) {
    old.onopen = old.onmessage = old.onclose = null;
    try { old.close(); } catch { /* déjà fermée */ }
  }
}

let reconnectTimer = 0;
let offlineTimer = 0;
/** Le téléphone retrouve le réseau : on n'attend pas la prochaine tentative. */
window.addEventListener('online', () => { if (!stopped && getToken() && !gatewayOpen()) { retry = 0; open(); } });

function open() {
  const token = getToken();
  if (!token || stopped) return;
  clearTimeout(reconnectTimer);
  dropSocket();
  setWsState('connexion…');
  const sock = new WebSocket(wsUrl());
  ws = sock;
  sock.onopen = () => {
    // Le jeton est transmis dans la première trame, jamais dans l'URL.
    sock.send(JSON.stringify({ op: 'IDENTIFY', d: { token } }));
    setWsState('identification…');
    clearInterval(pingTimer);
    lastSeen = Date.now();
    pingTimer = window.setInterval(() => {
      // Aucune réponse depuis plus d'une minute : la socket est morte sans avoir été fermée.
      if (Date.now() - lastSeen > 60000) return void open();
      gatewaySend('PING', { ts: performance.now() });
    }, 25000);
  };
  sock.onmessage = (e) => {
    if (sock !== ws) return;
    lastSeen = Date.now();
    const text = String(e.data);
    let msg: { t: string; d: any };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.t !== 'PONG') logNet({ kind: 'ws-in', url: msg.t, size: text.length, response: msg.d });
    try {
      if (decoyDrops(msg.t, msg.d, (id) => Object.values(S().servers).some((s) => s.channels.some((c) => c.id === id)) || !!S().threadInfo[id])) return;
      handle(msg.t, msg.d);
    } catch (err) {
      console.error('Erreur de traitement de l\'événement', msg.t, err);
    }
  };
  sock.onclose = () => {
    if (sock !== ws) return;
    clearInterval(pingTimer);
    setWsState('déconnecté');
    if (stopped) return;
    // Coupure de quelques secondes : rien n'est affiché. Au-delà, le bandeau « Hors ligne » apparaît.
    const since = lastSeen;
    offlineTimer ||= window.setTimeout(() => { offlineTimer = 0; if (!stopped && !gatewayOpen() && !S().offline) setS({ offline: { at: since } }); }, navigator.onLine === false ? 0 : 6000);
    const delay = Math.min(30000, 1000 * 2 ** retry++) + Math.random() * 500;
    setWsState(`reconnexion dans ${Math.round(delay / 1000)} s`);
    reconnectTimer = window.setTimeout(open, delay);
  };
}

/** Après une reconnexion : recharge la conversation ouverte et oublie les autres (rechargées à l'ouverture). */
function resyncMessages() {
  const st = S();
  const open = Object.keys(st.messages).map(Number).filter(isViewing);
  setS({ messages: Object.fromEntries(open.map((id) => [id, st.messages[id]])) });
  for (const id of open) void loadMessages(id).catch(() => {});
}

/** Retour au premier plan (téléphone déverrouillé, app rouverte) : vérifie la connexion et la version. */
function onResume() {
  if (stopped || !getToken()) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) return void open();
  if (Date.now() - lastSeen > 20000) {
    const before = lastSeen;
    gatewaySend('PING', { ts: performance.now() });
    window.setTimeout(() => lastSeen === before && open(), 4000);
  }
  void checkNewVersion();
}

let checkingVersion = false;
/** Recharge la page si une nouvelle version du site est en ligne (sauf pendant un appel). */
async function checkNewVersion() {
  if (checkingVersion || import.meta.env.DEV) return;
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.src.match(/index-[\w-]+\.js/)?.[0];
  if (!mine || location.protocol !== 'https:') return; // app PC : interface embarquée
  checkingVersion = true;
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const live = html.match(/index-[\w-]+\.js/)?.[0];
    if (live && live !== mine) {
      if (useVoice.getState().channelId) pendingReload = true;
      else location.reload();
    }
  } catch {
    /* hors ligne */
  } finally {
    checkingVersion = false;
  }
}
/** Une mise à jour attend la fin de l'appel. */
export let pendingReload = false;

if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && onResume());
  window.addEventListener('online', onResume);
  window.addEventListener('focus', onResume);
  // Mise à jour mise en attente pendant un appel : appliquée dès qu'on raccroche.
  useVoice.subscribe((v) => {
    if (pendingReload && !v.channelId) location.reload();
  });
  // L'app reste parfois ouverte des jours : vérification régulière de la version.
  window.setInterval(() => document.visibilityState === 'visible' && void checkNewVersion(), 10 * 60 * 1000);
}

function bumpUnread(m: any) {
  const st = S();
  const pc = st.privateChannels.find((c) => c.id === m.channel_id);
  if (pc) {
    const others = st.privateChannels.filter((c) => c.id !== m.channel_id);
    const fromOther = m.author_id !== st.me?.id;
    setS({ privateChannels: [{ ...pc, last_message_id: m.id, unread_count: fromOther ? (pc.unread_count ?? 0) + 1 : 0 }, ...others] });
    return;
  }
  if (m.server_id && st.servers[m.server_id]) {
    const sp = st.servers[m.server_id];
    setS({
      servers: {
        ...st.servers,
        [m.server_id]: { ...sp, channels: sp.channels.map((c) => (c.id === m.channel_id ? { ...c, last_message_id: m.id } : c)) },
      },
    });
  } else if (m.server_id) void refreshServer(m.server_id);
}

/** Message supprimé : s'il était le dernier du salon, le « dernier message » recule (sinon le point
 *  rouge des non-lus restait affiché pour un message qui n'existe plus). */
async function unbumpUnread(channelId: number, deletedId: number) {
  const pc = S().privateChannels.find((c) => c.id === channelId);
  const sp = pc ? null : Object.values(S().servers).find((s) => s.channels.some((c) => c.id === channelId));
  const ch: any = pc ?? sp?.channels.find((c) => c.id === channelId);
  if (!ch || ch.last_message_id !== deletedId) {
    // Un message non lu plus ancien a disparu : un de moins à lire.
    if (pc && deletedId > (pc.last_read_id ?? 0) && (pc.unread_count ?? 0) > 0) {
      setS({ privateChannels: S().privateChannels.map((c) => (c.id === channelId ? { ...c, unread_count: (c.unread_count ?? 1) - 1 } : c)) });
    }
    return;
  }
  const loaded = S().messages[channelId];
  let last: number | null = null;
  if (loaded?.length) last = Math.max(...loaded.map((m) => m.id).filter((id) => id > 0));
  else {
    try {
      const list = await api<any[]>(`/channels/${channelId}/messages?limit=1`);
      last = list[0]?.id ?? null;
    } catch {
      return;
    }
  }
  if (!Number.isFinite(last as number)) last = null;
  if (pc) {
    setS({
      privateChannels: S().privateChannels.map((c) =>
        c.id === channelId ? { ...c, last_message_id: last, unread_count: deletedId > (c.last_read_id ?? 0) ? Math.max(0, (c.unread_count ?? 1) - 1) : c.unread_count } : c,
      ),
    });
  } else if (sp) {
    const cur = S().servers[sp.server.id];
    setS({ servers: { ...S().servers, [sp.server.id]: { ...cur, channels: cur.channels.map((c) => (c.id === channelId ? { ...c, last_message_id: last } : c)) } } });
  }
}

async function notifyMessage(m: any) {
  const st = S();
  const me = st.me;
  if (!me || m.author_id === me.id || m.kind === 'system') return;
  const isPrivate = !m.server_id;
  const mentioned = m.mentions?.includes(me.id) || m.mentions?.includes(-1);
  if (!isPrivate && mentioned) {
    // Gardé jusqu'à la lecture du salon : le badge ne compte que les mentions après le dernier message lu.
    const prev = st.pings[m.channel_id] ?? [];
    if (!prev.includes(m.id)) setS({ pings: { ...st.pings, [m.channel_id]: [...prev, m.id].slice(-50) } });
  }
  // Réglage du salon, sinon du serveur (clic droit → Notifications) : tout, mentions ou rien, avec ou sans son.
  const pref = effectivePref(m.channel_id, m.server_id ?? null);
  if (pref.level === 'none') return;
  if (pref.level === 'mentions' && !mentioned) return;
  const focused = document.hasFocus() && isViewing(m.channel_id);
  if (focused) return;
  if (st.presences[me.id] === 'dnd') return;
  if (isPrivate || mentioned) flash(isPrivate ? 'dms' : 'mentions');
  if (isPrivate || mentioned) void showInGame(m, keyNames(keysOf('reply')).join(' + '));
  const s = settings();
  const masked = isMasked(m.channel_id);
  if (pref.sound) playNotify(m.author_id);
  const android = (window as any).VeloxAndroid;
  if (!s.desktopNotifications) return;
  if (!android && (!('Notification' in window) || Notification.permission !== 'granted')) return;
  const author = displayName(m.author);
  // Notifications respectueuses : contenu masqué par défaut pour les messages privés.
  let body = isPrivate ? tr('Nouveau message privé') : tr('Vous avez été mentionné');
  if (masked) body = tr('Nouveau message');
  else if (s.showPreviews && !s.privacyMode) {
    if (m.encrypted) {
      try {
        body = plainPreview((await decryptPayload(m.content, { author: m.author_id, channel: m.channel_id })).text);
      } catch { /* illisible */ }
    } else body = plainPreview(m.content);
  }
  // Discussion masquée : ni nom, ni photo, et le clic ouvre seulement Zouplin.
  const title = s.privacyMode || masked ? 'Zouplin' : author;
  const target = masked ? 0 : m.channel_id;
  if (android) {
    // Notification native Android ; le clic rappelle window.__veloxOpen(channelId, serverId).
    // Sans son : notification silencieuse si l'application Android la propose.
    if (!pref.sound && typeof android.notifySilent === 'function') android.notifySilent(title, body, target, m.server_id ?? 0);
    else android.notify(title, body, target, m.server_id ?? 0);
    return;
  }
  const icon = !s.privacyMode && !masked && m.author?.avatar_url ? mediaUrl(m.author.avatar_url) : '/icon-192.png';
  const n = new Notification(title, { body, icon, tag: 'velox-' + (target || 'masked'), silent: true });
  n.onclick = () => {
    window.focus();
    if (target) openFromNotification(target, m.server_id ?? 0);
  };
}

function openFromNotification(channelId: number, serverId: number) {
  void openChannel(channelId, serverId);
  // Sur téléphone, le menu resté ouvert cachait la conversation demandée.
  document.dispatchEvent(new CustomEvent('velox:close-nav'));
}
(window as any).__veloxOpen = openFromNotification;
listenPushClicks(openFromNotification);

/** Notification « Ce n'est pas moi » du téléphone : l'alerte s'ouvre dès que la boîte de réception est chargée. */
(window as any).__veloxLoginAlert = (id: number) => {
  let left = 40;
  const look = () => {
    const n = S().notifications.find((x) => x.kind === 'new_login' && x.data?.alert_id === id);
    if (n) openModal('loginAlert', { data: n.data });
    else if (left--) setTimeout(look, 500);
  };
  look();
};

function handle(t: string, d: any) {
  const st = S();
  switch (t) {
    case 'READY': {
      startWidgetSync();
      startPhone();
      void loadPauseChats();
      loadSocial();
      void loadDrafts();
      startNotifKeySync();
      retry = 0;
      setWsState('connecté');
      clearTimeout(offlineTimer);
      offlineTimer = 0;
      const wasOffline = !!st.offline;
      if (wasOffline) {
        refreshKeysOnline();
        setS({ offline: null, savedAt: {} });
      }
      backOnline();
      const presences: Record<number, string> = {};
      for (const [k, v] of Object.entries(d.presences ?? {})) presences[Number(k)] = v as string;
      const voiceStates: Record<number, any[]> = {};
      for (const [k, v] of Object.entries(d.voice_states ?? {})) voiceStates[Number(k)] = v as any[];
      setS({ me: d.user, presences, voiceStates });
      cacheUsers([d.user]);
      // Tous les serveurs sont chargés dès la connexion : sinon un salon non lu d'un serveur pas
      // encore ouvert n'apparaissait qu'après y être allé.
      void refreshServerList().then(() => {
        for (const sv of S().serverList) if (!S().servers[sv.id]) void refreshServer(sv.id);
      });
      const vc = useVoice.getState().channelId;
      void refreshPrivateChannels().then(() => catchUpRing(voiceStates, d.user?.id, vc));
      for (const id of Object.keys(st.servers)) void refreshServer(Number(id));
      if (vc) gatewaySend('VOICE_JOIN', { channel_id: vc, client: clientKind() });
      consumeOpenParam(openFromNotification);
      void api('/me/notifications').then((l) => setS({ notifications: l })).catch(() => {});
      if (everReady || wasOffline) {
        resyncMessages();
        // Reconnexion : le serveur vient peut-être d'être mis à jour, l'interface aussi.
        window.dispatchEvent(new Event('velox:reconnected'));
      }
      everReady = true;
      break;
    }
    case 'ACCOUNT_PAUSED':
      stopped = true;
      setS({ paused: { reason: d.reason ?? '', until: d.until ?? null, contact: d.contact ?? null } });
      onLogout?.();
      break;
    case 'STAFF_RIGHTS':
      if (st.me) setS({ me: { ...st.me, staff_rights: d.rights } as any });
      void loadPauseChats();
      break;
    case 'PAUSE_CHAT':
      void loadPauseChats();
      window.dispatchEvent(new CustomEvent('velox:pause-chat', { detail: d.id }));
      if (d.message && (st.pauseChats.find((c: any) => c.id === d.id)?.taken_by?.id === st.me?.id)) playNotify();
      break;
    case 'ACCOUNT_PROTECTED':
      if (st.me) setS({ me: { ...st.me, login_protected: d.protected } as any });
      break;
    case 'INVALID_SESSION':
      stopped = true;
      onLogout?.(d?.code === 'wipe');
      break;
    case 'PONG':
      if (typeof d.ts === 'number') recordLatency(performance.now() - d.ts);
      break;
    case 'MESSAGE_CREATE':
      cacheUsers([d.author]);
      if (st.me && d.author_id === st.me.id && d.nonce) upsertMessage(d);
      else upsertMessage(d);
      bumpUnread(d);
      if (st.typing[d.channel_id]?.[d.author_id]) {
        const ty = { ...st.typing[d.channel_id] };
        delete ty[d.author_id];
        setS({ typing: { ...S().typing, [d.channel_id]: ty } });
      }
      void notifyMessage(d);
      break;
    case 'MESSAGE_UPDATE':
      patchMessage(d.channel_id, d.id, d);
      break;
    case 'MESSAGE_DELETE':
      removeMessage(d.channel_id, d.id);
      void forgetMessage(d.channel_id, d.id).catch(() => {});
      void unbumpUnread(d.channel_id, d.id);
      break;
    case 'REACTION_ADD':
    case 'REACTION_REMOVE': {
      const mine = d.user_id === st.me?.id;
      const add = t === 'REACTION_ADD';
      patchMessage(d.channel_id, d.message_id, (m) => {
        const list = [...(m.reactions ?? [])];
        const i = list.findIndex((r) => r.emoji === d.emoji);
        if (add) {
          if (i >= 0) list[i] = { ...list[i], count: list[i].count + 1, me: list[i].me || mine };
          else list.push({ emoji: d.emoji, count: 1, me: mine });
        } else if (i >= 0) {
          const c = list[i].count - 1;
          if (c <= 0) list.splice(i, 1);
          else list[i] = { ...list[i], count: c, me: mine ? false : list[i].me };
        }
        return { reactions: list };
      });
      break;
    }
    case 'CHECKLIST_UPDATE':
      patchMessage(d.channel_id, d.message_id, (m) => ({ checklist: { ...m.checklist, items: d.items } }));
      break;
    case 'VIEW_ONCE_OPEN':
      patchMessage(d.channel_id, d.message_id, (m) => {
        const v = m.view_once ?? {};
        if (d.erased_at) return { view_once: { ...v, erased_at: d.erased_at } };
        if (d.user_id === st.me?.id) return { view_once: { ...v, opened_at: d.at } };
        return { view_once: { ...v, views: [...(v.views ?? []).filter((x: any) => x.user_id !== d.user_id), { user_id: d.user_id, at: d.at }] } };
      });
      break;
    case 'POLL_UPDATE':
      if (d.message_id) patchMessage(d.channel_id, d.message_id, (m) => ({ poll: { ...m.poll, counts: d.counts, total_voters: d.total_voters, ends_at: d.ends_at, closed_at: d.closed_at, closed_by: d.closed_by } }));
      break;
    case 'TYPING_START':
      setS({ typing: { ...st.typing, [d.channel_id]: { ...(st.typing[d.channel_id] ?? {}), [d.user_id]: Date.now() } } });
      break;
    case 'READ_RECEIPT':
      setS({ readReceipts: { ...st.readReceipts, [d.channel_id]: { ...(st.readReceipts[d.channel_id] ?? {}), [d.user_id]: d.message_id } } });
      if (d.user_id === st.me?.id) {
        // Mentions et réponses lues dans le salon : lues aussi dans la boîte de réception.
        const seen = (n: any) => !n.read && (n.kind === 'mention' || n.kind === 'reply') && n.data?.channel_id === d.channel_id && n.data.message_id <= d.message_id;
        if (st.notifications.some(seen)) setS({ notifications: st.notifications.map((n) => (seen(n) ? { ...n, read: true } : n)) });
        setS({ privateChannels: S().privateChannels.map((c) => (c.id === d.channel_id ? { ...c, last_read_id: d.message_id, unread_count: 0 } : c)) });
        for (const sp of Object.values(S().servers)) {
          if (sp.channels.some((c) => c.id === d.channel_id)) {
            setS({ servers: { ...S().servers, [sp.server.id]: { ...sp, read_states: { ...sp.read_states, [d.channel_id]: d.message_id } } } });
          }
        }
      }
      break;
    case 'PRESENCE_UPDATE':
      setS({ presences: { ...st.presences, [d.user_id]: d.status } });
      break;
    case 'USER_UPDATE':
      cacheUsers([d]);
      if (d.id === st.me?.id) setS({ me: { ...st.me!, ...d } });
      break;
    case 'USER_KEY_UPDATE':
      invalidatePublicKey(d.user_id);
      break;
    case 'SETTINGS_UPDATE':
      if (st.me) setS({ me: { ...st.me, settings: d } });
      break;
    case 'LEVEL_UP':
      toast(`⭐ Niveau ${d.level} atteint — ${tr(d.title)} !`);
      if (st.me) setS({ me: { ...st.me, level: d.level, xp: d.xp } });
      break;
    case 'SERVER_CREATE':
      setS({ servers: { ...st.servers, [d.server.id]: d } });
      void refreshServerList();
      break;
    case 'MEMBER_TIMEOUT': {
      const name = S().servers[d.server_id]?.server?.name ?? 'ce serveur';
      if (d.until) toast(`Vous êtes exclu temporairement de ${name} jusqu'au ${new Date(d.until).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' })}`, 'error');
      else toast(`Votre exclusion de ${name} a été levée`);
      break;
    }
    case 'GIVEAWAY_UPDATE':
      void import('../components/Bots').then((b) => b.onGiveawayUpdate(d));
      break;
    case 'SERVER_FLAME': {
      const sp = st.servers[d.server_id];
      if (sp) setS({ servers: { ...st.servers, [d.server_id]: { ...sp, flame: d.flame } } });
      break;
    }
    case 'RAID_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:raid', { detail: d.id }));
      break;
    case 'REPORTS_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:reports', { detail: d.server_id }));
      break;
    case 'FRIEND_LABELS':
      setLabels(d);
      break;
    case 'STORY_UPDATE':
      loadStories();
      break;
    case 'CARD_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:card', { detail: d }));
      break;
    case 'SERVER_CALM': {
      const sp = st.servers[d.server_id];
      if (sp) setS({ servers: { ...st.servers, [d.server_id]: { ...sp, calm: d.calm } } });
      break;
    }
    case 'DUEL_UPDATE':
      if (st.servers[d.server_id]) void refreshServer(d.server_id);
      window.dispatchEvent(new CustomEvent('velox:duel', { detail: d.server_id }));
      break;
    case 'APPEAL_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:appeal', { detail: d.id }));
      break;
    case 'HONOR_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:honor', { detail: d }));
      break;
    case 'SERVER_UPDATE':
      if (st.servers[d.server_id]) void refreshServer(d.server_id);
      void refreshServerList();
      break;
    case 'SERVER_DELETE': {
      const servers = { ...st.servers };
      delete servers[d.server_id];
      setS({ servers, serverList: st.serverList.filter((s) => s.id !== d.server_id) });
      if (st.route.view === 'server' && st.route.serverId === d.server_id) navigate({ view: 'home' });
      break;
    }
    case 'APPLICATIONS_UPDATE': {
      const sp = st.servers[d.server_id];
      if (!sp) break;
      if (d.applications?.pending > (sp.applications?.pending ?? 0)) toast(`Nouvelle candidature sur ${sp.server.name}`);
      setS({ servers: { ...st.servers, [d.server_id]: { ...sp, applications: d.applications } } });
      break;
    }
    case 'COUNTER_UPDATE': {
      const sp = st.servers[d.server_id];
      if (sp) setS({ servers: { ...st.servers, [d.server_id]: { ...sp, channels: sp.channels.map((c) => (c.id === d.channel_id ? { ...c, name: d.name } : c)) } } });
      break;
    }
    case 'MEMBER_JOIN':
    case 'MEMBER_LEAVE':
    case 'MEMBER_UPDATE':
      if (d.user) cacheUsers([d.user]);
      if (st.members[d.server_id]) void loadMembers(d.server_id);
      if (t === 'MEMBER_UPDATE' && d.user_id === st.me?.id) void refreshServer(d.server_id);
      break;
    case 'DRAFT_UPDATE':
      onDraft(d);
      break;
    case 'EXPENSES':
      window.dispatchEvent(new CustomEvent('velox:expenses', { detail: d.channel_id }));
      break;
    case 'CHANNEL_CREATE':
      cacheUsers(d.members ?? []);
      setS({ privateChannels: [d, ...st.privateChannels.filter((c) => c.id !== d.id)] });
      break;
    case 'CHANNEL_UPDATE':
      if (d.server_id) void refreshServer(d.server_id);
      else void refreshPrivateChannels();
      break;
    case 'SHEET_UPDATE':
    case 'SHEET_HERE':
      window.dispatchEvent(new CustomEvent('velox:sheet', { detail: { type: t, d } }));
      break;
    case 'LOANS_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:loans'));
      break;
    case 'DECKS_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:decks', { detail: d }));
      break;
    case 'MEETING_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:meeting', { detail: d }));
      break;
    case 'PROJECT_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:project', { detail: d }));
      break;
    // Salons de notes : contenu ou commentaires modifiés (la note ouverte se recharge).
    case 'NOTE_UPDATE':
    case 'NOTE_COMMENT':
      window.dispatchEvent(new CustomEvent('velox:note', { detail: { type: t, ...d } }));
      break;
    case 'CHANNEL_DELETE':
      setS({ privateChannels: st.privateChannels.filter((c) => c.id !== d.channel_id) });
      if (st.route.view === 'home' && st.route.channelId === d.channel_id) navigate({ view: 'home' });
      break;
    case 'THREAD_CREATE':
      window.dispatchEvent(new CustomEvent('velox:threads', { detail: d }));
      break;
    case 'FLAME_UPDATE':
      setS({
        flames: { ...st.flames, [d.channel_id]: d.state },
        privateChannels: st.privateChannels.map((c) =>
          c.id === d.channel_id ? { ...c, flame: d.state.flame ? { id: d.state.flame.id, status: d.state.flame.status, count: d.state.flame.count, best: d.state.flame.best } : null, locked_until: d.state.locked_until } : c,
        ),
      });
      break;
    case 'NOTIFICATION':
      if (d.actor) cacheUsers([d.actor]);
      setS({ notifications: [d, ...st.notifications].slice(0, 100) });
      if (isConcealed(d.data?.channel_id)) break;
      if (d.kind === 'new_login') { toast('Nouvelle connexion à votre compte : ouvrez la boîte de réception', 'error'); playNotify(); }
      if (d.kind === 'achievement') toast(`Succès débloqué : ${tr(d.data.name)}`);
      if (d.kind === 'supporter') toast('Merci pour votre soutien : vous avez reçu le badge Soutien');
      else if (d.kind === 'friend_request') { toast(`👋 ${d.data.username} vous a envoyé une demande d'ami`); playNotify(); }
      else if (d.kind === 'server_invite') { toast(`${d.data.username} vous invite sur « ${d.data.server_name} »`); playNotify(); }
      else if (d.kind === 'flame_proposal') { toast(`🔥 ${d.data.username} vous propose une flamme`); playNotify(); }
      else if (d.kind === 'flame_lost') toast('💀 Une flamme a été perdue…', 'error');
      else if (d.kind === 'server_notice' || d.kind === 'pause_chat') { toast(String(d.data.text ?? '')); playNotify(); }
      else if (d.kind === 'banned') { toast(`Vous avez été banni de ${d.data.server_name}`, 'error'); playNotify(); }
      else if (d.kind === 'warn') { toast(`Avertissement sur ${d.data.server_name} : ${d.data.reason}`, 'error'); playNotify(); }
      else if (d.kind === 'identity') { toast(String(d.data.text ?? '')); playNotify(); }
      else if (d.kind === 'task_assigned') { toast(`Nouvelle tâche : ${d.data.title}`); playNotify(); }
      else if (d.kind === 'task_due') { toast(`À terminer ${d.data.today ? "aujourd'hui" : 'demain'} : ${d.data.title}`); playNotify(); }
      else if (d.kind === 'birthday') { toast(`C'est l'anniversaire de ${displayName(d.actor ?? { id: d.data.from, username: d.data.username } as any)}`); playNotify(); void api<number[]>('/me/birthdays/today').then((birthdays) => setS({ birthdays })).catch(() => {}); }
      else if (d.kind === 'quest') { toast(`Quête terminée : ${tr(d.data.title)} (+${d.data.xp} XP et un effet de profil à choisir)`); window.dispatchEvent(new Event('velox:quest')); }
      else if (d.kind === 'referral') { toast(`${d.data.username} a rejoint Zouplin grâce à vous`); playNotify(); }
      else if (d.kind === 'players_soon') { toast(`Dans 10 minutes : ${d.data.title}`); playNotify(); }
      else if (d.kind === 'event_reminder') { toast(`📅 Bientôt : ${d.data.title}`); playNotify(); }
      break;
    case 'VOICE_JOINED':
      onVoiceJoined(d);
      alive(true);
      setS({ voiceStates: { ...st.voiceStates, [d.channel_id]: d.participants } });
      break;
    case 'VOICE_STATE_UPDATE': {
      const list = (st.voiceStates[d.channel_id] ?? []).filter((p) => p.user_id !== d.user_id);
      if (d.joined) list.push({ user_id: d.user_id, state: d.state });
      setS({ voiceStates: { ...st.voiceStates, [d.channel_id]: list } });
      getUser(d.user_id);
      onVoiceStateUpdate(d);
      if (st.incomingCall?.channel_id === d.channel_id && d.user_id === st.me?.id && d.joined) {
        stopRinging();
        setS({ incomingCall: null });
      }
      if (!d.joined && st.incomingCall?.channel_id === d.channel_id && !list.length) {
        stopRinging();
        setS({ incomingCall: null });
      }
      break;
    }
    case 'VOICE_ACTIVITY':
      onActivity(d);
      break;
    case 'VOICE_ACT_OP':
      onActOp(d);
      break;
    case 'VOICE_ANNOT':
      onAnnot(d);
      break;
    case 'VOICE_WAITING': case 'VOICE_ADMITTED': case 'VOICE_REFUSED': case 'VOICE_WAITERS': case 'VOICE_PRIORITY': case 'VOICE_TURN': case 'VOICE_TURN_CUT': case 'VOICE_GROUPS': case 'VOICE_GROUPS_SAY': case 'VOICE_HANDOFF': case 'VOICE_TAKEN':
      onFloorEvent(t, d);
      break;
    case 'VOICE_ABSENT':
      void onAbsent(d);
      break;
    case 'VOICE_SIGNAL':
      void onVoiceSignal(d);
      break;
    case 'VOICE_ERROR':
      toast(d.message, 'error');
      break;
    case 'SOUND_PLAY':
      playSound(d);
      break;
    case 'SOUNDS_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:sounds', { detail: d.server_id }));
      break;
    case 'INTERACTION_EPHEMERAL':
      showEphemeral(d);
      break;
    case 'INTERACTION_MODAL':
      showModal(d);
      break;
    case 'VOICE_AUDIO':
      playBotAudio(d);
      break;
    case 'VOICE_AUDIO_STOP':
      if (botAudioState()?.channel_id === d.channel_id) stopBotAudio();
      break;
    case 'THREAD_UPDATE':
      if (st.threadInfo[d.id]) setS({ threadInfo: { ...st.threadInfo, [d.id]: { ...st.threadInfo[d.id], ...d } } });
      window.dispatchEvent(new CustomEvent('velox:thread-update', { detail: d }));
      break;
    case 'CALL_RING':
      if (useVoice.getState().channelId === d.channel_id) break;
      if (st.presences[st.me?.id ?? 0] === 'dnd') break;
      setS({ incomingCall: d });
      startRinging(d.from);
      break;
    case 'CALL_DECLINED':
      if (d.user_id !== st.me?.id) toast(`${displayName(getUser(d.user_id))} a refusé l'appel`);
      else { stopRinging(); setS({ incomingCall: null }); }
      break;
    case 'ANNOUNCEMENT':
      setS({ announcements: [d, ...st.announcements] });
      playNotify();
      break;
    case 'ANNOUNCEMENT_END':
      setS({ announcements: st.announcements.filter((a) => a.id !== d.id) });
      break;
    case 'MAINTENANCE':
      setS({ maintenance: d, config: { ...st.config, maintenance: d } });
      break;
    case 'VERSIONS_UPDATE':
      setS({ config: { ...st.config, versions: d } });
      break;
    case 'RELATIONSHIP_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:relationships'));
      break;
    case 'EVENT_UPDATE':
      window.dispatchEvent(new CustomEvent('velox:events', { detail: d }));
      break;
    case 'ADMIN_REPORT':
      toast('🚩 Nouveau signalement reçu');
      window.dispatchEvent(new CustomEvent('velox:admin-report'));
      break;
  }
}

// Nettoyage des indicateurs d'écriture expirés.
setInterval(() => {
  const typing = S().typing;
  const now = Date.now();
  let changed = false;
  const next: typeof typing = {};
  for (const [ch, users] of Object.entries(typing)) {
    const kept: Record<number, number> = {};
    for (const [u, ts] of Object.entries(users)) {
      if (now - ts < 8000) kept[Number(u)] = ts;
      else changed = true;
    }
    next[Number(ch)] = kept;
  }
  if (changed) setS({ typing: next });
}, 2000);
