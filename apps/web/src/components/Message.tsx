import { McHead } from './Minecraft';
import { CAPSULE_OPEN, CapsuleHead, CapsuleNotice } from './Capsules';
import { Compare } from './Compare';
import { startChoose } from '../lib/choose';
import { canPause, canSpeak, pauseSpeaking, speak, stopSpeaking, useSpeech } from '../lib/speech';
import { projectsOf } from './MessageTask';
import { SocialCard } from './Social';
import { Ic, type IconName } from './Icon';
import { uiConfirm } from '../lib/dialog';
import React, { memo, useEffect, useRef, useState } from 'react';
import { MemberMenu } from './MemberRoles';
import { actionContent, renderCommand } from '../lib/commands';
import { botComponent, renderBotText } from './Bots';
import { GithubMark } from './Icon';
import { cardCodes } from '../lib/card';
import { CardEmbed } from './CardView';
import { InviteEmbed, inviteCodes, vanityCodes } from './InviteEmbed';
import { LinkEmbed, previewUrls } from './LinkEmbed';
import { GithubCard } from './Github';
import { api, mediaUrl } from '../lib/api';
import { appCommands, dismissEphemeral, runAppCommand } from '../lib/botapps';
import { decryptFileUrl, decryptPayload, EncAttachment, PlainPayload, keyChanged } from '../lib/crypto';
import { extImg } from '../lib/extimg';
import { isEmojiOnly, mentionsToText, renderMarkdown } from '../lib/markdown';
import { readableText, readPayload, sendMessage } from '../lib/send';
import { canForward, parseForward } from '../lib/forward';
import { saveFileAs } from '../lib/download';
import { CallCard, parseCall } from './CallCard';
import { settings, useSettings } from '../lib/settings';
import { gifIdFromUrl, isGifSource, isKlipy, loadPrivateGifs, toggleFavGif, togglePrivateGif, usePrivateGifs } from '../lib/gifs';
import { nameStyle, roleIconClass, useTopRole } from '../lib/profileStyle';
import { displayName, findChannel, getUser, hasPerm, Message, openModal, patchMessage, PERMS, S, setS, toast, useStore } from '../lib/store';
import { Checklist } from './Checklists';
import { EmojiPicker } from './Pickers';
import { ViewOnce } from './ViewOnce';
import { ThreadLink } from './Discussion';
import { QueuedNote } from './Offline';
import { SpoilerImage } from './Spoiler';
import { Poll, PollResult } from './Polls';
import { TranslationBox, useTranslation } from './Translate';
import { VoicePlayer } from './VoicePlayer';
import { Avatar, Boundary, ContextMenu, copy, fmtBytes, fmtDuration, fmtTime, MenuItem, useSeen, UserBadges, RoleIcon } from './ui';
import { f, loc } from '../lib/i18n';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '', '👀'];

// ------------------------------------------------------------------ Déchiffrement

