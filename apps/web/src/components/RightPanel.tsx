import { Bordered } from './CardBorder';
import { Ic, type IconName } from './Icon';
import { ProfileEffect } from './ProfileEffects';
import { uiConfirm } from '../lib/dialog';
import { bannerStyle, nameStyle, profileCardStyle, roleIconClass } from '../lib/profileStyle';
import { useEffect, useMemo, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { decryptFileUrl, decryptPayload, type EncAttachment } from '../lib/crypto';
import { isGifSource } from '../lib/gifs';
import { AlliesPanel } from './Allies';
import { QuarantinePanel } from './Moderation';
import { useAttachmentUrl, isSpoiler } from './Message';
import { renderMarkdown } from '../lib/markdown';
import { channelInfo } from '../lib/send';
import {
  findChannel,
  currentChannelId, displayName, getUser, hasPerm, loadMembers, Message, openModal, PERMS, S, setS, toast, useStore, EMPTY_ARR } from '../lib/store';
import { openThread, threadState } from './Discussion';
import { FlamePanel } from './Flame';
import { downloadIcs, MonthCalendar } from './Features';
import { MemberMenu } from './MemberRoles';
import { Avatar, Empty, fmtDate, fmtTime, RoleIcon, UserBadges, PRESENCE_LABEL, StatusEmoji, useNarrow } from './ui';
import { DateJumpButton } from './DateJump';
import { PreviewPanel } from './RolePreview';
import { usePreview } from '../lib/preview';
import { f, loc, t } from '../lib/i18n';

export default function RightPanel() {
  const route0 = useStore((s) => s.route);
  const previewing = usePreview(route0.view === 'server' ? route0.serverId : null);
  const panel = useStore((s) => s.rightPanel);
  const route = useStore((s) => s.route);
  const threadId = useStore((s) => s.threadId);
  const channelId = threadId ?? (route.view === 'server' || route.view === 'home' ? route.channelId : undefined);
  const serverId = route.view === 'server' ? route.serverId : null;
  // Canal des alliés : les alliés prennent la place des membres.
  const allies = useStore((s) => panel === 'members' && !!serverId && !threadId && s.servers[serverId]?.server.allies_channel_id === channelId);
  const quarantined = useStore((s) => panel === 'members' && !!serverId && !!s.servers[serverId]?.quarantine);
  if (!panel || !channelId) return null;
  const titles: Record<string, string> = { members: 'Membres', pins: 'Messages épinglés', threads: 'Discussions', search: 'Recherche', events: 'Événements', flame: 'Flamme' };
  return (
    <aside className="right-panel">
      <div className="rp-head">
        <b>{previewing && panel === 'members' ? 'Ce que ce rôle peut faire' : quarantined ? 'Quarantaine' : allies ? 'Nos alliés' : titles[panel]}</b>
        <button className="icon-btn" onClick={() => setS({ rightPanel: null })}><Ic n="x" /></button>
      </div>
      <div className="rp-body">
        {panel === 'members' && (previewing ? <PreviewPanel serverId={serverId!} channelId={channelId} /> : quarantined ? <QuarantinePanel serverId={serverId!} /> : allies ? <AlliesPanel serverId={serverId!} /> : serverId ? <ServerMembers serverId={serverId} /> : <PrivateMembers channelId={route.view === 'home' ? route.channelId! : channelId} />)}
        {panel === 'pins' && <Pins channelId={channelId} />}
        {panel === 'threads' && <Threads channelId={channelId} serverId={serverId} />}
        {panel === 'search' && <Search channelId={channelId} />}
        {panel === 'events' && serverId && <Events serverId={serverId} />}
        {panel === 'flame' && route.view === 'home' && <FlamePanel channelId={route.channelId!} />}
      </div>
    </aside>
  );
}

function MemberRow({ m, roles, serverId }: { m: any; roles?: any[]; serverId?: number }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const presence = useStore((s) => s.presences[m.id]) ?? 'offline';
  const user = useStore((s) => s.users[m.id]) ?? m;
  const top = roles?.filter((r) => m.roles?.includes(r.id) && !r.is_default && (r.color || r.icon || r.icon_url || r.gradient?.length)).sort((a, b) => b.position - a.position)[0];
  const act = user.activity;
  return (
    <>
    <button
      className={`member ${presence === 'offline' ? 'offline' : ''}`}
      onClick={() => openModal('profile', { userId: m.id, serverId })}
      onContextMenu={(e) => {
        if (!serverId) return;
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <Avatar user={user} size={32} presence />
      <span className="member-info">
        <span className="member-name"><span style={nameStyle(user, top?.color, top?.gradient)}>{m.nickname || displayName(user)}</span> {!top?.badge && <RoleIcon role={top} className={roleIconClass(top)} />} <UserBadges user={user} /></span>
        <small translate="no">
          <StatusEmoji value={user.custom_status_emoji} /> {user.custom_status_text ||
            (act ? f(({ playing: 'Joue à {0}', listening: 'Écoute {0}', watching: 'Regarde {0}', velox: 'Utilise {0}' } as any)[act.type] ?? '{0}', act.name) : '')}
        </small>
      </span>
    </button>
    {menu && serverId && <MemberMenu serverId={serverId} userId={m.id} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </>
  );
}

function ServerMembers({ serverId }: { serverId: number }) {
  const members = useStore((s) => s.members[serverId]);
  const roles = useStore((s) => s.servers[serverId]?.roles ?? EMPTY_ARR);
  const presences = useStore((s) => s.presences);
  const [q, setQ] = useState('');
  useEffect(() => {
    if (!members) void loadMembers(serverId);
  }, [serverId]);
  const groups = useMemo(() => {
    if (!members) return [];
    const list = members.filter((m) => !q || displayName(m).toLowerCase().includes(q.toLowerCase()));
    const online = list.filter((m) => (presences[m.id] ?? 'offline') !== 'offline');
    const offline = list.filter((m) => (presences[m.id] ?? 'offline') === 'offline');
    const hoisted = roles.filter((r: any) => r.hoist).sort((a: any, b: any) => b.position - a.position);
    const used = new Set<number>();
    const out: { label: string; list: any[] }[] = [];
    for (const r of hoisted) {
      const l = online.filter((m) => !used.has(m.id) && m.roles.includes(r.id));
      l.forEach((m) => used.add(m.id));
      if (l.length) out.push({ label: r.name, list: l });
    }
    const rest = online.filter((m) => !used.has(m.id));
    if (rest.length) out.push({ label: 'En ligne', list: rest });
    if (offline.length) out.push({ label: 'Hors ligne', list: offline.slice(0, 200) });
    return out;
  }, [members, presences, roles, q]);
  if (!members) return <p className="hint pad">Chargement…</p>;
  return (
    <>
      <input autoComplete="off" className="rp-search" placeholder="Rechercher un membre" value={q} onChange={(e) => setQ(e.target.value)} />
      {groups.map((g) => (
        <div key={g.label}>
          <div className="side-title">{g.label} — {g.list.length}</div>
          {g.list.map((m) => <MemberRow key={m.id} m={m} roles={roles} serverId={serverId} />)}
        </div>
      ))}
    </>
  );
}

function PrivateMembers({ channelId }: { channelId: number }) {
  const pc = useStore((s) => s.privateChannels.find((c) => c.id === channelId));
  const me = useStore((s) => s.me);
  if (!pc) return null;
  if (pc.kind === 'dm') {
    const other = pc.members.find((m: any) => m.id !== me?.id);
    return <ProfileMini userId={other?.id} />;
  }
  return (
    <>
      <div className="side-title">Membres — {pc.members.length}</div>
      {pc.members.map((m: any) => <MemberRow key={m.id} m={m} />)}
      <button className="side-link" onClick={() => openModal('groupSettings', { channelId })}><Ic n="plus" /> Ajouter des membres</button>
    </>
  );
}

function ProfileMini({ userId }: { userId?: number }) {
  const user = useStore((s) => (userId ? s.users[userId] : undefined));
  const presence = useStore((s) => (userId ? s.presences[userId] : 'offline')) ?? 'offline';
  useEffect(() => {
    if (userId) api('/users/' + userId).then((u) => S().set({ users: { ...S().users, [u.id]: u } })).catch(() => {});
  }, [userId]);
  if (!user) return null;
  return (
    <Bordered code={user.card_border}>
    <div className={`profile-mini effect-${user.profile_effect ?? 'none'}`} style={profileCardStyle(user)}>
      <ProfileEffect code={user.profile_effect} color={user.accent_color} once={String(user.id)} />
      <div className="pm-banner" style={bannerStyle(user, mediaUrl)} />
      <Avatar user={user} size={80} presence />
      <h3><span translate="no" style={nameStyle(user)}>{displayName(user)}</span> <UserBadges user={user} /></h3>
      <small>@{user.username} · {PRESENCE_LABEL[presence]}</small>
      <div className="pm-level">Niveau {user.level} · {t(user.title ?? '')}</div>
      {user.bio && <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(user.bio) }} />}
      <small className="hint">Membre depuis le {fmtDate(user.created_at)}</small>
      <button onClick={() => openModal('profile', { userId: user.id })}>Voir le profil complet</button>
    </div>
    </Bordered>
  );
}

function MiniMessage({ m, onClick }: { m: Message; onClick?: () => void }) {
  const [text, setText] = useState(m.encrypted ? '' : m.content);
  useEffect(() => {
    if (m.encrypted) decryptPayload(m.content, { author: m.author_id, channel: m.channel_id }).then((p) => setText(p.text || '[pièce jointe]')).catch(() => setText('Indéchiffrable'));
  }, [m.content]);
  return (
    <div className="mini-msg" onClick={onClick}>
      <div className="mini-head"><Avatar user={m.author} size={20} /> <b translate="no">{displayName(m.author)}</b> <time>{fmtTime(m.created_at)}</time></div>
      <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(text || (m.attachments.length ? 'Pièce jointe' : m.checklist ? `Liste : ${m.checklist.title}` : '')) }} />
    </div>
  );
}

