// Salon galerie : ses photos et vidéos en mosaïque. « Voir comme un salon » rend la liste habituelle.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { cacheUsers, displayName, loadMessages, openModal, S, toast, useStore, type Message } from '../lib/store';
import { openChannel } from '../lib/open';
import { Ic } from './Icon';
import { Empty, Spinner, useMedia } from './ui';

const HEART = '❤️';
const visual = (m: any) => m.attachments?.find((a: any) => !a.deleted && /^(image|video)\//.test(a.mime ?? ''));

export function GalleryView({ channelId, serverId, asChat }: { channelId: number; serverId: number; asChat: (messageId?: number) => void }) {
  const [list, setList] = useState<Message[] | null>(null);
  const [authors, setAuthors] = useState<any[]>([]);
  const [author, setAuthor] = useState(0);
  const [end, setEnd] = useState(false);
  const live = useStore((s) => s.messages[channelId]);
  const meId = useStore((s) => s.me?.id);
  const cols = useMedia('(max-width: 720px)') ? 2 : useMedia('(max-width: 1100px)') ? 3 : 4;
  const [seen, setSeen] = useState<number[]>([]);
  const more = useRef<HTMLDivElement>(null);
  const busy = useRef(false);

  const load = async (before?: number) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await api(`/channels/${channelId}/gallery?${new URLSearchParams({ ...(before && { before: String(before) }), ...(author && { author: String(author) }) } as any)}`);
      cacheUsers(r.photos.map((m: any) => m.author));
      if (r.authors) setAuthors(r.authors);
      setEnd(r.photos.length < 40);
      setList((l) => (before && l ? [...l, ...r.photos.filter((m: any) => !l.some((x) => x.id === m.id))] : r.photos));
    } catch (e: any) {
      setList((l) => l ?? []);
      setEnd(true);
      toast(e.message, 'error');
    } finally { busy.current = false; }
  };
  useEffect(() => { setList(null); setEnd(false); busy.current = false; void load(); }, [channelId, author]);
  // Les derniers messages du salon tiennent la mosaïque à jour : nouvelles photos, cœurs, suppressions.
  useEffect(() => { if (!S().messages[channelId]) void loadMessages(channelId).catch(() => {}); }, [channelId]);
  useEffect(() => {
    if (!live) return;
    const real = live.filter((m) => m.id > 0);
    const oldest = real[0]?.id ?? Infinity;
    const byId = new Map(real.map((m) => [m.id, m]));
    setList((l) => {
      if (!l) return l;
      const kept = l.filter((m) => m.id < oldest || byId.has(m.id)).map((m) => byId.get(m.id) ?? m);
      const top = l[0]?.id ?? 0;
      const fresh = real.filter((m) => m.id > top && visual(m) && (!author || m.author_id === author)).reverse();
      return [...fresh, ...kept];
    });
    const last = real.at(-1)?.id;
    if (last && document.visibilityState === 'visible') void api(`/channels/${channelId}/read`, { body: { message_id: last } }).catch(() => {});
  }, [live, author, channelId]);
  const lastId = list?.at(-1)?.id;
  useEffect(() => {
    const el = more.current;
    if (!el || !lastId || end) return;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) void load(lastId); }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [lastId, end]);

  // Un message demandé depuis la recherche ou une notification s'affiche dans la liste habituelle.
  useEffect(() => {
    const jump = (e: Event) => { const d = (e as CustomEvent).detail; if (d.channelId === channelId) asChat(d.messageId); };
    window.addEventListener('velox:jump', jump);
    return () => window.removeEventListener('velox:jump', jump);
  }, [channelId]);

  const columns = useMemo(() => Array.from({ length: cols }, (_, c) => (list ?? []).filter((_, i) => i % cols === c)), [list, cols]);
  const heart = (m: Message) => m.reactions?.find((r) => r.emoji === HEART || r.emoji === '❤');
  const like = (m: Message) => {
    const h = heart(m);
    void api(`/channels/${channelId}/messages/${m.id}/reactions/${encodeURIComponent(h?.emoji ?? HEART)}`, { method: h?.me ? 'DELETE' : 'PUT' }).then(() => {
      // Photo plus ancienne que les messages chargés : on la met à jour ici.
      if (!S().messages[channelId]?.some((x) => x.id === m.id)) setList((l) => l!.map((x) => (x.id !== m.id ? x : { ...x, reactions: [...x.reactions.filter((r) => r !== h), ...(h?.me && h.count < 2 ? [] : [{ emoji: h?.emoji ?? HEART, count: (h?.count ?? 0) + (h?.me ? -1 : 1), me: !h?.me }])] })));
    }).catch((e) => toast(e.message, 'error'));
  };
  const tile = (m: Message) => {
    const a: any = visual(m);
    const video = a.mime.startsWith('video/');
    const h = heart(m);
    const who = m.webhook?.name ?? (m.author ? displayName(m.author) : 'Utilisateur supprimé');
    const hidden = !!a.spoiler && !seen.includes(m.id);
    return (
      <figure key={m.id} className={`gal-tile ${hidden ? 'hidden-pic' : ''}`} data-message={m.id}>
        <button className="gal-open" aria-label={m.content ? `Ouvrir : ${m.content.slice(0, 80)}` : `Ouvrir la photo de ${who}`} title={m.content || undefined} onClick={() => (hidden ? setSeen([...seen, m.id]) : openModal(video ? 'video' : 'image', { url: a.url, name: a.name }))}>
          {video ? <video src={mediaUrl(a.url) + '#t=0.1'} preload="metadata" muted playsInline /> : <img src={mediaUrl(a.url)} alt={m.content || ''} loading="lazy" />}
          {video && <span className="gal-play"><Ic n="play" /></span>}
        </button>
        <button className="gal-msg" title="Donner son avis" aria-label="Donner son avis" onClick={() => (m.thread ? void openChannel(m.thread.id, serverId) : openModal('createThread', { message: m }))}><Ic n="comment" />{m.thread?.message_count > 0 && m.thread.message_count}</button>
        <figcaption><span>{who}{m.author_id === meId ? ' (vous)' : ''}</span><button aria-pressed={!!h?.me} aria-label={`${h?.count ?? 0} cœur(s)`} className={h?.me ? 'on' : ''} onClick={() => like(m)}><Ic n="heart" /> {h?.count ?? 0}</button></figcaption>
      </figure>
    );
  };
  return (
    <div className="gallery">
      <div className="gal-bar">
        <b>Plus récentes</b><span className="grow" />
        <select aria-label="Filtrer par personne" value={author} onChange={(e) => setAuthor(Number(e.target.value))}><option value={0}>Tout le monde</option>{authors.map((u) => <option translate="no" key={u.id} value={u.id}>{displayName(u)}</option>)}</select>
        <button onClick={() => asChat()}><Ic n="list" /> <span>Voir comme un salon</span></button>
      </div>
      <div className="gal-scroll">
        {!list ? <Spinner /> : !list.length ? <Empty icon={<Ic n="image" />} title="Aucune photo pour le moment" /> : <div className="gal-cols">{columns.map((c, i) => <div key={i}>{c.map(tile)}</div>)}</div>}
        <div ref={more} />
      </div>
    </div>
  );
}