/** Message fait d'un seul bloc de code : affiché sans bulle autour. */
const ONLY_CODE = /^\s*```(?:(?!```)[\s\S])*```\s*$/;

/** Cartes publiées au nom d'un membre, dont le contenu vient du serveur. */
const isCard = (kind: string) => ['players', 'dates', 'tournament', 'form'].includes(kind);

export function useDecrypted(m: Message): { payload: PlainPayload | null; error: string | null } {
  const locked = useStore((s) => s.e2eeLocked);
  const [state, setState] = useState<{ payload: PlainPayload | null; error: string | null }>(() =>
    m.encrypted ? { payload: null, error: null } : { payload: { text: m.content, attachments: [] }, error: null },
  );
  useEffect(() => {
    if (!m.encrypted) {
      // Même texte qu'à l'affichage : ne pas dessiner chaque message deux fois à l'ouverture d'un salon.
      setState((s) => (s.payload && !s.error && s.payload.text === m.content && !s.payload.attachments?.length && Object.keys(s.payload).length === 2 ? s : { payload: { text: m.content, attachments: [] }, error: null }));
      return;
    }
    if (m.pending) {
      setState({ payload: { text: m.content, attachments: [] }, error: null });
      return;
    }
    let alive = true;
    (m.kind === 'capsule' ? readPayload(m) : decryptPayload(m.content, { author: m.author_id, channel: m.channel_id }))
      .then((p) => alive && setState({ payload: p, error: null }))
      .catch((e) => alive && setState({ payload: null, error: locked ? 'Clé verrouillée' : e.message || 'Indéchiffrable' }));
    return () => {
      alive = false;
    };
  }, [m.content, m.encrypted, m.pending, locked, m.capsule?.key]);
  return state;
}

// ------------------------------------------------------------------ Pièces jointes

export function useAttachmentUrl(a: any, secret?: EncAttachment) {
  const [url, setUrl] = useState<string | null>(secret ? null : mediaUrl(a.url));
  useEffect(() => {
    if (!secret) return;
    let alive = true;
    decryptFileUrl(mediaUrl(secret.url), secret.key, secret.iv, secret.mime)
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setUrl(null));
    return () => {
      alive = false;
    };
  }, [secret?.url]);
  return url;
}

/** GIF envoyé : étoile au survol pour l'ajouter ou le retirer des favoris. */
function SentGif({ src, secret, url, name, w, h }: { src: string | null; secret?: EncAttachment; url: string; name: string; w?: number; h?: number }) {
  const id = src ? gifIdFromUrl(src) : null;
  const publicFav = (useSettings().favoriteGifs ?? []).some((f) => f.id === id);
  const privFav = usePrivateGifs((p) => !!secret && p.list.some((x) => x.url === secret.url));
  useEffect(() => {
    if (!id && secret) void loadPrivateGifs();
  }, [id, secret?.url]);
  const fav = id ? publicFav : privFav;
  return (
    <div className="sent-gif">
      <img className="attachment-img" src={url} alt={name} loading="lazy" onClick={() => openModal('image', { url, name })} decoding="async" style={w && h ? { aspectRatio: `${w}/${h}` } : undefined} />
      <button
        className={`gif-fav ${fav ? 'on' : ''}`}
        title={fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
        onClick={async (e) => {
          e.stopPropagation();
          try {
            if (id && src) toggleFavGif({ id, url: src, width: w, height: h });
            else if (secret) await togglePrivateGif(secret);
            toast(fav ? 'GIF retiré des favoris' : 'GIF ajouté aux favoris');
          } catch (er: any) {
            toast(er.message, 'error');
          }
        }}
      >
        <Ic n="star" />
      </button>
    </div>
  );
}

/** Image ou vidéo marquée « spoiler » par la personne qui l'envoie. */
/** Annonces venues d'un autre serveur : étiquette et explication. */
const AUTO = ['automation', 'replies'];

/** Photo des bots intégrés : l'icône de l'application. */
function BotLogo({ size = 40 }: { size?: number }) {
  return <img className="bot-logo" src="/icon-192.png" alt="" width={size} height={size} />;
}

/** Image d'un message sans compte : logo GitHub, icône de Zouplin pour ses bots, ou dessin du webhook. */
function WebhookAvatar({ w }: { w: any }) {
  const src: string = w.source ?? '';
  if (AUTO.includes(src)) return <BotLogo />;
  const github = w.github ? w.name === 'GitHub' : src === 'github';
  return (
    <span className={`webhook-avatar ${github ? 'github-avatar' : ''}`}>
      {SHARED[src] ? w.name.slice(0, 2).toUpperCase() : github ? <GithubMark /> : <Ic n={w.github ? 'folderGit' : src === 'rss' ? 'rss' : 'webhook'} />}
    </span>
  );
}
/** Événements du jeu relié : une ligne discrète au lieu d'un message. */
const MC_EVENT: Record<string, IconName> = { join: 'login', leave: 'logout', death: 'skull', advancement: 'trophy', alert: 'pickaxe' };
const SHARED: Record<string, [string, string]> = { follow: ['SUIVI', "Annonce d'un salon suivi"], ally: ['ALLIÉ', "Annonce d'un serveur allié"], ally_own: ['VOUS', 'Annonce de votre serveur'] };

export const isSpoiler = (a: any, secret?: EncAttachment) => !!(secret ? secret.spoiler : a.spoiler) && /^(image|video)\//.test(secret?.mime ?? a.mime ?? '');

function Attachment({ a, secret, kind, sender }: { a: any; secret?: EncAttachment; kind: string; sender?: string }) {
  if (a.deleted) return <div className="attachment gone"><Ic n="imageOff" /> Fichier supprimé</div>;
  return <LiveAttachment a={a} secret={secret} kind={kind} sender={sender} />;
}

function LiveAttachment({ a, secret, kind, sender }: { a: any; secret?: EncAttachment; kind: string; sender?: string }) {
  const url = useAttachmentUrl(a, secret);
  const mime: string = secret?.mime ?? a.mime ?? '';
  const name: string = secret?.name ?? a.name ?? 'fichier';
  const size: number = secret?.size ?? a.size ?? 0;
  if (!url) return <div className="attachment loading"><Ic n="lock" /> Déchiffrement…</div>;
  if (kind === 'voice' || (mime.startsWith('audio/') && kind !== 'default')) return <VoicePlayer url={url} duration={secret?.duration ?? a.duration} mime={mime} priv={!!secret} />;
  const gifSrc = isGifSource(secret?.source) ? secret!.source! : isGifSource(a.url) ? a.url : !secret && mime === 'image/gif' ? mediaUrl(a.url) : null;
  if (gifSrc || (secret && mime === 'image/gif'))
    return <SentGif src={gifSrc} secret={secret} url={url} name={name} w={secret?.width ?? a.width} h={secret?.height ?? a.height} />;
  if (mime.startsWith('image/'))
    return (
      <img
        className={`attachment-img ${kind === 'flame_photo' ? 'flame-photo' : ''}`}
        src={url}
        alt={name}
        loading="lazy"
        onClick={() => openModal('image', { url, name })}
        style={secret?.width ? { aspectRatio: `${secret.width}/${secret.height}` } : undefined}
      />
    );
  if (mime.startsWith('video/'))
    return (
      <div className="attachment-video-wrap">
        <video className="attachment-video" src={url} controls preload="metadata" />
        <button
          type="button"
          className="video-expand"
          title="Agrandir la vidéo (zoom et plein écran)"
          onClick={(e) => {
            const v = (e.currentTarget.previousElementSibling as HTMLVideoElement | null);
            const time = v?.currentTime ?? 0;
            v?.pause();
            openModal('video', { url, name, time });
          }}
        ><Ic n="expand" /></button>
      </div>
    );
  if (mime.startsWith('audio/')) return <VoicePlayer url={url} mime={mime} />;
  return (
    <div className="attachment-file">
      <span className="file-icon"><Ic n="file" /></span>
      <span className="file-meta">
        <b>{sender ? `${sender} a envoyé un fichier` : 'Fichier envoyé'}</b>
        <small title={name}>{name}{size > 0 && ` · ${fmtBytes(size)}`}</small>
      </span>
      <button
        type="button"
        className="file-download"
        title={`Télécharger ${name}`}
        aria-label={`Télécharger ${name}`}
        onClick={() => void saveFileAs(url, name, mime)}
      ><Ic n="download" /></button>
    </div>
  );
}

/** Deux images envoyées avec « Comparer avant et après ». */
const isPair = (l: any[], sec: EncAttachment[]) => l.length === 2 && l.every((a, i) => { const x: any = a.encrypted ? sec[i] : a; return !a.deleted && !!x?.compare && !x.spoiler && /^image\//.test(x.mime ?? ''); });
function Pair({ m, secret }: { m: Message; secret: EncAttachment[] }) {
  const [a, b] = m.attachments;
  const before = useAttachmentUrl(a, a.encrypted ? secret[0] : undefined), after = useAttachmentUrl(b, b.encrypted ? secret[1] : undefined);
  if (!before || !after) return <div className="attachment loading"><Ic n="lock" /> Déchiffrement…</div>;
  const size: any = b.encrypted ? secret[1] : b;
  return <Compare before={before} after={after} ratio={size.width && size.height ? `${size.width}/${size.height}` : undefined} onOpen={(x) => openModal('image', { url: x ? after : before, name: x ? 'Après' : 'Avant' })} />;
}

// ------------------------------------------------------------------ Message

function ReplyPreview({ r }: { r: any }) {
  const [text, setText] = useState<string>(r.encrypted || typeof r.content !== 'string' ? '' : r.content);
  useEffect(() => {
    if (r.encrypted && r.content) decryptPayload(r.content, { author: r.author_id ?? r.author?.id }).then((p) => setText(typeof p.text === 'string' ? p.text : '')).catch(() => setText('Message chiffré'));
  }, [r.content, r.encrypted]);
  return (
    <div className="reply-preview" onClick={() => document.getElementById('msg-' + r.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
      ↪ <Avatar user={r.author} size={16} noFrame /> <b translate="no">{displayName(r.author)}</b> <span>{r.author?.banned ? 'Message d’un utilisateur banni' : (mentionsToText(text) || (r.kind === 'checklist' ? 'Liste à cocher' : r.kind === 'players' ? 'Recherche de joueurs' : r.kind === 'dates' ? 'Recherche de date' : r.kind === 'tournament' ? 'Tournoi' : r.kind === 'form' ? 'Formulaire' : '[pièce jointe]')).slice(0, 120)}</span>
    </div>
  );
}

type Props = { m: Message; grouped: boolean; onReply: (m: Message) => void; onEdit: (m: Message) => void; serverId: number | null; readBy?: number[] };

/** Messages auxquels j'ai répondu, calculés une seule fois par version de la liste (au lieu d'un parcours par message). */
const repliesCache = new WeakMap<object, { me: number; ids: Set<number> }>();
const NO_REPLIES = new Set<number>();
function myReplies(list: Message[] | undefined, meId: number): Set<number> {
  if (!list) return NO_REPLIES;
  const hit = repliesCache.get(list);
  if (hit && hit.me === meId) return hit.ids;
  const ids = new Set<number>();
  for (const x of list) {
    if (x.author_id !== meId) continue;
    const r = x.reply_to_id ?? x.reply_to?.id;
    if (r) ids.add(r);
  }
  repliesCache.set(list, { me: meId, ids });
  return ids;
}

function MessageItem({ m, grouped, onReply, onEdit, serverId, readBy }: Props) {
  const topRole = useTopRole(serverId, m.author_id);
  const me = useStore((s) => s.me);
  // Messages système (bienvenue, bots, modération) : réaffichés quand les noms des membres cités arrivent.
  useStore((s) => (m.kind === 'system' ? (m.content?.match(/\d+/g) ?? []).map((id) => displayName(s.users[Number(id)])).join('|') : ''));
  // Grades et mentions de rôle : réaffichés quand les rôles du serveur arrivent (message ouvert avant eux).
  useStore((s) => (serverId && m.content && /\[\[rank:|<@&/.test(m.content) ? s.servers[serverId]?.roles : null));
  const devMode = settings().devMode;
  const { payload, error } = useDecrypted(m);
  const rootRef = useRef<HTMLDivElement>(null);
  const seen = useSeen(rootRef, (useSettings().autoTranslateChannels ?? []).includes(m.channel_id));
  const tr = useTranslation(m.channel_id, payload && m.kind !== 'system' ? parseForward(payload.text)?.text ?? payload.text : '', m.encrypted, m.author_id === S().me?.id, seen);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // Écran tactile : appui long = barre d'actions (fermée en touchant ailleurs), glisser à droite = répondre.
  const [actionsOpen, setActionsOpen] = useState(false);
  const touch = useRef<{ x: number; y: number; t: number; timer: number; swiping: boolean } | null>(null);
  useEffect(() => {
    if (!actionsOpen) return;
    const close = (e: Event) => { if (!rootRef.current?.querySelector('.msg-actions')?.contains(e.target as Node)) setActionsOpen(false); };
    const t = setTimeout(() => document.addEventListener('pointerdown', close), 0);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', close); };
  }, [actionsOpen]);
  const onTouchStart = (e: React.TouchEvent) => {
    if (m.id < 0 || e.touches.length !== 1) return;
    const p = e.touches[0];
    const timer = window.setTimeout(() => {
      if (touch.current && !touch.current.swiping) {
        navigator.vibrate?.(15);
        setActionsOpen(true);
        touch.current = null;
      }
    }, 450);
    touch.current = { x: p.clientX, y: p.clientY, t: Date.now(), timer, swiping: false };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const st = touch.current;
    if (!st) return;
    const p = e.touches[0];
    const dx = p.clientX - st.x;
    const dy = p.clientY - st.y;
    if (!st.swiping) {
      if (Math.abs(dy) > 10) { clearTimeout(st.timer); touch.current = null; return; }
      // Glisser vers la gauche pour répondre (vers la droite, c'est le menu des salons).
      if (dx < -12 && Math.abs(dx) > Math.abs(dy) * 1.5) { st.swiping = true; clearTimeout(st.timer); }
      else return;
    }
    const el = rootRef.current;
    if (el) {
      const d = Math.min(0, Math.max(dx, -90));
      el.style.transform = `translateX(${d}px)`;
      el.classList.toggle('swipe-ready', dx < -70);
    }
  };
  const onTouchEnd = () => {
    const st = touch.current;
    touch.current = null;
    if (!st) return;
    clearTimeout(st.timer);
    const el = rootRef.current;
    if (st.swiping && el) {
      const ready = el.classList.contains('swipe-ready');
      el.style.transition = 'transform 0.15s';
      el.style.transform = '';
      el.classList.remove('swipe-ready');
      setTimeout(() => { el.style.transition = ''; }, 160);
      if (ready) { navigator.vibrate?.(10); onReply(m); }
    }
  };
  const [memberMenu, setMemberMenu] = useState<{ x: number; y: number } | null>(null);
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!picker) return;
    const close = () => setPicker(null);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [picker]);
  // Message de webhook ou de flux RSS : nom et avatar du webhook, sans profil à ouvrir.
  const author = m.webhook
    ? ({ id: 0, username: m.webhook.name, display_name: m.webhook.name, avatar_url: m.webhook.avatar_url ?? null } as any)
    : m.author_id ? getUser(m.author_id) ?? m.author : null;
  const mine = m.author_id === me?.id;
  // Action déjà rendue par moi (une réponse à ce message existe) : plus de bouton « Rendre ».
  const answered = useStore((s) => !!me && myReplies(s.messages[m.channel_id], me.id).has(m.id));
  const canManage = serverId ? hasPerm(serverId, PERMS.MANAGE_MESSAGES, m.channel_id) : false;
  const canPin = hasPerm(serverId, PERMS.PIN_MESSAGES, m.channel_id);
  // Mentionné : directement, par @everyone/@here, ou via un rôle que l'on possède (calculé ici avec nos rôles à jour).
  const myRoles: number[] = serverId ? S().servers[serverId]?.me?.roles ?? [] : [];
  const roleHit = !m.encrypted && !m.webhook && myRoles.length > 0 && m.content?.includes('<@&') && [...m.content.matchAll(/<@&(\d{1,18})>/g)].some((x) => myRoles.includes(Number(x[1])));
  const mentioned = !!me && (m.mentions?.includes(me.id) || m.mentions?.includes(-1) || roleHit);

  const react = async (emoji: string) => {
    const r = m.reactions.find((x) => x.emoji === emoji);
    const path = `/channels/${m.channel_id}/messages/${m.id}/reactions/${encodeURIComponent(emoji)}`;
    try {
      await api(path, { method: r?.me ? 'DELETE' : 'PUT' });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const readable = m.kind !== 'system' && payload && canSpeak() ? parseForward(payload.text)?.text ?? payload.text : '';
  const items: MenuItem[] = [
    { label: 'Lire à voix haute', onClick: () => speak(m.id, readable), hidden: !readable || !settings().readAloud },
    { label: 'Répondre', onClick: () => onReply(m) },
    // Sélecteur d'emojis centré à l'écran (sur téléphone, il n'y a plus de réactions rapides dans la barre).
    { label: 'Réagir', onClick: () => setPicker({ x: Math.max(8, Math.round((window.innerWidth - 360) / 2)), y: Math.max(8, Math.round((window.innerHeight - 410) / 2)) }), hidden: m.id < 0 },
    { label: 'Transférer', onClick: () => openModal('forward', { message: m }), hidden: !canForward(m) || (m.encrypted && !payload) },
    { label: 'Choisir plusieurs messages', onClick: () => startChoose(m.channel_id, m.id), hidden: m.id < 0 || m.kind === 'system' || !!(m as any).ephemeral_id },
    { label: 'Voir les réactions', onClick: () => openModal('reactions', { message: m, serverId }), hidden: !m.reactions.length },
    { label: 'Ouvrir une discussion', onClick: () => openModal('createThread', { message: m }), hidden: !!m.thread || m.id < 0 || m.kind === 'system' || !!S().threadInfo[m.channel_id]?.parent },
    { label: 'Créer une tâche', onClick: async () => openModal('messageTask', { message: m, serverId, text: await readableText(m) }), hidden: !serverId || m.id < 0 || m.encrypted || m.kind !== 'default' || !m.content || !projectsOf(S().servers[serverId]).length },
    { label: 'Modifier', onClick: () => onEdit(m), hidden: !mine || m.kind !== 'default' },
    { label: m.pinned ? 'Désépingler' : 'Épingler', onClick: () => void api(`/channels/${m.channel_id}/pins/${m.id}`, { method: m.pinned ? 'DELETE' : 'PUT' }).catch((e) => toast(e.message, 'error')), hidden: !canPin },
    {
      label: m.bookmarked ? 'Retirer des messages enregistrés' : 'Enregistrer le message',
      onClick: async () => {
        await api(`/me/bookmarks/${m.id}`, { method: m.bookmarked ? 'DELETE' : 'PUT', body: m.bookmarked ? undefined : {} });
        patchMessage(m.channel_id, m.id, { bookmarked: !m.bookmarked });
        toast(m.bookmarked ? 'Retiré des messages enregistrés' : 'Message enregistré');
      },
    },
    { label: 'Me le rappeler', onClick: () => openModal('reminder', { message: m }), hidden: m.id < 0 || m.kind === 'system' },
    { label: 'Me relancer sans réponse', onClick: () => openModal('nudge', { message: m }), hidden: m.id < 0 || !mine || !!serverId || !S().privateChannels.some((c) => c.id === m.channel_id && c.kind !== 'self') },
    { label: tr.open ? 'Masquer la traduction' : 'Traduire', onClick: () => void tr.flip(), hidden: !tr.can },
    { label: 'Copier le texte', onClick: async () => copy(await readableText(m)) },
    ...(m.id > 0 && !m.encrypted ? appCommands(serverId, 'message').map((c): MenuItem => ({ label: `Applications › ${c.name} (${c.bot?.username ?? 'bot'})`, onClick: () => void runAppCommand(m.channel_id, c, m.id) })) : []),
    { label: 'Ignorer ce message', onClick: () => dismissEphemeral(m), hidden: !(m as any).ephemeral_id },
    'sep',
    { label: "Copier l'identifiant", onClick: () => copy(String(m.id)), hidden: !devMode },
    { label: 'Informations techniques', onClick: () => openModal('messageInfo', { message: m }), hidden: !devMode },
    { label: 'Afficher le JSON', onClick: () => openModal('json', { title: 'Message ' + m.id, data: m }), hidden: !devMode },
    { label: 'Signaler', onClick: () => openModal('report', { targetType: 'message', targetId: m.id, message: m }), hidden: mine || m.kind === 'system' },
    {
      label: 'Supprimer',
      danger: true,
      hidden: !(mine || canManage),
      onClick: async () => {
        if (!(await uiConfirm('Supprimer ce message ?'))) return;
        await api(`/channels/${m.channel_id}/messages/${m.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
      },
    },
  ];

  // Clic droit sur l'avatar ou le nom dans un serveur : menu du membre (profil, rôles).
  const authorMenu = (e: React.MouseEvent) => {
    if (!serverId || !author) return;
    e.preventDefault();
    e.stopPropagation();
    setMemberMenu({ x: e.clientX, y: e.clientY });
  };

  const rawText = payload?.text ?? '';
  const fwd = parseForward(rawText);
  // Compte banni par l'équipe : son message n'est plus affiché.
  const banned = !m.webhook && !!(author as any)?.banned;
  const text = banned || (m.poll && payload?.poll) || m.checklist || isCard(m.kind) || m.kind === 'view_once' ? '' : fwd ? fwd.text : rawText;
  // La carte d'un dépôt GitHub montre déjà ses liens.
  const embeds = !!text && !m.webhook?.github;
  const roleNames = useSettings().roleNames;
  const secretAtt = payload?.attachments ?? [];
  const big = text && !m.attachments.length && isEmojiOnly(text);

  // Messages du système et des bots (giveaway, menu de rôles, ticket, appel…) : même clic droit
  // que les autres messages (répondre, réagir, épingler, enregistrer, supprimer…) et réactions affichées.
  if (m.kind === 'system') {
    const call = parseCall(m.content ?? '');
    const opened = CAPSULE_OPEN.exec(m.content ?? '');
    const card = call ? null : opened ? <CapsuleNotice channelId={m.channel_id} id={Number(opened[1])} /> : m.poll ? <PollResult m={m} /> : botComponent(m.content, m.channel_id, m);
    // Cartes des bots intégrés : signées Zouplin, avec l'icône de l'application.
    const bot = !!card && !opened;
    const onMenu = (e: React.MouseEvent) => {
      if (m.id < 0) return;
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY });
    };
    return (
      <div className={`msg system ${call ? 'call-msg' : card ? 'bot-msg' : ''} ${mentioned ? 'mentioned' : ''}`} id={'msg-' + m.id} onContextMenu={onMenu}>
        {call ? (
          <CallCard channelId={m.channel_id} content={m.content} createdAt={m.created_at} />
        ) : card ? (
          bot ? <div className="msg-row">
            <div className="msg-gutter"><BotLogo /></div>
            <div className="msg-body">
              <div className="msg-head"><b className="no-i18n">Zouplin</b><span className="webhook-tag" title="Bot intégré de Zouplin">BOT</span><time title={new Date(m.created_at).toLocaleString(loc())}>{fmtTime(m.created_at)}</time></div>
              {card}
            </div>
          </div> : card
        ) : (
          <>
            <span className="sys-icon"><BotLogo size={24} /></span>
            <span className="msg-content" dangerouslySetInnerHTML={{ __html: renderBotText(m.content) ?? renderMarkdown(m.content) }} />
            <time>{fmtTime(m.created_at)}</time>
          </>
        )}
        {m.reactions.length > 0 && (
          <div className="reactions sys-reactions">
            {m.reactions.map((r) => (
              <button
                key={r.emoji}
                className={`reaction ${r.me ? 'me' : ''}`}
                title="Clic droit : voir qui a réagi"
                onClick={() => react(r.emoji)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openModal('reactions', { message: m, serverId, emoji: r.emoji });
                }}
              >
                {r.emoji.startsWith('<:') ? <span dangerouslySetInnerHTML={{ __html: renderMarkdown(r.emoji) }} /> : r.emoji} {r.count}
              </button>
            ))}
          </div>
        )}
        {picker && (
          <div className="react-picker" style={{ left: picker.x, top: picker.y }}>
            <EmojiPicker onPick={(e) => { setPicker(null); void react(e); }} onClose={() => setPicker(null)} />
          </div>
        )}
        {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      </div>
    );
  }

  const mc = m.webhook?.source === 'minecraft' ? m.webhook.mc : undefined;
  const game = mc && MC_EVENT[mc.kind];
  if (mc && game) return (
    <div className="msg mc-event" id={'msg-' + m.id} onContextMenu={(e) => { if (m.id < 0) return; e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
      <Ic n={game} /><span>{mc.kind !== 'alert' && <><b className="no-i18n">{m.webhook!.name}</b>{' '}</>}<span className={mc.kind === 'death' ? 'no-i18n' : undefined}>{text}</span></span><time title={new Date(m.created_at).toLocaleString(loc())}>{fmtTime(m.created_at)}</time>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </div>
  );

  return (
    <div
      ref={rootRef}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      id={'msg-' + m.id}
      data-author={m.author_id ?? undefined}
      data-type={m.kind}
      className={`msg ${mine ? 'own' : ''} ${actionsOpen ? 'actions-open' : ''} ${grouped ? 'grouped' : ''} ${mentioned ? 'mentioned' : ''} ${m.pending ? 'pending' : ''} ${m.failed ? 'failed' : ''} ${m.kind === 'flame_photo' ? 'flame-msg' : ''}`}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      onDoubleClick={(e) => {
        // PC (souris) : double-clic sur son propre message pour le modifier directement.
        if (!mine || m.kind !== 'default' || m.pending || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
        if ((e.target as HTMLElement).closest('a, button, img, video, audio, input, textarea, .reactions, .spoiler')) return;
        window.getSelection()?.removeAllRanges();
        onEdit(m);
      }}
    >
      {m.reply_to && <ReplyPreview r={m.reply_to} />}
      <div className="msg-row">
        <div className="msg-gutter">
          {grouped ? (
            <time className="hover-time">{new Date(m.created_at).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })}</time>
          ) : (
            <button className="avatar-btn" onClick={() => author && !m.webhook && openModal('profile', { userId: author.id, serverId })} onContextMenu={m.webhook ? undefined : authorMenu}>
              {m.webhook?.source === 'minecraft' && m.webhook.mc?.uuid ? <McHead mc={m.webhook.id} uuid={m.webhook.mc.uuid} size={40} /> : m.webhook && !m.webhook.avatar_url ? <WebhookAvatar w={m.webhook} /> : <Avatar user={author} size={40} />}
            </button>
          )}
        </div>
        <div className="msg-body">
          {!grouped && (
            <div className="msg-head">
              <button className="msg-author" style={m.webhook ? undefined : nameStyle(author, topRole?.color, topRole?.gradient)} onClick={() => author && !m.webhook && openModal('profile', { userId: author.id, serverId })} onContextMenu={m.webhook ? undefined : authorMenu}>
                {!author && !m.webhook && m.author_id == null ? 'Utilisateur supprimé' : displayName(author)}
              </button>
              {m.webhook?.source === 'minecraft' ? <span className="webhook-tag" title={f('Écrit dans le jeu par {0}', m.webhook.mc?.player ?? '')}>MINECRAFT</span> : m.webhook && SHARED[m.webhook.source ?? ''] ? <span className="webhook-tag shared-tag" title={SHARED[m.webhook.source!][1]}>{SHARED[m.webhook.source!][0]}</span> : m.webhook && <span className="webhook-tag" title={m.webhook.github ? 'Bot des dépôts de ce serveur' : m.webhook.source === 'rss' ? 'Flux RSS' : m.webhook.source === 'github' ? 'Webhook GitHub' : AUTO.includes(m.webhook.source ?? '') ? 'Message envoyé tout seul par ce serveur' : 'Webhook'}>{m.webhook.github ? 'BOT' : m.webhook.source === 'rss' ? 'RSS' : AUTO.includes(m.webhook.source ?? '') ? 'AUTOMATIQUE' : 'WEBHOOK'}</span>}
              {!m.webhook && (author as any)?.bot && <span className={`bot-tag ${(author as any).bot_verified ? 'verified' : ''}`} title={(author as any).bot_verified ? 'Bot vérifié par l’équipe Zouplin' : 'Bot créé par un développeur'}>{(author as any).bot_verified && <Ic n="check" />}BOT</span>}
              {!m.webhook && !topRole?.badge && <RoleIcon role={topRole} className={roleIconClass(topRole)} />}
              {!m.webhook && roleNames && topRole?.color && <span className="vx-tag role-name no-i18n">{topRole.name}</span>}
              <UserBadges user={author} />
              {m.encrypted && (payload && keyChanged(m.author_id)
                ? <span className="e2ee-tag" title="La clé de chiffrement de cette personne a changé : vérifiez que c'est bien elle avant de lui faire confiance"><Ic n="alert" /></span>
                : <span className="e2ee-tag" title="Chiffré de bout en bout"><Ic n="lock" /></span>)}
              <time title={new Date(m.created_at).toLocaleString(loc())}>{fmtTime(m.created_at)}</time>
              {m.expires_at && <span className="ephemeral" title={'Autodestruction : ' + new Date(m.expires_at).toLocaleString(loc())}><Ic n="clock" /></span>}
            </div>
          )}
          {m.kind === 'capsule' && m.capsule && !banned && <CapsuleHead m={m} />}
          {m.kind === 'flame_photo' && <div className="flame-tag"><Ic n="flame" /> Photo de flamme du jour</div>}
          {!banned && fwd && <ForwardTag author={fwd.author} channel={fwd.channel} />}
          {banned ? (
            <div className="msg-content banned-msg"><Ic n="ban" /> Message d’un utilisateur banni</div>
          ) : error ? (
            <div className="msg-content undecryptable"><Ic n="lock" /> {error}</div>
          ) : m.encrypted && !payload ? (
            <div className="msg-content muted"><Ic n="lock" /> Déchiffrement…</div>
          ) : (
            m.webhook?.github ? <GithubCard c={m.webhook.github} /> : isKlipy(text) ? <SentGif src={text} url={text} name="GIF" /> : text && <div className={`msg-content ${big ? 'jumbo' : ''} ${ONLY_CODE.test(text) ? 'only-code' : ''}`} onClick={(e) => void giveBack(e, m)} dangerouslySetInnerHTML={{ __html: (m.webhook ? null : renderCommand(text, m.author_id ?? 0, !!m.reply_to_id || !!m.reply_to || answered)) ?? renderMarkdown(text) }} />
          )}
          {m.edited_at && <span className="edited">(modifié)</span>}
          {m.webhook?.source === 'ally_own' && !!m.webhook.also?.length && <small className="hint">Votre annonce, envoyée aussi à {new Intl.ListFormat(loc()).format(m.webhook.also)}</small>}
          {m.queued && <QueuedNote m={m} />}
          {embeds && inviteCodes(text).map((c) => <InviteEmbed key={c} code={c} />)}
          {!banned && embeds && cardCodes(text).map((c) => <CardEmbed key={'c' + c} code={c} />)}
          {embeds && !m.encrypted && vanityCodes(text).map((c) => <InviteEmbed key={'v' + c} code={c} quiet />)}
          {embeds && !error && settings().linkPreviews !== false && previewUrls(text).map((u) => <LinkEmbed key={u} url={u} />)}
          {!banned && !error && <TranslationBox t={tr} />}
          {!banned && m.sticker && <img className="sticker" src={mediaUrl(m.sticker.url)} alt={m.sticker.name} title={m.sticker.name} />}
          {!banned && !error && m.poll && (!m.encrypted || payload) && <Poll m={m} secret={payload?.poll} serverId={serverId} />}
          {!banned && isCard(m.kind) && <SocialCard content={m.content} serverId={serverId} />}
          {!banned && !error && m.checklist && (!m.encrypted || payload) && <Checklist m={m} secret={payload?.list} serverId={serverId} />}
          {!banned && !error && m.kind === 'view_once' && m.id > 0 && (!m.encrypted || payload) && <ViewOnce m={m} secret={payload?.view_once} />}
          {!banned && (m as any).components && <BotComponents m={m} />}
          {(m as any).ephemeral_id && <small className="eph-note"><Ic n="eye" /> Seul vous pouvez voir ce message · <button className="link-btn" onClick={() => dismissEphemeral(m)}>Ignorer</button></small>}
          {!banned && m.attachments.length > 0 && (
            <div className="attachments">
              {isPair(m.attachments, secretAtt) ? <Pair m={m} secret={secretAtt} /> : m.attachments.map((a, i) => (
                <SpoilerImage key={i} hidden={isSpoiler(a, a.encrypted ? secretAtt[i] : undefined)}><Attachment a={a} secret={a.encrypted ? secretAtt[i] : undefined} kind={m.kind} sender={!author && !m.webhook && m.author_id == null ? 'Utilisateur supprimé' : displayName(author)} /></SpoilerImage>
              ))}
            </div>
          )}
          {m.reactions.length > 0 && (
            <div className="reactions">
              {m.reactions.map((r) => (
                <button
                  key={r.emoji}
                  className={`reaction ${r.me ? 'me' : ''}`}
                  title="Clic droit ou appui long : voir qui a réagi"
                  onClick={() => react(r.emoji)}
                  onTouchStart={(e) => e.stopPropagation()}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openModal('reactions', { message: m, serverId, emoji: r.emoji });
                  }}
                >
                  {r.emoji.startsWith('<:') ? <span dangerouslySetInnerHTML={{ __html: renderMarkdown(r.emoji) }} /> : r.emoji} {r.count}
                </button>
              ))}
            </div>
          )}
          {m.thread && (
            <ThreadLink m={m} serverId={serverId} />
          )}
          {m.failed && <div className="form-error small"><Ic n="alert" /> {m.failed}</div>}
          {readBy && readBy.length > 0 && (
            <div className="read-by" title="Lu par">
              {readBy.slice(0, 5).map((id) => <Avatar key={id} user={getUser(id)} size={14} noFrame />)} Vu
            </div>
          )}
        </div>
        {m.id > 0 && <SpeakBar id={m.id} />}
        {m.id > 0 && (
          <div className="msg-actions">
            {QUICK_REACTIONS.slice(0, 4).map((e) => <button key={e} className="quick-react" onClick={() => { setActionsOpen(false); void react(e); }}>{e}</button>)}
            <button data-act="react" title="Ajouter une réaction" onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setPicker(picker ? null : { x: Math.max(8, Math.min(r.right - 360, window.innerWidth - 368)), y: Math.max(8, Math.min(r.bottom + 6, window.innerHeight - 410)) });
            }}><Ic n="smile" /></button>
            <button data-act="reply" title="Répondre" onClick={() => { setActionsOpen(false); onReply(m); }}><Ic n="reply" /></button>
            {readable && settings().readAloud && <button data-act="speak" title="Lire à voix haute" onClick={() => { setActionsOpen(false); speak(m.id, readable); }}><Ic n="volume" /></button>}
            {canForward(m) && <button title="Transférer" onClick={() => openModal('forward', { message: m })}><Ic n="forward" /></button>}
            <button title="Plus" onClick={(e) => { e.stopPropagation(); setActionsOpen(false); setMenu({ x: e.clientX, y: e.clientY }); }}><Ic n="more" /></button>
          </div>
        )}
      </div>
      {picker && (
        <div className="react-picker" style={{ left: picker.x, top: picker.y }}>
          <EmojiPicker onPick={(e) => { setPicker(null); void react(e); }} onClose={() => setPicker(null)} />
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {memberMenu && serverId && author && <MemberMenu serverId={serverId} userId={author.id} x={memberMenu.x} y={memberMenu.y} onClose={() => setMemberMenu(null)} />}
    </div>
  );
}

