import { isForeign, readDraft, saveDraft, useDrafts } from '../lib/drafts';
import { CalmBanner, calmSlow } from './ModTools';
import { ClockHint } from './Clock';
import { toggleDaily } from './Daily';
import { toggleChoose, useChoose } from '../lib/choose';
import { ChooseBar } from './Choose';
import { ExpensesView } from './Expenses';
import { allowPrivate, dictated } from '../lib/ai';
import { bubbleId, openFull } from '../lib/phone';
import { FlameBar } from './HarePage';
import { QuarantineBanner } from './Moderation';
import { GalleryView } from './Gallery';
import { Ic } from './Icon';
import { useShallow } from 'zustand/react/shallow';
import { KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { usePreview } from '../lib/preview';
import { uiConfirm } from '../lib/dialog';
import { decryptPayload, encryptPayload } from '../lib/crypto';
import { gatewaySend } from '../lib/gateway';
import { renderMarkdown } from '../lib/markdown';
import { formulasIn } from '../lib/mathml';
import { commandList, parseDuration, runCommand } from '../lib/commands';
import { openTicket } from './Bots';
import { OfflineBar } from './Offline';
import { channelInfo, extractMentions, OutFile, readableText, sendMessage, sendViewOnce } from '../lib/send';
import { settings, useSettings } from '../lib/settings';
import { effectivePref } from '../lib/notifPrefs';
import {
  displayName, findChannel, getUser, hasPerm, loadMembers, loadMessages, loadNewer, refreshLatestMessages, Message, openModal, patchMessage, PERMS,
  S, setS, toast, useStore, EMPTY_ARR } from '../lib/store';
import { joinVoice, useVoice } from '../lib/voice';
import { ThreadBar, ThreadFoot, ThreadOrigin } from './Discussion';
import MessageItem from './Message';
import { DateJumpButton } from './DateJump';
import { ImageEditor } from './ImageEditor';
import { EmojiPicker, GifPicker, StickerPicker } from './Pickers';
import { useDockHeight } from '../lib/keyboard';
import { isGifSource, isKlipy } from '../lib/gifs';
import { heldBy, sendAnyway } from '../lib/verify';
import { FollowButton } from './Allies';
import { HeldBanner, useTrustNotes } from './Verify';
import { MaskedBar } from './Masked';
import { Avatar, Empty, fmtDuration, useNarrow, useOutsideClose } from './ui';
import { VoicePlayer } from './VoicePlayer';
import { GalleryPicker, hasGallery } from './GalleryPicker';
import { loc, t } from '../lib/i18n';

export default function ChatView({ channelId, side }: { channelId: number; /** Discussion affichée à droite du salon. */ side?: boolean }) {
  const route = useStore((s) => s.route);
  const isThread = useStore((s) => s.threadId === channelId);
  const pc = useStore((s) => s.privateChannels.find((c) => c.id === channelId));
  const serverChannel = useStore(() => findChannel(channelId));
  const threadInfo = useStore((s) => s.threadInfo[channelId]);
  const me = useStore((s) => s.me);
  const serverId = route.view === 'server' ? route.serverId : null;
  const sp = useStore((s) => (serverId ? s.servers[serverId] : undefined));
  const flame = useStore((s) => s.flames[pc?.id ?? -1]);
  const inThisCall = useVoice((v) => v.channelId === channelId);
  const callers = useStore((s) => s.voiceStates[channelId] ?? EMPTY_ARR);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);

  // Informations d'un fil de discussion
  useEffect(() => {
    if (isThread && !threadInfo?.permissions) {
      api(`/channels/${channelId}`).then((c) => setS({ threadInfo: { ...S().threadInfo, [channelId]: { ...threadInfo, ...c, parent: c.parent_channel_id } } })).catch(() => {});
    }
  }, [channelId, isThread]);

  // État de la flamme pour les conversations privées
  useEffect(() => {
    if (pc && pc.kind !== 'self' && !S().flames[pc.id]) api(`/channels/${pc.id}/flame`).then((f) => setS({ flames: { ...S().flames, [pc.id]: f } })).catch(() => {});
  }, [pc?.id]);

  useEffect(() => {
    if (serverId && !S().members[serverId]) void loadMembers(serverId);
  }, [serverId]);

  useEffect(() => {
    // Salon et discussion peuvent être ouverts ensemble : chacun ne modifie que ses messages.
    const onEdit = (e: Event) => (e as CustomEvent).detail.channel_id === channelId && setEditing((e as CustomEvent).detail);
    window.addEventListener('velox:edit', onEdit);
    return () => window.removeEventListener('velox:edit', onEdit);
  }, [channelId]);

  const me_id = me?.id;
  const own = pc?.kind === 'self';
  const title = pc
    ? own ? t('Mon espace') : pc.kind === 'group'
      ? pc.name || pc.members.filter((m: any) => m.id !== me_id).map(displayName).join(', ')
      : displayName(getUser(pc.members.find((m: any) => m.id !== me_id)?.id) ?? pc.members.find((m: any) => m.id !== me_id))
    : isThread
      ? threadInfo?.name ?? 'Discussion'
      : serverChannel?.name ?? 'Salon';
  const other = pc?.kind === 'dm' ? pc.members.find((m: any) => m.id !== me_id) : null;
  const locked = (pc?.locked_until && new Date(pc.locked_until) > new Date()) || (flame?.locked_until && new Date(flame.locked_until) > new Date());
  const lockedUntil = pc?.locked_until ?? flame?.locked_until;
  const mustAcceptRules = sp && sp.server.rules && !sp.me?.accepted_rules && sp.server.owner_id !== me_id;
  const previewing = usePreview(serverId);
  const canSend = (!serverId || hasPerm(serverId, PERMS.SEND_MESSAGES, channelId)) && !(serverChannel?.kind === 'announcement' && !hasPerm(serverId, PERMS.MANAGE_MESSAGES, channelId));
  const gallery = !isThread && !!serverChannel?.gallery;
  const [asChat, setAsChat] = useState(false);
  const [money, setMoney] = useState(false);
  const choosing = useChoose((s) => s.channel === channelId);
  const rp = useStore((s) => s.rightPanel);
  // Ouvrir un panneau depuis le salon remplace la discussion affichée à droite.
  const togglePanel = (p: any) => setS({ rightPanel: rp === p && !S().threadId ? null : p, threadId: null });
  const translated = (useSettings().autoTranslateChannels ?? []).includes(channelId);
  const canTranslate = useStore((s) => !!s.config?.features?.translate);
  const translateButton = canTranslate && <button className={`icon-btn ${translated ? 'active' : ''}`} title="Traduction" onClick={() => openModal('translate', { channelId, name: title })}><Ic n="translate" /></button>;
  const narrow = useNarrow();
  const notifLevel = effectivePref(channelId, pc ? null : (serverId ?? null)).level;

  return (
    <div className="chat">
      <header className="chat-head">
        {isThread && !side && <button className="icon-btn" title="Retour au salon" aria-label="Retour au salon" onClick={() => setS({ threadId: null })}><Ic n="back" /></button>}
        {isThread ? null : other ? <Avatar user={getUser(other.id) ?? other} size={28} presence /> : <span className="chan-icon big">{own ? <Ic n="notebook" /> : pc ? <Ic n="users" /> : serverChannel?.kind === 'announcement' ? <Ic n="megaphone" /> : gallery ? <Ic n="gallery" /> : '#'}</span>}
        <div className="chat-title">
          <b onClick={() => other && openModal('profile', { userId: other.id })}>{title}</b>
          {isThread && <ThreadOrigin id={channelId} />}
          {!isThread && serverChannel?.kind === 'announcement' && <FollowButton serverId={serverId!} channel={serverChannel} />}
          {serverChannel?.topic && <small translate="no">{serverChannel.topic}</small>}
          {pc && !pc.e2ee && <small className="e2ee-line">Conversation avec un bot : non chiffrée</small>}
        </div>
        {isThread ? (
          <div className="chat-tools">
            {translateButton}
            {side && <button className="icon-btn" title="Masquer la discussion" aria-label="Masquer la discussion" onClick={() => setS({ threadId: null })}><Ic n="x" /></button>}
          </div>
        ) : <div className="chat-tools">
          {bubbleId > 0 && <button className="icon-btn" title="Ouvrir dans Zouplin" aria-label="Ouvrir dans Zouplin" onClick={() => openFull(channelId)}><Ic n="expand" /></button>}
          {inThisCall && !!pc && (
            <button className="icon-btn ok" title="Revenir à l'appel" onClick={(e) => (e.currentTarget.closest('.call-wrap') as HTMLElement | null)?.scrollTo({ top: 0, behavior: 'smooth' })}>
              <Ic n="phone" />
            </button>
          )}
          {pc?.kind === 'group' && pc.e2ee && <button className={`icon-btn ${money ? 'active' : ''}`} title="Dépenses partagées" onClick={() => setMoney(!money)}><Ic n="coins" /></button>}
          {pc && !own && (
            <>
              <button className="icon-btn" title="Appel vocal" onClick={() => void joinVoice(pc.id)}><Ic n="phone" /></button>
              <button className="icon-btn" title="Appel vidéo" onClick={() => void joinVoice(pc.id, true)}><Ic n="video" /></button>
              <button className={`icon-btn ${rp === 'flame' ? 'active' : ''}`} title="Flamme" onClick={() => togglePanel('flame')}><Ic n="flame" />{pc.flame?.status === 'active' ? pc.flame.count : ''}</button>
            </>
          )}
          {translateButton}
          {gallery && asChat && <button className="icon-btn" title="Voir en galerie" aria-label="Voir en galerie" onClick={() => setAsChat(false)}><Ic n="gallery" /></button>}
          <button className={`icon-btn ${rp === 'threads' ? 'active' : ''}`} title="Discussions" onClick={() => togglePanel('threads')}><Ic n="thread" /></button>
          <button className={`icon-btn ${notifLevel === 'none' ? 'muted-bell' : ''}`} title="Notifications de cette conversation" onClick={() => openModal('notifPrefs', { kind: pc ? 'dm' : 'channel', id: channelId, serverId: serverId ?? null, name: pc ? title : '#' + (serverChannel?.name ?? '') })}><Ic n={notifLevel === 'none' ? 'bellOff' : 'bell'} /></button>
          <button className={`icon-btn ${rp === 'pins' ? 'active' : ''}`} title="Messages épinglés" onClick={() => togglePanel('pins')}><Ic n="pin" /></button>
          {!narrow && (pc || (serverChannel as any)?.date_jump) && <DateJumpButton channelId={channelId} />}
          <button className={`icon-btn ${rp === 'search' ? 'active' : ''}`} title="Rechercher" onClick={() => togglePanel('search')}><Ic n="search" /></button>
          {serverId && <button className={`icon-btn ${rp === 'events' ? 'active' : ''}`} title="Événements" onClick={() => togglePanel('events')}><Ic n="calendar" /></button>}
          {!own && <button className={`icon-btn ${rp === 'members' ? 'active' : ''}`} title="Membres" onClick={() => togglePanel('members')}><Ic n="users" /></button>}
          {pc?.kind === 'group' && <button className="icon-btn" title="Paramètres du groupe" onClick={() => openModal('groupSettings', { channelId: pc.id })}><Ic n="settings" /></button>}
        </div>}
      </header>
      {isThread && <ThreadBar id={channelId} />}
      {pc && <MaskedBar channelId={channelId} />}
      {pc && <FlameBar channelId={channelId} />}
      {/* On peut figurer dans l'appel côté serveur sans y être connecté (appli quittée puis rouverte) : seul inThisCall compte. */}
      {pc && !inThisCall && callers.some((p: any) => p.user_id !== me?.id) && (
        <div className="ongoing-call">
          <Ic n="phone" />
          <span><b>{callers.filter((p: any) => p.user_id !== me?.id).map((p: any) => displayName(getUser(p.user_id))).join(', ')}</b> {callers.filter((p: any) => p.user_id !== me?.id).length > 1 ? 'sont' : 'est'} en appel</span>
          <button className="primary" onClick={() => void joinVoice(channelId)}><Ic n="phone" /> Rejoindre</button>
          <button onClick={() => void joinVoice(channelId, true)}><Ic n="video" /></button>
        </div>
      )}

      <OfflineBar channelId={channelId} />
      {money ? <ExpensesView channelId={channelId} onClose={() => setMoney(false)} /> : gallery && !asChat ? <GalleryView key={channelId} channelId={channelId} serverId={serverId!} asChat={(id) => { setAsChat(true); if (id) setTimeout(() => window.dispatchEvent(new CustomEvent('velox:jump', { detail: { channelId, messageId: id } })), 80); }} /> : <>
      <MessageList channelId={channelId} serverId={serverId} isPrivate={!!pc} contact={pc?.e2ee && other ? other.id : null} onReply={setReplyTo} onEdit={setEditing} />
      <BackToPresent channelId={channelId} />
      </>}
      <TypingBar channelId={channelId} />

      {locked ? (
        <div className="locked-bar">
          <Ic n="frozen" /> Conversation gelée suite à la perte d'une flamme — déblocage {lockedUntil ? new Date(lockedUntil).toLocaleString(loc()) : 'bientôt'}.
          {me?.is_owner && <b> Immunité Owner : vous pouvez écrire.</b>}
        </div>
      ) : null}
      {money ? null : choosing ? <ChooseBar channelId={channelId} serverId={serverId} /> : isThread && threadInfo?.closed_at ? (
        <div className="locked-bar"><Ic n="lock" /> Discussion fermée : elle reste lisible.</div>
      ) : mustAcceptRules ? (
        <div className="rules-gate">
          <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(sp!.server.rules) }} />
          <button className="primary" onClick={async () => { await api(`/servers/${serverId}/accept-rules`, { method: 'POST' }); setS({ servers: { ...S().servers, [serverId!]: { ...sp!, me: { ...sp!.me, accepted_rules: true } } } }); }}>
            J'accepte les règles
          </button>
        </div>
      ) : previewing ? (
        <div className="locked-bar preview-lock"><Ic n="lock" /> {canSend ? "Ce rôle peut écrire ici. L'écriture est coupée pendant l'aperçu." : 'Ce rôle ne peut pas écrire ici'}</div>
      ) : canSend && (!locked || me?.is_owner) ? (
        <Composer channelId={channelId} serverId={serverId} replyTo={replyTo} clearReply={() => setReplyTo(null)} editing={editing} clearEdit={() => setEditing(null)} title={title} galleryRoom={gallery} onMoney={pc?.e2ee && !own ? () => setMoney(true) : undefined} />
      ) : !locked ? (
        <div className="locked-bar">Vous n'avez pas la permission d'écrire dans ce salon.</div>
      ) : null}
      {isThread && <ThreadFoot id={channelId} />}
    </div>
  );
}

