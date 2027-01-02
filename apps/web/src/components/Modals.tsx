import { Reports } from './Admin';
import { McAccount, McHost, McInventory, McLink, McSettings, McWhitelist } from './Minecraft';
import { CardBorder, hasBorder } from './CardBorder';
import { BackgroundModal, HandoffModal, VoiceOptionsModal } from './Floor';
import { BugModal, KeysModal } from './Help';
import { HelpTeam } from './Ideas';
import { AutostartAsk } from './Shortcuts';
import { HookLog } from './BotKits';
import { GithubModal } from './Github';
import { EconomyShop } from './Economy';
import { DeckEdit } from './Decks';
import { ShareAutomation } from './AutoGallery';
import { TranslateFix } from './Translations';
import { ExamEdit } from './Exam';
import { FriendPlaytime } from './Playtime';
import { MeetingSettings } from './Meeting';
import { MessageTask } from './MessageTask';
import { SheetHistory } from './Sheet';
import { StickerMaker } from './StickerMaker';
import { FormModal, FormSend } from './Forms';
import { AgendaModal, CalmModal, PosterModal } from './ModTools';
import { DatesNew, LabelModal, PlayersNew } from './Social';
import { DecideModal, ScoreModal, TournamentNew, TournamentsModal } from './Tournaments';
import { StoryNew, StoryOpen, StoryViews } from './Stories';
import { BoardSendModal } from './Activities';
import { PersonSoundsModal } from './PersonSounds';
import { QuizModal } from './QuizModal';
import { CardLive } from './CardStudio';
import { RaidKickModal } from './BotCards';
import { WelcomeModal } from './ServerWelcome';
import { CardModal, CardScan } from './CardView';
import { QrScanModal } from './Devices';
import { joinByCode } from '../lib/join';
import { ChannelFollows, CounterModal, FollowModal, ProposeModal } from './Allies';
import { ApplyModal } from './Applications';
import { MemberRolesModal } from './ServerRoles2';
import { sendMessage } from '../lib/send';
import { BoostModal } from './Boost';
import { DiscordImportModal } from './DiscordImport';
import { ModCases, UserNote } from './Features';
import { GlobalSearch, NudgeModal, ReminderModal, RemindersModal, ServerProfileModal, ShopModal } from './Features';
import { Ic } from './Icon';
import { PauseChatsModal } from './PauseChats';
import { ProfileEffect } from './ProfileEffects';
import { decryptPayload } from '../lib/crypto';
import { useDests, type Dest } from '../lib/dests';
import { canForward, forwardPayload, forwardTo } from '../lib/forward';
import { stopChoose } from '../lib/choose';
import { CapsuleModal } from './Capsules';
import { ExpenseNew } from './Expenses';
import { RepeatModal } from './Repeats';
import { uiConfirm } from '../lib/dialog';
import { ChecklistModal } from './Checklists';
import { EmojiPicker } from './Pickers';
import { ViewOnceViewer } from './ViewOnce';
import { bannerStyle, nameStyle, profileCardStyle } from '../lib/profileStyle';
// Hôte des fenêtres modales : un seul composant choisit la modale à afficher d'après `store.modal`.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { setManualActivity } from '../lib/activity';
import { api, mediaUrl } from '../lib/api';
import { openChannel } from '../lib/open';
import { downloadFile } from '../lib/download';
import { MediaViewer } from './MediaViewer';
import { openExternal } from '../lib/external';
import { renderMarkdown } from '../lib/markdown';
import { buildBody, readableText } from '../lib/send';
import { PollModal } from './Polls';
import { CreateThread, ThreadOptions } from './Discussion';
import { Inbox } from './Inbox';
import { Scheduled, ScheduleModal } from './Scheduled';
import { TranslateModal } from './Translate';
import { openTask } from './Project';
import { NO_CHAT,
  cacheUsers, closeModal, displayName, findChannel, getUser, Message, navigate, openModal, refreshPrivateChannels, refreshServer,
  refreshServerList, S, setS, toast, useStore, EMPTY_OBJ, PERMS, hasPerm, loadMembers } from '../lib/store';
import { FlameCamera } from './Flame';
import { GiveawayModal, LevelsModal, RoleMenuModal, ReportEvidenceModal, TranscriptModal } from './Bots';
import { MemberRoleChips } from './MemberRoles';
import { NotifPrefsModal } from './NotifPrefs';
import { openDm } from './Friends';
import SettingsModal from './Settings';
import ServerSettings, { inviteLink } from './ServerSettings';
import { LoginAlertModal, PauseAdmin } from './Security';
import { MaskedOpenModal, MaskModal } from './Masked';
import { VerifyButton, VerifyModal } from './Verify';
import { isConcealed, withoutMasked } from '../lib/masked';
import { ReviewModal, ReviewsModal } from './Reviews';
import { SeasonModal } from './SeasonModal';
import { AppealModal, isolateMember, ReportCaseModal, ReportModal } from './Moderation';
import { Avatar, Badge, copy, Empty, fmtDate, fmtTime, Modal, UserBadges, PRESENCE_LABEL, StatusEmoji, Toggle } from './ui';
import { AchievementBadge } from './Badges';
import { loc, t } from '../lib/i18n';

export default function ModalHost() {
  const modal = useStore((s) => s.modal);
  if (!modal) return null;
  const p = modal.props ?? {};
  switch (modal.type) {
    case 'profile': return <Profile userId={p.userId} serverId={p.serverId} />;
    case 'settings': return <SettingsModal tab={p.tab} />;
    case 'serverSettings': return <ServerSettings serverId={p.serverId} tab={p.tab} userId={p.userId} />;
    case 'createServer': return <CreateServer />;
    case 'botModal': return <BotModal token={p.token} botId={p.botId} modal={p.modal} />;
    case 'invite': return p.code ? <JoinInvite code={p.code} /> : <CreateInvite serverId={p.serverId} />;
    case 'editChannel': return <EditChannel serverId={p.serverId} channel={p.channel} categoryId={p.categoryId} kind={p.kind} />;
    case 'handoff': return <HandoffModal />;
    case 'background': return <BackgroundModal />;
    case 'voiceOptions': return <VoiceOptionsModal serverId={p.serverId} channel={p.channel} key={p.channel.id} />;
    case 'season': return <SeasonModal serverId={p.serverId} channel={p.channel} key={p.channel.id} />;
    case 'reviews': return <ReviewsModal serverId={p.serverId} />;
    case 'review': return <ReviewModal serverId={p.serverId} />;
    case 'counter': return <CounterModal serverId={p.serverId} channel={p.channel} categoryId={p.categoryId} />;
    case 'follow': return <FollowModal serverId={p.serverId} channelId={p.channelId} />;
    case 'allyPropose': return <ProposeModal serverId={p.serverId} />;
    case 'apply': return <ApplyModal formId={p.formId} via={p.via} key={p.formId} />;
    case 'memberRoles': return <MemberRolesModal serverId={p.serverId} userId={p.userId} />;
    case 'createCategory': return <CreateCategory serverId={p.serverId} />;
    case 'rules': return <Rules serverId={p.serverId} />;
    case 'report': return <ReportModal targetType={p.targetType} targetId={p.targetId} message={p.message} />;
    case 'reportCase': return <ReportCaseModal key={p.id} serverId={p.serverId} id={p.id} />;
    case 'appeal': return <AppealModal key={p.serverId} serverId={p.serverId} />;
    case 'modFile': return <Modal title={`Dossier de ${displayName(p.user)}`}><ModCases serverId={p.serverId} userId={p.user.id} /></Modal>;
    case 'forward': return <ForwardModal message={p.message} messages={p.messages} text={p.text} title={p.title} />;
    case 'capsule': return <CapsuleModal channelId={p.channelId} text={p.text} files={p.files} onSent={p.onSent} />;
    case 'expenseNew': return <ExpenseNew channelId={p.channelId} />;
    case 'repeat': return <RepeatModal serverId={p.serverId} channelId={p.channelId} text={p.text} />;
    case 'nudge': return <NudgeModal message={p.message} />;
    case 'card': return <CardModal key={p.code} code={p.code} />;
    case 'cardScan': return <CardScan />;
    case 'qrScan': return <QrScanModal />;
    case 'cardLive': return <CardLive id={p.id} />;
    case 'welcome': return <WelcomeModal serverId={p.serverId} key={p.serverId} />;
    case 'raidKick': return <RaidKickModal alert={p.alert} />;
    case 'reactions': return <ReactionsModal message={p.message} serverId={p.serverId ?? null} initial={p.emoji} />;
    case 'json': return <JsonView title={p.title} data={p.data} />;
    case 'notifPrefs': return <NotifPrefsModal kind={p.kind} id={p.id} serverId={p.serverId} name={p.name} />;
    case 'messageInfo': return <MessageInfo message={p.message} />;
    case 'image': return <MediaViewer url={p.url} name={p.name} />;
    case 'video': return <MediaViewer url={p.url} name={p.name} kind="video" time={p.time} />;
    case 'bookmarks': return <Bookmarks />;
    case 'flames': return <MyFlames />;
    case 'flameCamera': return <FlameCamera flameId={p.flameId} channelId={p.channelId} />;
    case 'scheduled': return <Scheduled />;
    case 'newGroup': return <NewGroup />;
    case 'groupSettings': return <GroupSettings channelId={p.channelId} />;
    case 'customStatus': return <CustomStatus />;
    case 'activity': return <ActivityModal />;
    case 'notifications': return <Inbox />;
    case 'createThread': return <CreateThread message={p.message} />;
    case 'threadOptions': return <ThreadOptions id={p.id} />;
    case 'checklist': return <ChecklistModal channelId={p.channelId} />;
    case 'viewOnce': return <ViewOnceViewer url={p.url} author={p.author} at={p.at} />;
    case 'poll': return <PollModal channelId={p.channelId} />;
    case 'schedule': return <ScheduleModal channelId={p.channelId} text={p.text} />;
    case 'event': return <EventModal serverId={p.serverId} event={p.event} draft={p.draft} onDone={p.onDone} />;
    case 'label': return <LabelModal key={p.userId} userId={p.userId} />;
    case 'bug': return <BugModal {...p} />;
    case 'keys': return <KeysModal />;
    case 'helpTeam': return <Modal title="Espace de l'équipe" wide><HelpTeam start={p.tab} /></Modal>;
    case 'reports': return <Modal title="Signalements" wide><Reports /></Modal>;
    case 'pauseChats': return <Modal title="Réponses aux pauses"><PauseChatsModal /></Modal>;
    case 'autostart': return <AutostartAsk />;
    case 'economy': return <EconomyShop serverId={p.serverId} />;
    case 'github': return <GithubModal serverId={p.serverId} state={p.state} />;
    case 'mcLink': return <McLink serverId={p.serverId} />;
    case 'mcSettings': return <McSettings serverId={p.serverId} />;
    case 'mcHost': return <McHost serverId={p.serverId} />;
    case 'mcAccount': return <McAccount serverId={p.serverId} />;
    case 'mcWhitelist': return <McWhitelist serverId={p.serverId} />;
    case 'mcInventory': return <McInventory serverId={p.serverId} mc={p.mc} player={p.player} />;
    case 'hookLog': return <HookLog {...p} />;
    case 'sheetHistory': return <SheetHistory {...p} />;
    case 'translateFix': return <TranslateFix />;
    case 'shareAutomation': return <ShareAutomation serverId={p.serverId} rules={p.rules} />;
    case 'exam': return <ExamEdit channelId={p.channelId} decks={p.decks} plan={p.plan} />;
    case 'deckEdit': return <DeckEdit channelId={p.channelId} id={p.id} key={p.id ?? 'new'} />;
    case 'messageTask': return <MessageTask message={p.message} serverId={p.serverId} text={p.text} />;
    case 'stickerMaker': return <StickerMaker serverId={p.serverId} />;
    case 'storyNew': return <StoryNew />;
    case 'storyOpen': return <StoryOpen key={p.userId} userId={p.userId} />;
    case 'storyViews': return <StoryViews />;
    case 'tournaments': return <TournamentsModal serverId={p.serverId} />;
    case 'tournamentNew': return <TournamentNew serverId={p.serverId} channelId={p.channelId} />;
    case 'tournamentScore': return <ScoreModal match={p.match} cup={p.cup} />;
    case 'tournamentMatch': return <DecideModal match={p.match} cup={p.cup} />;
    case 'form': return <FormModal id={p.id} preview={p.preview} />;
    case 'formSend': return <FormSend serverId={p.serverId} form={p.form} />;
    case 'calm': return <CalmModal serverId={p.serverId} />;
    case 'agenda': return <AgendaModal serverId={p.serverId} />;
    case 'poster': return <PosterModal serverId={p.serverId} />;
    case 'players': return <PlayersNew channelId={p.channelId} serverId={p.serverId} />;
    case 'dates': return <DatesNew channelId={p.channelId} />;
    case 'linkWarning': return <LinkWarning url={p.url} verdict={p.verdict} />;
    case 'levels': return <LevelsModal serverId={p.serverId} userId={p.userId} />;
    case 'giveaway': return <GiveawayModal serverId={p.serverId} channelId={p.channelId} />;
    case 'roleMenu': return <RoleMenuModal serverId={p.serverId} />;
    case 'reportEvidence': return <ReportEvidenceModal report={p.report} />;
    case 'transcript': return <TranscriptModal transcript={p.transcript} />;
    case 'translate': return <TranslateModal channelId={p.channelId} name={p.name} />;
    case 'goto': return <GoTo />;
    case 'boost': return <BoostModal serverId={p.serverId} />;
    case 'discordImport': return <DiscordImportModal serverId={p.serverId} guildId={p.guildId} />;
    case 'reminder': return <ReminderModal message={p.message} />;
    case 'reminders': return <RemindersModal />;
    case 'search': return <GlobalSearch serverId={p.serverId} />;
    case 'quizzes': return <QuizModal manage={p.manage} />;
    case 'boardSend': return <BoardSendModal blob={p.blob} name={p.name} />;
    case 'personSounds': return <PersonSoundsModal userId={p.userId} key={p.userId} />;
    case 'verify': return <VerifyModal userId={p.userId} key={p.userId} />;
    case 'mask': return <MaskModal channelId={p.channelId} name={p.name} />;
    case 'maskedOpen': return <MaskedOpenModal />;
    case 'loginAlert': return <LoginAlertModal data={p.data} />;
    case 'pauseAdmin': return <Modal title="Mettre un compte en pause" wide><PauseAdmin user={p.user} /></Modal>;
    case 'shop': return <ShopModal />;
    case 'serverProfile': return <ServerProfileModal serverId={p.serverId} />;
    default: return null;
  }
}