function SpeakBar({ id }: { id: number }) {
  const on = useSpeech((s) => s.id === id);
  const { paused, done, rate } = useSpeech();
  if (!on) return null;
  return <div className="speak-bar" role="status">{canPause() && <button className="icon-btn" aria-label={paused ? 'Reprendre' : 'Pause'} onClick={pauseSpeaking}><Ic n={paused ? 'play' : 'pause'} /></button>}<progress max={1} value={done} aria-hidden="true" /><small>Lecture · x{String(rate).replace('.', ',')}</small><button className="icon-btn" aria-label="Arrêter la lecture" onClick={stopSpeaking}><Ic n="x" /></button></div>;
}

/** Chaque message a son garde-fou : un contenu illisible n'efface plus toute la conversation. */
function SafeMessageItem(props: Parameters<typeof MessageItem>[0]) {
  return (
    <Boundary label="message" compact resetKey={props.m}>
      <MessageItem {...props} />
    </Boundary>
  );
}

export default memo(SafeMessageItem);

/** Bouton « Rendre le câlin » (et autres actions) : renvoie la même action à son auteur. */
async function giveBack(e: React.MouseEvent, orig: Message) {
  const channelId = orig.channel_id;
  const star = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-favgif]');
  if (star) {
    e.stopPropagation();
    const url = star.dataset.favgif!;
    const was = star.classList.contains('on');
    toggleFavGif({ id: gifIdFromUrl(url), url });
    star.classList.toggle('on', !was);
    star.title = was ? 'Ajouter aux favoris' : 'Retirer des favoris';
    toast(was ? 'GIF retiré des favoris' : 'GIF ajouté aux favoris');
    return;
  }
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.action-return');
  if (!btn || btn.disabled) return;
  const [code, author] = (btn.dataset.return ?? '').split(':');
  if (!code || !author) return;
  btn.disabled = true;
  try {
    // En réponse au message d'origine : c'est ce lien qui empêche de rendre deux fois (ou de rendre un retour).
    await sendMessage(channelId, { text: await actionContent(code, Number(author)), replyTo: orig });
    btn.classList.add('done');
  } catch (err: any) {
    btn.disabled = false;
    toast(err?.message ?? 'Envoi impossible', 'error');
  }
}