// ------------------------------------------------------------------ Liste des messages

// Écran tactile (téléphone, tablette) : Entrée = retour à la ligne, envoi par le bouton.
const TOUCH = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

function MessageList({ channelId, serverId, isPrivate, contact, onReply, onEdit }: { channelId: number; serverId: number | null; isPrivate: boolean; /** Conversation chiffrée à deux : l'autre personne. */ contact: number | null; onReply: (m: Message) => void; onEdit: (m: Message) => void }) {
  const messages = useStore((s) => s.messages[channelId]);
  const hasMore = useStore((s) => s.hasMore[channelId]);
  const receipts = useStore((s) => s.readReceipts[channelId]);
  const me = useStore((s) => s.me);
  const ref = useRef<HTMLDivElement>(null);
  const offline = useStore((s) => !!s.offline);
  const stick = useRef(true);
  const loadingOlder = useRef(false);
  const loadingNewer = useRef(false);
  const prevHeight = useRef(0);
  const innerRef = useRef<HTMLDivElement>(null);

  // Nouvelle conversation : toujours tout en bas (avant le placement du défilement ci-dessous).
  useLayoutEffect(() => {
    stick.current = true;
    loadingOlder.current = false;
    // Salon rouvert après être remonté loin dans l'historique : on ne garde que les derniers messages
    // (les plus anciens se rechargent en remontant), pour que la liste reste légère.
    const list = S().messages[channelId];
    if (list && list.length > 120) {
      setS({ messages: { ...S().messages, [channelId]: list.slice(-80) }, hasMore: { ...S().hasMore, [channelId]: true } });
    }
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [channelId]);

  // Images, GIF, vidéos et cartes (invitations, giveaways…) qui se chargent après coup agrandissent
  // la liste : si l'on était en bas, on y reste.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const toBottom = () => {
      if (stick.current && !loadingOlder.current) el.scrollTop = el.scrollHeight;
    };
    el.addEventListener('load', toBottom, true);
    el.addEventListener('loadedmetadata', toBottom, true);
    // Tout changement de hauteur du contenu (polices, emojis, cartes) garde le bas visible. Les anciens
    // navigateurs suivent chaque modification, ce qui coûte un calcul de mise en page à chaque fois.
    const ro = typeof ResizeObserver !== 'undefined' && innerRef.current ? new ResizeObserver(toBottom) : null;
    if (ro && innerRef.current) ro.observe(innerRef.current);
    const mo = ro ? null : new MutationObserver(toBottom);
    mo?.observe(el, { childList: true, subtree: true });
    return () => {
      ro?.disconnect();
      el.removeEventListener('load', toBottom, true);
      el.removeEventListener('loadedmetadata', toBottom, true);
      mo?.disconnect();
    };
  }, [channelId]);

  useEffect(() => {
    if (!S().messages[channelId] || S().past[channelId]) loadMessages(channelId).catch((e) => S().offline || toast(e.message, 'error'));
    else void refreshLatestMessages(channelId).catch(() => {});
    if (isPrivate) api(`/channels/${channelId}/read-states`).then((r) => setS({ readReceipts: { ...S().readReceipts, [channelId]: r } })).catch(() => {});
  }, [channelId]);

  // Marque comme lu
  const lastId = messages?.length ? messages[messages.length - 1].id : 0;
  // Sur mobile (WebView Android), document.hasFocus() reste souvent faux : on se fie aussi
  // à la visibilité, et on remarque lu au retour dans l'application.
  useEffect(() => {
    let sent = 0;
    const ack = () => {
      if (lastId <= 0 || sent === lastId || S().past[channelId] || document.visibilityState !== 'visible') return;
      if (!document.hasFocus() && !window.matchMedia('(pointer: coarse)').matches) return;
      sent = lastId;
      void api(`/channels/${channelId}/read`, { body: { message_id: lastId } }).catch(() => { sent = 0; });
    };
    ack();
    window.addEventListener('focus', ack);
    document.addEventListener('visibilitychange', ack);
    return () => { window.removeEventListener('focus', ack); document.removeEventListener('visibilitychange', ack); };
  }, [lastId, channelId]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (loadingOlder.current) {
      el.scrollTop = el.scrollHeight - prevHeight.current;
      loadingOlder.current = false;
    } else if (stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Quand la zone des messages rétrécit (barre « Réponse à », fichiers joints, clavier mobile),
  // on garde la même distance au bas : le dernier message lu reste visible au-dessus.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let h = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const nh = el.clientHeight;
      if (nh !== h) {
        if (stick.current) el.scrollTop = el.scrollHeight;
        else el.scrollTop += h - nh;
        h = nh;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [channelId]);

  // Aller à un message précis (recherche, rappel, boîte de réception) : remonte l'historique si besoin.
  useEffect(() => {
    let stop = false;
    const jump = async (e: Event) => {
      const { channelId: cid, messageId, top } = (e as CustomEvent).detail;
      if (cid !== channelId) return;
      if (S().past[channelId] && !S().messages[channelId]?.some((m) => m.id === messageId) && (S().messages[channelId]?.at(-1)?.id ?? 0) < messageId) await loadMessages(channelId).catch(() => {});
      let pages = 0;
      for (let i = 0; i < 60 && !stop; i++) {
        const el = document.getElementById('msg-' + messageId);
        if (el) {
          stick.current = false;
          el.scrollIntoView({ block: top ? 'start' : 'center' });
          if (top) ref.current?.scrollBy(0, -70); // laisse voir le séparateur du jour
          el.classList.add('jumped');
          setTimeout(() => el.classList.remove('jumped'), 2000);
          return;
        }
        const list = S().messages[channelId];
        if (list?.length && list[0].id > messageId && S().hasMore[channelId] && pages++ < 10) await loadMessages(channelId, list[0].id).catch(() => { pages = 99; });
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    const latest = (e: Event) => { if ((e as CustomEvent).detail === channelId) stick.current = true; };
    window.addEventListener('velox:jump', jump);
    window.addEventListener('velox:latest', latest);
    return () => { stop = true; window.removeEventListener('velox:jump', jump); window.removeEventListener('velox:latest', latest); };
  }, [channelId]);

  const onScroll = () => {
    const el = ref.current!;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    const past = S().past[channelId];
    stick.current = below < 80 && !past;
    if (past && below < 300 && !loadingNewer.current) {
      loadingNewer.current = true;
      loadNewer(channelId).catch(() => {}).finally(() => { loadingNewer.current = false; });
    }
    if (el.scrollTop < 200 && hasMore && !loadingOlder.current && messages?.length) {
      loadingOlder.current = true;
      prevHeight.current = el.scrollHeight;
      loadMessages(channelId, messages[0].id).catch(() => (loadingOlder.current = false));
    }
  };

  const readBy = useMemo(() => {
    if (!isPrivate || !receipts || !messages?.length || !me) return {} as Record<number, number[]>;
    const out: Record<number, number[]> = {};
    for (const [uid, mid] of Object.entries(receipts)) {
      if (Number(uid) === me.id) continue;
      const target = [...messages].reverse().find((m) => m.id > 0 && m.id <= mid && m.author_id === me.id);
      if (target) (out[target.id] ??= []).push(Number(uid));
    }
    return out;
  }, [receipts, messages, isPrivate, me]);

  // Vérification du contact : une ligne à sa date, comme un message.
  const notes = useTrustNotes(contact);
  const notesBetween = (from: number, to: number) => notes.filter((n) => n.at >= from && n.at < to).map((n) => <div key={'t' + n.at} className="trust-note"><Ic n="shield" /> {n.text}</div>);

  const chosen = useChoose((s) => (s.channel === channelId ? s.ids : null));
  const quarantined = useStore((s) => (s.route.view === 'server' && s.servers[s.route.serverId]?.quarantine ? s.route.serverId : null));
  // Une seule zone de défilement (même pendant le chargement) pour que les observateurs
  // ci-dessus restent branchés ; le contenu est poussé vers le bas quand il est court.
  return (
    <div className="messages" ref={ref} onScroll={onScroll}>
      <div className="messages-inner" ref={innerRef}>
      {!messages && <div className="center-msg">{offline ? "Cette conversation n'est pas enregistrée sur cet appareil." : 'Chargement des messages…'}</div>}
      {messages && offline && !hasMore && <p className="offline-start">Les messages plus anciens s'afficheront au retour du réseau.</p>}
      {quarantined && <QuarantineBanner serverId={quarantined} />}
      {messages && !hasMore && !offline && (
        <div className="chat-start">
          <h2>Début de la conversation</h2>
          <p>{isPrivate ? 'Les messages et fichiers de cette conversation sont chiffrés de bout en bout. Personne d\'autre, pas même Zouplin, ne peut les lire.' : S().threadId === channelId ? 'Répondez ici sans encombrer le salon.' : 'Bienvenue dans ce salon !'}</p>
        </div>
      )}
      {messages?.map((m, i) => {
        const prev = messages[i - 1];
        const grouped = !!prev && prev.author_id === m.author_id && prev.webhook?.name === m.webhook?.name && prev.kind !== 'system' && m.kind !== 'system' && !m.reply_to && new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000;
        const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
        return (
          <div key={m.nonce ?? m.id}>
            {notes.length > 0 && prev && notesBetween(+new Date(prev.created_at), +new Date(m.created_at))}
            {newDay && <div className="day-sep"><span>{new Date(m.created_at).toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span></div>}
            {chosen && m.id > 0 && m.kind !== 'system' && !(m as any).ephemeral_id ? (
              <div className={`choose-row ${chosen.includes(m.id) ? 'on' : ''}`} onClickCapture={(e) => { e.preventDefault(); e.stopPropagation(); toggleChoose(m.id); }} onContextMenuCapture={(e) => { e.preventDefault(); e.stopPropagation(); }} onTouchStartCapture={(e) => e.stopPropagation()} onDoubleClickCapture={(e) => e.stopPropagation()}>
                <input type="checkbox" readOnly checked={chosen.includes(m.id)} aria-label="Choisir ce message" onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleChoose(m.id); } }} />
                <MessageItem m={m} grouped={false} onReply={onReply} onEdit={onEdit} serverId={serverId} />
              </div>
            ) : <MessageItem m={m} grouped={grouped && !newDay} onReply={onReply} onEdit={onEdit} serverId={serverId} readBy={readBy[m.id]} />}
          </div>
        );
      })}
      {messages && notes.length > 0 && !S().past[channelId] && notesBetween(messages.length ? +new Date(messages[messages.length - 1].created_at) : 0, Infinity)}
      {messages && !messages.length && <Empty icon={<Ic n="message" />} title="Aucun message">Lancez la conversation !</Empty>}
      </div>
    </div>
  );
}

/** Ancienne date affichée : retour aux derniers messages. */
function BackToPresent({ channelId }: { channelId: number }) {
  const past = useStore((s) => !!s.past[channelId]);
  if (!past) return null;
  return (
    <div className="back-present">
      <button className="primary" onClick={() => { window.dispatchEvent(new CustomEvent('velox:latest', { detail: channelId })); void loadMessages(channelId).catch((e) => toast(e.message, 'error')); }}><Ic n="arrowDown" /> Revenir aux messages récents</button>
    </div>
  );
}

function TypingBar({ channelId }: { channelId: number }) {
  const typing = useStore((s) => s.typing[channelId]);
  const ids = Object.keys(typing ?? {}).map(Number);
  if (!ids.length) return <div className="typing-bar" />;
  const names = ids.map((id) => displayName(getUser(id)));
  return (
    <div className="typing-bar">
      <span className="dots"><i /><i /><i /></span>
      {names.length === 1 ? `${names[0]} est en train d'écrire…` : names.length < 4 ? `${names.join(', ')} sont en train d'écrire…` : 'Plusieurs personnes écrivent…'}
    </div>
  );
}

// ------------------------------------------------------------------ Zone de rédaction

const EXPIRY: [number | null, string][] = [[null, 'Jamais'], [60, '1 min'], [300, '5 min'], [3600, '1 h'], [86400, '24 h'], [604800, '7 j']];

function fmtSlow(sec: number) {
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} s` : ''}`;
  return `${Math.floor(sec / 3600)} h${sec % 3600 ? ` ${Math.floor((sec % 3600) / 60)} min` : ''}`;
}

/** Hauteur automatique par CSS : évite deux calculs de mise en page de toute la conversation à chaque lettre. */
const FIELD_SIZING = typeof CSS !== 'undefined' && !!CSS.supports?.('field-sizing', 'content');

/** Aperçu d'un fichier choisi : une seule adresse par fichier, libérée ensuite. */
export function BlobImg({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url ? <img src={url} alt="" /> : null;
}

function Composer({ channelId, serverId, replyTo, clearReply, editing, clearEdit, title, galleryRoom, onMoney }: {
  channelId: number; serverId: number | null; replyTo: Message | null; clearReply: () => void; editing: Message | null; clearEdit: () => void; title: string; galleryRoom?: boolean; onMoney?: () => void;
}) {
  const slow = useStore(() => Math.max((findChannel(channelId)?.slowmode as number | undefined) ?? 0, calmSlow(channelId)));
  const slowExempt = !!serverId && hasPerm(serverId, PERMS.MANAGE_MESSAGES, channelId);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [, tick] = useState(0);
  const left = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
  useEffect(() => {
    if (!left) return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [left > 0]);
  const [text, setText] = useState(() => sessionStorage.getItem('draft.' + channelId) ?? '');
  const [files, setFiles] = useState<OutFile[]>([]);
  const [retouch, setRetouch] = useState<OutFile | null>(null);
  const pc = useStore((s) => s.privateChannels.find((c) => c.id === channelId));
  const dm = pc?.kind === 'dm' ? pc.members.find((m: any) => m.id !== S().me?.id) : null;
  const formulas = useMemo(() => (text.includes('$') ? formulasIn(text) : []), [text]);
  const canViewOnce = !serverId && channelInfo(channelId).e2ee;
  const [picker, setPicker] = useState<'emoji' | 'gif' | 'sticker' | null>(null);
  const [expiry, setExpiry] = useState<number | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [gallery, setGallery] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const pickFiles = () => fileInput.current?.click();
  // Menu « … » et sélecteurs (emojis, GIF, autocollants) : fermés en touchant à côté.
  const composerRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const panelOpen = showMore || !!picker;
  const closePanels = () => { setShowMore(false); setPicker(null); };
  const panelArea = useRef({ contains: (n: Node) => !!composerRef.current?.contains(n) || !!dockRef.current?.contains(n) } as unknown as HTMLElement);
  useOutsideClose(panelArea, panelOpen, closePanels);
  // Téléphone : emojis, GIF et menu « … » prennent la place du clavier ; revenir au texte les referme.
  const docked = useNarrow() && TOUCH;
  const dockH = useDockHeight(docked && panelOpen, () => dockRef.current);
  const showPanel = (kind: 'emoji' | 'gif' | 'sticker' | 'more') => {
    if (docked) ta.current?.blur();
    setShowMore(kind === 'more');
    setPicker(kind === 'more' ? null : kind);
  };
  const backToKeyboard = () => {
    ta.current?.focus();
    // Aussi quand le texte était déjà sélectionné : aucun évènement « focus » ne part alors.
    onTextFocus();
  };
  const onTextFocus = () => {
    if (!docked || !panelOpen) return;
    // Le panneau se réduit à mesure que le clavier monte, puis disparaît.
    window.setTimeout(() => { if (document.activeElement === ta.current) closePanels(); }, 350);
  };
  const [suggest, setSuggest] = useState<{ kind: '@' | ':' | '#' | '/'; query: string; start: number } | null>(null);
  const [sel, setSel] = useState(0);
  const [recording, setRecording] = useState<{ rec: MediaRecorder; start: number } | null>(null);
  const [recorded, setRecorded] = useState<{ blob: Blob; url: string; duration: number } | null>(null);
  const [recTime, setRecTime] = useState(0);
  const [busy, setBusy] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const touched = useRef(!!text);
  const serverChannels = useStore((s) => (serverId ? s.servers[serverId]?.channels : null)) ?? EMPTY_ARR;
  const members = useStore((s) => (serverId ? s.members[serverId] : s.privateChannels.find((c) => c.id === channelId)?.members)) ?? EMPTY_ARR;
  const [botCommands, setBotCommands] = useState<any[]>([]);
  useEffect(() => {
    setBotCommands([]);
    if (serverId) void api<any[]>(`/servers/${serverId}/commands`).then((list) => {
      setBotCommands(list.filter((c) => (c.type ?? 'slash') === 'slash'));
      setS({ appCmds: { ...S().appCmds, [serverId]: list } });
    }).catch(() => {});
  }, [serverId]);
  const emojis = useStore(useShallow((s) => Object.values(s.servers).flatMap((sp) => sp.emojis.filter((e: any) => e.kind === 'emoji'))));
  // 50 Mo par fichier pour tous, 500 Mo avec Zouplin+ (envoi en morceaux au-delà de 45 Mo).
  const maxMb = useStore((s) => (s.me?.plus || s.me?.is_owner ? 500 : (s.config?.max_upload_mb ?? 50)));
  const canAttach = hasPerm(serverId, PERMS.ATTACH_FILES, channelId);

  useEffect(() => {
    sessionStorage.setItem('draft.' + channelId, text);
  }, [text, channelId]);

  // Brouillon suivi d'un appareil à l'autre. Celui d'un autre appareil n'écrase jamais un texte en cours ici.
  const remote = useDrafts((s) => s.list[channelId]);
  const [from, setFrom] = useState<{ device?: string; at?: string } | null>(null);
  const adopted = useRef('');
  const typed = useRef(text);
  typed.current = text;
  useEffect(() => {
    // Envoyé ou effacé depuis l'autre appareil : il disparaît ici aussi, s'il n'a pas été modifié.
    if (!editing && !remote && adopted.current && typed.current === adopted.current) { adopted.current = ''; setText(''); setFrom(null); return; }
    if (editing || !isForeign(remote)) return;
    if (typed.current.trim() && typed.current !== adopted.current) return;
    if (document.activeElement === ta.current && typed.current.trim()) return;
    let live = true;
    void readDraft(remote!).then((v) => {
      if (!live || (typed.current.trim() && typed.current !== adopted.current)) return;
      adopted.current = v;
      setText(v);
      setFrom({ device: remote!.device, at: remote!.updated_at });
    }).catch(() => {});
    return () => { live = false; };
  }, [remote]);
  useEffect(() => {
    if (editing || text === adopted.current && text) return;
    if (from) setFrom(null);
    // Champ vidé (message envoyé ou effacé) : le brouillon disparaît tout de suite partout.
    if (!text.trim()) { adopted.current = ''; if (touched.current) void saveDraft(channelId, ''); return; }
    touched.current = true;
    const wait = setTimeout(() => void saveDraft(channelId, text), 2000);
    return () => clearTimeout(wait);
  }, [text, editing]);

  useEffect(() => {
    if (editing) {
      void readableText(editing).then((t) => {
        setText(t.replace(/<@&(\d+)>/g, (all, id) => {
          const r: any = (serverId ? S().servers[serverId]?.roles : null)?.find((x: any) => x.id === Number(id));
          return r ? '@' + r.name : all;
        }).replace(/<#(\d+)>/g, (all, id) => {
          const c: any = serverChannels.find((x: any) => x.id === Number(id));
          return c ? '#' + c.name : all;
        }).replace(/<@!?(\d+)>/g, (all, id) => {
          const u: any = getUser(Number(id)) ?? members.find((m: any) => m.id === Number(id));
          return u?.username ? '@' + u.username : all;
        }));
        ta.current?.focus();
      });
    }
  }, [editing]);

  useEffect(() => {
    if (replyTo) ta.current?.focus();
  }, [replyTo]);

  // Taper n'importe où dans la conversation écrit directement dans la zone de saisie.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
      if (document.querySelector('.modal-backdrop, .ctx-menu, .picker, .gif-picker')) return;
      // Salon et discussion côte à côte : on écrit dans la discussion.
      if (S().threadId && S().threadId !== channelId) return;
      ta.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setRecTime((Date.now() - recording.start) / 1000), 200);
    return () => clearInterval(t);
  }, [recording]);

  const autoGrow = () => {
    const el = ta.current;
    if (!el || FIELD_SIZING) return; // le navigateur ajuste la hauteur lui-même (styles.css)
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 300) + 'px';
  };
  useLayoutEffect(autoGrow, [text]);

  const suggestions = useMemo(() => {
    if (!suggest) return [];
    const q = suggest.query.toLowerCase();
    if (suggest.kind === '@') {
      const list = members
        .filter((m: any) => m.username.toLowerCase().startsWith(q) || (m.display_name ?? '').toLowerCase().startsWith(q) || String(m.id) === q)
        .slice(0, 8)
        .map((m: any) => ({ key: 'u' + m.id, label: displayName(m), sub: '@' + m.username, insert: `@${m.username} `, user: m }));
      if (serverId && hasPerm(serverId, PERMS.MENTION_EVERYONE, channelId)) {
        for (const r of (S().servers[serverId]?.roles ?? []).filter((r: any) => !r.is_default && r.name.toLowerCase().includes(q)).slice(0, 5))
          list.push({ key: 'r' + r.id, label: '@' + r.name, sub: 'Rôle', insert: `@${r.name} `, user: null });
      }
      if ('everyone'.startsWith(q) && hasPerm(serverId, PERMS.MENTION_EVERYONE, channelId) && serverId) list.push({ key: 'everyone', label: '@everyone', sub: 'Tout le monde', insert: '@everyone ', user: null });
      if ('here'.startsWith(q) && hasPerm(serverId, PERMS.MENTION_EVERYONE, channelId) && serverId) list.push({ key: 'here', label: '@here', sub: 'Membres en ligne', insert: '@here ', user: null });
      return list;
    }
    if (suggest.kind === '/') {
      const own = commandList(q, !!serverId).map((c) => ({ key: 'cmd' + c.name, label: '/' + c.name.replace(' @', ''), sub: c.desc, insert: '/' + c.name.replace(' @', ' @') + (c.name.endsWith('@') ? '' : ' ') }));
      // Commandes déclarées par les bots de développeurs présents sur le serveur.
      const bots = botCommands.filter((c) => c.name.startsWith(q)).slice(0, 8).map((c) => ({
        key: `bot${c.bot_id}:${c.name}`, label: '/' + c.name + ' ' + c.options.map((o: any) => (o.required ? `<${o.name}>` : `[${o.name}]`)).join(' '),
        sub: `${c.bot?.username ?? 'Bot'} · ${c.description}`, insert: '/' + c.name + ' ',
      }));
      return [...own, ...bots].slice(0, 14);
    }
    if (suggest.kind === '#') {
      return serverChannels
        .filter((c: any) => c.kind !== 'voice' && c.name.toLowerCase().includes(q))
        .slice(0, 8)
        .map((c: any) => ({ key: 'c' + c.id, label: '#' + c.name, sub: c.kind === 'announcement' ? 'Annonces' : 'Salon', insert: `#${c.name} ` }));
    }
    return emojis.filter((e: any) => e.name.toLowerCase().includes(q)).slice(0, 8).map((e: any) => ({ key: 'e' + e.id, label: ':' + e.name + ':', sub: '', insert: `<:${e.name}:${e.id}> `, emoji: e }));
  }, [suggest, members, emojis, serverChannels, botCommands]);

  const onChange = (v: string) => {
    setText(v);
    const pos = ta.current?.selectionStart ?? v.length;
    const before = v.slice(0, pos);
    // « @… » : lettres accentuées comprises ; un espace n'est accepté que s'il fait partie du nom d'un rôle
    // (« @Modérateur t » propose encore « Modérateur test »).
    const atWide = before.match(/(?:^|\s)@([\p{L}\p{N}_.'\- ]{0,32})$/u);
    const roleNames: string[] = serverId ? (S().servers[serverId]?.roles ?? []).map((r: any) => String(r.name ?? '').toLowerCase()) : [];
    const at = atWide && (!atWide[1].includes(' ') || roleNames.some((n) => n.startsWith(atWide[1].toLowerCase()))) ? atWide : null;
    const colon = before.match(/(?:^|\s):([\w]{2,32})$/);
    const slash = /^\/([\wÀ-ſ]{0,20})$/.exec(before);
    const hash = serverId ? before.match(/(?:^|\s)#([^\s#]{0,32})$/) : null;
    if (slash) setSuggest({ kind: '/', query: slash[1].toLowerCase(), start: 0 });
    else if (at) setSuggest({ kind: '@', query: at[1], start: pos - at[1].length - 1 });
    else if (hash) setSuggest({ kind: '#', query: hash[1], start: pos - hash[1].length - 1 });
    else if (colon) setSuggest({ kind: ':', query: colon[1], start: pos - colon[1].length - 1 });
    else setSuggest(null);
    setSel(0);
    if (Date.now() - lastTyping.current > 6000 && v.trim()) {
      lastTyping.current = Date.now();
      gatewaySend('TYPING', { channel_id: channelId });
    }
  };

  const applySuggestion = (s: any) => {
    if (!suggest) return;
    const pos = ta.current?.selectionStart ?? text.length;
    const next = text.slice(0, suggest.start) + s.insert + text.slice(pos);
    setText(next);
    setSuggest(null);
    requestAnimationFrame(() => {
      const p = suggest.start + s.insert.length;
      ta.current?.setSelectionRange(p, p);
      ta.current?.focus();
    });
  };

  const insert = (s: string) => {
    const el = ta.current;
    const pos = el?.selectionStart ?? text.length;
    setText(text.slice(0, pos) + s + text.slice(el?.selectionEnd ?? pos));
    // Au téléphone, le panneau reste ouvert pour choisir plusieurs emojis : le clavier ne revient pas tout seul.
    requestAnimationFrame(() => { if (!docked) el?.focus(); el?.setSelectionRange(pos + s.length, pos + s.length); });
  };
  /** Efface l'emoji (ou le caractère) placé avant le curseur. */
  const eraseLast = () => {
    const el = ta.current;
    const pos = el?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const custom = /<a?:\w+:\d+>$/.exec(before)?.[0];
    const chars = custom ? null : [...new Intl.Segmenter('fr', { granularity: 'grapheme' }).segment(before)];
    const at = pos - (custom?.length ?? chars?.pop()?.segment.length ?? 0);
    setText(text.slice(0, at) + text.slice(pos));
    requestAnimationFrame(() => el?.setSelectionRange(at, at));
  };

  const addFiles = async (list: FileList | File[]) => {
    const out: OutFile[] = [];
    for (const f of Array.from(list)) {
      if (f.size > maxMb * 1024 * 1024) {
        toast(`« ${f.name} » dépasse ${maxMb} Mo${maxMb < 500 ? ' (500 Mo avec Zouplin+)' : ''}`, 'error');
        continue;
      }
      let width: number | undefined, height: number | undefined;
      if (f.type.startsWith('image/')) {
        try {
          const bmp = await createImageBitmap(f);
          width = bmp.width;
          height = bmp.height;
        } catch { /* non décodable */ }
      }
      out.push({ blob: f, name: f.name, mime: f.type || 'application/octet-stream', width, height });
    }
    setFiles((prev) => [...prev, ...out].slice(0, 10));
  };

  // Mentions de rôle : « @Nom du rôle » dans la zone de saisie, <@&id> à l'envoi (noms les plus longs d'abord,
  // pour que « @Modérateur test » ne devienne pas « @Modérateur » suivi de « test »).
  const encodeRoles = (t: string) => {
    if (!serverId || !hasPerm(serverId, PERMS.MENTION_EVERYONE, channelId)) return t;
    const roles = (S().servers[serverId]?.roles ?? []).filter((r: any) => !r.is_default && r.name)
      .sort((a: any, b: any) => b.name.length - a.name.length);
    for (const r of roles) {
      const name = r.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`(^|[\\s(])@${name}(?=$|[\\s.,;:!?)])`, 'giu'), (_all, pre) => `${pre}<@&${r.id}>`);
    }
    return t;
  };
  // Dans la zone de saisie, une mention s'écrit « @pseudo » ; elle n'est convertie en identifiant qu'à l'envoi.
  const encodeMentions = (t: string) =>
    encodeRoles(t).replace(/(^|[\s(])@([A-Za-z0-9_.]{2,32})/g, (all, pre, name) => {
      const u: any = members.find((m: any) => m.username?.toLowerCase() === name.toLowerCase());
      return u ? `${pre}<@${u.id}>` : all;
    }).replace(/(^|[\s(])#([^\s#<>]{1,32})/g, (all, pre, name) => {
      // « #salon » devient un lien cliquable <#id>
      const c: any = serverChannels.find((x: any) => x.name.toLowerCase() === name.toLowerCase());
      return c ? `${pre}<#${c.id}>` : all;
    });

  const [held, setHeld] = useState<number[]>([]);
  useEffect(() => {
    const here = channelInfo(channelId).recipients;
    const onHeld = (e: Event) => { const ids = (e as CustomEvent<number[]>).detail; if (ids.some((id) => here.includes(id))) setHeld(ids); };
    const clear = () => setHeld((h) => { if (h.length) void heldBy(h).then(setHeld); return h; });
    window.addEventListener('velox:held', onHeld);
    window.addEventListener('velox:trust', clear);
    return () => { window.removeEventListener('velox:held', onHeld); window.removeEventListener('velox:trust', clear); };
  }, [channelId]);

  const checking = useRef(false);
  const submit = async () => {
    if (checking.current) return;
    const raw = text.trim();
    const content = encodeMentions(raw);
    if (!serverId && (content || files.length)) {
      // Contact vérifié dont la clé a changé : le message reste ici en attendant l'accord.
      const info = channelInfo(channelId);
      checking.current = true;
      const wait = info.e2ee ? await heldBy(info.recipients).catch(() => []) : [];
      checking.current = false;
      if (wait.length) return setHeld(wait);
    }
    if (editing) {
      if (!content) return;
      try {
        let body: any;
        if (editing.encrypted) {
          const info = channelInfo(channelId);
          const prev = await decryptPayload(editing.content, { author: editing.author_id, channel: channelId }).catch(() => ({ text: '', attachments: [] }));
          const mentions = extractMentions(content);
          body = { content: await encryptPayload({ ...prev, text: content, mentions }, info.recipients, channelId), mentions };
        } else body = { content };
        const res = await api(`/channels/${channelId}/messages/${editing.id}`, { method: 'PATCH', body });
        patchMessage(channelId, editing.id, res);
      } catch (e: any) {
        toast(e.message, 'error');
      }
      clearEdit();
      setText('');
      return;
    }
    if (!content && !files.length) return;
    let finalContent = content;
    if (content.startsWith('/') && !files.length && serverId) {
      // Commandes de modération : /ban /unban /kick /timeout /untimeout /purge
      const mm = /^\/(ban|unban|kick|timeout|untimeout|purge|rankup|derank|warn)\b\s*(.*)$/is.exec(content.trim());
      if (mm) {
        const nm = mm[1].toLowerCase();
        const args = mm[2].trim().split(/\s+/).filter(Boolean);
        const findUser = async (x?: string): Promise<{ id: number; name: string } | null> => {
          if (!x) return null;
          const id = /^<@!?(\d+)>$/.exec(x)?.[1] ?? (/^\d+$/.test(x) ? x : null);
          if (id) return { id: Number(id), name: displayName(getUser(Number(id))) || id };
          const uname = x.replace(/^@/, '').toLowerCase();
          const u: any = members.find((m: any) => m.username?.toLowerCase() === uname);
          if (u) return { id: u.id, name: displayName(u) };
          if (nm === 'unban') {
            // Un membre banni n'est plus dans la liste : on le cherche parmi les bannis.
            const bans: any[] = await api(`/servers/${serverId}/bans`).catch(() => []);
            const b = bans.find((x: any) => x.user?.username?.toLowerCase() === uname);
            if (b) return { id: b.user.id, name: displayName(b.user) };
          }
          return null;
        };
        try {
          if (nm === 'purge') {
            const count = Number(args[0]);
            if (!count || count < 1) throw new Error('Usage : /purge 20 [@pseudo]');
            const who = await findUser(args[1]);
            if (args[1] && !who) throw new Error(`Membre introuvable : ${args[1]}`);
            if (!(await uiConfirm(`Supprimer les ${Math.min(count, 100)} derniers messages${who ? ` de ${who.name}` : ''} de ce salon ?`, { danger: true, ok: 'Supprimer' }))) return;
            const r: any = await api(`/channels/${channelId}/purge`, { body: { count, user_id: who?.id } });
            setText('');
            toast(`${r.deleted} message(s) supprimé(s)`);
            return;
          }
          const who = await findUser(args[0]);
          if (!who) throw new Error(args[0] ? `Membre introuvable : ${args[0]}` : `Usage : /${nm} @pseudo`);
          if (nm === 'rankup' || nm === 'derank') {
            // Bot Grades : /rankup @pseudo [durée] [raison] ; la durée accepte 1j, 1d, 2h, 1sem, 1w…
            const d = args[1] ? parseDuration(args[1]) : null;
            const r: any = await api(`/servers/${serverId}/rank`, {
              body: { user_id: who.id, down: nm === 'derank', seconds: d ?? 0, reason: args.slice(d ? 2 : 1).join(' '), channel_id: channelId },
            });
            setText('');
            toast(`${who.name} : ${r.from?.name ?? 'aucun grade'} → ${r.to?.name ?? 'aucun grade'}${r.expires_at ? ` jusqu'au ${new Date(r.expires_at).toLocaleString(loc())}` : ''}`);
            return;
          }
          let seconds = 0;
          let rest = args.slice(1);
          if (nm === 'timeout') {
            const d = args[1] ? parseDuration(args[1]) : null;
            if (!d) throw new Error('Usage : /timeout @pseudo 10m [raison] (s, m, h, j, sem)');
            seconds = d;
            rest = args.slice(2);
          }
          const reason = rest.join(' ');
          if (nm === 'warn' && !reason) throw new Error('Usage : /warn @pseudo raison');
          const label = { ban: 'Bannir', unban: 'Débannir', kick: 'Expulser', timeout: 'Exclure temporairement', untimeout: "Lever l'exclusion de", warn: 'Avertir' }[nm];
          if ((nm === 'ban' || nm === 'kick') && !(await uiConfirm(`${label} ${who.name} ?${reason ? `\nRaison : ${reason}` : ''}`, { danger: true, ok: label }))) return;
          await api(`/servers/${serverId}/moderate`, { body: { action: nm, user_id: who.id, reason, seconds, channel_id: channelId } });
          setText('');
        } catch (e: any) {
          toast(e.message, 'error');
        }
        return;
      }
      // Commandes /slash des bots de développeurs : arguments dans l'ordre déclaré, le dernier texte prend le reste.
      const bc = /^\/([\w-]+)\s*(.*)$/s.exec(content.trim());
      const bcmd = bc ? botCommands.find((c) => c.name === bc[1].toLowerCase()) : null;
      if (bc && bcmd) {
        const words = bc[2].trim() ? bc[2].trim().split(/\s+/) : [];
        const options: Record<string, any> = {};
        const opts: any[] = bcmd.options ?? [];
        for (let i = 0; i < opts.length && words.length; i++) {
          const o = opts[i];
          const raw = i === opts.length - 1 && o.type === 'string' ? words.splice(0).join(' ') : words.shift()!;
          if (o.type === 'number') options[o.name] = Number(raw);
          else if (o.type === 'boolean') options[o.name] = /^(oui|yes|true|1|vrai)$/i.test(raw);
          else if (o.type === 'user') {
            const id = /^<@!?(\d+)>$/.exec(raw)?.[1];
            const u: any = id ? null : members.find((mm: any) => mm.username?.toLowerCase() === raw.replace(/^@/, '').toLowerCase());
            options[o.name] = id ? Number(id) : u?.id ?? raw;
          } else if (o.type === 'channel') {
            const c: any = serverChannels.find((x: any) => '#' + x.name === raw || x.name === raw);
            options[o.name] = c?.id ?? raw;
          } else options[o.name] = raw;
        }
        const missing = opts.filter((o) => o.required && options[o.name] === undefined);
        if (missing.length) return toast(`Paramètre manquant : ${missing.map((o) => o.name).join(', ')}`, 'error');
        try {
          const r: any = await api(`/channels/${channelId}/interactions`, { body: { bot_id: bcmd.bot_id, command: bcmd.name, options } });
          setText('');
          if (!r.delivered) toast(`${bcmd.bot?.username ?? 'Le bot'} est hors ligne`, 'error');
        } catch (e: any) {
          toast(e.message, 'error');
        }
        return;
      }
      // Commandes des bots du serveur : /rank [@pseudo], /top, /ticket [sujet], /giveaway
      const bm = /^\/(rank|top|ticket|giveaway|importdiscord)\b\s*(.*)$/is.exec(content.trim());
      if (bm) {
        const [, name, arg] = bm;
        const nm = name.toLowerCase();
        setText('');
        if (nm === 'top') openModal('levels', { serverId });
        else if (nm === 'rank') {
          const x = arg.trim().split(/\s+/)[0] ?? '';
          const id = /^<@!?(\d+)>$/.exec(x)?.[1];
          const u: any = x && !id ? members.find((mm: any) => mm.username?.toLowerCase() === x.replace(/^@/, '').toLowerCase()) : null;
          openModal('levels', { serverId, userId: id ? Number(id) : u?.id });
        } else if (nm === 'ticket') void openTicket(serverId, arg.trim());
        else if (nm === 'importdiscord') openModal('discordImport', { serverId, guildId: /\d{15,21}/.exec(arg)?.[0] });
        else openModal('giveaway', { serverId, channelId });
        return;
      }
    }
    if (content.startsWith('/') && !files.length) {
      try {
        const cmd = await runCommand(content, (x) => {
          const id = /^<@!?(\d+)>$/.exec(x)?.[1];
          if (id) return Number(id);
          const u: any = members.find((mm: any) => mm.username?.toLowerCase() === x.replace(/^@/, '').toLowerCase());
          return u?.id ?? null;
        });
        if (cmd) finalContent = cmd;
      } catch (e: any) {
        return toast(e.message, 'error');
      }
    }
    if (left > 0 && !slowExempt) return toast(`Mode lent : patientez encore ${fmtSlow(left)}`, 'error');
    const toSend = files;
    setText('');
    setFiles([]);
    clearReply();
    setBusy(toSend.length > 0);
    try {
      // Photos à vue unique : chacune part seule, le texte et les autres fichiers dans leur propre message.
      const once = toSend.filter((f) => f.viewOnce), rest = toSend.filter((f) => !f.viewOnce);
      if (finalContent || rest.length) await sendMessage(channelId, { text: finalContent, files: rest, replyTo, expiresIn: expiry });
      for (let i = 0; i < once.length; i++) {
        try {
          await sendViewOnce(channelId, once[i], !finalContent && !rest.length && !i ? replyTo : null);
        } catch (e) {
          setFiles(once.slice(i)); // pas partie : elle revient dans la zone d'écriture
          throw e;
        }
      }
      if (slow > 0 && !slowExempt) setCooldownUntil(Date.now() + slow * 1000);
    } catch (e: any) {
      toast(e.message, 'error');
      const w = /patientez encore (\d+)/.exec(e.message ?? '');
      if (w) {
        setCooldownUntil(Date.now() + Number(w[1]) * 1000);
        setText(raw);
      }
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggest && suggestions.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((sel + 1) % suggestions.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((sel - 1 + suggestions.length) % suggestions.length); return; }
      if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); applySuggestion(suggestions[sel]); return; }
      if (e.key === 'Escape') { setSuggest(null); return; }
    }
    // Sur téléphone, la touche Entrée du clavier fait un retour à la ligne : on envoie avec le bouton.
    if (e.key === 'Enter' && !e.shiftKey && !TOUCH) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      clearEdit();
      clearReply();
    } else if (e.key === 'ArrowUp' && !text) {
      const mine = [...(S().messages[channelId] ?? [])].reverse().find((m) => m.author_id === S().me?.id && m.kind === 'default' && m.id > 0);
      if (mine) { e.preventDefault(); clearEdit(); setTimeout(() => (window as any).__veloxEdit?.(mine), 0); }
    }
  };

  // Messages vocaux : enregistrement, pré-écoute puis envoi
  const startRec = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/ogg';
      const rec = new MediaRecorder(stream, { mimeType: mime });
      const chunks: Blob[] = [];
      const start = Date.now();
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: mime.split(';')[0] });
        setRecorded({ blob, url: URL.createObjectURL(blob), duration: (Date.now() - start) / 1000 });
      };
      rec.start();
      setRecTime(0);
      setRecording({ rec, start });
    } catch {
      toast('Micro inaccessible', 'error');
    }
  };
  // Dictée : le son part sur le serveur Zouplin, qui renvoie le texte et ne garde rien.
  const canDictate = useStore((s) => !!s.config?.features?.transcribe) && useSettings().dictation !== false;
  const [dictation, setDictation] = useState<null | { rec?: MediaRecorder; start: number; busy: boolean }>(null);
  const dictKeep = useRef(false);
  const dictate = async () => {
    setShowMore(false);
    if (!S().servers || (S().privateChannels.some((c) => c.id === channelId && c.e2ee) && !(await allowPrivate()))) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (!dictKeep.current) return setDictation(null);
        setDictation((d) => d && { ...d, busy: true });
        try {
          const said = await dictated(new Blob(chunks, { type: (rec.mimeType || 'audio/webm').split(';')[0] }));
          if (said) setText((t) => (t && !/\s$/.test(t) ? t + ' ' : t) + said);
          else toast("Aucune parole n'a été reconnue");
        } catch (e: any) { toast(e.message, 'error'); }
        setDictation(null);
        ta.current?.focus();
      };
      dictKeep.current = false;
      rec.start();
      setDictation({ rec, start: Date.now(), busy: false });
    } catch { toast('Micro inaccessible', 'error'); }
  };
  // Conversation quittée : le micro se ferme et rien n'est envoyé.
  const dictRef = useRef(dictation);
  dictRef.current = dictation;
  useEffect(() => () => { dictKeep.current = false; if (dictRef.current?.rec?.state === 'recording') dictRef.current.rec.stop(); }, []);
  const stopRec = () => {
    recording?.rec.stop();
    setRecording(null);
  };
  const sendRec = async () => {
    if (!recorded) return;
    const r = recorded;
    setRecorded(null);
    try {
      await sendMessage(channelId, { text: '', kind: 'voice', files: [{ blob: r.blob, name: 'vocal.' + (r.blob.type.includes('ogg') ? 'ogg' : 'webm'), mime: r.blob.type, duration: r.duration }], expiresIn: expiry });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  (window as any).__veloxEdit = (m: Message) => openEdit(m);
  const openEdit = (m: Message) => {
    // délégué au parent via un événement : simplifie la navigation clavier
    window.dispatchEvent(new CustomEvent('velox:edit', { detail: m }));
  };

  const panels = (
    <>
      {showMore && (
        <div className="more-menu">
          {canAttach && <button onClick={() => { setShowMore(false); pickFiles(); }}><Ic n="file" /> Envoyer un fichier</button>}
          <button className="mobile-only" onClick={() => showPanel('gif')}><Ic n="image" /> GIF</button>
          <button className="mobile-only" onClick={() => showPanel('sticker')}><Ic n="sticker" /> Autocollants</button>
          {canDictate && !dictation && !recording && <button onClick={() => void dictate()}><Ic n="mic" /> Dicter un message</button>}
          <button onClick={() => { setShowMore(false); openModal('poll', { channelId }); }}><Ic n="chart" /> Créer un sondage</button>
          <button onClick={() => { setShowMore(false); openModal('checklist', { channelId }); }}><Ic n="checklist" /> Créer une liste</button>
          {serverId && <button onClick={() => { setShowMore(false); openModal('players', { channelId, serverId }); }}><Ic n="game" /> Trouver des joueurs</button>}
          {serverId && hasPerm(serverId, PERMS.MANAGE_EVENTS) && <button onClick={() => { setShowMore(false); openModal('tournamentNew', { serverId, channelId }); }}><Ic n="trophy" /> Créer un tournoi</button>}
          {serverId && <button onClick={() => { setShowMore(false); openModal('dates', { channelId }); }}><Ic n="dateSearch" /> Trouver une date</button>}
          <button onClick={() => { setShowMore(false); openModal('schedule', { channelId, text }); setText(''); }}><Ic n="alarm" /> Programmer l'envoi</button>
          <button onClick={() => { setShowMore(false); openModal('capsule', { channelId, text, files, onSent: () => { setText(''); setFiles([]); } }); }}><Ic n="hourglass" /> Capsule temporelle</button>
          {serverId && S().threadId !== channelId && slowExempt && <button onClick={() => { setShowMore(false); openModal('repeat', { serverId, channelId, text }); }}><Ic n="sync" /> Répéter un message</button>}
          {onMoney && <button onClick={() => { setShowMore(false); onMoney(); }}><Ic n="coins" /> Dépenses partagées</button>}
          {pc?.e2ee && ['dm', 'group'].includes(pc.kind) && <button onClick={() => { setShowMore(false); void toggleDaily(channelId); }}><Ic n="help" /> Question du jour</button>}
          <div className="ctx-sep" />
          <div className="hint pad">Suppression programmée :</div>
          <div className="expiry-row">
            {EXPIRY.map(([v, l]) => (
              <button key={l} className={expiry === v ? 'active' : ''} onClick={() => setExpiry(v)}>{l}</button>
            ))}
          </div>
          <div className="ctx-sep" />
          <div className="hint pad">Markdown : **gras** *italique* __souligné__ ~~barré~~ `code` ||spoiler|| &gt; citation</div>
        </div>
      )}
      {picker === 'emoji' && <EmojiPicker docked={docked} onPick={(e) => insert(e)} onClose={closePanels} />}
      {picker === 'gif' && (
        <GifPicker
          docked={docked}
          onClose={closePanels}
          onPick={async (g) => {
            setPicker(null);
            try {
              const pub = isGifSource(g.url);
              if (!pub) {
                // favori issu d'un fichier (conversation chiffrée ou envoi d'un membre) : renvoyé comme fichier
                const blob = await (await fetch(g.blobUrl ?? mediaUrl(g.url))).blob();
                await sendMessage(channelId, { text: '', files: [{ blob, name: 'gif.gif', mime: 'image/gif', width: g.width, height: g.height }] });
              } else if (isKlipy(g.url) && channelInfo(channelId).e2ee) {
                await sendMessage(channelId, { text: g.url });
              } else if (channelInfo(channelId).e2ee) {
                const blob = await (await fetch(g.url)).blob();
                await sendMessage(channelId, { text: '', files: [{ blob, name: 'gif.gif', mime: 'image/gif', width: g.width, height: g.height, source: g.url }] });
              } else {
                await api(`/channels/${channelId}/messages`, { body: { content: '', attachments: [{ url: g.url, name: 'GIF', mime: /\.webp$/i.test(g.url) ? 'image/webp' : 'image/gif', width: g.width, height: g.height }] } });
              }
            } catch (e: any) { toast(e.message, 'error'); }
          }}
        />
      )}
      {picker === 'sticker' && (
        <StickerPicker
          serverId={serverId}
          onClose={closePanels}
          onPick={async (s) => {
            setPicker(null);
            try {
              if (channelInfo(channelId).e2ee) await sendMessage(channelId, { text: '', kind: 'sticker', stickerId: s.id });
              else await api(`/channels/${channelId}/messages`, { body: { content: '', kind: 'sticker', sticker_id: s.id } });
            } catch (e: any) { toast(e.message, 'error'); }
          }}
        />
      )}
    </>
  );

  return (
    <>
    <div className="composer-wrap" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (canAttach) void addFiles(e.dataTransfer.files); }}>
      {held.length > 0 && <HeldBanner ids={held} onClose={() => setHeld([])} onSend={() => void sendAnyway(held).then(() => { setHeld([]); if (text.trim() || files.length) return submit(); }).catch((e) => toast(e.message, 'error'))} />}
      {serverId && <CalmBanner serverId={serverId} channelId={channelId} />}
      {dm && !dm.bot && <ClockHint userId={dm.id} />}
      {slow > 0 && (
        <div className={`slowmode-bar ${left > 0 ? 'waiting' : ''}`}>
          <Ic n="timer" /> Mode lent : {fmtSlow(slow)}
          {slowExempt ? <small>(vous n'êtes pas concerné)</small> : left > 0 ? <b>· encore {fmtSlow(left)}</b> : null}
        </div>
      )}
      {(replyTo || editing) && (
        <div className="reply-bar">
          {editing ? 'Modification du message' : <><Ic n="reply" /> Réponse à <b translate="no">{displayName(replyTo!.author)}</b></>}
          <button className="icon-btn" onClick={() => { clearReply(); clearEdit(); setText(''); }}><Ic n="x" /></button>
        </div>
      )}
      {files.length > 0 && (
        <div className="file-previews">
          {files.map((f, i) => (
            <div key={i} className={`file-preview ${/^(image|video)\//.test(f.mime) ? 'media' : ''} ${f.spoiler && !f.viewOnce ? 'spoiled' : ''}`}>
              {f.mime.startsWith('image/') ? <div className="file-preview-img"><BlobImg blob={f.blob} /></div> : <span><Ic n={f.mime.startsWith('video/') ? 'video' : 'file'} /></span>}
              <small translate="no">{f.name}</small>
              <button className="icon-btn" title="Retirer" aria-label={`Retirer ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Ic n="x" /></button>
              {canViewOnce && f.mime.startsWith('image/') && (
                <button className={`spoiler-toggle ${f.viewOnce ? 'on' : ''}`} aria-pressed={!!f.viewOnce} onClick={() => setFiles(files.map((x, j) => (j === i ? { ...x, viewOnce: !x.viewOnce } : x)))}>
                  <Ic n="timer" /> Vue unique
                </button>
              )}
              {/^image\/(png|jpe?g|webp|avif|bmp)$/.test(f.mime) && <button className="spoiler-toggle" onClick={() => setRetouch(f)}><Ic n="edit" /> Retoucher</button>}
              {!f.viewOnce && /^(image|video)\//.test(f.mime) && (
                <button className={`spoiler-toggle ${f.spoiler ? 'on' : ''}`} aria-pressed={!!f.spoiler} onClick={() => setFiles(files.map((x, j) => (j === i ? { ...x, spoiler: !x.spoiler } : x)))}>
                  <Ic n={f.spoiler ? 'eyeOff' : 'eye'} /> {f.spoiler ? 'En spoiler' : 'Mettre en spoiler'}
                </button>
              )}
            </div>
          ))}
          {files.length === 2 && files.every((f) => f.mime.startsWith('image/') && !f.viewOnce && !f.spoiler) && (
            <button className={`spoiler-toggle compare-toggle ${files[0].compare ? 'on' : ''}`} aria-pressed={!!files[0].compare} onClick={() => setFiles(files.map((f) => ({ ...f, compare: !files[0].compare })))}><Ic n="columns" /> Comparer avant et après</button>
          )}
          {files.some((f) => f.viewOnce) && <p className="hint vo-help">Chaque personne pourra ouvrir la photo une seule fois. Elle est effacée du serveur quand tout le monde l’a ouverte, ou après 7 jours. Une capture d’écran reste possible.</p>}
          {busy && <span className="hint">Envoi…</span>}
        </div>
      )}
      {retouch && <ImageEditor blob={retouch.blob} name={retouch.name} onClose={() => setRetouch(null)} onDone={(r) => { setFiles((l) => l.map((x) => (x === retouch ? { ...x, ...r, mime: r.blob.type } : x))); setRetouch(null); }} />}
      {formulas.length > 0 && (
        <div className="math-preview">
          <small><Ic n="eye" /> Aperçu de la formule</small>
          <div dangerouslySetInnerHTML={{ __html: renderMarkdown(formulas.map((f) => `$$${f}$$`).join('\n')) }} />
        </div>
      )}
      {recorded && (
        <div className="rec-preview">
          <span><Ic n="mic" /> Pré-écoute ({fmtDuration(recorded.duration)}) :</span>
          <VoicePlayer url={recorded.url} duration={recorded.duration} preview />
          <button onClick={() => setRecorded(null)}>Supprimer</button>
          <button className="primary" onClick={() => void sendRec()}>Envoyer</button>
        </div>
      )}
      {dictation && <DictationBar start={dictation.start} busy={dictation.busy} onEnd={(keep) => { dictKeep.current = keep; dictation.rec?.stop(); }} />}
      {suggest && suggestions.length > 0 && (
        <div className="suggestions">
          {suggestions.map((s: any, i: number) => (
            <button key={s.key} className={i === sel ? 'active' : ''} onMouseDown={(e) => { e.preventDefault(); applySuggestion(s); }}>
              {s.user && <Avatar user={s.user} size={22} />}
              {s.emoji && <img className="emoji" src={s.emoji.url} alt="" />}
              <b>{s.label}</b> <small>{s.sub}</small>
            </button>
          ))}
        </div>
      )}
      {from && text && !editing && (
        <div className="draft-bar"><Ic n={from.device === 'phone' ? 'phoneDevice' : 'screen'} /><span>{from.device === 'phone' ? 'Brouillon commencé sur votre téléphone' : 'Brouillon commencé sur un autre appareil'}{from.at ? `, ${agoShort(from.at)}` : ''}</span><button onClick={() => { touched.current = true; setText(''); }}>Effacer</button></div>
      )}
      <div className="composer" ref={composerRef}>
        {canAttach && (
          <>
            {/* Application Android : galerie intégrée (accès demandé une fois) ; ailleurs, le sélecteur de fichiers. */}
            <button className="icon-btn attach" title="Joindre des photos ou des fichiers" onClick={() => (hasGallery() ? setGallery(true) : pickFiles())}>＋</button>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ''; }} />
          </>
        )}
        {recording ? (
          <div className="recording-bar"><span className="rec-dot" /> <span className="rec-label">Enregistrement…</span> <b className="rec-time">{fmtDuration(recTime)}</b></div>
        ) : (
          <textarea
            ref={ta}
            rows={1}
            value={text}
            placeholder={S().threadId === channelId ? 'Répondre…' : galleryRoom ? 'Ajouter une photo ou une vidéo, avec une légende' : `Envoyer un message ${title.startsWith('#') ? 'dans ' : 'à '}${title}`}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKey}
            onFocus={onTextFocus}
            enterKeyHint={TOUCH ? 'enter' : 'send'}
            onPaste={(e) => { if (e.clipboardData.files.length && canAttach) { e.preventDefault(); void addFiles(e.clipboardData.files); } }}
            maxLength={4000}
          />
        )}
        <div className="composer-tools">
          {expiry && <span className="expiry-pill" title="Suppression programmée"><Ic n="clock" /> {EXPIRY.find((x) => x[0] === expiry)?.[1]}</span>}
          {!(TOUCH && (text.trim() || files.length) && !recording) && <button className="icon-btn tool-mic" title={recording ? 'Arrêter' : 'Message vocal'} onClick={recording ? stopRec : () => void startRec()}>{recording ? <Ic n="stop" /> : <Ic n="mic" />}</button>}
          {!recording && <>
          <button className="icon-btn hide-mobile tool-gif" title="GIF" onClick={() => (picker === 'gif' ? closePanels() : showPanel('gif'))}>GIF</button>
          <button className="icon-btn hide-mobile tool-sticker" title="Autocollants" onClick={() => (picker === 'sticker' ? closePanels() : showPanel('sticker'))}><Ic n="sticker" /></button>
          {docked && picker
            ? <button className="icon-btn tool-keyboard" title="Revenir au clavier" aria-label="Revenir au clavier" onClick={backToKeyboard}><Ic n="keyboard" /></button>
            : <button className="icon-btn tool-emoji" title="Emojis" onClick={() => (picker === 'emoji' ? closePanels() : showPanel('emoji'))}><Ic n="smile" /></button>}
          {docked && showMore
            ? <button className="icon-btn tool-keyboard" title="Revenir au clavier" aria-label="Revenir au clavier" onClick={backToKeyboard}><Ic n="keyboard" /></button>
            : <button className="icon-btn tool-more" title="Plus d'options" onClick={() => (showMore ? closePanels() : showPanel('more'))}><Ic n="more" /></button>}
          </>}
          {TOUCH && !recording && (text.trim() || files.length > 0) && (
            <button className="icon-btn send-btn" title="Envoyer" onMouseDown={(e) => e.preventDefault()} onClick={() => void submit()} disabled={busy}><Ic n="send" /></button>
          )}
        </div>
        {gallery && <GalleryPicker onPick={(f) => void addFiles(f)} onFiles={pickFiles} onClose={() => setGallery(false)} />}
        {!docked && panels}
      </div>
    </div>
    {docked && panelOpen && (
      <div className="composer-dock" ref={dockRef} data-panel={picker ?? 'more'} style={{ height: dockH }}>
        {picker && (
          <div className="dock-tabs" role="group" aria-label="Emojis, GIF et autocollants">
            {([['emoji', 'Emojis'], ['gif', 'GIF'], ['sticker', 'Autocollants']] as const).map(([k, l]) => (
              <button key={k} className={picker === k ? 'active' : ''} aria-pressed={picker === k} onClick={() => setPicker(k)}>{l}</button>
            ))}
            {picker === 'emoji' && <button className="icon-btn dock-erase" aria-label="Effacer" onClick={eraseLast}><Ic n="erase" /></button>}
          </div>
        )}
        {panels}
      </div>
    )}
    </>
  );
}

/** « il y a 5 min ». */
const agoShort = (iso: string) => {
  const s = Math.min(0, (new Date(iso).getTime() - Date.now()) / 1000);
  const f = new Intl.RelativeTimeFormat(loc(), { numeric: 'auto', style: 'short' });
  return s > -60 ? f.format(0, 'second') : s > -3600 ? f.format(Math.round(s / 60), 'minute') : s > -86400 ? f.format(Math.round(s / 3600), 'hour') : f.format(Math.round(s / 86400), 'day');
};

function DictationBar({ start, busy, onEnd }: { start: number; busy: boolean; onEnd: (keep: boolean) => void }) {
  const [now, setNow] = useState(Date.now());
  const s = (now - start) / 1000;
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  // Deux minutes au plus : au-delà, la transcription serait trop longue.
  useEffect(() => { if (s >= 120 && !busy) onEnd(true); }, [s >= 120]);
  return <div className="vx-line on dictation" role="status"><Ic n="mic" /><span><b>{busy ? 'Transcription…' : 'Dictée en cours'}</b><small>{fmtDuration(Math.min(s, 120))} · transcrite sur le serveur Zouplin, puis effacée</small></span>{!busy && <><button onClick={() => onEnd(false)}>Annuler</button><button className="primary" onClick={() => onEnd(true)}>Terminer</button></>}</div>;
}
