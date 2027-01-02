import { MinecraftView } from './Minecraft';
import { openIdeas } from './Ideas';
import { f } from '../lib/i18n';
import { stopCalm } from './ModTools';
import { DuelPage, TournamentPage } from './Tournaments';
import { Tour } from './Help';
import { goToMessages } from '../lib/keynav';
import { askAutostart } from './Shortcuts';
import { closeMasked, isConcealed, isMasked, maskedCode, openMasked, unmaskChannel, withoutMasked } from '../lib/masked';
import { takeOpenPassword } from './Security';
import { can, seesAdmin } from '../lib/staff';
import { PreviewBar } from './RolePreview';
import { SeasonBadge } from './SeasonModal';
import { canSeason } from './Modals';
import { roleView, startPreview, stopPreview, usePreview } from '../lib/preview';
import { PauseChatView, PauseEntries } from './PauseChats';
import { activityName, askStop } from './Activities';
import { useAct } from '../lib/callActivity';
import { takePendingCard } from '../lib/card';
import { joinBySlug, takePendingServer } from '../lib/join';
import { createPortal } from 'react-dom';
import { Ic, type IconName } from './Icon';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { dissolveFolder, folderOf, folders, itemKey, moveInFolder, moveInRail, putInFolder, renameFolder, resolveLayout, takeOutOfFolder, type ServerFolder } from '../lib/serverLayout';
import { savedAccounts } from '../lib/accounts';
import { HELP_URL, openExternal } from '../lib/external';
import { addAccount, switchAccount } from '../lib/session';
import { openTicket } from './Bots';
import { applyMove, useLongPressSort, type SortDrop } from '../lib/sortable';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { gatewaySend } from '../lib/gateway';
import { settings, updateSettings, useSettings } from '../lib/settings';
import { stopRinging } from '../lib/sounds';
import { channelKey, effectivePref, getPref, setPref } from '../lib/notifPrefs';
import { NO_CHAT,
  closeModal, displayName, getUser, hasPerm, navigate, openModal, PERMS, refreshServer, S, setS, toast, useStore,
  SIDE_THREAD,
} from '../lib/store';
import { joinVoice, leaveVoice, toggleDeafen, toggleMute, useVoice } from '../lib/voice';
import { botAudioState, localBotVolume, onBotAudio, setLocalBotVolume, stopBotAudioForAll } from '../lib/botapps';
import AdminDashboard from './Admin';
import ChatView from './Chat';
import DevTools, { PerfOverlay } from './DevTools';
import Discover from './Discover';
import FriendsHome from './Friends';
import { DecksView } from './Decks';
import { FlashFrame } from './Assist';
import { SheetView } from './Sheet';
import { HarePage } from './HarePage';

import { QuestsPage } from './Social';
import ModalHost from './Modals';
import RightPanel from './RightPanel';
import { MemberMenu } from './MemberRoles';
import { Avatar, Boundary, ContextMenu, copy, MenuItem, PRESENCE_LABEL, StatusEmoji, useMedia, useNarrow } from './ui';
import { ActivityPlayer } from './ActivityPlayer';
import { HandoffScreen } from './Floor';
import VoiceRoom, { CallMini, ConnBadge, goToCall, RemoteAudio } from './VoiceRoom';
import NotesView from './Notes';
import { ProjectView } from './Project';
import { checkLink } from './LinkGuard';
import { BoostBadge, ServerFlameBar, ServerIcon } from './Boost';
import { ProfileEffect } from './ProfileEffects';
import { useWelcome, WelcomeGate } from './ServerWelcome';

