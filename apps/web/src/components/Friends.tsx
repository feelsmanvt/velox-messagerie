import { Ic } from './Icon';
import { uiConfirm } from '../lib/dialog';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { cacheUsers, displayName, navigate, openModal, refreshPrivateChannels, toast, useStore } from '../lib/store';
import { Avatar, ContextMenu, copy, Empty, MenuItem, UserBadges, PRESENCE_LABEL } from './ui';

type Rel = { user: any; status: 'friend' | 'incoming' | 'outgoing' | 'blocked'; presence: string };
type Tab = 'online' | 'all' | 'pending' | 'blocked' | 'add';

export async function openDm(userId: number) {
  try {
    const c = await api('/channels/dm', { body: { user_id: userId } });
    await refreshPrivateChannels();
    navigate({ view: 'home', channelId: c.id });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

export default function FriendsHome() {
  const [tab, setTab] = useState<Tab>('online');
  const [rels, setRels] = useState<Rel[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const presences = useStore((s) => s.presences);
  const me = useStore((s) => s.me);
  const load = () =>
    api<Rel[]>('/me/relationships')
      .then((l) => {
        cacheUsers(l.map((r) => r.user));
        setRels(l);
      })
      .catch(() => {});
  useEffect(() => {
    void load();
    const h = () => void load();
    window.addEventListener('velox:relationships', h);
    return () => window.removeEventListener('velox:relationships', h);
  }, []);

  const pres = (r: Rel) => presences[r.user.id] ?? r.presence ?? 'offline';
  const friends = rels.filter((r) => r.status === 'friend');
  const pending = rels.filter((r) => r.status === 'incoming' || r.status === 'outgoing');
  const list =
    tab === 'online' ? friends.filter((r) => pres(r) !== 'offline') :
    tab === 'all' ? friends :
    tab === 'pending' ? pending :
    tab === 'blocked' ? rels.filter((r) => r.status === 'blocked') : [];

  const act = async (fn: () => Promise<any>) => {
    try {
      await fn();
      void load();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  return (
    <div className="friends">
      <header className="chat-head">
        <b><Ic n="users" /> Amis</b>
        <nav className="tabs">
          {([
            ['online', 'En ligne'],
            ['all', 'Tous'],
            ['pending', `En attente${pending.filter((r) => r.status === 'incoming').length ? ` (${pending.filter((r) => r.status === 'incoming').length})` : ''}`],
            ['blocked', 'Bloqués'],
          ] as [Tab, string][]).map(([k, l]) => (
            <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
          <button className={`primary ${tab === 'add' ? 'active' : ''}`} onClick={() => setTab('add')}>Ajouter un ami</button>
          <button onClick={() => openModal('cardScan')}><Ic n="scan" /> Scanner</button>
        </nav>
      </header>
      <div className="friends-body">
        {tab === 'add' ? (
          <AddFriend onDone={load} />
        ) : (
          <>
            <div className="side-title">{list.length} {tab === 'blocked' ? 'bloqué(s)' : tab === 'pending' ? 'demande(s)' : 'ami(s)'}</div>
            {!list.length && (
              <Empty icon={tab === 'blocked' ? <Ic n="alert" /> : <Ic n="moon" />} title={tab === 'online' ? 'Aucun ami en ligne' : 'Rien à afficher'}>
                {tab !== 'blocked' && <button className="primary" onClick={() => setTab('add')}>Ajouter un ami</button>}
              </Empty>
            )}
            {list.map((r) => (
              <div key={r.user.id} className="friend-row" onClick={() => r.status === 'friend' && void openDm(r.user.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, items: [
                    { label: 'Voir le profil', onClick: () => openModal('profile', { userId: r.user.id }) },
                    { label: 'Message', onClick: () => void openDm(r.user.id), hidden: r.status !== 'friend' },
                    { label: 'Copier le pseudo', onClick: () => copy(r.user.username) },
                    'sep',
                    { label: 'Retirer des amis', danger: true, hidden: r.status !== 'friend', onClick: async () => (await uiConfirm(`Retirer ${displayName(r.user)} de vos amis ?`)) && act(() => api(`/me/relationships/${r.user.id}`, { method: 'DELETE' })) },
                    { label: 'Bloquer', danger: true, hidden: r.status === 'blocked', onClick: async () => (await uiConfirm(`Bloquer ${displayName(r.user)} ?`)) && act(() => api(`/me/relationships/${r.user.id}/block`, { body: {} })) },
                  ] });
                }}>
                <Avatar user={r.user} size={38} presence />
                <div className="row-info">
                  <b>{displayName(r.user)} <UserBadges user={r.user} /></b>
                  <small>
                    {r.status === 'incoming' ? 'Demande reçue' : r.status === 'outgoing' ? 'Demande envoyée' : r.status === 'blocked' ? 'Bloqué' :
                      r.user.custom_status_text || PRESENCE_LABEL[pres(r)]}
                  </small>
                </div>
                <div className="row" onClick={(e) => e.stopPropagation()}>
                  {r.status === 'friend' && (
                    <>
                      <button className="icon-btn" title="Message" onClick={() => void openDm(r.user.id)}><Ic n="message" /></button>
                      <button className="icon-btn" title="Profil" onClick={() => openModal('profile', { userId: r.user.id })}><Ic n="user" /></button>
                      <button className="icon-btn danger" title="Retirer" onClick={async () => (await uiConfirm(`Retirer ${displayName(r.user)} de vos amis ?`)) && act(() => api(`/me/relationships/${r.user.id}`, { method: 'DELETE' }))}><Ic n="x" /></button>
                    </>
                  )}
                  {r.status === 'incoming' && (
                    <>
                      <button className="icon-btn ok" title="Accepter" onClick={() => act(() => api(`/me/relationships/${r.user.id}`, { method: 'PUT' }))}><Ic n="check" /></button>
                      <button className="icon-btn danger" title="Refuser" onClick={() => act(() => api(`/me/relationships/${r.user.id}`, { method: 'DELETE' }))}><Ic n="x" /></button>
                    </>
                  )}
                  {r.status === 'outgoing' && <button className="icon-btn danger" title="Annuler" onClick={() => act(() => api(`/me/relationships/${r.user.id}`, { method: 'DELETE' }))}><Ic n="x" /></button>}
                  {r.status === 'blocked' && <button onClick={() => act(() => api(`/me/relationships/${r.user.id}`, { method: 'DELETE' }))}>Débloquer</button>}
                  {r.status !== 'blocked' && <button className="icon-btn" title="Bloquer" onClick={async () => (await uiConfirm('Bloquer cet utilisateur ?')) && act(() => api(`/me/relationships/${r.user.id}/block`, { body: {} }))}><Ic n="alert" /></button>}
                </div>
              </div>
            ))}
            {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
          </>
        )}
      </div>
      <aside className="friends-side">
        <h4>Bienvenue, {displayName(me)}</h4>
        <p className="hint">Niveau {me?.level} · {me?.xp} XP</p>
        <button onClick={() => openModal('newGroup')}><Ic n="plus" /> Nouveau groupe</button>
        <button onClick={() => openModal('flames')}><Ic n="flame" /> Mes flammes</button>
        <button onClick={() => openModal('bookmarks')}><Ic n="bookmark" /> Messages enregistrés</button>
        <button onClick={() => openModal('scheduled')}><Ic n="alarm" /> Messages programmés</button>
        <button onClick={() => openModal('reminders')}><Ic n="clock" /> Mes rappels</button>
        <button onClick={() => openModal('search')}><Ic n="search" /> Rechercher partout</button>
        <button onClick={() => openModal('shop')}><Ic n="shop" /> Boutique</button>
        <button onClick={() => navigate({ view: 'discover' })}><Ic n="compass" /> Découvrir des serveurs</button>
      </aside>
    </div>
  );
}

function AddFriend({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (name.trim().length < 2) return setResults([]);
    const t = setTimeout(() => api(`/users/search?q=${encodeURIComponent(name.trim())}`).then(setResults).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [name]);
  const send = async (username: string) => {
    try {
      const r = await api('/me/relationships', { body: { username } });
      setMsg({ ok: true, text: r.status === 'friend' ? `Vous êtes maintenant ami avec ${username} !` : `Demande envoyée à ${username}.` });
      setName('');
      onDone();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    }
  };
  return (
    <div className="add-friend">
      <h3>Ajouter un ami</h3>
      <p className="hint">Saisissez le pseudo VELOX de la personne.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void send(name.trim()); }}>
        <input autoFocus placeholder="pseudo" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={!name.trim()}>Envoyer la demande</button>
      </form>
      {msg && <div className={msg.ok ? 'form-ok' : 'form-error'}>{msg.text}</div>}
      {results.map((u) => (
        <div key={u.id} className="friend-row">
          <Avatar user={u} size={32} />
          <div className="row-info"><b>{displayName(u)}</b><small>@{u.username}</small></div>
          <button onClick={() => void send(u.username)}><Ic n="plus" /> Ajouter</button>
        </div>
      ))}
    </div>
  );
}