/** Bandeau d'un message transféré : « Transféré · de X dans #salon ». */
function ForwardTag({ author, channel }: { author: number; channel: number }) {
  const u = author ? getUser(author) : null;
  const c: any = channel ? findChannel(channel) : null;
  return (
    <div className="fwd-tag">
      <Ic n="forward" /> Transféré
      {u && <> · de <b translate="no">{displayName(u)}</b></>}
      {c && !c.members && <> dans <b translate="no">#{c.name}</b></>}
    </div>
  );
}

// ------------------------------------------------------------------ Boutons et menus des bots

/** Menu à choix multiples : cases à cocher puis « Valider » (entre min et max choix). */
function MultiSelect({ row, busy, onPick }: { row: any; busy: boolean; onPick: (vals: string[]) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const min = row.min ?? 1;
  const toggle = (v: string) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : p.length >= row.max ? p : [...p, v]));
  return (
    <div className="bc-multi">
      {row.placeholder && <small>{row.placeholder} ({min === row.max ? row.max : `${min} à ${row.max}`} choix)</small>}
      <div className="bc-row">
        {row.options.map((o: any) => (
          <button key={o.value} className={`bc-chip ${picked.includes(o.value) ? 'on' : ''}`} title={o.description} disabled={row.disabled || busy} onClick={() => toggle(o.value)}>{o.emoji} {o.label}</button>
        ))}
        <button className="bc-btn primary" disabled={row.disabled || busy || picked.length < min} onClick={() => { onPick(picked); setPicked([]); }}>Valider</button>
      </div>
    </div>
  );
}