export default function Shell() {
  const route = useStore((s) => s.route);
  const toastMsg = useStore((s) => s.toast);
  const me = useStore((s) => s.me);
  const servers = useStore((s) => s.servers);
  const openThreadId = useStore((s) => s.threadId);
  // Écran large : la discussion s'affiche à droite, le salon reste visible.
  const wide = useMedia(SIDE_THREAD);
  const sideThread = wide ? openThreadId : null;
  const threadId = wide ? null : openThreadId;
  const s = settings();
  const [mobileNav, setMobileNav] = useState(false);
  useEffect(() => {
    const close = () => setMobileNav(false);
    const open = () => setMobileNav(true);
    document.addEventListener('velox:close-nav', close);
    document.addEventListener('velox:open-nav', open);
    return () => {
      document.removeEventListener('velox:close-nav', close);
      document.removeEventListener('velox:open-nav', open);
    };
  }, []);
  const voiceChannel = useVoice((v) => v.channelId);
  const rightPanel = useStore((s) => s.rightPanel);
  const navRef = useRef<HTMLElement>(null);
  const navOpenRef = useRef(false);
  navOpenRef.current = mobileNav;
  const chatOpenRef = useRef(false);
  const narrow = useNarrow();

  // Une seule question sur le démarrage avec Windows (application PC), une fois Zouplin bien ouvert.
  useEffect(() => { const t = setTimeout(() => void askAutostart(), 20_000); return () => clearTimeout(t); }, []);

  // Mobile : gestes de balayage. Vers la droite, les serveurs et messages privés glissent sous le
  // doigt ; vers la gauche, on les referme ou on ouvre les membres de la discussion.
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 720px)');
    if (mq.matches && S().rightPanel) setS({ rightPanel: null });
    let sx = 0, sy = 0, t0 = 0, width = 300, startOpen = false;
    let mode: 'none' | 'pending' | 'nav' | 'panel' | 'scroll' = 'none';
    const blocked = (el: EventTarget | null) =>
      !(el instanceof Element) || !!el.closest('.modal, .picker, .ctx-menu, .status-menu, input, textarea, [contenteditable], .codeblock, .settings-nav, .admin-nav, .picker-tabs, .tabs, .attachments, .server-rail, .composer-dock, .project-tabs, [data-noswipe]');
    const start = (e: TouchEvent) => {
      mode = 'none';
      if (!mq.matches || e.touches.length !== 1 || blocked(e.target)) return;
      // Zone déjà défilée sur le côté (tableau de projet…) : le geste lui appartient.
      for (let el = e.target as Element | null; el; el = el.parentElement) if (el.scrollLeft > 0) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; t0 = performance.now();
      startOpen = navOpenRef.current;
      width = navRef.current?.offsetWidth || 300;
      mode = 'pending';
    };
    const move = (e: TouchEvent) => {
      if (mode === 'none' || mode === 'scroll') return;
      const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
      if (mode === 'pending') {
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.3) { mode = 'scroll'; return; }
        const panelOpen = !!S().rightPanel;
        if (startOpen ? dx < 0 : dx > 0 && !panelOpen) {
          mode = 'nav';
          if (navRef.current) navRef.current.style.transition = 'none';
        } else mode = 'panel';
      }
      if (mode === 'nav' && navRef.current) {
        const off = startOpen ? Math.min(0, Math.max(-width, dx)) : Math.min(0, Math.max(-width, dx - width));
        navRef.current.style.transform = `translateX(${off}px)`;
      }
    };
    const end = (e: TouchEvent) => {
      if (mode !== 'nav' && mode !== 'panel') { mode = 'none'; return; }
      const dx = e.changedTouches[0].clientX - sx;
      const speed = dx / Math.max(1, performance.now() - t0); // px/ms
      if (mode === 'nav') {
        const el = navRef.current;
        if (el) { el.style.transition = ''; el.style.transform = ''; }
        setMobileNav(startOpen ? !(dx < -width / 3 || speed < -0.4) : dx > width / 3 || speed > 0.4);
      } else if (dx > 60 || speed > 0.4) {
        // Glisser vers la gauche n'ouvre plus le panneau des membres (geste réservé à « répondre »).
        if (S().rightPanel) setS({ rightPanel: null });
      }
      mode = 'none';
    };
    document.addEventListener('touchstart', start, { passive: true });
    // Passif : le défilement n'attend jamais ce code. `touch-action: pan-y` (styles.css) réserve
    // les gestes horizontaux à l'application, sans avoir à bloquer le navigateur.
    document.addEventListener('touchmove', move, { passive: true });
    document.addEventListener('touchend', end, { passive: true });
    document.addEventListener('touchcancel', end, { passive: true });
    return () => {
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', end);
    };
  }, []);

  // Liens d'invitation : https://…/invite/CODE ouvre l'aperçu du serveur ; https://…/identifiant
  // (lien court d'un serveur boosté) aussi.
  useEffect(() => {
    const m = window.location.pathname.match(/^\/invite\/([A-Za-z0-9_-]{4,32})/) ?? window.location.pathname.match(/^\/([a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9]))\/?$/i);
    if (m) {
      window.history.replaceState(null, '', '/');
      openModal('invite', { code: m[1] });
    }
  }, []);

  // Carte de profil ouverte avant la connexion ou l'inscription : l'ajout est proposé maintenant.
  useEffect(() => {
    const code = takePendingCard();
    const slug = takePendingServer();
    if (code) openModal('card', { code });
    // « Rejoindre » choisi sur la page publique d'un serveur.
    else if (slug) void joinBySlug(slug).catch((e) => toast(e.message, 'error'));
    // Lien « Ce n'est pas moi » : le changement de mot de passe s'ouvre après la connexion.
    else if (takeOpenPassword()) openModal('settings', { tab: 'account' });
  }, []);

  // Ouvre automatiquement le premier salon texte d'un serveur.
  useEffect(() => {
    if (route.view !== 'server') return;
    const sp = servers[route.serverId];
    if (!sp) {
      void refreshServer(route.serverId);
      return;
    }
    if (!route.channelId) {
      const first = [...sp.channels].filter((c) => c.kind !== 'voice' && c.kind !== 'counter').sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
      if (first) navigate({ view: 'server', serverId: route.serverId, channelId: first.id });
    }
  }, [route, servers]);

  // Interception globale des liens : analyse anti-phishing avant ouverture.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest('a[data-link]') as HTMLAnchorElement | null;
      if (a) {
        e.preventDefault();
        void checkLink(a.dataset.link!);
        return;
      }
      // Bouton « Copier » d'un bloc de code.
      const cc = (e.target as HTMLElement).closest('.code-copy') as HTMLElement | null;
      if (cc) {
        const code = cc.closest('.code-card')?.querySelector('pre code')?.textContent ?? '';
        const label = cc.querySelector('span');
        void navigator.clipboard.writeText(code).then(() => {
          if (!label) return;
          label.textContent = 'Copié';
          setTimeout(() => { label.textContent = 'Copier'; }, 2000);
        }).catch(() => toast('Copie impossible', 'error'));
        return;
      }
      const m = (e.target as HTMLElement).closest('.mention[data-user]') as HTMLElement | null;
      if (m) openModal('profile', { userId: Number(m.dataset.user) });
      const cl = (e.target as HTMLElement).closest('.chan-link[data-channel]') as HTMLElement | null;
      if (cl) {
        const id = Number(cl.dataset.channel);
        const sp = Object.values(S().servers).find((x: any) => x.channels?.some((c: any) => c.id === id));
        if (sp) navigate({ view: 'server', serverId: sp.server.id, channelId: id });
        else toast("Vous n'avez pas accès à ce salon", 'error');
      }
      const sp = (e.target as HTMLElement).closest('.spoiler') as HTMLElement | null;
      if (sp) sp.classList.add('revealed');
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  // Gardé tel quel quand seuls le menu glissant ou un message d'information changent : sur téléphone,
  // ouvrir le menu ne recalcule plus toute la conversation.
  const previewRole = usePreview(route.view === 'server' ? route.serverId : null);
  const previewHides = !!previewRole && route.view === 'server' && !!servers[route.serverId] && !(route.channelId && roleView(servers[route.serverId], previewRole).channels.get(route.channelId));
  const main = useMemo(() => {
  let main;
  if (previewHides) main = <div className="center-msg">Ce rôle ne voit pas ce salon.</div>;
  else if (route.view === 'discover') main = <Discover />;
  else if (route.view === 'admin' && me && seesAdmin()) main = <AdminDashboard />;
  else if (route.view === 'server' && route.page === 'tournament' && route.pageId) main = <TournamentPage id={route.pageId} key={route.pageId} />;
  else if (route.view === 'server' && route.page === 'duel') main = <DuelPage serverId={route.serverId} key={route.serverId} />;
  else if (route.view === 'server' && route.channelId) {
    const ch = servers[route.serverId]?.channels.find((c) => c.id === route.channelId);
    main = (ch?.kind === 'voice' || ch?.kind === 'stage') && !threadId ? <VoiceRoom channelId={ch.id} />
      : ch?.kind === 'note' ? <NotesView serverId={route.serverId} channelId={ch.id} key={ch.id} />
      : ch?.kind === 'sheet' ? <SheetView serverId={route.serverId} channelId={ch.id} key={ch.id} />
      : ch?.kind === 'cards' ? <DecksView serverId={route.serverId} channelId={ch.id} key={ch.id} />
      : ch?.kind === 'minecraft' ? <MinecraftView serverId={route.serverId} channelId={ch.id} key={ch.id} />
      : ch?.kind === 'project' ? <ProjectView serverId={route.serverId} channelId={ch.id} key={ch.id} />
      : <ChatView channelId={threadId ?? route.channelId} key={threadId ?? route.channelId} />;
  } else if (route.view === 'server' && servers[route.serverId]?.me?.onboarding === 'required' && servers[route.serverId].channels.length === 0) main = <WelcomeGate serverId={route.serverId} />;
  else if (route.view === 'home' && route.channelId) main = (
    <div className={`call-wrap ${voiceChannel === route.channelId ? 'in-call' : ''}`}>
      <VoiceRoom channelId={route.channelId} compact />
      <ChatView channelId={threadId ?? route.channelId} key={threadId ?? route.channelId} />
    </div>
  );
  else if (route.view === 'home' && route.pause && can('pause_chat')) main = <PauseChatView id={route.pause} key={route.pause} />;
  else if (route.view === 'home' && route.page === 'quests') main = <QuestsPage />;
  else if (route.view === 'home' && route.page === 'hare') main = <HarePage />;
  else if (route.view === 'home') main = <FriendsHome />;
  else main = <div className="center-msg">Chargement…</div>;
  return main;
  }, [route, servers, me, threadId, voiceChannel, previewRole, previewHides]);
  useWelcome(route.view === 'server' ? route.serverId : null);
  const sidebar = useMemo(() => !s.hideSidebar && <Sidebar />, [me, route]);
  const rail = useMemo(() => <ServerRail />, [me, route]);

  const chatOpen = (route.view === 'server' || route.view === 'home') && (route.channelId || (route.view === 'home' && route.pause) || route.page);
  chatOpenRef.current = !!chatOpen;

  return (
    // data-* : repères stables pour le CSS personnalisé (voir /docs/css.html).
    <div className={`app ${mobileNav ? 'mobile-nav-open' : ''}`} data-view={route.view} data-screen={narrow ? 'phone' : 'desktop'}
      data-server={route.view === 'server' ? route.serverId : undefined} data-channel={threadId ?? ((route as any).channelId || undefined)}
      data-kind={route.view === 'server' ? servers[route.serverId]?.channels.find((c) => c.id === route.channelId)?.kind : undefined}>
      <button className="skip-link primary" onClick={goToMessages}>Aller aux messages</button>
      <Tour />
      <AnnouncementBar />
      {/* Téléphone : les serveurs restent en haut de l'écran, hors du menu glissant. */}
      {narrow && rail}
      <div className="layout">
        {mobileNav && <div className="mobile-backdrop" onClick={() => setMobileNav(false)} />}
        {!mobileNav && chatOpen && rightPanel && <div className="mobile-backdrop panel" onClick={() => setS({ rightPanel: null })} />}
        <nav ref={navRef} className="nav-col" onClick={(e) => (e.target as HTMLElement).closest('.chan, .dm-item') && setMobileNav(false)}>
          {!narrow && rail}
          {sidebar}
        </nav>
        <main className="main-col">
          <button className="mobile-menu icon-btn" onClick={() => setMobileNav(!mobileNav)} aria-label="Menu"><Ic n="menu" /></button>
          {route.view === 'server' && <PreviewBar serverId={route.serverId} />}
          <Boundary label="contenu" resetKey={JSON.stringify(route)}>{main}</Boundary>
        </main>
        {chatOpen && (
          <Boundary label="panneau" resetKey={JSON.stringify(route) + sideThread}>
            {sideThread ? <aside className="right-panel thread-panel" aria-label="Discussion"><ChatView channelId={sideThread} key={sideThread} side /></aside> : <RightPanel />}
          </Boundary>
        )}
      </div>
      <Boundary label="fenêtre"><ModalHost /></Boundary>
      <IncomingCall />
      <HandoffScreen />
      <RemoteAudio />
      <CallMini />
      <ActivityPlayer />
      <DevTools />
      <PerfOverlay />
      {toastMsg && <div className={`toast ${toastMsg.kind ?? ''} ${toastMsg.top ? 'top' : ''}`} role="status"><Ic n={toastMsg.kind === 'error' ? 'x' : 'check'} className="shape-only" />{toastMsg.text}</div>}
      <FlashFrame />
    </div>
  );
}