// ------------------------------------------------------------------ Aller à (Ctrl K)

const fold = (t: string) => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

function GoTo() {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const servers = useStore((s) => s.servers);
  const pcs = useStore((s) => s.privateChannels);
  const me = useStore((s) => s.me);
  const listRef = useRef<HTMLDivElement>(null);
  type Item = { key: string; icon: string; name: string; where: string; go: () => void };
  const all: Item[] = [
    ...withoutMasked(pcs).map((c: any): Item => {
      const others = (c.members ?? []).filter((m: any) => m.id !== me?.id);
      if (c.kind === 'self') return { key: 'p' + c.id, icon: 'notebook', name: t('Mon espace'), where: 'Visible par vous seul', go: () => navigate({ view: 'home', channelId: c.id }) };
      const name = c.kind === 'group' ? c.name || others.map(displayName).join(', ') || 'Groupe' : displayName(others[0] ?? c.members?.[0]);
      return { key: 'p' + c.id, icon: c.kind === 'group' ? 'users' : 'at', name, where: c.kind === 'group' ? 'Groupe' : 'Message privé', go: () => navigate({ view: 'home', channelId: c.id }) };
    }),
    ...Object.values(servers).flatMap((sp) => sp.channels
      .filter((c) => c.kind !== 'category' && c.kind !== 'counter')
      .map((c): Item => ({ key: 'c' + c.id, icon: c.kind === 'voice' || c.kind === 'stage' ? 'volume' : c.kind === 'announcement' ? 'megaphone' : c.kind === 'note' ? 'fileText' : c.kind === 'project' ? 'kanban' : c.kind === 'minecraft' ? 'pickaxe' : c.gallery ? 'gallery' : 'hash', name: c.name, where: sp.server.name, go: () => navigate({ view: 'server', serverId: sp.server.id, channelId: c.id }) }))),
  ];
  const words = fold(q).split(/\s+/).filter(Boolean);
  const items = (words.length ? all.filter((i) => { const h = fold(i.name + ' ' + i.where); return words.every((w) => h.includes(w)); }) : all).slice(0, 40);
  const pick = (i?: Item) => { if (!i) return; closeModal(); i.go(); document.dispatchEvent(new CustomEvent('velox:close-nav')); };
  // Les serveurs pas encore ouverts depuis le chargement n'ont pas leurs salons en mémoire.
  useEffect(() => { for (const sv of S().serverList) if (!S().servers[sv.id]) void refreshServer(sv.id).catch(() => {}); }, []);
  useEffect(() => setSel(0), [q]);
  useEffect(() => { listRef.current?.querySelector('.goto-item.sel')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  return (
    <Modal title="Aller à">
      <input
        autoFocus
        className="goto-input"
        placeholder="Salon, serveur ou personne"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(items.length - 1, x + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(items[sel]); }
        }}
      />
      <div className="goto-list" ref={listRef}>
        {items.map((i, n) => (
          <button key={i.key} className={`goto-item ${n === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(n)} onClick={() => pick(i)}>
            <Ic n={i.icon as any} /><span className="goto-name" translate="no">{i.name}</span><small>{i.where}</small>
          </button>
        ))}
        {!items.length && <p className="goto-none">Aucun résultat</p>}
      </div>
      <small className="goto-hint">Flèches pour choisir, Entrée pour ouvrir, Échap pour fermer</small>
    </Modal>
  );
}

// ------------------------------------------------------------------ Profil

function Profile({ userId, serverId: sid }: { userId: number; serverId?: number | null }) {
  // Ouvert depuis un serveur : on montre (et l'on peut gérer) les rôles du membre sur ce serveur.
  const routeServer = useStore((s) => (s.route.view === 'server' ? s.route.serverId : null));
  const serverId = sid ?? routeServer ?? null;
  const isMember = useStore((s) => !!serverId && !!s.members[serverId]?.some((m: any) => m.id === userId));
  const serverName = useStore((s) => (serverId ? s.servers[serverId]?.server?.name : ''));
  const [u0, setU] = useState<any>(getUser(userId));
  const presence = useStore((s) => s.presences[userId]) ?? 'offline';
  const me = useStore((s) => s.me);
  const servers = useStore((s) => s.servers);
  const privateName = useStore((s) => s.privateNames[userId]);
  const [catalog, setCatalog] = useState<any[]>([]);
  useEffect(() => {
    api(`/users/${userId}`).then((x) => { setU(x); cacheUsers([x]); }).catch((e) => toast(e.message, 'error'));
    api('/achievements').then(setCatalog).catch(() => {});
  }, [userId]);
  const sm = useStore((s) => (serverId ? s.members[serverId]?.find((m: any) => m.id === userId) : null)) as any;
  if (!u0) return null;
  // Profil propre à ce serveur : avatar, bannière et bio remplacent ceux du compte.
  const u = sm && (sm.server_avatar_url || sm.server_banner_url || sm.server_bio)
    ? { ...u0, avatar_url: sm.server_avatar_url || u0.avatar_url, banner_url: sm.server_banner_url || u0.banner_url, bio: sm.server_bio || u0.bio }
    : u0;
  const isMe = me?.id === userId;
  const canMod = !!serverId && isMember && !isMe && (hasPerm(serverId, PERMS.KICK_MEMBERS) || hasPerm(serverId, PERMS.BAN_MEMBERS));
  const rel = u.relationship;
  const act = async (fn: () => Promise<any>, msg: string) => {
    try {
      await fn();
      toast(msg);
      setU(await api(`/users/${userId}`));
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const a = u.activity;
  return (
    <Modal border={hasBorder(u.card_border) ? <CardBorder code={u.card_border} /> : undefined}>
      <div className={`profile-card effect-${u.profile_effect ?? 'none'}`} style={profileCardStyle(u)}>
        <ProfileEffect code={u.profile_effect} color={u.accent_color} />
        <div className="pm-banner big" style={bannerStyle(u, mediaUrl)} />
        <div className="pc-head">
          <Avatar user={u} size={96} presence />
          <div className="row">
            {!isMe && rel !== 'blocked' && <button className="primary" onClick={() => { closeModal(); void openDm(userId); }}><Ic n="message" /> Message</button>}
            {!isMe && !rel && <button onClick={() => act(() => api('/me/relationships', { body: { username: u.username } }), 'Demande envoyée')}><Ic n="plus" /> Ajouter</button>}
            {!isMe && rel === 'incoming' && <button className="primary" onClick={() => act(() => api(`/me/relationships/${userId}`, { method: 'PUT' }), 'Demande acceptée')}><Ic n="check" /> Accepter</button>}
            {!isMe && rel === 'outgoing' && <Badge>Demande envoyée</Badge>}
            {!isMe && rel === 'friend' && <Badge color="var(--ok)">Ami</Badge>}
            {isMe && <button onClick={() => openModal('settings', { tab: 'profile' })}><Ic n="edit" /> Modifier</button>}
            {isMe && <button onClick={() => openModal('settings', { tab: 'card' })}><Ic n="idCard" /> Ma carte</button>}
            {isMe && serverId && isMember && <button onClick={() => openModal('serverProfile', { serverId })}><Ic n="user" /> Profil sur ce serveur</button>}
          </div>
        </div>
        <h2><span translate="no" style={nameStyle(u)}>{u.display_name || u.username}</span> {u.bot && <span className="bot-tag">BOT</span>} <UserBadges user={u} /> {(() => {
          // Un seul badge de succès, choisi par la personne dans « Niveaux & succès ».
          const code = u.style?.badge;
          const x = code && u.achievements?.includes(code) ? catalog.find((y) => y.code === code) : null;
          return x ? <span className="feat-badge"><AchievementBadge code={x.code} size={22} title={`${t(x.name)} — ${t(x.description)}`} /></span> : null;
        })()}</h2>
        <small>@{u.username} · {PRESENCE_LABEL[presence]}</small>
        {privateName && <small className="hint">Votre surnom : {privateName}</small>}
        {(u.custom_status_text || u.custom_status_emoji) && <p translate="no"><StatusEmoji value={u.custom_status_emoji} /> {u.custom_status_text}</p>}
        {a && (
          <div className="activity-card">
            <small>{({ playing: 'JOUE À', listening: 'ÉCOUTE', watching: 'REGARDE', velox: 'UTILISE' } as any)[a.type] ?? 'ACTIVITÉ'}</small>
            <b translate="no">{a.name}</b>
            {a.details && <small>{a.details}</small>}
            {a.since && a.type !== 'velox' && <small>{sinceLabel(a.since)}</small>}
          </div>
        )}
        <div className="pm-level"><Ic n="sparkles" /> Niveau {u.level} · {t(u.title)}</div>
        {serverId && isMember && (
          <>
            <h4>Rôles sur {serverName}</h4>
            <MemberRoleChips serverId={serverId} userId={userId} />
          </>
        )}
        {u.bio && <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(u.bio) }} />}
        {u.minecraft?.length > 0 && <small className="pm-mc"><Ic n="pickaxe" /> <span>Minecraft :</span> <b translate="no">{u.minecraft.join(', ')}</b></small>}
        {u.mutual_servers?.length > 0 && (
          <>
            <h4>Serveurs en commun</h4>
            <div className="row wrap">{u.mutual_servers.map((id: number) => servers[id] && <Badge key={id}>{servers[id].server.name}</Badge>)}</div>
          </>
        )}
        {rel === 'friend' && <FriendPlaytime userId={userId} />}
        {!isMe && !u.bot && <VerifyButton userId={userId} />}
        <small className="hint">Membre de Zouplin depuis le {fmtDate(u.created_at)}</small>
        {!isMe && <UserNote userId={userId} />}
        {canMod && (
          <details className="profile-section">
            <summary><Ic n="gavel" /> Dossier de modération</summary>
            <ModCases serverId={serverId!} userId={userId} />
            {servers[serverId!]?.server?.bots?.quarantine && hasPerm(serverId!, PERMS.KICK_MEMBERS) && <button onClick={() => void isolateMember(serverId!, userId, displayName(u))}><Ic n="lock" /> Isoler</button>}
          </details>
        )}
        {!isMe && (
          <div className="row">
            {rel === 'friend' && <button onClick={async () => (await uiConfirm('Retirer cet ami ?')) && act(() => api(`/me/relationships/${userId}`, { method: 'DELETE' }), 'Ami retiré')}>Retirer</button>}
            {rel === 'blocked' ? (
              <button onClick={() => act(() => api(`/me/relationships/${userId}`, { method: 'DELETE' }), 'Utilisateur débloqué')}>Débloquer</button>
            ) : (
              <button className="danger" onClick={async () => (await uiConfirm('Bloquer cet utilisateur ?')) && act(() => api(`/me/relationships/${userId}/block`, { body: {} }), 'Utilisateur bloqué')}><Ic n="alert" /> Bloquer</button>
            )}
            <button onClick={() => openModal('label', { userId })}><Ic n="tag" /> Surnom</button>
            {!u.is_owner && <button onClick={() => openModal('report', { targetType: 'user', targetId: userId })}><Ic n="flag" /> Signaler</button>}
            <span className="grow" />
            {(me?.settings as any)?.devMode && <button className="icon-btn" title="Copier l'identifiant" onClick={() => copy(String(userId))}><Ic n="copy" /></button>}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Serveurs

function CreateServer() {
  const [name, setName] = useState(`Serveur de ${displayName(S().me)}`);
  const [code, setCode] = useState('');
  const [isPublic, setPublic] = useState(false);
  const [templates, setTemplates] = useState<any[]>([]);
  const [tpl, setTpl] = useState<string>('');
  const [busy, setBusy] = useState(false);
  useEffect(() => void api('/server-templates').then(setTemplates).catch(() => {}), []);
  const create = async () => {
    setBusy(true);
    try {
      const sp = await api('/servers', { body: { name, is_public: isPublic, template: tpl || undefined } });
      setS({ servers: { ...S().servers, [sp.server.id]: sp } });
      await refreshServerList();
      closeModal();
      navigate({ view: 'server', serverId: sp.server.id });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const picked = templates.find((t) => t.id === tpl);
  return (
    <Modal title="Créer un serveur">
      <label>Nom du serveur<input autoFocus value={name} maxLength={64} onChange={(e) => setName(e.target.value)} /></label>
      <b>Partir de…</b>
      <div className="tpl-pick">
        <button className={!tpl ? 'active' : ''} onClick={() => setTpl('')}><Ic n="plus" /><b>Vide</b></button>
        {templates.map((t) => (
          <button key={t.id} className={tpl === t.id ? 'active' : ''} onClick={() => setTpl(t.id)} title={t.categories.map((c: any) => `${c.name} : ${c.channels.map((x: any) => x.name).join(', ')}`).join('\n')}>
            <span className="tpl-ic">{t.icon}</span><b>{t.name}</b>
          </button>
        ))}
      </div>
      <small className="hint tpl-desc">{picked ? picked.description : 'Un salon général et un vocal.'}</small>
      <Toggle checked={isPublic} onChange={setPublic} label="Serveur public" hint="Apparaît dans « Découvrir »." />
      <button className="primary full" disabled={!name.trim() || busy} onClick={() => void create()}>{busy ? 'Création…' : 'Créer'}</button>
      <div className="ctx-sep" />
      <form className="row" onSubmit={(e) => { e.preventDefault(); const c = code.trim().replace(/^.*\/invite\//, ''); if (c) openModal('invite', { code: c }); }}>
        <input placeholder="Code ou lien d'invitation" value={code} onChange={(e) => setCode(e.target.value)} />
        <button>Rejoindre</button>
      </form>
      <button className="full subtle-btn" title="Recopie rôles, catégories, salons, permissions, emojis, stickers, sons, icône et bannière avec le bot Zouplin." onClick={() => openModal('discordImport', {})}><Ic n="download" /> Importer un serveur Discord</button>
    </Modal>
  );
}

function CreateInvite({ serverId }: { serverId: number }) {
  const [inv, setInv] = useState<any>(null);
  const [hours, setHours] = useState(168);
  const [maxUses, setMaxUses] = useState(0);
  const create = () =>
    api(`/servers/${serverId}/invites`, { body: { expires_hours: hours || null, max_uses: maxUses || null } }).then(setInv).catch((e) => toast(e.message, 'error'));
  useEffect(() => void create(), []);
  const link = inv ? inviteLink(inv.code) : '';
  return (
    <Modal title="Inviter des amis">
      <div className="row">
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
        <button className="primary" onClick={() => copy(link)}>Copier</button>
      </div>
      <div className="row">
        <label>Expiration
          <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            <option value={1}>1 heure</option><option value={24}>1 jour</option><option value={168}>7 jours</option><option value={720}>30 jours</option><option value={0}>Jamais</option>
          </select>
        </label>
        <label>Utilisations max.
          <select value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))}>
            <option value={0}>Illimité</option><option value={1}>1</option><option value={5}>5</option><option value={10}>10</option><option value={100}>100</option>
          </select>
        </label>
        <button onClick={() => void create()}>Générer</button>
      </div>
      <small className="hint">Code : <span className="mono">{inv?.code}</span></small>
      <button onClick={() => openModal('poster', { serverId })}><Ic n="qrCode" /> Créer une affiche avec un QR code</button>
      <InviteFriends serverId={serverId} />
    </Modal>
  );
}

/** Amis à inviter directement : l'invitation arrive dans leur boîte de réception. */
function InviteFriends({ serverId }: { serverId: number }) {
  const [friends, setFriends] = useState<any[]>([]);
  const [sent, setSent] = useState<number[]>([]);
  useEffect(() => {
    void loadMembers(serverId).catch(() => {}).then(() => api<any[]>('/me/relationships')).then((l) => {
      const inside = new Set((S().members[serverId] ?? []).map((m: any) => m.id));
      setFriends(l.filter((r) => r.status === 'friend' && !inside.has(r.user.id)).map((r) => r.user));
    }).catch(() => {});
  }, [serverId]);
  if (!friends.length) return null;
  const invite = async (id: number) => {
    try {
      await api(`/servers/${serverId}/invite-user`, { body: { user_id: id } });
      setSent((s) => [...s, id]);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <>
      <h4>Envoyer l'invitation à un ami</h4>
      <div className="invite-friends">
        {friends.map((u) => (
          <div key={u.id} className="invite-friend">
            <Avatar user={u} size={32} /> <span translate="no" className="grow">{displayName(u)}</span>
            <button disabled={sent.includes(u.id)} onClick={() => void invite(u.id)}>{sent.includes(u.id) ? 'Invité' : 'Inviter'}</button>
          </div>
        ))}
      </div>
    </>
  );
}

function JoinInvite({ code }: { code: string }) {
  const [inv, setInv] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => void api(`/invites/${encodeURIComponent(code)}`).then(setInv).catch((e) => setErr(e.message)), [code]);
  const join = async () => {
    try {
      await joinByCode(code);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <Modal title="Invitation">
      {err && <div className="form-error">{err}</div>}
      {inv && (
        <div className="invite-preview">
          <div className="sc-icon">{inv.server.icon_url ? <img src={mediaUrl(inv.server.icon_url)} alt="" /> : inv.server.name.slice(0, 2)}</div>
          <h3 translate="no">{inv.server.name}</h3>
          <p translate="no">{inv.server.description}</p>
          <small><Ic n="users" /> {inv.server.member_count} membre(s)</small>
          <button className="primary full" onClick={() => void join()}>Rejoindre le serveur</button>
        </div>
      )}
    </Modal>
  );
}

const SLOWMODES: [number, string][] = [
  [0, 'Désactivé'], [5, '5 secondes'], [10, '10 secondes'], [30, '30 secondes'], [60, '1 minute'], [300, '5 minutes'],
  [900, '15 minutes'], [1800, '30 minutes'], [3600, '1 heure'], [7200, '2 heures'], [21600, '6 heures'],
];

const PASTED = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3)/u;
/** Premier emoji d'un texte collé (« 🎉 fête » → 🎉), ou '' s'il n'y en a pas. */
function firstEmoji(t: string): string {
  const seg = (Intl as any).Segmenter ? [...new (Intl as any).Segmenter('fr', { granularity: 'grapheme' }).segment(t.trim())].map((x: any) => x.segment as string) : [t.trim().slice(0, 8)];
  return seg.find((g) => PASTED.test(g)) ?? '';
}

/** Emoji d'un salon ou d'une étiquette : collé au clavier, ou choisi dans la liste (avec ceux du serveur). */
function EmojiField({ serverId, value, onChange, small }: { serverId: number; value: string; onChange: (e: string) => void; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const paste = (t: string) => {
    const e = firstEmoji(t);
    if (e) onChange(e);
    else toast('Collez un emoji, ou choisissez-en un dans la liste', 'error');
  };
  return (
    <div className={`emoji-field ${small ? 'small' : ''}`}>
      <div className="row">
        <button type="button" className="emoji-slot" title="Choisir un emoji, ou un emoji du serveur" aria-label="Choisir un emoji" aria-expanded={open} onClick={() => setOpen(!open)}>{value ? <StatusEmoji value={value} /> : <Ic n="smile" />}</button>
{/* Champ toujours vide : l'emoji collé (ou tapé avec le clavier) apparaît dans la case d'à côté. */}
        <input className="emoji-paste" aria-label="Coller un emoji" placeholder="Coller un emoji" value="" onChange={(e) => { const x = firstEmoji(e.target.value); if (x) onChange(x); }} onPaste={(e) => { e.preventDefault(); paste(e.clipboardData.getData('text')); }} />
        {value && <button type="button" className="small" onClick={() => onChange('')}>Retirer</button>}
      </div>
      {open && (
        <div className="emoji-slot-picker">
          <EmojiPicker only={serverId} onClose={() => setOpen(false)} onPick={(e) => { onChange(e); setOpen(false); }} />
        </div>
      )}
    </div>
  );
}

/** Étiquettes que les fils de ce salon peuvent porter (forum). */
function ForumTagsEditor({ serverId, channel }: { serverId: number; channel: any }) {
  const [tags, setTags] = useState<any[]>(channel.forum_tags ?? []);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const save = async (next: any[]) => {
    try {
      const r = await api<any[]>(`/servers/${serverId}/channels/${channel.id}/forum-tags`, { method: 'PUT', body: next });
      setTags(r ?? next);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="field">
      <b>Étiquettes des fils</b> <small className="hint">Pour classer et filtrer les fils de ce salon (20 max).</small>
      <div className="tag-row">
        {tags.map((t) => <span key={t.id} className="forum-tag"><StatusEmoji value={t.emoji} /> {t.name} <button className="icon-btn" title="Retirer l'étiquette" onClick={() => void save(tags.filter((x) => x.id !== t.id))}><Ic n="x" /></button></span>)}
      </div>
      <EmojiField small serverId={serverId} value={emoji} onChange={setEmoji} />
      <div className="row">
        <input className="grow" placeholder="Nouvelle étiquette" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} />
        <button disabled={!name.trim() || tags.length >= 20} onClick={() => { void save([...tags, { name: name.trim(), emoji: emoji || null }]); setName(''); setEmoji(''); }}><Ic n="plus" /></button>
      </div>
    </div>
  );
}

/** Salons qui peuvent avoir des dates d'ouverture. */
export const canSeason = (c: any) => !!c && ['text', 'announcement', 'voice', 'stage', 'project', 'sheet', 'cards'].includes(c.kind) && !c.is_ticket && !c.temp_owner && !c.temp_creator;

function EditChannel({ serverId, channel, categoryId, kind }: { serverId: number; channel?: any; categoryId?: number; kind?: string }) {
  const sp = useStore((s) => s.servers[serverId]);
  // Sans « Gérer les salons », seule la création d'une note est proposée (permission « Notes : créer »).
  const onlyNotes = !channel && !hasPerm(serverId, PERMS.MANAGE_CHANNELS);
  const [d, setD] = useState({
    name: channel?.name ?? '', kind: channel?.kind ?? (onlyNotes ? 'note' : kind ?? 'text'), topic: channel?.topic ?? '',
    category_id: channel?.category_id ?? categoryId ?? null,
    slowmode: (channel?.slowmode as number | undefined) ?? 0,
    emoji: (channel?.emoji as string | undefined) ?? '',
    temp_creator: !!channel?.temp_creator,
    date_jump: !!channel?.date_jump,
    gallery: !!channel?.gallery,
    followable: !!channel?.followable,
  });
  const [overwrites, setOverwrites] = useState<Overwrite[]>(() => (channel?.overwrites ?? []) as Overwrite[]);
  const [owDirty, setOwDirty] = useState(false);
  const canPerms = hasPerm(serverId, PERMS.MANAGE_ROLES);
  const roles = (sp?.roles ?? []).filter((r: any) => !r.is_default);
  const save = async () => {
    try {
      let id = channel?.id;
      if (channel) await api(`/servers/${serverId}/channels/${channel.id}`, { method: 'PATCH', body: d });
      else if (d.kind === 'note') id = (await api<any>(`/servers/${serverId}/notes`, { body: { name: d.name, category_id: d.category_id } }))?.id;
      else id = (await api<any>(`/servers/${serverId}/channels`, { body: d }))?.id;
      if (id && owDirty) await api(`/servers/${serverId}/channels/${id}/permissions`, { method: 'PUT', body: overwrites });
      await refreshServer(serverId);
      closeModal();
      if (!channel && id && d.kind === 'note') navigate({ view: 'server', serverId, channelId: id });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title={channel ? (channel.kind === 'note' ? `Modifier la note « ${channel.name} »` : `Modifier #${channel.name}`) : onlyNotes ? 'Créer une note' : 'Créer un salon'}>
      {!channel && !onlyNotes && (
        <div className="kind-pick">
          {([['text', <Ic n="hash" />, 'Textuel', 'Messages, images, GIFs, sondages'], ['voice', <Ic n="volume" />, 'Vocal', 'Voix, vidéo et partage d\'écran'], ['announcement', <Ic n="megaphone" />, 'Annonces', 'Seuls les modérateurs publient'], ['stage', <Ic n="stage" />, 'Scène', 'Conférences : orateurs et public'], ['note', <Ic n="fileText" />, 'Note', 'Document Markdown collaboratif'], ['project', <Ic n="kanban" />, 'Projet', 'Tâches et tableau Kanban'], ['sheet', <Ic n="table" />, 'Tableur', 'Cases et calculs à plusieurs'], ['cards', <Ic n="layers" />, 'Révision', 'Cartes question et réponse'], ['gallery', <Ic n="gallery" />, 'Galerie', 'Photos et vidéos en mosaïque']] as [string, React.ReactNode, string, string][]).map(([k, i, l, h]) => (
            <button key={k} className={(d.gallery ? 'gallery' : d.kind) === k ? 'active' : ''} onClick={() => setD({ ...d, kind: k === 'gallery' ? 'text' : k, gallery: k === 'gallery' })}>
              <span className="big-icon">{i}</span><b>{l}</b><small>{h}</small>
            </button>
          ))}
        </div>
      )}
      <label>{d.kind === 'note' ? 'Titre de la note' : 'Nom du salon'}<input autoFocus value={d.name} maxLength={d.kind === 'note' ? 100 : 64} onChange={(e) => setD({ ...d, name: d.kind === 'voice' || d.kind === 'stage' || d.kind === 'note' ? e.target.value : e.target.value.toLowerCase().replace(/\s+/g, '-') })} /></label>
      {d.kind === 'note' && <p className="hint">Les catégories servent de dossiers. Liez une note à une autre avec [[Titre de la note]].</p>}
      {d.kind === 'voice' && (
        <Toggle checked={d.temp_creator} onChange={(v) => setD({ ...d, temp_creator: v })} label="« Créer un salon »"
          hint="Rejoindre ce salon crée un salon vocal temporaire pour la personne, supprimé dès qu'il est vide." />
      )}
      {channel && (d.kind === 'text' || d.kind === 'announcement') && <ForumTagsEditor serverId={serverId} channel={channel} />}
      {d.kind !== 'voice' && d.kind !== 'stage' && !NO_CHAT.includes(d.kind) && <label>Sujet<input value={d.topic} maxLength={300} onChange={(e) => setD({ ...d, topic: e.target.value })} /></label>}
      <div className="field"><b>Emoji du salon</b><EmojiField serverId={serverId} value={d.emoji} onChange={(e) => setD((x) => ({ ...x, emoji: e }))} /></div>
      {(d.kind === 'text' || d.kind === 'announcement') && (
        <Toggle checked={d.date_jump} onChange={(v) => setD({ ...d, date_jump: v })} label="Calendrier « Aller à une date »"
          hint="Ajoute un bouton calendrier en haut du salon, pour retrouver les messages d'un jour précis." />
      )}
      {channel && d.kind === 'text' && (
        <Toggle checked={d.gallery} onChange={(v) => setD({ ...d, gallery: v })} label="Salon galerie"
          hint="Affiche les photos et vidéos en mosaïque. Chaque message doit en contenir une ; les avis se donnent dans une discussion." />
      )}
      {d.kind === 'announcement' && (
        <Toggle checked={d.followable} onChange={(v) => setD({ ...d, followable: v })} label="Autoriser les autres serveurs à suivre ce salon"
          hint="Ses prochaines annonces seront publiées chez eux. Vous voyez qui le suit et pouvez y mettre fin." />
      )}
      {channel && (d.kind === 'text' || d.kind === 'announcement') && <ChannelFollows channelId={channel.id} />}
      {d.kind !== 'voice' && !NO_CHAT.includes(d.kind) && (
        <label>Mode lent
          <select value={d.slowmode} onChange={(e) => setD({ ...d, slowmode: Number(e.target.value) })}>
            {SLOWMODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <span className="hint">Délai minimal entre deux messages d'un même membre. L'équipe de modération n'est pas concernée.</span>
        </label>
      )}
      {channel && (d.kind === 'voice' || d.kind === 'stage') && !channel.temp_owner && <MeetingSettings serverId={serverId} channelId={channel.id} />}
      {channel && d.kind === 'voice' && !d.temp_creator && !channel.temp_owner && <div className="vx-line"><Ic n="door" /><span><b>Voix prioritaire et salle d'attente</b><small>Baisser les autres voix quand un rôle parle, ou accepter chaque entrée.</small></span><button onClick={() => openModal('voiceOptions', { serverId, channel })}>Régler</button></div>}
      {canSeason(channel) && <div className="vx-line"><Ic n="calendar" /><span><b>Dates d'ouverture</b><small>Salon ouvert seulement une partie de l'année, par exemple à Noël.</small></span><button onClick={() => openModal('season', { serverId, channel })}>Choisir</button></div>}
      {canPerms && <ChannelPermissions serverId={serverId} kind={d.kind} value={overwrites} onChange={(o) => { setOverwrites(o); setOwDirty(true); }} />}
      <label>{d.kind === 'note' ? 'Dossier (catégorie)' : 'Catégorie'}
        <select value={d.category_id ?? ''} onChange={(e) => setD({ ...d, category_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Aucune</option>
          {sp?.categories.map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <div className="row">
        <button className="primary" disabled={!d.name.trim()} onClick={() => void save()}>{channel ? 'Enregistrer' : 'Créer'}</button>
        {channel && (
          <button className="danger" onClick={async () => {
            if (!(await uiConfirm(`Supprimer #${channel.name} et ${channel.kind === 'project' ? 'toutes ses tâches' : channel.kind === 'sheet' ? 'tout le tableau' : channel.kind === 'cards' ? 'tous ses paquets' : channel.kind === 'note' ? 'son contenu' : channel.kind === 'minecraft' ? 'le panneau (le lien avec le serveur Minecraft est gardé)' : 'tous ses messages'} ?`))) return;
            await api(`/servers/${serverId}/channels/${channel.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
            await refreshServer(serverId);
            closeModal();
            navigate({ view: 'server', serverId });
          }}>Supprimer le salon</button>
        )}
      </div>
    </Modal>
  );
}

type Overwrite = { kind: 'role' | 'user'; target_id: number; allow: number; deny: number };

const P = PERMS;
const CH_PERMS: { title: string; voice?: boolean; text?: boolean; note?: boolean; project?: boolean; items: [number, string, string][] }[] = [
  { title: 'Permissions générales du salon', items: [
    [P.VIEW_CHANNELS, 'Voir le salon', 'Permet de voir ce salon. Refusé pour @everyone : le salon devient privé.'],
    [P.MANAGE_CHANNELS, 'Gérer le salon', 'Changer le nom, le sujet et les réglages du salon, ou le supprimer.'],
    [P.MANAGE_ROLES, 'Gérer les permissions', 'Changer les permissions de ce salon.'],
  ] },
  { title: 'Permissions des membres', items: [[P.CREATE_INVITES, 'Créer une invitation', 'Inviter de nouvelles personnes sur le serveur.']] },
  { title: 'Salon de notes', note: true, items: [
    [P.EDIT_NOTES, 'Modifier', 'Changer le contenu, le titre, la description et les tags de la note.'],
    [P.COMMENT_NOTES, 'Commenter', 'Ajouter des commentaires sans toucher au contenu.'],
    [P.DELETE_NOTES, 'Supprimer', 'Supprimer la note.'],
    [P.MANAGE_NOTES, 'Gérer', 'Déplacer la note, gérer ses tags et les commentaires des autres.'],
  ] },
  { title: 'Salon de projet', project: true, items: [
    [P.CREATE_TASKS, 'Créer des tâches', 'Ajouter des tâches et modifier les siennes.'],
    [P.EDIT_TASKS, 'Modifier les tâches', 'Modifier et déplacer toutes les tâches. Un responsable peut toujours modifier la sienne.'],
    [P.MANAGE_PROJECTS, 'Gérer le projet', 'Gérer les colonnes et supprimer les tâches des autres.'],
  ] },
  { title: 'Salon textuel', text: true, items: [
    [P.SEND_MESSAGES, 'Envoyer des messages', 'Écrire dans ce salon et dans ses fils.'],
    [P.CREATE_THREADS, 'Créer des fils', 'Ouvrir un fil de discussion sur un message.'],
    [P.ATTACH_FILES, 'Joindre des fichiers', 'Envoyer des fichiers, médias et messages vocaux.'],
    [P.ADD_REACTIONS, 'Ajouter des réactions', 'Réagir aux messages avec des emojis.'],
    [P.MENTION_EVERYONE, 'Mentionner @everyone et @here', 'Notifier tous les membres (ou ceux en ligne) du salon.'],
    [P.MANAGE_MESSAGES, 'Gérer les messages', "Supprimer les messages des autres et retirer leurs réactions."],
    [P.PIN_MESSAGES, 'Épingler les messages', 'Épingler ou désépingler n\'importe quel message.'],
  ] },
  { title: 'Salon vocal', voice: true, items: [
    [P.CONNECT, 'Se connecter', 'Rejoindre ce salon vocal.'],
    [P.SPEAK, 'Parler', 'Parler dans ce salon vocal.'],
    [P.VIDEO, 'Vidéo et partage d\'écran', 'Activer la caméra ou partager son écran.'],
  ] },
];

/** Dérogations de permissions du salon : @everyone, rôles et membres ; chaque permission refusée, héritée ou autorisée. */
function ChannelPermissions({ serverId, kind, value, onChange }: { serverId: number; kind: string; value: Overwrite[]; onChange: (o: Overwrite[]) => void }) {
  const sp = useStore((s) => s.servers[serverId]);
  const members = useStore((s) => s.members[serverId]);
  const roles = (sp?.roles ?? []) as any[];
  const everyone = roles.find((r) => r.is_default);
  const [sel, setSel] = useState<{ kind: 'role' | 'user'; id: number } | null>(everyone ? { kind: 'role', id: everyone.id } : null);
  const [adding, setAdding] = useState<'role' | 'user' | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    if (!S().members[serverId]) void loadMembers(serverId).catch(() => {});
  }, [serverId]);
  const find = (k: 'role' | 'user', id: number) => value.find((o) => o.kind === k && o.target_id === id);
  const upsert = (k: 'role' | 'user', id: number, f: (o: Overwrite) => Overwrite) => {
    const cur = find(k, id) ?? { kind: k, target_id: id, allow: 0, deny: 0 };
    const next = f(cur);
    const rest = value.filter((o) => !(o.kind === k && o.target_id === id));
    onChange([...rest, next]);
  };
  const setBit = (bit: number, v: 'deny' | 'inherit' | 'allow') => {
    if (!sel) return;
    upsert(sel.kind, sel.id, (o) => ({ ...o, allow: v === 'allow' ? o.allow | bit : o.allow & ~bit, deny: v === 'deny' ? o.deny | bit : o.deny & ~bit }));
  };
  const remove = (k: 'role' | 'user', id: number) => {
    onChange(value.filter((o) => !(o.kind === k && o.target_id === id)));
    if (sel?.kind === k && sel.id === id) setSel(everyone ? { kind: 'role', id: everyone.id } : null);
  };
  const isPrivate = !!everyone && ((find('role', everyone.id)?.deny ?? 0) & P.VIEW_CHANNELS) !== 0;
  const roleTargets = roles.filter((r) => r.is_default || find('role', r.id));
  const userTargets = value.filter((o) => o.kind === 'user').map((o) => o.target_id);
  const cur = sel ? find(sel.kind, sel.id) : undefined;
  const label = (k: 'role' | 'user', id: number) => {
    if (k === 'role') return roles.find((r) => r.id === id)?.name ?? 'Rôle';
    const u = getUser(id);
    return u ? displayName(u) : 'Membre ' + id;
  };
  const t = q.trim().toLowerCase();
  const candRoles = roles.filter((r) => !r.is_default && !find('role', r.id) && r.name.toLowerCase().includes(t));
  const candUsers = (members ?? []).filter((m: any) => !find('user', m.id) && `${m.username} ${m.display_name ?? ''} ${m.nickname ?? ''}`.toLowerCase().includes(t)).slice(0, 8);
  const sections = CH_PERMS.filter((sec) => {
    const own = sec.note ? 'note' : sec.project ? 'project' : sec.voice ? 'voice' : sec.text ? 'text' : null;
    return !own || own === (kind === 'stage' ? 'voice' : kind === 'note' || kind === 'project' || kind === 'voice' ? kind : 'text');
  });
  return (
    <div className="field chan-perms">
      <span className="field-label"><Ic n="lock" /> Permissions du salon</span>
      <label className="perm-private">
        <span><b>Salon privé</b><small>Seuls les rôles et membres ajoutés ci-dessous avec « Voir le salon » y ont accès.</small></span>
        <input type="checkbox" className="switch" checked={isPrivate} disabled={!everyone}
          onChange={(e) => everyone && upsert('role', everyone.id, (o) => ({ ...o, deny: e.target.checked ? o.deny | P.VIEW_CHANNELS : o.deny & ~P.VIEW_CHANNELS, allow: o.allow & ~P.VIEW_CHANNELS }))} />
      </label>
      <div className="perm-layout">
        <div className="perm-targets">
          <div className="bot-sub">Rôles</div>
          {roleTargets.map((r) => (
            <div key={'r' + r.id} className={`perm-target ${sel?.kind === 'role' && sel.id === r.id ? 'active' : ''}`} onClick={() => setSel({ kind: 'role', id: r.id })}>
              <span translate="no" style={r.color ? { color: r.color } : undefined}>{r.name}</span>
              {!r.is_default && <button type="button" className="icon-btn" title="Retirer" onClick={(e) => { e.stopPropagation(); remove('role', r.id); }}><Ic n="x" /></button>}
            </div>
          ))}
          {userTargets.length > 0 && <div className="bot-sub">Membres</div>}
          {userTargets.map((id) => (
            <div key={'u' + id} className={`perm-target ${sel?.kind === 'user' && sel.id === id ? 'active' : ''}`} onClick={() => setSel({ kind: 'user', id })}>
              <Avatar user={getUser(id)} size={20} /><span>{label('user', id)}</span>
              <button type="button" className="icon-btn" title="Retirer" onClick={(e) => { e.stopPropagation(); remove('user', id); }}><Ic n="x" /></button>
            </div>
          ))}
          <div className="perm-add">
            <button type="button" className="small" onClick={() => { setAdding(adding === 'role' ? null : 'role'); setQ(''); }}><Ic n="plus" /> Ajouter un rôle</button>
            <button type="button" className="small" onClick={() => { setAdding(adding === 'user' ? null : 'user'); setQ(''); }}><Ic n="plus" /> Ajouter un membre</button>
          </div>
          {adding && (
            <div className="perm-pick">
              <input className="full" autoFocus placeholder={adding === 'role' ? 'Rechercher un rôle' : 'Rechercher un membre'} value={q} onChange={(e) => setQ(e.target.value)} />
              {(adding === 'role' ? candRoles : candUsers).map((x: any) => (
                <button type="button" key={x.id} className="perm-target" onClick={() => { upsert(adding, x.id, (o) => o); setSel({ kind: adding, id: x.id }); setAdding(null); }}>
                  {adding === 'user' && <Avatar user={x} size={20} />}
                  <span style={adding === 'role' && x.color ? { color: x.color } : undefined}>{adding === 'role' ? x.name : displayName(x)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {sel && (
          <div className="perm-list">
            <div className="perm-list-head">{sel.kind === 'role' ? '' : '@'}{label(sel.kind, sel.id)}</div>
            {sections.map((sec) => (
              <div key={sec.title} className="perm-section">
                <div className="bot-sub">{sec.title}</div>
                {sec.items.map(([bit, name, hint]) => {
                  const v = (cur?.deny ?? 0) & bit ? 'deny' : (cur?.allow ?? 0) & bit ? 'allow' : 'inherit';
                  return (
                    <div key={bit} className="perm-row">
                      <span><b translate="no">{name}</b><small>{hint}</small></span>
                      <span className="access-seg tri">
                        <button type="button" className={v === 'deny' ? 'on deny' : ''} onClick={() => setBit(bit, 'deny')} title="Refuser"><Ic n="ban" /></button>
                        <button type="button" className={v === 'inherit' ? 'on' : ''} onClick={() => setBit(bit, 'inherit')} title="Hériter">/</button>
                        <button type="button" className={v === 'allow' ? 'on allow' : ''} onClick={() => setBit(bit, 'allow')} title="Autoriser"><Ic n="check" /></button>
                      </span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      <span className="hint">⊘ refusé · / hérité des rôles du serveur · ✓ autorisé. Ordre : @everyone, puis les rôles du membre, puis le membre lui-même (le plus précis l'emporte). Le propriétaire et les administrateurs ont toujours tout.</span>
    </div>
  );
}

function CreateCategory({ serverId }: { serverId: number }) {
  const [name, setName] = useState('');
  return (
    <Modal title="Créer une catégorie">
      <form className="col" onSubmit={async (e) => {
        e.preventDefault();
        await api(`/servers/${serverId}/categories`, { body: { name } }).catch((er) => toast(er.message, 'error'));
        await refreshServer(serverId);
        closeModal();
      }}>
        <input autoFocus placeholder="Nom de la catégorie" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={!name.trim()}>Créer</button>
      </form>
    </Modal>
  );
}

function Rules({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  if (!sp) return null;
  const accepted = !!sp.me?.rules_accepted_at || !!sp.me?.rules_accepted;
  return (
    <Modal title={`Règles — ${sp.server.name}`}>
      <div className="msg-content rules" dangerouslySetInnerHTML={{ __html: renderMarkdown(sp.server.rules || 'Aucune règle définie.') }} />
      {!accepted && (
        <button className="primary full" onClick={async () => {
          try {
            await api(`/servers/${serverId}/accept-rules`, { body: {} });
            await refreshServer(serverId);
            closeModal();
            toast('Règles acceptées — bienvenue !');
          } catch (e: any) {
            toast(e.message, 'error');
          }
        }}><Ic n="check" /> J'ai lu et j'accepte les règles</button>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Transfert d'un message

/** Transfère un message, ou envoie un texte tout prêt (lien de sa carte de profil). */
function ForwardModal({ message, messages, text, title }: { message?: Message; /** Plusieurs messages, dans leur ordre. */ messages?: Message[]; text?: string; title?: string }) {
  const [q, setQ] = useState('');
  const [sent, setSent] = useState<Record<number, 'busy' | 'done'>>({});
  const dests = useDests();
  const prepared = useRef<Promise<any> | null>(null);
  useEffect(() => {
    if (message) prepared.current = forwardPayload(message).catch((e) => {
      toast('Impossible de préparer ce message : ' + e.message, 'error');
      return null;
    });
  }, []);
  const t = q.trim().toLowerCase();
  const list = t ? dests.filter((d) => (d.label + ' ' + d.sub).toLowerCase().includes(t)) : dests;
  // Déjà arrivés dans chaque conversation : un nouvel essai reprend là où l'envoi s'est arrêté.
  const passed = useRef<Record<number, number>>({});
  const many = useRef((messages ?? []).filter(canForward));
  const sendMany = async (id: number) => {
    const list = many.current;
    if (!list.length) throw new Error('Ces messages ne peuvent pas être transférés');
    for (let i = passed.current[id] ?? 0; i < list.length; i++) {
      // Un message par seconde au-delà de cinq : le serveur refuse les envois trop rapides.
      if (i && list.length > 5) await new Promise((r) => setTimeout(r, 1000));
      await forwardTo(list[i], id, await forwardPayload(list[i]));
      passed.current[id] = i + 1;
    }
    stopChoose();
    const left = messages!.length - list.length;
    if (left) toast(left > 1 ? `${left} messages ne peuvent pas être transférés` : '1 message ne peut pas être transféré');
  };
  const send = async (d: Dest) => {
    setSent((x) => ({ ...x, [d.id]: 'busy' }));
    try {
      if (messages) await sendMany(d.id);
      else if (!message) await sendMessage(d.id, { text: text ?? '' });
      else {
        const p = await prepared.current;
        if (!p) throw new Error('Message illisible');
        await forwardTo(message, d.id, p);
      }
      setSent((x) => ({ ...x, [d.id]: 'done' }));
    } catch (e: any) {
      setSent((x) => { const n = { ...x }; delete n[d.id]; return n; });
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title={title ?? 'Transférer le message'}>
      <input className="full" autoFocus placeholder="Rechercher une personne, un groupe ou un salon" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="forward-list">
        {!list.length && <p className="hint">Aucune conversation où vous pouvez écrire.</p>}
        {list.map((d) => (
          <div key={d.id} className="forward-row">
            {d.avatar ? <Avatar user={d.avatar} size={32} /> : <span className="forward-icon"><Ic n={d.icon} /></span>}
            <div className="row-info">
              <b>{d.icon === 'hash' ? '#' : ''}{d.label}</b>
              <small>{d.sub}</small>
            </div>
            <button className={sent[d.id] === 'done' ? '' : 'primary'} disabled={!!sent[d.id]} onClick={() => void send(d)}>
              {sent[d.id] === 'done' ? <><Ic n="check" /> Envoyé</> : sent[d.id] === 'busy' ? 'Envoi…' : 'Envoyer'}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

type ReactionGroup = { emoji: string; users: any[] };

/** Qui a réagi avec quoi ; la modération (« Gérer les messages ») peut retirer une réaction. */
function ReactionsModal({ message, serverId, initial }: { message: Message; serverId: number | null; initial?: string }) {
  const [groups, setGroups] = useState<ReactionGroup[] | null>(null);
  const [tab, setTab] = useState<string | undefined>(initial);
  const me = useStore((s) => s.me);
  // Rechargée quand une réaction arrive ou part pendant que la fenêtre est ouverte.
  const live = useStore((s) => s.messages[message.channel_id]?.find((x) => x.id === message.id)?.reactions);
  const canModerate = !!serverId && hasPerm(serverId, PERMS.MANAGE_MESSAGES, message.channel_id);
  const base = `/channels/${message.channel_id}/messages/${message.id}/reactions`;
  useEffect(() => {
    api<ReactionGroup[]>(base)
      .then((g) => setGroups(g))
      .catch((e) => toast(e.message, 'error'));
  }, [JSON.stringify(live ?? null)]);
  const current = groups?.find((g) => g.emoji === tab) ?? groups?.[0];
  const show = (e: string) => (e.startsWith('<:') ? <span dangerouslySetInnerHTML={{ __html: renderMarkdown(e) }} /> : e);
  const remove = async (emoji: string, user: any) => {
    const mine = user.id === me?.id;
    if (!mine && !(await uiConfirm(`Retirer la réaction de ${displayName(user)} ?`, { danger: true, ok: 'Retirer' }))) return;
    try {
      await api(`${base}/${encodeURIComponent(emoji)}/${user.id}`, { method: 'DELETE' });
      setGroups((gs) => (gs ?? []).map((g) => (g.emoji === emoji ? { ...g, users: g.users.filter((u) => u.id !== user.id) } : g)).filter((g) => g.users.length));
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Réactions">
      {!groups ? (
        <p className="hint">Chargement…</p>
      ) : !groups.length ? (
        <p className="hint">Aucune réaction.</p>
      ) : (
        <div className="reactions-view">
          <div className="reactions-tabs">
            {groups.map((g) => (
              <button key={g.emoji} className={g.emoji === current?.emoji ? 'active' : ''} onClick={() => setTab(g.emoji)}>
                {show(g.emoji)} <span>{g.users.length}</span>
              </button>
            ))}
          </div>
          <div className="reactions-users">
            {current?.users.map((u) => (
              <div key={u.id} className="forward-row">
                <Avatar user={u} size={32} />
                <div className="row-info">
                  <b translate="no">{displayName(u)}</b>
                  <small translate="no">@{u.username}</small>
                </div>
                {(canModerate || u.id === me?.id) && (
                  <button className="icon-btn" title={u.id === me?.id ? 'Retirer ma réaction' : 'Retirer cette réaction'} onClick={() => void remove(current.emoji, u)}>
                    <Ic n="x" />
                  </button>
                )}
              </div>
            ))}
          </div>
          {canModerate && <p className="hint small">Vous pouvez retirer les réactions inappropriées (permission « Gérer les messages »).</p>}
        </div>
      )}
    </Modal>
  );
}

function JsonView({ title, data }: { title: string; data: any }) {
  const text = JSON.stringify(data, (k, v) => (/(token|secret|private|password|key_enc)/i.test(k) ? '[masqué]' : v), 2);
  return (
    <Modal title={title} wide footer={<button onClick={() => copy(text)}><Ic n="copy" /> Copier</button>}>
      <pre className="dt-pre">{text}</pre>
    </Modal>
  );
}

function MessageInfo({ message: m }: { message: Message }) {
  const receipts = useStore((s) => s.readReceipts[m.channel_id] ?? EMPTY_OBJ);
  const readers = Object.entries(receipts).filter(([uid, mid]) => Number(uid) !== m.author_id && mid >= m.id).map(([uid]) => getUser(Number(uid)));
  return (
    <Modal title="Informations sur le message">
      <dl>
        <dt>Identifiant</dt><dd className="mono">{m.id}</dd>
        <dt>Auteur</dt><dd translate="no">{displayName(m.author)}</dd>
        <dt>Envoyé</dt><dd>{new Date(m.created_at).toLocaleString(loc())}</dd>
        {m.edited_at && <><dt>Modifié</dt><dd>{new Date(m.edited_at).toLocaleString(loc())}</dd></>}
        {m.expires_at && <><dt>Suppression programmée</dt><dd>{new Date(m.expires_at).toLocaleString(loc())}</dd></>}
        <dt>Chiffrement</dt><dd>{m.encrypted ? 'De bout en bout (AES-256-GCM + ECDH P-256)' : 'Transport (TLS)'}</dd>
        <dt>Pièces jointes</dt><dd>{m.attachments.length}</dd>
      </dl>
      <h4>Lu par</h4>
      {readers.length ? readers.map((u) => <div key={u?.id} className="row"><Avatar user={u} size={20} /> {displayName(u)}</div>) : <p className="hint">Personne pour le moment.</p>}
    </Modal>
  );
}

// ------------------------------------------------------------------ Listes personnelles

function goToMessage(channelId: number, serverId?: number | null) {
  void openChannel(channelId, serverId);
}

function BookmarkItem({ m }: { m: any }) {
  const [text, setText] = useState('');
  useEffect(() => void readableText(m).then(setText), [m.id]);
  return (
    <div className="mini-msg" onClick={() => goToMessage(m.channel.id, m.channel.server_id)}>
      <div className="mini-head">
        <Avatar user={m.author} size={20} /> <b translate="no">{displayName(m.author)}</b>
        <small>{m.channel.kind === 'dm' ? 'Message privé' : m.channel.name ? `#${m.channel.name}` : 'Groupe'}</small>
        <time>{fmtTime(m.created_at)}</time>
      </div>
      <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(text || 'Pièce jointe') }} />
      {m.bookmark_note && <small className="hint"><Ic n="sticker" /> {m.bookmark_note}</small>}
      <button className="icon-btn danger" onClick={async (e) => { e.stopPropagation(); await api(`/me/bookmarks/${m.id}`, { method: 'DELETE' }); window.dispatchEvent(new CustomEvent('velox:bookmarks')); }}><Ic n="trash" /></button>
    </div>
  );
}

function Bookmarks() {
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => {
    const load = () => api('/me/bookmarks').then((l) => { cacheUsers(l.map((m: any) => m.author)); setList(l.filter((m: any) => !isConcealed(m.channel?.id))); }).catch(() => setList([]));
    void load();
    window.addEventListener('velox:bookmarks', load);
    return () => window.removeEventListener('velox:bookmarks', load);
  }, []);
  return (
    <Modal title="Messages enregistrés" wide>
      {list && !list.length && <Empty icon={<Ic n="bookmark" />} title="Aucun message enregistré">Clic droit sur un message → « Enregistrer ».</Empty>}
      {list?.map((m) => <BookmarkItem key={m.id} m={m} />)}
    </Modal>
  );
}

function MyFlames() {
  const [list, setList] = useState<any[] | null>(null);
  const pcs = useStore((s) => s.privateChannels);
  const me = useStore((s) => s.me);
  useEffect(() => void api('/me/flames').then((l: any[]) => setList(l.filter((f) => !isConcealed(f.channel_id)))).catch(() => setList([])), []);
  const label = (cid: number) => {
    const pc = pcs.find((c) => c.id === cid);
    if (!pc) return 'Conversation';
    if (pc.name) return pc.name;
    return pc.members.filter((m: any) => m.id !== me?.id).map((m: any) => displayName(m)).join(', ');
  };
  return (
    <Modal title="Mes flammes">
      {list && !list.length && <Empty icon={<Ic n="flame" />} title="Aucune flamme">Ouvrez une conversation privée puis le panneau 🔥 pour en lancer une.</Empty>}
      {list?.map((f) => (
        <div key={f.id} className="friend-row" onClick={() => { goToMessage(f.channel_id); setS({ rightPanel: 'flame' }); }}>
          <span className="big-icon">{f.status === 'active' ? <Ic n="flame" /> : f.status === 'lost' ? '💀' : <Ic n="clock" />}</span>
          <div className="row-info">
            <b>{label(f.channel_id)}</b>
            <small>{f.count} jour(s) · record {f.best} · {f.status === 'active' ? (f.submitted_today ? 'photo du jour envoyée' : 'photo du jour à envoyer avant 23h59') : f.status === 'pending' ? 'en attente d\'acceptation' : 'éteinte'}</small>
          </div>
        </div>
      ))}
    </Modal>
  );
}

/** Texte d'un message programmé, déchiffré sur l'appareil s'il est chiffré de bout en bout. */
// ------------------------------------------------------------------ Groupes

function UserPicker({ selected, onChange, exclude = [] }: { selected: any[]; onChange: (l: any[]) => void; exclude?: number[] }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<any[]>([]);
  const [friends, setFriends] = useState<any[]>([]);
  useEffect(() => void api('/me/relationships').then((l) => setFriends(l.filter((r: any) => r.status === 'friend').map((r: any) => r.user))).catch(() => {}), []);
  useEffect(() => {
    if (q.trim().length < 2) return setRes([]);
    const t = setTimeout(() => api(`/users/search?q=${encodeURIComponent(q.trim())}`).then(setRes).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q]);
  const list = (q.trim().length >= 2 ? res : friends).filter((u) => !exclude.includes(u.id) && u.id !== S().me?.id);
  const toggle = (u: any) => onChange(selected.some((x) => x.id === u.id) ? selected.filter((x) => x.id !== u.id) : [...selected, u]);
  return (
    <div className="col">
      <div className="chips">
        {selected.map((u) => <span translate="no" key={u.id} className="chip" onClick={() => toggle(u)}>{displayName(u)} ✕</span>)}
        <input autoComplete="off" placeholder="Rechercher un ami ou un pseudo" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="pick-list">
        {list.map((u) => (
          <label key={u.id} className="friend-row">
            <input type="checkbox" checked={selected.some((x) => x.id === u.id)} onChange={() => toggle(u)} />
            <Avatar user={u} size={26} /> {displayName(u)} <small translate="no" className="hint">@{u.username}</small>
          </label>
        ))}
        {!list.length && <p className="hint">Aucun résultat.</p>}
      </div>
    </div>
  );
}

function NewGroup() {
  const [sel, setSel] = useState<any[]>([]);
  const [name, setName] = useState('');
  const create = async () => {
    try {
      const c = sel.length === 1 && !name
        ? await api('/channels/dm', { body: { user_id: sel[0].id } })
        : await api('/channels/groups', { body: { name, member_ids: sel.map((u) => u.id) } });
      await refreshPrivateChannels();
      closeModal();
      navigate({ view: 'home', channelId: c.id });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Nouvelle conversation">
      <input placeholder="Nom du groupe (facultatif)" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
      <UserPicker selected={sel} onChange={setSel} />
      <small className="hint"><Ic n="lock" /> Les groupes sont chiffrés de bout en bout (jusqu'à 25 membres).</small>
      <button className="primary full" disabled={!sel.length} onClick={() => void create()}>{sel.length > 1 || name ? 'Créer le groupe' : 'Ouvrir la conversation'}</button>
    </Modal>
  );
}

function GroupSettings({ channelId }: { channelId: number }) {
  const pc = useStore((s) => s.privateChannels.find((c) => c.id === channelId));
  const me = useStore((s) => s.me);
  const [name, setName] = useState(pc?.name ?? '');
  const [add, setAdd] = useState<any[]>([]);
  if (!pc) return null;
  const isOwner = pc.owner_id === me?.id;
  const run = async (fn: () => Promise<any>) => {
    try {
      await fn();
      await refreshPrivateChannels();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Paramètres du groupe">
      {pc.kind === 'group' && (
        <div className="row">
          <input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} placeholder="Nom du groupe" />
          <button onClick={() => run(() => api(`/channels/${channelId}`, { method: 'PATCH', body: { name } }))}>Renommer</button>
        </div>
      )}
      <h4>Membres ({pc.members.length})</h4>
      {pc.members.map((m: any) => (
        <div key={m.id} className="friend-row">
          <Avatar user={m} size={26} /> <span className="grow">{displayName(m)} {pc.owner_id === m.id && <Ic n="crown" />}</span>
          {pc.kind === 'group' && isOwner && m.id !== me?.id && <button className="icon-btn danger" onClick={() => run(() => api(`/channels/${channelId}/members/${m.id}`, { method: 'DELETE' }))}><Ic n="x" /></button>}
        </div>
      ))}
      {pc.kind === 'group' && (
        <>
          <h4>Ajouter des membres</h4>
          <p className="hint">Les nouveaux membres ne pourront pas lire les messages chiffrés envoyés avant leur arrivée.</p>
          <UserPicker selected={add} onChange={setAdd} exclude={pc.members.map((m: any) => m.id)} />
          <button className="primary" disabled={!add.length} onClick={() => run(async () => { for (const u of add) await api(`/channels/${channelId}/members`, { body: { user_id: u.id } }); setAdd([]); })}>Ajouter</button>
          <div className="ctx-sep" />
          <button className="danger" onClick={async () => (await uiConfirm('Quitter ce groupe ?')) && run(async () => {
            await api(`/channels/${channelId}/members/${me!.id}`, { method: 'DELETE' });
            closeModal();
            navigate({ view: 'home' });
          })}>Quitter le groupe</button>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Statut & activité

function CustomStatus() {
  const me = useStore((s) => s.me)!;
  const [emoji, setEmoji] = useState(me.custom_status_emoji ?? '');
  const [text, setText] = useState(me.custom_status_text ?? '');
  const [minutes, setMinutes] = useState<number | null>(null);
  const [pick, setPick] = useState(false);
  const save = async (clear = false) => {
    try {
      const u = await api('/me/status', { method: 'PUT', body: clear ? { clear_custom: true } : { custom_status_text: text, custom_status_emoji: emoji, custom_status_minutes: minutes } });
      setS({ me: { ...S().me!, ...u } });
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Statut personnalisé">
      {/* L'emoji se choisit dans le sélecteur : emojis classiques et emojis de vos serveurs. */}
      <div className="row">
        <button type="button" className="emoji-slot" title={emoji ? "Changer l'emoji" : 'Choisir un emoji'} onClick={() => setPick(!pick)}>
          {emoji ? <StatusEmoji value={emoji} /> : <Ic n="smile" />}
        </button>
        <input className="grow" autoFocus value={text} maxLength={128} placeholder="Quoi de neuf ?" onChange={(e) => setText(e.target.value)} />
        {emoji && <button type="button" className="small" onClick={() => setEmoji('')}>Retirer l'emoji</button>}
      </div>
      {pick && (
        <div className="emoji-slot-picker">
          <EmojiPicker onClose={() => setPick(false)} onPick={(e) => { if (!e.startsWith(':')) setEmoji(e); setPick(false); }} />
        </div>
      )}
      <label>Effacer après
        <select value={minutes ?? ''} onChange={(e) => setMinutes(e.target.value ? Number(e.target.value) : null)}>
          <option value="">Ne pas effacer</option><option value={30}>30 minutes</option><option value={60}>1 heure</option><option value={240}>4 heures</option><option value={1440}>Aujourd'hui</option>
        </select>
      </label>
      <div className="row">
        <button className="primary" onClick={() => void save()}>Enregistrer</button>
        <button onClick={() => void save(true)}>Effacer le statut</button>
      </div>
    </Modal>
  );
}

function ActivityModal() {
  const me = useStore((s) => s.me)!;
  const [type, setType] = useState(me.activity?.type ?? 'playing');
  const [name, setName] = useState(me.activity?.name ?? '');
  const [details, setDetails] = useState(me.activity?.details ?? '');
  return (
    <Modal title="Activité (rich presence)">
      <p className="hint">Sur l'application Windows, Zouplin détecte automatiquement vos jeux et votre musique. Vous pouvez aussi définir une activité manuellement.</p>
      <select value={type} onChange={(e) => setType(e.target.value)}>
        <option value="playing">Joue à</option><option value="listening">Écoute</option><option value="watching">Regarde</option>
      </select>
      <input placeholder="Nom (jeu, artiste, série…)" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
      <input placeholder="Détails (facultatif)" value={details} maxLength={128} onChange={(e) => setDetails(e.target.value)} />
      <div className="row">
        <button className="primary" disabled={!name.trim()} onClick={async () => { await setManualActivity({ type, name, details }); closeModal(); }}>Afficher</button>
        <button onClick={async () => { await setManualActivity(null); closeModal(); }}>Effacer</button>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Messages

function EventModal({ serverId, event, draft, onDone }: { serverId: number; event?: any; /** Titre et date déjà choisis. */ draft?: any; onDone?: () => void }) {
  const sp = useStore((s) => s.servers[serverId]);
  const local = (iso?: string) => {
    const d = iso ? new Date(iso) : new Date(Date.now() + 86400_000);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const [d, setD] = useState({
    title: event?.title ?? draft?.title?.slice(0, 100) ?? '', description: event?.description ?? '', location: event?.location ?? '',
    channel_id: event?.channel_id ?? null, starts_at: local(event?.starts_at ?? draft?.starts_at), ends_at: event?.ends_at ? local(event.ends_at) : '',
  });
  const save = async () => {
    try {
      const body = { ...d, starts_at: new Date(d.starts_at).toISOString(), ends_at: d.ends_at ? new Date(d.ends_at).toISOString() : null };
      if (event) await api(`/servers/${serverId}/events/${event.id}`, { method: 'PATCH', body });
      else await api(`/servers/${serverId}/events`, { body });
      onDone?.();
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title={event ? 'Modifier l\'événement' : 'Planifier un événement'}>
      <input autoFocus placeholder="Titre" value={d.title} maxLength={100} onChange={(e) => setD({ ...d, title: e.target.value })} />
      <textarea rows={3} placeholder="Description (Markdown)" value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} />
      <div className="row">
        <label>Début<input type="datetime-local" value={d.starts_at} onChange={(e) => setD({ ...d, starts_at: e.target.value })} /></label>
        <label>Fin (facultatif)<input type="datetime-local" value={d.ends_at} onChange={(e) => setD({ ...d, ends_at: e.target.value })} /></label>
      </div>
      <label>Salon vocal
        <select value={d.channel_id ?? ''} onChange={(e) => setD({ ...d, channel_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Aucun (lieu externe)</option>
          {sp?.channels.filter((c) => c.kind === 'voice').map((c) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {!d.channel_id && <input placeholder="Lieu" value={d.location} onChange={(e) => setD({ ...d, location: e.target.value })} />}
      <button className="primary full" disabled={!d.title.trim()} onClick={() => void save()}>{event ? 'Enregistrer' : 'Créer'}</button>
    </Modal>
  );
}

function LinkWarning({ url, verdict }: { url: string; verdict: any }) {
  const danger = verdict.risk === 'dangerous';
  return (
    <Modal title={danger ? 'Lien dangereux' : 'Lien suspect'}>
      <p>Vous allez quitter Zouplin pour :</p>
      <code className="mono link-preview">{url}</code>
      <ul>{verdict.reasons?.map((r: string) => <li key={r}>{r}</li>)}</ul>
      <p className="hint">Ne saisissez jamais votre mot de passe Zouplin ni de code 2FA sur un site externe.</p>
      <div className="row">
        <button className="primary" onClick={closeModal}>Rester en sécurité</button>
        <button className={danger ? 'danger' : ''} onClick={() => { closeModal(); openExternal(url); }}>
          {danger ? 'Ouvrir quand même (déconseillé)' : 'Continuer'}
        </button>
      </div>
    </Modal>
  );
}

export { refreshPrivateChannels };

/** « depuis 12 min », « depuis 2 h 05 » : durée de l'activité en cours. */
function sinceLabel(iso: string): string {
  const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return "à l'instant";
  if (m < 60) return `depuis ${m} min`;
  return `depuis ${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

/** Fenêtre de saisie envoyée par un bot (formulaire de 1 à 5 champs). */
function BotModal({ token, botId, modal }: { token: string; botId: number; modal: any }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(modal.fields.map((f: any) => [f.id, f.value ?? ''])));
  const [busy, setBusy] = useState(false);
  const bot = getUser(botId);
  const submit = async () => {
    setBusy(true);
    try {
      const r: any = await api(`/interactions/modals/${token}`, { body: { values } });
      closeModal();
      if (!r.delivered) toast(`${bot?.username ?? 'Le bot'} est hors ligne`, 'error');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const missing = modal.fields.some((f: any) => f.required && !values[f.id]?.trim());
  return (
    <Modal title={modal.title}>
      <small className="hint">Formulaire de {bot?.username ?? 'un bot'} <span className="bot-tag">BOT</span></small>
      {modal.fields.map((f: any) => (
        <label key={f.id}>{f.label}{f.required ? ' *' : ''}
          {f.style === 'paragraph'
            ? <textarea rows={4} placeholder={f.placeholder} maxLength={f.max_length} value={values[f.id]} onChange={(e) => setValues({ ...values, [f.id]: e.target.value })} />
            : <input placeholder={f.placeholder} maxLength={f.max_length} value={values[f.id]} onChange={(e) => setValues({ ...values, [f.id]: e.target.value })} />}
          {f.min_length > 0 && <small className="hint">{f.min_length} caractères au moins</small>}
        </label>
      ))}
      <div className="row">
        <button className="grow" onClick={closeModal}>Annuler</button>
        <button className="primary grow" disabled={busy || missing} onClick={() => void submit()}>{busy ? 'Envoi…' : 'Envoyer'}</button>
      </div>
    </Modal>
  );
}