const jumpTo = (id: number) => document.getElementById('msg-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });

function Pins({ channelId }: { channelId: number }) {
  const [list, setList] = useState<Message[] | null>(null);
  const messages = useStore((s) => s.messages[channelId]);
  useEffect(() => {
    api(`/channels/${channelId}/pins`).then(setList).catch(() => setList([]));
  }, [channelId, messages?.filter((m) => m.pinned).length]);
  if (!list) return <p className="hint pad">Chargement…</p>;
  if (!list.length) return <Empty icon={<Ic n="pin" />} title="Aucun message épinglé" />;
  return <>{list.map((m) => <MiniMessage key={m.id} m={m} onClick={() => jumpTo(m.id)} />)}</>;
}

function Threads({ channelId, serverId }: { channelId: number; serverId: number | null }) {
  const [list, setList] = useState<any[] | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [sort, setSort] = useState<'activity' | 'recent'>('activity');
  const [editing, setEditing] = useState<number | null>(null);
  const tags: any[] = useStore((s) => (serverId ? (s.servers[serverId]?.channels.find((c) => c.id === channelId)?.forum_tags as any[]) : null) ?? EMPTY_ARR);
  const me = useStore((s) => s.me);
  const load = () => api(`/channels/${channelId}/threads`).then(setList).catch(() => setList([]));
  useEffect(() => {
    void load();
    const h = () => void load();
    const u = (e: Event) => {
      const d = (e as CustomEvent).detail;
      setList((l) => l?.map((t) => (t.id === d.id ? { ...t, ...d } : t)) ?? null);
    };
    window.addEventListener('velox:threads', h);
    window.addEventListener('velox:thread-update', u);
    return () => {
      window.removeEventListener('velox:threads', h);
      window.removeEventListener('velox:thread-update', u);
    };
  }, [channelId]);
  if (!list) return <p className="hint pad">Chargement…</p>;
  if (!list.length) return <Empty icon={<Ic n="thread" />} title="Aucune discussion">Ouvrez le menu d'un message, puis « Ouvrir une discussion ».</Empty>;
  const tagOf = (id: string) => tags.find((t) => t.id === id);
  const shown = list
    .filter((t) => !tag || (t.tags ?? []).includes(tag))
    .sort((a, b) => sort === 'recent' ? b.id - a.id : (Date.parse(b.last_message_at ?? b.created_at ?? 0) || b.id) - (Date.parse(a.last_message_at ?? a.created_at ?? 0) || a.id));
  const canEdit = (t: any) => t.owner_id === me?.id || t.starter?.id === me?.id || (serverId != null && hasPerm(serverId, PERMS.MANAGE_MESSAGES));
  const toggleTag = async (t: any, id: string) => {
    const cur: string[] = t.tags ?? [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id].slice(0, 5);
    try {
      await api(`/channels/${t.id}/tags`, { method: 'PUT', body: { tags: next } });
      setList((l) => l?.map((x) => (x.id === t.id ? { ...x, tags: next } : x)) ?? null);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <>
      <div className="thread-filters">
        <select value={sort} onChange={(e) => setSort(e.target.value as any)}>
          <option value="activity">Dernière activité</option>
          <option value="recent">Plus récents</option>
        </select>
        {tags.length > 0 && (
          <div className="tag-row">
            <button className={`forum-tag ${!tag ? 'active' : ''}`} onClick={() => setTag(null)}>Tous</button>
            {tags.map((t) => <button key={t.id} className={`forum-tag ${tag === t.id ? 'active' : ''}`} style={t.color ? { borderColor: t.color } : undefined} onClick={() => setTag(tag === t.id ? null : t.id)}><StatusEmoji value={t.emoji} /> {t.name}</button>)}
          </div>
        )}
      </div>
      {!shown.length && <small className="hint pad">Aucun fil avec cette étiquette.</small>}
      {shown.map((t) => (
        <div key={t.id} className="thread-wrap">
          <button className="thread-item" onClick={() => openThread(t, channelId, serverId, channelInfo(channelId).e2ee)}>
            <b><Ic n="thread" /> {t.name}</b>
            {(t.tags ?? []).length > 0 && <span className="tag-row">{(t.tags as string[]).map((id) => tagOf(id)).filter(Boolean).map((x: any) => <span key={x.id} className="forum-tag small"><StatusEmoji value={x.emoji} /> {x.name}</span>)}</span>}
            <small>{t.starter && <>{displayName(t.starter)} · </>}{t.message_count} message(s){t.last_message_at && ' · ' + fmtTime(t.last_message_at)}</small>
            {(t.closed_at || t.auto_close_hours) && <small><Ic n={t.closed_at ? 'lock' : 'clock'} /> {threadState(t)}</small>}
          </button>
          {tags.length > 0 && canEdit(t) && <button className="icon-btn" title="Étiquettes" onClick={() => setEditing(editing === t.id ? null : t.id)}><Ic n="tag" /></button>}
          {editing === t.id && (
            <div className="tag-row pad">
              {tags.map((x) => <button key={x.id} className={`forum-tag ${(t.tags ?? []).includes(x.id) ? 'active' : ''}`} onClick={() => void toggleTag(t, x.id)}><StatusEmoji value={x.emoji} /> {x.name}</button>)}
            </div>
          )}
        </div>
      ))}
    </>
  );
}

// Tri du salon par type de contenu. Les messages sont classés sur l'appareil (y compris ceux des
// conversations chiffrées, déchiffrés localement) en remontant l'historique par pages de 50.
type Kind = 'media' | 'gif' | 'link' | 'file' | 'voice' | 'action' | 'poll';
const KINDS: { k: Kind; label: string; icon: IconName }[] = [
  { k: 'media', label: 'Médias', icon: 'image' },
  { k: 'gif', label: 'GIF', icon: 'sticker' },
  { k: 'link', label: 'Liens', icon: 'link' },
  { k: 'file', label: 'Fichiers', icon: 'file' },
  { k: 'voice', label: 'Vocaux', icon: 'mic' },
  { k: 'action', label: 'Actions', icon: 'sparkles' },
  { k: 'poll', label: 'Sondages', icon: 'chart' },
];
type Hit = { m: Message; text: string; atts: { a: any; secret?: EncAttachment }[] };

/** Un fichier supprimé n'apparaît plus dans les résultats. */
const kept = (x: { a: any }) => !x.a.deleted;

async function readMsg(m: Message): Promise<Hit> {
  if (!m.encrypted) return { m, text: m.content ?? '', atts: m.attachments.map((a) => ({ a })).filter(kept) };
  try {
    const p = await decryptPayload(m.content, { author: m.author_id, channel: m.channel_id });
    const sec = (p.attachments ?? []) as EncAttachment[];
    return { m, text: p.text ?? '', atts: m.attachments.map((a, i) => ({ a, secret: sec[i] })).filter(kept) };
  } catch {
    return { m, text: '', atts: [] };
  }
}

function kindsOf(h: Hit): Set<Kind> {
  const out = new Set<Kind>();
  const t = h.text.trim();
  if (/^\[\[(action|roll|flip):/.test(t)) out.add('action');
  else if (/https?:\/\/\S+/i.test(t.replace(/^\[\[fwd:\d+:\d+\]\]/, ''))) out.add('link');
  if (h.m.poll || h.m.kind === 'poll') out.add('poll');
  for (const { a, secret } of h.atts) {
    const mime: string = secret?.mime ?? a.mime ?? '';
    if (h.m.kind === 'voice' || mime.startsWith('audio/')) out.add('voice');
    else if (isGifSource(secret?.source) || isGifSource(a.url) || mime === 'image/gif') out.add('gif');
    else if (mime.startsWith('image/') || mime.startsWith('video/')) out.add('media');
    else out.add('file');
  }
  return out;
}

function MediaThumb({ a, secret, onClick }: { a: any; secret?: EncAttachment; onClick: () => void }) {
  const url = useAttachmentUrl(a, secret);
  const mime: string = secret?.mime ?? a.mime ?? '';
  return (
    <button className={`rp-thumb ${isSpoiler(a, secret) ? 'spoiled' : ''}`} onClick={onClick} title={secret?.name ?? a.name ?? ''}>
      {!url ? <Ic n="lock" /> : mime.startsWith('video/') ? <video src={url} preload="metadata" muted /> : <img src={url} alt="" loading="lazy" />}
      {mime.startsWith('video/') && <span className="rp-thumb-play"><Ic n="play" /></span>}
    </button>
  );
}

function Search({ channelId }: { channelId: number }) {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind | null>(null);
  const [res, setRes] = useState<Message[] | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState<number | null>(null); // plus ancien message examiné (0 = début atteint)
  const e2ee = channelInfo(channelId).e2ee;
  const textMatch = (h: Hit, term: string) => !term || h.text.toLowerCase().includes(term.toLowerCase());

  // Remonte l'historique jusqu'à trouver ~30 résultats ou avoir lu 500 messages.
  const scan = async (k: Kind, term: string, from: number | null, prev: Hit[]) => {
    setBusy(true);
    const found = [...prev];
    let before = from;
    try {
      if (before === null) {
        const loaded = (S().messages[channelId] ?? []).filter((m) => m.id > 0);
        for (const m of [...loaded].reverse()) {
          const h = await readMsg(m);
          if (kindsOf(h).has(k) && textMatch(h, term)) found.push(h);
        }
        before = loaded.length ? loaded[0].id : Number.MAX_SAFE_INTEGER;
      }
      for (let page = 0; page < 10 && before && found.length - prev.length < 30; page++) {
        const q2 = before === Number.MAX_SAFE_INTEGER ? '?limit=50' : `?before=${before}&limit=50`;
        const list = await api<Message[]>(`/channels/${channelId}/messages${q2}`);
        for (const m of [...list].reverse()) {
          const h = await readMsg(m);
          if (kindsOf(h).has(k) && textMatch(h, term)) found.push(h);
        }
        before = list.length === 50 ? list[0].id : 0;
      }
    } catch (e: any) {
      toast(e.message, 'error');
    }
    setHits(found);
    setCursor(before ?? 0);
    setBusy(false);
  };

  const run = async (k = kind) => {
    if (k) return scan(k, q.trim(), null, []);
    if (q.trim().length < 2) return;
    if (e2ee) {
      // Recherche locale : les messages chiffrés ne sont lisibles que sur cet appareil.
      const list = S().messages[channelId] ?? [];
      const out: Message[] = [];
      for (const m of list) {
        if (!m.encrypted) continue;
        try {
          const p = await decryptPayload(m.content, { author: m.author_id, channel: m.channel_id });
          if (p.text.toLowerCase().includes(q.toLowerCase())) out.push(m);
        } catch { /* ignore */ }
      }
      setRes(out.reverse());
    } else {
      setRes(await api(`/channels/${channelId}/search?q=${encodeURIComponent(q)}`).catch((e) => { toast(e.message, 'error'); return []; }));
    }
  };
  const pick = (k: Kind | null) => {
    setKind(k);
    setHits([]);
    setCursor(null);
    setRes(null);
    if (k) void scan(k, q.trim(), null, []);
  };
  const grid = kind === 'media' || kind === 'gif';
  const narrow = useNarrow();
  const sc = useStore((s) => findChannel(channelId)?.channel as any);
  const dates = narrow && (sc?.server_id ? !!sc.date_jump : true);
  return (
    <>
      {dates && <DateJumpButton channelId={channelId} row onJump={() => setS({ rightPanel: null })} />}
      <form onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <input autoComplete="off" className="rp-search" autoFocus placeholder={kind ? 'Filtrer par texte (facultatif)' : "Rechercher dans l'historique"} value={q} onChange={(e) => setQ(e.target.value)} />
      </form>
      <div className="rp-filters">
        <button className={`rp-chip ${!kind ? 'on' : ''}`} onClick={() => pick(null)}>Tout</button>
        {KINDS.map((x) => (
          <button key={x.k} className={`rp-chip ${kind === x.k ? 'on' : ''}`} onClick={() => pick(kind === x.k ? null : x.k)}><Ic n={x.icon} /> {x.label}</button>
        ))}
      </div>
      {e2ee && !kind && <p className="hint"><Ic n="lock" /> Conversation chiffrée : la recherche s'effectue localement sur les messages chargés.</p>}
      {!kind && res && !res.length && <Empty icon={<Ic n="search" />} title="Aucun résultat" />}
      {!kind && res?.map((m) => <MiniMessage key={m.id} m={m} onClick={() => jumpTo(m.id)} />)}
      {kind && !busy && cursor !== null && !hits.length && <Empty icon={<Ic n="search" />} title="Rien de ce type pour l'instant" />}
      {kind && grid && hits.length > 0 && (
        <div className="rp-grid">
          {hits.flatMap((h) =>
            h.atts
              .filter(({ a, secret }) => kindsOf({ ...h, text: '', atts: [{ a, secret }] }).has(kind))
              .map(({ a, secret }, i) => (
                <MediaThumb key={`${h.m.id}-${i}`} a={a} secret={secret} onClick={() => (document.getElementById('msg-' + h.m.id) ? jumpTo(h.m.id) : openModalFor(a, secret))} />
              )),
          )}
        </div>
      )}
      {kind && !grid && hits.map((h) => <MiniMessage key={h.m.id} m={h.m} onClick={() => jumpTo(h.m.id)} />)}
      {kind && busy && <p className="hint pad">Recherche dans l'historique…</p>}
      {kind && !busy && !!cursor && (
        <button className="full" onClick={() => void scan(kind, q.trim(), cursor, hits)}><Ic n="clock" /> Chercher plus loin</button>
      )}
    </>
  );
}

/** Ouvre une image hors de l'écran (message pas chargé dans le salon). */
async function openModalFor(a: any, secret?: EncAttachment) {
  const url = secret ? await decryptFileUrl(mediaUrl(secret.url), secret.key, secret.iv, secret.mime).catch(() => null) : mediaUrl(a.url);
  if (url) openModal('image', { url, name: secret?.name ?? a.name ?? '' });
}

function Events({ serverId }: { serverId: number }) {
  const [list, setList] = useState<any[] | null>(null);
  const [view, setView] = useState<'list' | 'month'>('list');
  const sname = useStore((s) => s.servers[serverId]?.server.name ?? 'Zouplin');
  const load = () => api(`/servers/${serverId}/events`).then(setList).catch(() => setList([]));
  useEffect(() => {
    void load();
    const h = () => void load();
    window.addEventListener('velox:events', h);
    return () => window.removeEventListener('velox:events', h);
  }, [serverId]);
  const toggle = async (e: any) => {
    await api(`/servers/${serverId}/events/${e.id}/interest`, { method: e.interested ? 'DELETE' : 'POST' });
    void load();
  };
  return (
    <>
      {hasPerm(serverId, PERMS.MANAGE_EVENTS) && <button className="primary full" onClick={() => openModal('event', { serverId, onDone: load })}><Ic n="plus" /> Planifier un événement</button>}
      <div className="row">
        <button className={view === 'list' ? 'primary' : ''} onClick={() => setView('list')}><Ic n="list" /> Liste</button>
        <button className={view === 'month' ? 'primary' : ''} onClick={() => setView('month')}><Ic n="calendarDays" /> Mois</button>
        <button title="Suivre ces événements dans mon agenda" onClick={() => openModal('agenda', { serverId })}><Ic n="calendarPlus" /> Mon agenda</button>
        <button title="Télécharger les événements actuels" disabled={!list?.length} onClick={() => downloadIcs(sname, list ?? [])}><Ic n="download" /> .ics</button>
      </div>
      {view === 'month' && list && <MonthCalendar events={list} onPick={(e) => hasPerm(serverId, PERMS.MANAGE_EVENTS) && openModal('event', { serverId, event: e, onDone: load })} />}
      {list && !list.length && <Empty icon={<Ic n="calendar" />} title="Aucun événement à venir" />}
      {view === 'list' && list?.map((e) => (
        <div key={e.id} className="event-card">
          <small className="ok-text">{new Date(e.starts_at).toLocaleString(loc(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
          <b translate="no">{e.title}</b>
          {e.location && <small><Ic n="globe" /> {e.location}</small>}
          {e.description && <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(e.description) }} />}
          <div className="row">
            <button className={e.interested ? 'primary' : ''} onClick={() => void toggle(e)}>{e.interested ? 'Intéressé' : 'Ça m\'intéresse'}</button>
            <small>{e.interested_count} intéressé(s)</small>
            {hasPerm(serverId, PERMS.MANAGE_EVENTS) && (
              <>
                <button className="icon-btn" onClick={() => openModal('event', { serverId, event: e, onDone: load })}><Ic n="edit" /></button>
                <button className="icon-btn danger" onClick={async () => { if ((await uiConfirm('Supprimer cet événement ?'))) { await api(`/servers/${serverId}/events/${e.id}`, { method: 'DELETE' }); void load(); } }}><Ic n="trash" /></button>
              </>
            )}
          </div>
          <small className="hint">Rappel automatique 15 min avant le début.</small>
        </div>
      ))}
    </>
  );
}

export { getUser, currentChannelId };
