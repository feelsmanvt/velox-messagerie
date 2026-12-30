// Stories : la rangée en haut de la page Amis, la création, la lecture plein écran et « qui a vu ».
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { sendMessage } from '../lib/send';
import { loadStories, type StoryItem } from '../lib/social';
import { closeModal, displayName, openModal, refreshPrivateChannels, S, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { ago } from './Moderation';
import { Avatar, Modal, Spinner, Toggle } from './ui';

const fail = (e: any) => toast(e.message, 'error');

export function StoryBar() {
  const groups = useStore((s) => s.stories);
  const me = useStore((s) => s.me);
  const mine = groups.find((g) => g.user.id === me?.id);
  return (
    <div className="stories" role="list" aria-label="Stories">
      <div className="story-me" role="listitem">
        <button className={`story-ring ${mine ? 'fresh' : ''}`} onClick={() => (mine ? openModal('storyViews') : openModal('storyNew'))}><Avatar user={me} size={58} /><small>Ma story</small></button>
        <button className="story-add" title="Nouvelle story" aria-label="Nouvelle story" onClick={() => openModal('storyNew')}><Ic n="plus" /></button>
      </div>
      {groups.filter((g) => g.user.id !== me?.id).map((g) => (
        <button key={g.user.id} role="listitem" className={`story-ring ${g.fresh ? 'fresh' : ''}`} onClick={() => openModal('storyOpen', { userId: g.user.id })}
          title={`Story de ${displayName(g.user)}${g.fresh ? ', nouvelle' : ''}`}><Avatar user={g.user} size={58} /><small translate="no">{displayName(g.user)}</small></button>
      ))}
    </div>
  );
}

/** Photo réduite et réenregistrée sur l'appareil : ni position GPS, ni nom d'appareil ne partent. */
async function prepare(file: File): Promise<Blob> {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!img) throw new Error('Cette image est illisible : choisissez une photo JPEG, PNG ou WebP');
  const k = Math.min(1, 1920 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error('Photo trop grande'))), 'image/jpeg', 0.88));
}

export function StoryNew() {
  const lists = useStore((s) => s.friendLists);
  const [mode, setMode] = useState<'photo' | 'text'>('photo');
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [text, setText] = useState('');
  const [style, setStyle] = useState(0);
  const [who, setWho] = useState<'all' | 'list'>('all');
  const [list, setList] = useState<number | null>(null);
  const [friends, setFriends] = useState<number | null>(null);
  const [replies, setReplies] = useState(true);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => void api<any[]>('/me/relationships').then((l) => setFriends(l.filter((r) => r.status === 'friend').length)).catch(() => {}), []);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);
  const picked = lists.find((l) => l.id === list) ?? lists[0];
  const pick = async (f?: File) => {
    if (!f) return;
    try {
      const blob = await prepare(f);
      setPhoto({ blob, url: URL.createObjectURL(blob) });
    } catch (e) { fail(e); }
  };
  const publish = async () => {
    setBusy(true);
    const form = new FormData();
    if (mode === 'photo' && photo) form.append('file', photo.blob, 'story.jpg');
    form.append('text', text);
    form.append('style', String(style));
    if (who === 'list' && picked) form.append('list', String(picked.id));
    form.append('replies', String(replies));
    try {
      await api('/stories', { form });
      loadStories();
      closeModal();
      toast('Story publiée pour 24 heures');
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const people = (n: number) => `${n} personne${n > 1 ? 's' : ''}`;
  const ready = mode === 'photo' ? !!photo : !!text.trim();
  return (
    <Modal title="Nouvelle story" wide footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={!ready || busy || (who === 'list' && !picked)} onClick={() => void publish()}>{busy ? 'Publication…' : 'Publier'}</button></>}>
      <div className="story-new">
        <div className={`story-frame ${mode === 'text' ? `story-bg-${style}` : ''}`}>
          {mode === 'photo' && (photo ? <img src={photo.url} alt="Aperçu de la story" /> : <button onClick={() => input.current?.click()}><Ic n="image" /> Choisir une photo</button>)}
          {text && <b>{text}</b>}
        </div>
        <div className="col">
          <div className="vx-tabs" role="tablist">
            <button role="tab" aria-selected={mode === 'photo'} className={mode === 'photo' ? 'active' : ''} onClick={() => setMode('photo')}>Photo</button>
            <button role="tab" aria-selected={mode === 'text'} className={mode === 'text' ? 'active' : ''} onClick={() => setMode('text')}>Texte</button>
          </div>
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
          {mode === 'photo' && photo && <div><button onClick={() => input.current?.click()}><Ic n="image" /> Changer de photo</button></div>}
          <label>Texte{mode === 'photo' ? ' (facultatif)' : ''}<textarea rows={2} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} /></label>
          {mode === 'text' && <div className="vx-chips" role="group" aria-label="Fond">{[0, 1, 2, 3, 4, 5].map((i) => <button key={i} className={`story-swatch story-bg-${i} ${style === i ? 'on' : ''}`} aria-pressed={style === i} aria-label={`Fond ${i + 1}`} onClick={() => setStyle(i)} />)}</div>}
          <fieldset className="story-who"><legend>Qui peut la voir ?</legend>
            <label className="vx-line"><input type="radio" name="who" checked={who === 'all'} onChange={() => setWho('all')} /><span><b>Tous mes amis</b>{friends != null && <small>{people(friends)}</small>}</span></label>
            <label className="vx-line"><input type="radio" name="who" checked={who === 'list'} disabled={!lists.length} onChange={() => setWho('list')} /><span><b>Une liste</b><small>{picked ? `${picked.name}, ${people(picked.members.length)}` : 'Aucune liste pour le moment'}</small></span></label>
            {who === 'list' && <select aria-label="Liste" value={picked?.id} onChange={(e) => setList(Number(e.target.value))}>{lists.map((l) => <option translate="no" key={l.id} value={l.id}>{l.name}</option>)}</select>}
          </fieldset>
          <Toggle checked={replies} onChange={setReplies} label="Proposer de répondre" hint="Les réponses arrivent en message privé." />
          <small className="hint">Visible 24 heures, puis effacée du serveur. La story n'est pas chiffrée de bout en bout.</small>
        </div>
      </div>
    </Modal>
  );
}