function AnnouncementBar() {
  const list = useStore((s) => s.announcements);
  const [hidden, setHidden] = useState<number[]>(() => JSON.parse(localStorage.getItem('velox.hiddenAnn') ?? '[]'));
  const a = list.find((x) => !hidden.includes(x.id));
  if (!a) return null;
  return (
    <div className={`announcement ${a.level}`}>
      <b><Ic n="megaphone" /> {a.title}</b> <span>{a.body}</span>
      <button
        className="icon-btn"
        onClick={() => {
          const h = [...hidden, a.id];
          setHidden(h);
          localStorage.setItem('velox.hiddenAnn', JSON.stringify(h));
        }}
      ><Ic n="x" /></button>
    </div>
  );
}

// ------------------------------------------------------------------ Barre des serveurs

function ServerRail() {
  const list = useStore((s) => s.serverList);
  const route = useStore((s) => s.route);
  const me = useStore((s) => s.me);
  const servers = useStore((s) => s.servers);
  const pings = useStore((s) => s.pings);
  const pcs = useStore((s) => s.privateChannels);
  const dmUnread = withoutMasked(pcs).some((c) => c.last_message_id && c.last_message_id > (c.last_read_id ?? 0));
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  useSettings();
  const ids = list.map((sv) => sv.id);
  const byId = new Map(list.map((sv) => [sv.id, sv] as const));
  const layout = resolveLayout(settings().serverLayout, ids);
  const [openFolder, setOpenFolder] = useState<{ id: string; x: number; y: number } | null>(null);
  // Appui long (≈ 0,4 s) puis glisser : déplacer un serveur ou un dossier ; au centre d'un autre, le ranger dedans.
  // Un serveur d'un dossier ouvert se réordonne dans le dossier, ou se pose dans la barre pour en sortir.
  const { bind: sortBind } = useLongPressSort((d: SortDrop) => {
    if (d.overGroup === 'rail') moveInRail(ids, d.id, d.overId, d.before, d.into && d.id.startsWith('s'));
    else if (openFolder && d.overGroup === d.group) moveInFolder(ids, openFolder.id, +d.id.slice(1), +d.overId.slice(1), d.before);
  }, true, 'x');
  const serverState = (sv: any) => {
    const sp = servers[sv.id];
    const unread = !!sp?.channels.some((c) => c.last_message_id && c.last_message_id > (sp.read_states[c.id] ?? 0));
    const pinged = sp ? sp.channels.reduce((n, c) => n + pingCount(pings, c.id, sp.read_states[c.id]), 0) : 0;
    return { unread, pinged };
  };
  const serverMenu = (sv: any): MenuItem[] => {
    const f = folderOf(ids, sv.id);
    const others = folders(ids).filter((x) => x.id !== f?.id);
    return [
      { label: 'Marquer comme lu', onClick: () => markServerRead(sv.id) },
      { label: 'Notifications…', onClick: () => openModal('notifPrefs', { kind: 'server', id: sv.id, name: sv.name }) },
      { label: 'Inviter des membres', onClick: () => openModal('invite', { serverId: sv.id }) },
      { label: 'Paramètres du serveur', onClick: () => openModal('serverSettings', { serverId: sv.id }) },
      'sep',
      { label: 'Nouveau dossier avec ce serveur', onClick: async () => {
        const n = await uiPrompt('Nom du dossier', 'Dossier');
        if (n !== null) putInFolder(ids, sv.id, null, n.trim().slice(0, 40) || 'Dossier');
      } },
      ...others.map((x): MenuItem => ({ label: `Ranger dans « ${x.name} »`, onClick: () => putInFolder(ids, sv.id, x.id) })),
      { label: 'Sortir du dossier', onClick: () => { takeOutOfFolder(ids, sv.id); setOpenFolder(null); }, hidden: !f },
      'sep',
      { label: "Copier l'identifiant", onClick: () => copy(String(sv.id)), hidden: !settings().devMode },
      { label: 'Afficher le JSON', onClick: () => openModal('json', { title: 'Serveur', data: S().servers[sv.id] ?? sv }), hidden: !settings().devMode },
    ];
  };
  const serverBtn = (sv: any, sb: ReturnType<typeof sortBind> | null, inFolder = false) => {
    const { unread, pinged } = serverState(sv);
    return (
      <button
        key={sv.id}
        {...(sb ?? {})}
        data-server={sv.id}
        className={`rail-btn ${inFolder ? 'folder-item' : ''} ${route.view === 'server' && route.serverId === sv.id ? 'active' : ''} ${sb?.className ?? ''}`}
        title={sv.name}
        onClick={() => { setOpenFolder(null); navigate({ view: 'server', serverId: sv.id }); openNavOnPhone(); }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, items: serverMenu(sv) });
        }}
      >
        {sv.icon_effect ? <ServerIcon sv={sv} size={44} /> : sv.icon_url ? <img src={mediaUrl(sv.icon_url)} alt="" /> : <span className="rail-initials">{sv.name.slice(0, 2).toUpperCase()}</span>}
        <span translate="no" className="rail-name">{sv.name}</span>
        {sv.is_official && <span className="official-tick" title="Serveur officiel"><Ic n="check" /></span>}
        {pinged > 0 ? <span className="ping-badge" title={`${pinged} mention(s)`}>@{pinged > 99 ? '99+' : pinged}</span> : unread && <span className="rail-dot" />}
      </button>
    );
  };
  const folderOpen = openFolder ? layout.find((it) => typeof it !== 'number' && it.id === openFolder.id) as ServerFolder | undefined : undefined;
  return (
    <div className="server-rail">
      {openFolder && folderOpen && createPortal(
        <FolderDrop x={openFolder.x} y={openFolder.y} onClose={() => setOpenFolder(null)}>
          <div className="folder-drop-title"><Ic n="folderOpen" /> {folderOpen.name}</div>
          {folderOpen.servers.map((id) => byId.get(id)).filter(Boolean).map((sv: any) => serverBtn(sv, sortBind('s' + sv.id, 'folder-' + folderOpen.id, false, { axis: 'y', also: ['rail'] }), true))}
        </FolderDrop>,
        document.body,
      )}
      <div className="rail-brand" aria-hidden="true"><img src="/favicon.svg" alt="" /><b>Zouplin</b></div>
      {/* Onglets sur une ligne qui défile : barre de défilement, doigt, ou molette (verticale convertie en horizontal). */}
      <div
        className="rail-tabs"
        onWheel={(e) => {
          const el = e.currentTarget;
          if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
          el.scrollLeft += e.deltaY;
        }}
      >
      <button className={`rail-btn home ${route.view === 'home' ? 'active' : ''}`} title="Accueil — messages privés" onClick={() => { navigate({ view: 'home' }); openNavOnPhone(); }}>
        <img src="/favicon.svg" alt="" />
        <span className="rail-name">Messages privés</span>
        {dmUnread && <span className="rail-dot" />}
      </button>
      {/* Conversations privées non lues : photo de l'expéditeur et nombre de messages, comme sur Discord. */}
      {pcs
        .filter((c) => c.last_message_id && c.last_message_id > (c.last_read_id ?? 0) && (c.unread_count ?? 1) > 0)
        .slice(0, 5)
        .map((c) => {
          const other = c.kind === 'dm' ? c.members.find((m: any) => m.id !== me?.id) : null;
          const u = other ? getUser(other.id) ?? other : null;
          const n = c.unread_count ?? 0;
          return (
            <button key={'dm' + c.id} className="rail-btn rail-dm" title={u ? displayName(u) : c.name || 'Groupe'} onClick={() => navigate({ view: 'home', channelId: c.id })}>
              {u ? <Avatar user={u} size={44} noFrame /> : <span className="group-icon"><Ic n="users" /></span>}
              {n > 0 && <span className="count-badge rail-count">{n > 99 ? '99+' : n}</span>}
            </button>
          );
        })}
      <div className="rail-sep" />
      {layout.map((it) => {
        if (typeof it === 'number') {
          const sv = byId.get(it);
          return sv ? serverBtn(sv, sortBind(itemKey(it), 'rail', true)) : null;
        }
        // Dossier : un onglet qui déroule ses serveurs (fermé au choix d'un serveur ou au clic à côté).
        const inside = it.servers.map((id) => byId.get(id)).filter(Boolean) as any[];
        const open = openFolder?.id === it.id;
        const hasActive = route.view === 'server' && it.servers.includes(route.serverId);
        const st = inside.map(serverState);
        const pinged = st.reduce((n, x) => n + x.pinged, 0);
        const unread = st.some((x) => x.unread);
        const fb = sortBind(itemKey(it), 'rail', true);
        return (
          <button
            key={'f' + it.id}
            {...fb}
            className={`rail-btn rail-folder ${open || hasActive ? 'active' : ''} ${fb.className}`}
            title={it.name}
            onClick={(e) => {
              if (open) return setOpenFolder(null);
              const r = e.currentTarget.getBoundingClientRect();
              setOpenFolder({ id: it.id, x: r.left, y: r.bottom + 6 });
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({
                x: e.clientX, y: e.clientY, items: [
                  { label: 'Renommer le dossier', onClick: async () => {
                    const n = await uiPrompt('Nom du dossier', it.name);
                    if (n !== null) renameFolder(ids, it.id, n);
                  } },
                  { label: 'Tout marquer comme lu', onClick: () => it.servers.forEach(markServerRead) },
                  'sep',
                  { label: 'Supprimer le dossier (garder les serveurs)', danger: true, onClick: () => dissolveFolder(ids, it.id) },
                ],
              });
            }}
          >
            <Ic n={open ? 'folderOpen' : 'folder'} />
            <span className="rail-name">{it.name}</span>
            <span className="rail-folder-count">{inside.length}</span>
            <Ic n="down" />
            {pinged > 0 ? <span className="ping-badge" title={`${pinged} mention(s)`}>@{pinged > 99 ? '99+' : pinged}</span> : unread && <span className="rail-dot" />}
          </button>
        );
      })}
        <button className="rail-btn add" title="Créer un serveur" onClick={() => openModal('createServer')}><Ic n="plus" /></button>
        <button className={`rail-btn explore ${route.view === 'discover' ? 'active' : ''}`} title="Découvrir des serveurs" onClick={() => navigate({ view: 'discover' })}><Ic n="compass" /></button>
        {me && seesAdmin() && (
          <button className={`rail-btn owner-btn ${route.view === 'admin' ? 'active' : ''}`} title="Administration" onClick={() => navigate({ view: 'admin' })}><Ic n="crown" /></button>
        )}
      </div>
      <button className="rail-btn rail-go" title="Aller à un salon ou une conversation (Ctrl K)" onClick={() => openModal('goto')}>
        <Ic n="search" /><span className="rail-name">Aller à… salon, personne</span><kbd>Ctrl K</kbd>
      </button>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Liste déroulante d'un dossier de serveurs : se ferme au clic à côté ou avec Échap. */
function FolderDrop({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest?.('.rail-folder') && !t.closest?.('.ctx-menu')) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const t = window.setTimeout(() => {
      document.addEventListener('pointerdown', down);
      document.addEventListener('keydown', key);
    });
    return () => {
      clearTimeout(t);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const left = Math.max(8, Math.min(x, window.innerWidth - 268));
  return <div ref={ref} className="folder-drop" style={{ left, top: y }}>{children}</div>;
}

function markServerRead(serverId: number) {
  const sp = S().servers[serverId];
  if (!sp) return;
  for (const c of sp.channels) if (c.last_message_id && c.last_message_id > (sp.read_states[c.id] ?? 0)) void api(`/channels/${c.id}/read`, { body: { message_id: c.last_message_id } });
}

// ------------------------------------------------------------------ Colonne latérale

// Téléphone : après un choix de serveur dans la barre du haut, le menu des salons s'ouvre.
/** Mentions non lues d'un salon : celles postérieures au dernier message lu. */
const pingCount = (pings: Record<number, number[]>, cid: number, read?: number) => (pings[cid] ?? []).filter((id) => id > (read ?? 0)).length;
const openNavOnPhone = () => window.matchMedia('(max-width: 720px)').matches && document.dispatchEvent(new CustomEvent('velox:open-nav'));


// Bord gauche de la colonne des salons (0 quand les serveurs sont en onglets en haut, 72 px avec la barre verticale).
const sideLeft = () => document.querySelector('.sidebar')?.getBoundingClientRect().left ?? 72;

function Sidebar() {
  const route = useStore((s) => s.route);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => document.documentElement.style.setProperty('--sidebar-w', Math.max(200, Math.min(420, e.clientX - sideLeft())) + 'px');
    const up = (e: MouseEvent) => {
      setDragging(false);
      void updateSettings({ sidebarWidth: Math.max(200, Math.min(420, e.clientX - sideLeft())) });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [dragging]);
  return (
    <aside className="sidebar">
      {route.view === 'server' ? <ServerSidebar serverId={route.serverId} /> : <HomeSidebar />}
      <Boundary label="statut vocal" compact><VoiceStatus /></Boundary>
      <Boundary label="compte" compact><UserBar /></Boundary>
      <div className="resize-handle" onMouseDown={() => setDragging(true)} title="Redimensionner" />
    </aside>
  );
}

function HomeSidebar() {
  const pcs = useStore((s) => s.privateChannels);
  const route = useStore((s) => s.route);
  const me = useStore((s) => s.me);
  const presences = useStore((s) => s.presences);
  const maskedOpen = useStore((s) => s.maskedOpen);
  const [filter, setFilter] = useState('');
  const search = (v: string) => {
    setFilter(v);
    if (!S().maskedOpen && /^\d{6}$/.test(v)) void openMasked(v);
  };
  useEffect(() => setFilter(''), [maskedOpen]);
  const label = (c: any) => {
    if (c.kind === 'group') return c.name || c.members.filter((m: any) => m.id !== me?.id).map(displayName).join(', ') || 'Groupe vide';
    return displayName(c.members.find((m: any) => m.id !== me?.id) ?? c.members[0]);
  };
  const st = useSettings();
  const [dmMenu, setDmMenu] = useState<{ x: number; y: number; c: any } | null>(null);
  const hidden = st.hiddenDms ?? {};
  // Un MP fermé réapparaît dès qu'un nouveau message y arrive (ou s'il est ouvert).
  const own = pcs.find((c) => c.kind === 'self');
  const openOwn = async () => {
    try {
      const id = own?.id ?? (await api('/channels/self', { method: 'POST' }).then((c: any) => { if (!S().privateChannels.some((x) => x.id === c.id)) setS({ privateChannels: [c, ...S().privateChannels] }); return c.id; }));
      navigate({ view: 'home', channelId: id });
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const list = maskedOpen ? pcs.filter((c) => isMasked(c.id) && label(c).toLowerCase().includes(filter.toLowerCase())) : withoutMasked(pcs).filter((c) => {
    if (c.kind === 'self') return false; // dans le menu, juste au-dessus
    const h = hidden[c.id];
    const isActive = route.view === 'home' && route.channelId === c.id;
    if (h !== undefined && (c.last_message_id ?? 0) <= h && !isActive && !filter) return false;
    return label(c).toLowerCase().includes(filter.toLowerCase());
  });
  const dmItems = (c: any): MenuItem[] => {
    const other = c.kind === 'dm' ? c.members.find((m: any) => m.id !== me?.id) : null;
    const isMuted = effectivePref(c.id, null).level === 'none';
    return [
      { label: 'Marquer comme lu', onClick: () => c.last_message_id && void api(`/channels/${c.id}/read`, { body: { message_id: c.last_message_id } }) },
      { label: 'Voir le profil', onClick: () => other && openModal('profile', { userId: other.id }), hidden: !other },
      { label: isMuted ? 'Réactiver les notifications' : 'Couper les notifications', onClick: () => void setPref(channelKey(c.id), { ...getPref(channelKey(c.id)), level: isMuted ? undefined : 'none' }) },
      { label: 'Notifications…', onClick: () => openModal('notifPrefs', { kind: 'dm', id: c.id, name: label(c) }) },
      { label: other ? `Sons de ${displayName(other)}…` : '', onClick: () => openModal('personSounds', { userId: other.id }), hidden: !other },
      { label: 'Vérifier ce contact', onClick: () => openModal('verify', { userId: other.id }), hidden: !other || !c.e2ee },
      isMasked(c.id) ? { label: 'Ne plus masquer', onClick: () => void unmaskChannel(c.id) } : { label: 'Masquer la conversation…', onClick: () => openModal('mask', { channelId: c.id, name: label(c) }) },
      { label: 'Fermer la conversation', hidden: isMasked(c.id), onClick: () => {
        void updateSettings({ hiddenDms: { ...hidden, [c.id]: c.last_message_id ?? 0 } });
        if (route.view === 'home' && route.channelId === c.id) navigate({ view: 'home' });
      } },
      'sep',
      { label: 'Surnom et listes', hidden: !other, onClick: () => openModal('label', { userId: other.id }) },
      { label: "Copier l'identifiant", onClick: () => copy(String(c.id)), hidden: !st.devMode },
      { label: 'Quitter le groupe', danger: true, hidden: c.kind !== 'group', onClick: async () => {
        if (!(await uiConfirm('Quitter ce groupe ?'))) return;
        await api(`/channels/${c.id}/members/${me!.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
        navigate({ view: 'home' });
      } },
      { label: 'Bloquer', danger: true, hidden: !other, onClick: async () => {
        if (!(await uiConfirm(`Bloquer ${displayName(other)} ? Cette personne ne pourra plus vous écrire.`))) return;
        await api(`/me/relationships/${other.id}/block`, { method: 'POST' }).then(() => toast(`${displayName(other)} est bloqué`)).catch((e) => toast(e.message, 'error'));
      } },
    ];
  };
  return (
    <div className="side-scroll">
      {dmMenu && <ContextMenu x={dmMenu.x} y={dmMenu.y} items={dmItems(dmMenu.c)} onClose={() => setDmMenu(null)} />}
      <div className="side-search">
        <input type="search" name="dm-filter" autoComplete="off" placeholder="Rechercher une conversation" value={filter} onChange={(e) => search(e.target.value)} />
      </div>
      <button className={`side-link ${route.view === 'home' && !route.channelId && !route.pause && !route.page ? 'active' : ''}`} onClick={() => navigate({ view: 'home' })}><Ic n="users" /> Amis</button>
      <button className={`side-link ${route.view === 'home' && route.page === 'quests' ? 'active' : ''}`} onClick={() => navigate({ view: 'home', page: 'quests' })}><Ic n="target" /> Quêtes</button>
      <button className={`side-link ${route.view === 'home' && route.page === 'hare' ? 'active' : ''}`} onClick={() => navigate({ view: 'home', page: 'hare' })}><Ic n="hare" /> Mon lapin</button>
      <button className={`side-link ${own && route.view === 'home' && route.channelId === own.id ? 'active' : ''}`} data-channel={own?.id} onClick={() => void openOwn()}><Ic n="notebook" /> Mon espace</button>
      <button className="side-link" onClick={() => openModal('bookmarks')}><Ic n="bookmark" /> Messages enregistrés</button>
      <button className="side-link" onClick={() => openModal('flames')}><Ic n="flame" /> Mes flammes</button>
      <button className="side-link" onClick={() => openModal('scheduled')}><Ic n="alarm" /> Messages programmés</button>
      <button className="side-link" onClick={() => openModal('reminders')}><Ic n="clock" /> Mes rappels</button>
      <button className="side-link" onClick={() => openModal('search')}><Ic n="search" /> Rechercher partout</button>
      <button className="side-link" onClick={() => openModal('shop')}><Ic n="shop" /> Boutique</button>
      <div className="side-title">
        {maskedOpen ? 'Discussions masquées' : 'Messages privés'}
        {maskedOpen ? <button className="small" onClick={closeMasked}><Ic n="lock" /> Fermer</button>
          : <button className="icon-btn" title="Nouveau groupe" onClick={() => openModal('newGroup')}><Ic n="plus" /></button>}
      </div>
      {!maskedOpen && <PauseEntries />}
      {list.map((c) => {
        const other = c.kind === 'dm' ? c.members.find((m: any) => m.id !== me?.id) : null;
        const unread = c.last_message_id && c.last_message_id > (c.last_read_id ?? 0);
        const active = route.view === 'home' && route.channelId === c.id;
        return (
          <button key={c.id} data-channel={c.id} className={`dm-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}`} onClick={() => navigate({ view: 'home', channelId: c.id })}
            onContextMenu={(e) => { e.preventDefault(); setDmMenu({ x: e.clientX, y: e.clientY, c }); }}>
            {other ? <Avatar user={getUser(other.id) ?? other} size={32} presence /> : <span className="group-icon"><Ic n="users" /></span>}
            <span className="dm-name">
              {label(c)}
              {maskedOpen ? <small>Masquée{(c.unread_count ?? 0) > 0 ? ` · ${c.unread_count} non lu${c.unread_count > 1 ? 's' : ''}` : ''}</small> : c.kind === 'group' && <small>{c.members.length} membres</small>}
              {!maskedOpen && other && presences[other.id] && presences[other.id] !== 'offline' && <small>{PRESENCE_LABEL[presences[other.id]]}</small>}
            </span>
            {c.flame?.status === 'active' && <span className="flame-pill" title="Flamme active"><Ic n="flame" />{c.flame.count}</span>}
            {c.locked_until && new Date(c.locked_until) > new Date() && <span title="Conversation gelée"><Ic n="frozen" /></span>}
            {effectivePref(c.id, null).level === 'none' && <span className="dm-muted" title="Notifications coupées"><Ic n="bellOff" /></span>}
            {unread && (c.unread_count ?? 0) > 0 ? <span className="ping-badge">{c.unread_count > 99 ? '99+' : c.unread_count}</span> : unread && <span className="unread-dot" />}
          </button>
        );
      })}
      {maskedOpen && <p className="hint pad">Elles se cachent de nouveau quand vous les fermez ou quittez Zouplin.</p>}
      {!maskedOpen && !!st.maskedDms?.length && <button className="side-link masked-link" onClick={() => openModal('maskedOpen')}><Ic n="lock" /> Discussions masquées</button>}
      {!list.length && !maskedOpen && <p className="hint pad">Aucune conversation. Ouvrez le profil d'un membre pour lui écrire.</p>}
    </div>
  );
}

function ServerSidebar({ serverId }: { serverId: number }) {
  const pings = useStore((s) => s.pings);
  const real = useStore((s) => s.servers[serverId]);
  // Aperçu d'un rôle : seuls les salons qu'il voit restent dans la liste.
  const previewRole = usePreview(serverId);
  const sp = useMemo(() => {
    if (!real || !previewRole) return real;
    const seen = roleView(real, previewRole).channels;
    const channels = real.channels.filter((c) => seen.get(c.id));
    return { ...real, channels, applications: null, categories: real.categories.filter((k) => channels.some((c) => c.category_id === k.id)) };
  }, [real, previewRole]);
  const route = useStore((s) => s.route);
  const voiceStates = useStore((s) => s.voiceStates);
  // Personnes en vocal pas encore chargées à l'ouverture : la liste se redessine quand leur nom arrive.
  useStore((s) => Object.values(s.voiceStates).reduce((n, l) => n + l.filter((p) => !s.users[p.user_id]).length, 0));
  const [collapsed, setCollapsed] = useState<number[]>([]);
  const [userMenu, setUserMenu] = useState<{ x: number; y: number; userId: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [headMenu, setHeadMenu] = useState(false);
  const dropRef = useRef<(d: SortDrop) => void>(() => {});
  const { bind, dragging } = useLongPressSort((d) => dropRef.current(d), sp ? hasPerm(serverId, PERMS.MANAGE_CHANNELS) : false);
  if (!sp) return <div className="side-scroll"><p className="hint pad">Chargement…</p></div>;
  const cats = [...sp.categories].sort((a, b) => a.position - b.position);
  const orphan = sp.channels.filter((c) => !c.category_id);
  const canManage = hasPerm(serverId, PERMS.MANAGE_CHANNELS);
  const canNote = canManage || hasPerm(serverId, PERMS.CREATE_NOTES) || hasPerm(serverId, PERMS.MANAGE_NOTES);

  // Appui long + glisser (gestion des salons requise) : réordonner salons et catégories, ou changer un salon de catégorie.
  const byPos = (a: any, b: any) => (a.position ?? 0) - (b.position ?? 0);
  const flat: string[] = [
    ...orphan.sort(byPos).map((c) => 'ch:' + c.id),
    ...cats.flatMap((cat) => ['cat:' + cat.id, ...sp.channels.filter((c) => c.category_id === cat.id).sort(byPos).map((c) => 'ch:' + c.id)]),
  ];
  dropRef.current = ({ id, overId, before }) => {
    let order: string[];
    if (id.startsWith('cat:')) {
      // une catégorie entraîne ses salons
      const catIds = applyMove(cats.map((c) => 'cat:' + c.id), id, overId, before);
      order = [...flat.filter((x) => x.startsWith('ch:') && !sp.channels.find((c) => 'ch:' + c.id === x)?.category_id),
        ...catIds.flatMap((cid) => [cid, ...flat.filter((x) => x.startsWith('ch:') && 'cat:' + sp.channels.find((c) => 'ch:' + c.id === x)?.category_id === cid)])];
    } else {
      // lâché sur une catégorie : le salon passe en tête de cette catégorie
      order = overId.startsWith('cat:') ? applyMove(flat, id, overId, false) : applyMove(flat, id, overId, before);
    }
    let current: number | null = null;
    const channels: { id: number; category_id: number | null }[] = [];
    const categories: number[] = [];
    for (const x of order) {
      if (x.startsWith('cat:')) categories.push((current = Number(x.slice(4))));
      else channels.push({ id: Number(x.slice(3)), category_id: current });
    }
    void api(`/servers/${serverId}/channels-order`, { method: 'PUT', body: { categories, channels } })
      .then(() => refreshServer(serverId))
      .catch((e) => toast(e.message, 'error'));
  };
  const draggingChan = dragging?.startsWith('ch:');

  const chan = (c: any) => {
    // Salon compteur : un nombre à lire, rien à ouvrir.
    if (c.kind === 'counter') return (
      <div key={c.id} {...bind('ch:' + c.id, 'chans')}>
        <div className="chan chan-counter" data-channel={c.id} data-kind="counter" onContextMenu={(e) => { e.preventDefault(); if (canManage) setMenu({ x: e.clientX, y: e.clientY, items: [{ label: 'Modifier le compteur', onClick: () => openModal('counter', { serverId, channel: c }) }] }); }}>
          <span className="chan-icon"><Ic n="lock" /></span><span className="chan-name">{c.name}</span>
        </div>
      </div>
    );
    const active = route.view === 'server' && route.channelId === c.id && !route.page;
    const unread = c.last_message_id && c.last_message_id > (sp.read_states[c.id] ?? 0);
    const pinged = unread ? pingCount(pings, c.id, sp.read_states[c.id]) : 0;
    const participants = voiceStates[c.id] ?? [];
    const sb = bind('ch:' + c.id, 'chans');
    return (
      <div key={c.id} {...sb}>
        <button
          data-channel={c.id}
          data-kind={c.kind}
          className={`chan ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}
          onClick={() => {
            navigate({ view: 'server', serverId, channelId: c.id });
            if (!previewRole && (c.kind === 'voice' || c.kind === 'stage') && useVoice.getState().channelId !== c.id) void joinVoice(c.id);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({
              x: e.clientX, y: e.clientY, items: [
                { label: 'Marquer comme lu', hidden: NO_CHAT.includes(c.kind), onClick: () => c.last_message_id && void api(`/channels/${c.id}/read`, { body: { message_id: c.last_message_id } }) },
                { label: 'Notifications…', onClick: () => openModal('notifPrefs', { kind: 'channel', id: c.id, serverId, name: '#' + c.name }), hidden: c.kind === 'voice' || c.kind === 'stage' || NO_CHAT.includes(c.kind) },
                { label: c.kind === 'note' ? 'Modifier la note' : 'Modifier le salon', onClick: () => openModal('editChannel', { serverId, channel: c }), hidden: !canManage },
                { label: "Dates d'ouverture…", onClick: () => openModal('season', { serverId, channel: c }), hidden: !canManage || !canSeason(c) },
                {
                  label: 'Renommer mon salon', hidden: !(c.temp_owner && c.temp_owner === S().me?.id),
                  onClick: async () => {
                    const name = await uiPrompt('Nom du salon', c.name);
                    if (name?.trim()) await api(`/channels/${c.id}/temp`, { method: 'PATCH', body: { name: name.trim() } }).catch((e) => toast(e.message, 'error'));
                  },
                },
                { label: "Copier l'identifiant", onClick: () => copy(String(c.id)), hidden: !settings().devMode },
                { label: 'Afficher le JSON', onClick: () => openModal('json', { title: 'Salon', data: c }), hidden: !settings().devMode },
              ],
            });
          }}
        >
          <span className="chan-icon">{c.kind === 'note' ? <Ic n="fileText" /> : c.kind === 'minecraft' ? <Ic n="pickaxe" /> : c.kind === 'project' ? <Ic n="kanban" /> : c.kind === 'sheet' ? <Ic n="table" /> : c.kind === 'cards' ? <Ic n="layers" /> : c.kind === 'stage' ? <Ic n="stage" /> : c.temp_creator ? <Ic n="plus" /> : c.kind === 'voice' ? <Ic n="volume" /> : c.kind === 'announcement' ? <Ic n="megaphone" /> : c.gallery ? <Ic n="gallery" /> : <Ic n="hash" />}</span>
          {c.emoji && <span className="chan-emoji"><StatusEmoji value={c.emoji} /></span>}
          <span className="chan-name">{c.name}</span>
          {c.season_closed && <SeasonBadge at={c.season_opens} short />}
          {(c as any).restricted && <span className="chan-lock" title="Permissions personnalisées"><Ic n="lock" /></span>}
          {c.kind !== 'voice' && !NO_CHAT.includes(c.kind) && effectivePref(c.id, serverId).level === 'none' && <span className="chan-muted" title="Notifications coupées"><Ic n="bellOff" /></span>}
          {pinged > 0 && <span className="ping-badge" title={`${pinged} mention(s)`}>@{pinged > 99 ? '99+' : pinged}</span>}
        </button>
        {(c.kind === 'voice' || c.kind === 'stage') && participants.length > 0 && (
          <div className="voice-users">
            {participants.map((p) => (
              <div key={p.user_id} className="voice-user" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setUserMenu({ x: e.clientX, y: e.clientY, userId: p.user_id }); }}
                onClick={(e) => { e.stopPropagation(); openModal('profile', { userId: p.user_id, serverId }); }}>
                <Avatar user={getUser(p.user_id)} size={20} />
                <span translate="no">{displayName(getUser(p.user_id))}</span>
                {p.state?.muted && <Ic n="micOff" />}
                {p.state?.video && <Ic n="camera" />}
                {p.state?.screen && <span className="live">EN DIRECT</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="side-scroll">
      <div className={`server-head ${sp.server.banner_url ? 'has-banner' : ''}`} onClick={() => setHeadMenu(!headMenu)}>
        {sp.server.banner_url && <img className="server-head-banner" src={mediaUrl(sp.server.banner_url)} alt="" />}
        {sp.server.banner_url && sp.server.banner_effect && <span className="server-head-fx"><ProfileEffect code={sp.server.banner_effect} /></span>}
        <span className="server-head-name">{sp.server.name}{sp.server.is_official && <span className="official-tick inline"><Ic n="check" /></span>}</span>
        {!!sp.trophies?.length && <span className="server-trophy" title={sp.trophies.map((x) => f('Défi gagné contre {0}', x.against)).join('\n')}><Ic n="trophy" /></span>}
        <BoostBadge boosts={sp.server.boosts} />
        <Ic n="down" />
      </div>
      <ServerFlameBar flame={sp.flame} />
      {headMenu && (
        <div className="server-menu" onClick={() => setHeadMenu(false)}>
          {previewRole ? <button onClick={stopPreview}><Ic n="eyeOff" /> Quitter l'aperçu du rôle</button> : <>
          <button onClick={() => openModal('invite', { serverId })}><Ic n="userPlus" /> Inviter des membres</button>
          <button onClick={() => openModal('boost', { serverId })}><Ic n="rocket" /> Booster le serveur</button>
          <button onClick={() => openModal('notifPrefs', { kind: 'server', id: serverId, name: sp.server.name })}><Ic n="bell" /> Notifications</button>
          <button onClick={() => setS({ rightPanel: 'events' })}><Ic n="calendar" /> Événements</button>
          <button onClick={() => openModal('tournaments', { serverId })}><Ic n="trophy" /> Tournois</button>
          {(sp.duel || hasPerm(serverId, PERMS.MANAGE_SERVER)) && <button onClick={() => { navigate({ view: 'server', serverId, page: 'duel', channelId: route.view === 'server' ? route.channelId : undefined }); }}><Ic n="swords" /> Défi entre serveurs</button>}
          {hasPerm(serverId, PERMS.CREATE_INVITES) && <button onClick={() => openModal('poster', { serverId })}><Ic n="qrCode" /> Affiche du serveur</button>}
          {canManage && hasPerm(serverId, PERMS.MANAGE_MESSAGES) && (sp.calm && new Date(sp.calm.until).getTime() > Date.now() ? <button onClick={() => void stopCalm(serverId)}><Ic n="snail" /> Arrêter le mode calme</button> : <button onClick={() => openModal('calm', { serverId })}><Ic n="snail" /> Calmer le serveur</button>)}
          {hasPerm(serverId, PERMS.MANAGE_SERVER) || hasPerm(serverId, PERMS.MANAGE_ROLES) || hasPerm(serverId, PERMS.VIEW_AUDIT_LOG) || hasPerm(serverId, PERMS.MANAGE_EMOJIS) ? (
            <button onClick={() => openModal('serverSettings', { serverId })}><Ic n="settings" /> Paramètres du serveur</button>
          ) : null}
          {sp.applications?.review && sp.applications.pending > 0 && <button onClick={() => openModal('serverSettings', { serverId, tab: 'applications' })}><Ic n="inbox" /> Candidatures ({sp.applications.pending})</button>}
          {sp.applications?.forms.map((f) => <button key={f.id} onClick={() => openModal('apply', { formId: f.id })}><Ic n="fileText" /> Candidater : {f.title}</button>)}
          {canManage && <button onClick={() => openModal('editChannel', { serverId })}><Ic n="plus" /> Créer un salon</button>}
          {canManage && <button onClick={() => openModal('createCategory', { serverId })}><Ic n="folderPlus" /> Créer une catégorie</button>}
          {canNote && <button onClick={() => openModal('editChannel', { serverId, kind: 'note' })}><Ic n="fileText" /> Créer une note</button>}
          {sp.server.rules && <button onClick={() => openModal('rules', { serverId })}><Ic n="rules" /> Règles</button>}
          {sp.server.onboarding && <button onClick={() => openModal('welcome', { serverId })}><Ic n="sparkles" /> Mes réponses d'accueil</button>}
          {sp.server.bots?.tickets && <button onClick={() => void openTicket(serverId)}><Ic n="ticket" /> Ouvrir un ticket</button>}
          {sp.server.bots?.economy && <button onClick={() => openModal('economy', { serverId })}><Ic n="store" /> Boutique et jeux</button>}
          {sp.server.bots?.xp && <button onClick={() => openModal('levels', { serverId })}><Ic n="trophy" /> Niveaux</button>}
          {sp.server.bots?.giveaway && (hasPerm(serverId, PERMS.MANAGE_EVENTS) || hasPerm(serverId, PERMS.MANAGE_SERVER)) && <button onClick={() => openModal('giveaway', { serverId })}><Ic n="gift" /> Lancer un giveaway</button>}
          {(canManage || hasPerm(serverId, PERMS.MANAGE_ROLES)) && <button onClick={() => startPreview(serverId)}><Ic n="eye" /> Voir comme un membre</button>}
          <button onClick={() => openModal('reviews', { serverId })}><Ic n="star" /> Avis sur le serveur</button>
          <button onClick={() => openModal('report', { targetType: 'server', targetId: serverId })}><Ic n="flag" /> Signaler le serveur</button>
          {sp.server.owner_id !== S().me?.id && (
            <button
              className="danger"
              onClick={async () => {
                if (!(await uiConfirm(`Quitter « ${sp.server.name} » ?`))) return;
                await api(`/servers/${serverId}/leave`, { method: 'POST' });
                navigate({ view: 'home' });
              }}
            ><Ic n="logout" /> Quitter le serveur</button>
          )}
          </>}
        </div>
      )}
      {orphan.map(chan)}
      {cats.map((cat) => {
        const chans = sp.channels.filter((c) => c.category_id === cat.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
        const isCollapsed = collapsed.includes(cat.id);
        const hb = bind('cat:' + cat.id, draggingChan ? 'chans' : 'cats');
        return (
          <div key={cat.id} className="chan-category">
            <div {...hb} className={`side-title clickable ${hb.className}`} onClick={() => setCollapsed(isCollapsed ? collapsed.filter((x) => x !== cat.id) : [...collapsed, cat.id])}>
              <span className="cat-name" translate="no">{isCollapsed ? <Ic n="right" /> : <Ic n="down" />} {cat.name}</span>
              {canNote && (
                <button className="icon-btn" title={canManage ? 'Créer un salon' : 'Créer une note'} onClick={(e) => { e.stopPropagation(); openModal('editChannel', { serverId, categoryId: cat.id, kind: canManage ? undefined : 'note' }); }}><Ic n="plus" /></button>
              )}
            </div>
            {!isCollapsed && chans.map(chan)}
          </div>
        );
      })}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {userMenu && <MemberMenu serverId={serverId} userId={userMenu.userId} x={userMenu.x} y={userMenu.y} onClose={() => setUserMenu(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Barre utilisateur & état vocal

function VoiceStatus() {
  const v = useVoice();
  const activity = useAct((s) => s.act?.kind);
  const channelName = useStore((s) => {
    if (!v.channelId) return '';
    for (const sp of Object.values(s.servers)) {
      const c = sp.channels.find((c) => c.id === v.channelId);
      if (c) return `${c.name} / ${sp.server.name}`;
    }
    return 'Appel privé';
  });
  if (!v.channelId) return null;
  return (
    <>
    <BotAudioBar />
    <div className="voice-status">
      <button className="voice-status-open" title="Revenir à l'appel" onClick={() => { goToCall(); document.dispatchEvent(new CustomEvent('velox:close-nav')); }}>
        <b className={`voice-conn ${v.conn}`}><ConnBadge withText={false} /> {v.conn === 'connected' ? 'Connecté en vocal' : v.conn === 'waiting' ? 'En vocal, en attente des autres' : v.conn === 'lost' ? 'Connexion perdue…' : v.stuck ? "L'appel ne se connecte pas" : 'Connexion…'}</b>
        <small translate="no">{channelName}</small>
      </button>
      {activity && <button className="icon-btn" data-stop-activity title={`Arrêter l'activité : ${activityName(activity)}`} aria-label={`Arrêter l'activité : ${activityName(activity)}`} onClick={() => void askStop()}><Ic n="shapes" /><Ic n="x" /></button>}
      <button className="icon-btn danger" title="Raccrocher" onClick={() => void leaveVoice()}><Ic n="hangup" /></button>
    </div>
    </>
  );
}

/** Son diffusé par un bot dans le salon vocal : volume local et arrêt (bot ou modérateur). */
function BotAudioBar() {
  const [, tick] = useState(0);
  useEffect(() => onBotAudio(() => tick((n) => n + 1)), []);
  const a = botAudioState();
  if (!a) return null;
  const vol = localBotVolume();
  return (
    <div className="bot-audio">
      <Ic n="music" />
      <span className="grow" title={a.title || a.url}><b>{a.bot?.username ?? 'Bot'}</b> · {a.title || (a.live ? 'Direct' : 'Son')}</span>
      <button title={vol > 0 ? 'Couper pour moi' : 'Rétablir pour moi'} onClick={() => setLocalBotVolume(vol > 0 ? 0 : 0.8)}><Ic n={vol > 0 ? 'volume' : 'mute'} /></button>
      <input type="range" min={0} max={1} step={0.05} value={vol} title="Volume pour moi" onChange={(e) => setLocalBotVolume(Number(e.target.value))} />
      <button title="Arrêter pour tout le monde (bot ou modérateur)" onClick={() => void stopBotAudioForAll(a.channel_id)}><Ic n="stop" /></button>
    </div>
  );
}

// Sur téléphone, le menu de statut s'ouvre en panneau par-dessus tout (hors du volet latéral animé).
const sheet = (node: React.ReactNode) => (window.matchMedia('(max-width: 720px)').matches ? createPortal(node, document.body) : node);

function UserBar() {
  const me = useStore((s) => s.me);
  const offline = useStore((x) => !!x.offline);
  const presence = useStore((s) => (me ? s.presences[me.id] : 'offline'));
  const v = useVoice();
  const [open, setOpen] = useState(false);
  const unreadNotifs = useStore((s) => s.notifications.filter((n) => !n.read).length);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!barRef.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.status-menu')) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  if (!me) return null;
  const setStatus = async (status: string) => {
    setOpen(false);
    gatewaySend('PRESENCE', { status });
    await api('/me/status', { method: 'PUT', body: { status } });
    setS({ me: { ...me, status } });
  };
  return (
    <div className="user-bar" ref={barRef}>
      <button className="user-bar-me" onClick={() => setOpen(!open)}>
        <Avatar user={me} size={34} presence />
        <span className="ub-names">
          <b translate="no">{displayName(me)}</b>
          <small><StatusEmoji value={me.custom_status_emoji} /> {offline ? 'Hors ligne' : (me.custom_status_text && <span translate="no">{me.custom_status_text}</span>) || PRESENCE_LABEL[me.status === 'invisible' ? 'invisible' : presence ?? 'online']}</small>
        </span>
      </button>
      <button className={`icon-btn ub-voice ${v.channelId ? 'in-call' : ''} ${v.muted ? 'danger' : ''}`} title={v.muted ? 'Réactiver le micro' : 'Couper le micro'} onClick={toggleMute} disabled={!v.channelId}>{v.muted ? <Ic n="micOff" /> : <Ic n="mic" />}</button>
      <button className={`icon-btn ub-voice ${v.channelId ? 'in-call' : ''} ${v.deafened ? 'danger' : ''}`} title="Mode sourdine" onClick={toggleDeafen} disabled={!v.channelId}>{v.deafened ? <Ic n="deafened" /> : <Ic n="headphones" />}</button>
      <button className="icon-btn badge-host" title={unreadNotifs ? `Boîte de réception : ${unreadNotifs} non lue(s)` : 'Boîte de réception'} onClick={() => openModal('notifications')}>
        <Ic n="inbox" />
        {unreadNotifs > 0 && <span className="count-badge">{unreadNotifs > 99 ? '99+' : unreadNotifs}</span>}
      </button>
      <button className="icon-btn" title="Paramètres" onClick={() => openModal('settings')}><Ic n="settings" /></button>
      {open && (
        sheet(<>
        <div className="sheet-backdrop" onClick={() => setOpen(false)} />
        <div className="status-menu">
          <div className="sheet-head mobile-only"><Avatar user={me} size={40} /><b translate="no">{displayName(me)}</b></div>
          {(['online', 'idle', 'dnd', 'invisible'] as const).map((s) => (
            <button key={s} onClick={() => void setStatus(s)}>
              <span className={`presence-dot static ${s}`} /> {PRESENCE_LABEL[s]}
            </button>
          ))}
          <div className="ctx-sep" />
          <button onClick={() => { setOpen(false); openModal('customStatus'); }}><Ic n="smile" /> Statut personnalisé…</button>
          <button onClick={() => { setOpen(false); openModal('activity'); }}><Ic n="game" /> Activité…</button>
          <button onClick={() => { setOpen(false); openModal('profile', { userId: me.id }); }}><Ic n="user" /> Mon profil</button>
          {!me.is_owner && ([
            [can('pause') || can('unpause'), 'pauseAdmin', 'shield', 'Comptes en pause'],
            [can('pause_chat'), 'pauseChats', 'message', 'Réponses aux pauses'],
            [can('reports'), 'reports', 'flag', 'Signalements'],
            [can('ideas'), 'helpTeam', 'bulb', 'Idées', { tab: 'ideas' }],
            [can('bugs'), 'helpTeam', 'bug', 'Bugs signalés', { tab: 'open' }],
            [can('translations'), 'helpTeam', 'translate', 'Traductions', { tab: 'translations' }],
            [can('automations'), 'helpTeam', 'bot', 'Automatisations', { tab: 'templates' }],
          ] as [boolean, string, IconName, string, object?][]).filter(([on]) => on).map(([, modal, icon, label, props]) => <button key={label} onClick={() => { setOpen(false); openModal(modal, props); }}><Ic n={icon} /> {label}</button>)}
          {settings().devMode && <button onClick={() => { setOpen(false); copy(String(me.id)); }}><Ic n="copy" /> Copier mon identifiant</button>}
          <button onClick={() => { setOpen(false); openExternal(HELP_URL); }}><Ic n="help" /> Centre d'aide</button>
          <button onClick={() => { setOpen(false); openIdeas(); }}><Ic n="bulb" /> Boîte à idées</button>
          <button onClick={() => { setOpen(false); openModal('bug'); }}><Ic n="bug" /> Signaler un bug</button>
          <div className="ctx-sep" />
          <small className="menu-label"><Ic n="switch" /> Changer de compte</small>
          {savedAccounts().filter((a) => a.id !== me.id).map((a) => (
            <button key={a.id} className="switch-account" onClick={() => { setOpen(false); void switchAccount(a.id); }}>
              <Avatar user={{ ...a, avatar_url: a.avatar } as any} size={22} noFrame /> {a.display_name || a.username}
            </button>
          ))}
          <button onClick={() => { setOpen(false); void addAccount(); }}><Ic n="userPlus" /> Ajouter un compte</button>
        </div>
        </>)
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Appel entrant

function IncomingCall() {
  const call = useStore((s) => s.incomingCall);
  if (!call) return null;
  // Discussion masquée : on ne montre pas qui appelle, et il faut son code pour répondre.
  const concealed = isConcealed(call.channel_id);
  const caller = getUser(call.from);
  const decline = () => {
    stopRinging();
    gatewaySend('CALL_DECLINE', { channel_id: call.channel_id });
    setS({ incomingCall: null });
  };
  const accept = async (video: boolean) => {
    stopRinging();
    if (isConcealed(call.channel_id)) {
      const code = await uiPrompt('Code des discussions masquées', '', { title: 'Répondre' });
      if (!code || !(await openMasked(code))) { if (code) toast('Code incorrect', 'error'); return; }
    }
    setS({ incomingCall: null });
    navigate({ view: 'home', channelId: call.channel_id });
    await joinVoice(call.channel_id, video);
  };
  return (
    <div className="incoming-call">
      {concealed ? <span className="sec-icon"><Ic n="phone" /></span> : <Avatar user={caller} size={64} />}
      <div className="incoming-who">
        <b translate="no">{concealed ? 'Zouplin' : displayName(caller) || call.username}</b>
        <small>{call.video ? 'Appel vidéo entrant…' : 'Appel entrant…'}</small>
      </div>
      <div className="call-actions">
        <button className="round ok" title="Répondre" onClick={() => void accept(false)}><Ic n="phone" /></button>
        <button className="round ok" title="Répondre en vidéo" onClick={() => void accept(true)}><Ic n="video" /></button>
        <button className="round danger" title="Refuser" onClick={decline}><Ic n="x" /></button>
      </div>
    </div>
  );
}

export { toast };