/** Carte (embed) envoyée par un bot. */
function BotEmbed({ e }: { e: any }) {
  return (
    <div className="bot-embed" style={e.color ? ({ '--embed-color': e.color } as React.CSSProperties) : undefined}>
      <div className="be-main">
        {e.author?.name && (
          <div className="be-author">{e.author.icon && <img {...extImg(e.author.icon)} alt="" />}{e.author.url ? <a translate="no" href={e.author.url} target="_blank" rel="noreferrer noopener">{e.author.name}</a> : e.author.name}</div>
        )}
        {e.title && (e.url ? <a translate="no" className="be-title" href={e.url} target="_blank" rel="noreferrer noopener">{e.title}</a> : <b translate="no" className="be-title">{e.title}</b>)}
        {e.description && <div className="be-desc" dangerouslySetInnerHTML={{ __html: renderMarkdown(e.description) }} />}
        {e.fields?.length > 0 && (
          <div className="be-fields">
            {e.fields.map((f: any, i: number) => (
              <div key={i} className={`be-field ${f.inline ? 'inline' : ''}`}><b translate="no">{f.name}</b><div dangerouslySetInnerHTML={{ __html: renderMarkdown(f.value) }} /></div>
            ))}
          </div>
        )}
        {e.image && <img className="be-image" {...extImg(e.image)} alt="" loading="lazy" />}
        {(e.footer || e.timestamp) && <small className="be-footer">{e.footer}{e.footer && e.timestamp ? ' • ' : ''}{e.timestamp ? new Date(e.timestamp).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' }) : ''}</small>}
      </div>
      {e.thumbnail && <img className="be-thumb" {...extImg(e.thumbnail)} alt="" loading="lazy" />}
    </div>
  );
}

function BotComponents({ m }: { m: Message }) {
  const [busy, setBusy] = useState<string | null>(null);
  const rows: any[] = (m as any).components ?? [];
  const click = async (custom_id: string, values: string[] = []) => {
    setBusy(custom_id);
    try {
      const eph = (m as any).ephemeral_id;
      const r = await api<any>(eph ? `/channels/${m.channel_id}/ephemeral/${eph}/interact` : `/channels/${m.channel_id}/messages/${m.id}/interact`, { body: { custom_id, values } });
      if (!r.delivered) toast("Le bot ne répond pas pour l'instant", 'error');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setTimeout(() => setBusy(null), 600);
    }
  };
  return (
    <div className="bot-components">
      {rows.map((row, i) =>
        row.type === 'embed' ? <BotEmbed key={i} e={row} /> :
        row.type === 'buttons' ? (
          <div key={i} className="bc-row">
            {row.buttons.map((b: any, j: number) =>
              b.style === 'link' ? (
                <a key={j} className="bc-btn link" href={b.url} target="_blank" rel="noreferrer noopener">{b.emoji} {b.label} <Ic n="link" /></a>
              ) : (
                <button key={j} className={`bc-btn ${b.style}`} disabled={b.disabled || busy === b.id} onClick={() => void click(b.id)}>{b.emoji} {b.label}</button>
              ),
            )}
          </div>
        ) : row.type === 'select' ? (
          row.max > 1 ? <MultiSelect key={i} row={row} busy={busy === row.id} onPick={(vals) => void click(row.id, vals)} /> : (
          <select key={i} className="bc-select" disabled={row.disabled || busy === row.id} defaultValue=""
            onChange={(e) => { if (e.target.value) void click(row.id, [e.target.value]); }}>
            <option value="">{row.placeholder || 'Choisir…'}</option>
            {row.options.map((o: any) => <option key={o.value} value={o.value} title={o.description}>{o.emoji} {o.label}</option>)}
          </select>)
        ) : null,
      )}
    </div>
  );
}