function usePhoto(id?: number, has?: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    setUrl(null);
    setErr(false);
    if (!id || !has) return;
    let made = '', off = false;
    void api<Response>(`/stories/${id}/photo`, { raw: true }).then((r) => r.blob()).then((b) => { if (!off) setUrl((made = URL.createObjectURL(b))); }).catch(() => !off && setErr(true));
    return () => { off = true; if (made) URL.revokeObjectURL(made); };
  }, [id, has]);
  return { url, err };
}

const SECONDS = 6;

export function StoryOpen({ userId }: { userId: number }) {
  // La liste est figée à l'ouverture : « vue » ne la réordonne pas pendant la lecture.
  const [groups] = useState(() => S().stories.filter((g) => g.user.id !== S().me?.id));
  const [g, setG] = useState(() => Math.max(0, groups.findIndex((x) => x.user.id === userId)));
  const first = (n: number) => Math.max(0, groups[n]?.items.findIndex((i) => !i.seen) ?? 0);
  const [i, setI] = useState(() => first(g));
  const [t, setT] = useState(0);
  const [reply, setReply] = useState('');
  const [hold, setHold] = useState(false);
  const group = groups[g];
  const item: StoryItem | undefined = group?.items[i];
  const { url, err } = usePhoto(item?.id, item?.photo);
  const loaded = !!item && (!item.photo || !!url || err);
  const go = (d: number) => {
    setT(0);
    if (group?.items[i + d]) setI(i + d);
    else if (groups[g + d]) { setG(g + d); setI(d > 0 ? first(g + 1) : groups[g + d].items.length - 1); }
    else if (d > 0) closeModal();
  };
  useEffect(() => { if (item && loaded) void api(`/stories/${item.id}/view`, { method: 'POST' }).then(loadStories).catch(() => {}); }, [item?.id, loaded]);
  useEffect(() => {
    if (!loaded || hold || reply) return;
    const h = setInterval(() => setT((x) => x + 0.1), 100);
    return () => clearInterval(h);
  }, [item?.id, loaded, hold, reply]);
  useEffect(() => { if (t >= SECONDS) go(1); }, [t]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });
  useEffect(() => { if (!item) closeModal(); }, [item]);
  if (!group || !item) return null;
  const send = async () => {
    const txt = reply.trim();
    if (!txt) return;
    try {
      const c = await api('/channels/dm', { body: { user_id: group.user.id } });
      await refreshPrivateChannels();
      await sendMessage(c.id, { text: `> En réponse à votre story${item.text ? ` : ${item.text.replace(/\s+/g, ' ')}` : ''}\n${txt}` });
      setReply('');
      toast('Réponse envoyée en message privé');
    } catch (e) { fail(e); }
  };
  return createPortal(
    <div className="story-view" role="dialog" aria-modal="true" aria-label={`Story de ${displayName(group.user)}`}>
      <div className={`story-stage ${item.photo ? '' : `story-bg-${item.style}`}`}>
        {item.photo && (url ? <img src={url} alt="" /> : err ? <p>Cette story n'est plus disponible.</p> : <Spinner />)}
        <button className="story-tap prev" aria-label="Story précédente" onClick={() => go(-1)} />
        <button className="story-tap next" aria-label="Story suivante" onPointerDown={() => setHold(true)} onPointerUp={() => setHold(false)} onPointerLeave={() => setHold(false)} onClick={() => go(1)} />
        <header>
          <div className="story-bars">{group.items.map((x, k) => <i key={x.id}><b style={{ width: `${k < i ? 100 : k > i ? 0 : Math.min(100, (t / SECONDS) * 100)}%` }} /></i>)}</div>
          <div className="row"><Avatar user={group.user} size={38} /><span className="grow"><b translate="no">{displayName(group.user)}</b><small>{ago(item.created_at)}</small></span>
            <button className="icon-btn" title="Signaler" aria-label="Signaler" onClick={() => openModal('report', { targetType: 'user', targetId: group.user.id })}><Ic n="flag" /></button>
            <button className="icon-btn" title="Fermer" aria-label="Fermer" autoFocus onClick={closeModal}><Ic n="x" /></button></div>
        </header>
        {item.text && <b translate="no" className={`story-text ${item.photo ? 'over' : ''}`}>{item.text}</b>}
        {item.replies && <form onSubmit={(e) => { e.preventDefault(); void send(); }}><input value={reply} maxLength={1000} placeholder={`Répondre à ${displayName(group.user)}`} aria-label={`Répondre à ${displayName(group.user)}`} onChange={(e) => setReply(e.target.value)} />
          <button className="icon-btn" title="Envoyer" aria-label="Envoyer" disabled={!reply.trim()}><Ic n="send" /></button></form>}
      </div>
    </div>, document.body);
}

export function StoryViews() {
  const mine = useStore((s) => s.stories.find((g) => g.user.id === s.me?.id));
  const [n, setN] = useState(0);
  const items = mine?.items ?? [];
  const it = items[Math.min(n, items.length - 1)];
  const [views, setViews] = useState<any[] | null>(null);
  const { url } = usePhoto(it?.id, it?.photo);
  useEffect(() => { if (it) void api(`/stories/${it.id}/views`).then(setViews).catch(() => setViews([])); }, [it?.id, it?.views]);
  if (!it) return <Modal title="Ma story"><p className="hint">Vous n'avez pas de story en ce moment.</p><button className="primary" onClick={() => openModal('storyNew')}>Nouvelle story</button></Modal>;
  const left = Math.max(1, Math.ceil((new Date(it.expires_at).getTime() - Date.now()) / 3600_000));
  const remove = async () => {
    if (!(await uiConfirm('Supprimer cette story ? Personne ne pourra plus la voir.', { ok: 'Supprimer', danger: true }))) return;
    await api(`/stories/${it.id}`, { method: 'DELETE' }).then(() => { setN(0); loadStories(); }, fail);
  };
  return (
    <Modal title="Ma story" footer={<><button className="danger foot-left" onClick={() => void remove()}>Supprimer la story</button><button className="primary" onClick={() => openModal('storyNew')}><Ic n="plus" /> Ajouter</button></>}>
      {items.length > 1 && <div className="vx-chips" role="group" aria-label="Mes stories">{items.map((x, k) => <button key={x.id} className={x.id === it.id ? 'on' : ''} aria-pressed={x.id === it.id} onClick={() => setN(k)}>{ago(x.created_at)}</button>)}</div>}
      <div className={`story-frame small ${it.photo ? '' : `story-bg-${it.style}`}`}>{it.photo && (url ? <img src={url} alt="Ma story" /> : <Spinner />)}{it.text && <b translate="no">{it.text}</b>}</div>
      <div className="row"><b className="grow">{it.views ? `Vue par ${it.views} personne${it.views > 1 ? 's' : ''}` : 'Pas encore vue'}</b><small className="muted">encore {left} h</small></div>
      {views?.map((v) => <div key={v.user.id} className="vx-line"><Avatar user={v.user} size={36} /><span><b translate="no">{displayName(v.user)}</b><small>{ago(v.at)}</small></span></div>)}
      <small className="hint">Partagée avec : {it.list || 'tous mes amis'}</small>
    </Modal>
  );
}
