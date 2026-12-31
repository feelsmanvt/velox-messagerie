import { Ic } from './Icon';
import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { joinServer } from '../lib/join';
import { hasPerm, navigate, openModal, PERMS, S, toast, useStore } from '../lib/store';
import { Avatar } from './ui';
import { Badge, Empty } from './ui';
import { BoostBadge, ServerIcon } from './Boost';
import { ProfileEffect } from './ProfileEffects';
import { RatingTag } from './Reviews';
import { RemovedList, TakeDownModal } from './ShowcaseRemoval';

const TAGS = ['jeux', 'musique', 'tech', 'art', 'études', 'communauté', 'anime', 'sport'];

export default function Discover() {
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [active, setActive] = useState(false);
  const [bots, setBots] = useState(false);
  const [list, setList] = useState<any[] | null>(null);
  const [code, setCode] = useState('');
  const owner = useStore((s) => !!s.me?.is_owner);
  const [take, setTake] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams();
      if (q) p.set('q', q);
      if (tag) p.set('tag', tag);
      if (active) p.set('sort', 'active');
      api(`/discover?${p}`).then(setList).catch(() => setList([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, tag, active, turn]);

  const join = async (s: any) => {
    if (s.joined) return navigate({ view: 'server', serverId: s.id });
    try {
      if (await joinServer(`/servers/${s.id}/join`)) toast(`Bienvenue sur ${s.name} !`);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const joinCode = async () => {
    const c = code.trim().replace(/^.*\/(invite|i)\//, '');
    if (!c) return;
    openModal('invite', { code: c });
  };

  return (
    <div className="discover">
      <div className="discover-hero">
        <h1><Ic n="compass" /> Découvrir</h1>
        <p>Trouvez des communautés publiques sur Zouplin.</p>
        <div className="discover-tabs" role="tablist">
          <button role="tab" aria-selected={!active && !bots} className={!active && !bots ? 'active' : ''} onClick={() => { setActive(false); setBots(false); }}><Ic n="compass" /> Tous les serveurs</button>
          <button role="tab" aria-selected={active} className={active ? 'active' : ''} onClick={() => { setActive(true); setBots(false); }}><Ic n="flame" /> Communautés actives</button>
          <button role="tab" aria-selected={bots} className={bots ? 'active' : ''} onClick={() => { setBots(true); setActive(false); }}><Ic n="bot" /> Bots</button>
        </div>
        {bots && <BotDirectory />}
        {!bots && active && <p className="hint">Serveurs boostés classés par série de flamme : chaque jour, assez de membres différents y ont posté.</p>}
        {!bots && <>
        <input autoComplete="off" className="big-search" placeholder="Rechercher un serveur…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="tags">
          <button className={!tag ? 'active' : ''} onClick={() => setTag('')}>Tous</button>
          {TAGS.map((t) => <button key={t} className={tag === t ? 'active' : ''} onClick={() => setTag(t)}>#{t}</button>)}
        </div>
        <form className="row center" onSubmit={(e) => { e.preventDefault(); void joinCode(); }}>
          <input placeholder="Code ou lien d'invitation" value={code} onChange={(e) => setCode(e.target.value)} />
          <button>Rejoindre</button>
        </form>
        </>}
      </div>
      {!bots && list && !list.length && <Empty icon={<Ic n={active ? 'flame' : 'compass'} />} title={active ? 'Aucune communauté en feu pour le moment' : 'Aucun serveur trouvé'} />}
      <div className="server-cards">
        {!bots && list?.map((s) => (
          <div key={s.id} className="server-card" onClick={() => void join(s)}>
            <div className="sc-banner" style={s.banner_url ? { backgroundImage: `url(${mediaUrl(s.banner_url)})` } : undefined}>
              {s.banner_effect && s.boost_level >= 2 && <ProfileEffect code={s.banner_effect} />}
            </div>
            <div className="sc-icon">{s.icon_effect && s.boost_level > 0 ? <ServerIcon sv={s} size={56} /> : s.icon_url ? <img src={mediaUrl(s.icon_url)} alt="" /> : s.name.slice(0, 2)}</div>
            {owner && !s.is_official && <button className="icon-btn sc-more" title="Retirer de la vitrine" aria-label={`Retirer ${s.name} de la vitrine`} onClick={(e) => { e.stopPropagation(); setTake(`id:${s.id}`); }}><Ic n="eyeOff" /></button>}
            <b>{s.name} {s.is_official && <Badge color="var(--accent)"><Ic n="check" /> Officiel</Badge>} <BoostBadge level={s.boost_level} compact /></b>
            {s.flame_count > 0 && <span className="sc-flame" title={`Record : ${s.flame_best} jour(s)`}><Ic n="flame" /> Serveur en feu : {s.flame_count} jour{s.flame_count > 1 ? 's' : ''}</span>}
            <p>{s.description || 'Aucune description.'}</p>
            <div className="sc-foot">
              <small><Ic n="users" /> {s.member_count} membre(s)</small>
              <small><RatingTag rating={s.rating} /></small>
              {(s.tags ?? []).slice(0, 3).map((t: string) => <small key={t} className="tag">#{t}</small>)}
              <button className={s.joined ? '' : 'primary'}>{s.joined ? 'Ouvrir' : 'Rejoindre'}</button>
            </div>
          </div>
        ))}
      </div>
      {owner && !bots && <RemovedList reload={turn} onChange={() => setTurn(turn + 1)} />}
      {take && <TakeDownModal server={take} onClose={() => setTake(null)} onDone={() => { setTake(null); setTurn(turn + 1); toast('Serveur retiré de la vitrine et de Découvrir'); }} />}
    </div>
  );
}

/** Annuaire des bots publics : « Ajouter à un serveur » sur les serveurs que l'on gère. */
function BotDirectory() {
  const [q, setQ] = useState('');
  const [list, setList] = useState<any[] | null>(null);
  const [pick, setPick] = useState<Record<number, string>>({});
  const serverList = useStore((s) => s.serverList);
  const managed = serverList.filter((sv: any) => S().servers[sv.id] && hasPerm(sv.id, PERMS.MANAGE_SERVER));
  useEffect(() => {
    const t = setTimeout(() => void api(`/bots/public?q=${encodeURIComponent(q)}`).then(setList).catch(() => setList([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  const add = async (b: any) => {
    const sid = Number(pick[b.id] || managed[0]?.id);
    if (!sid) return toast('Vous ne gérez aucun serveur', 'error');
    try {
      await api(`/servers/${sid}/apps`, { body: { bot_id: b.id } });
      toast(`${b.username} ajouté au serveur`);
      navigate({ view: 'server', serverId: sid });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <>
      <p className="hint">Bots publics créés par la communauté. Les bots marqués <span className="bot-tag verified"><Ic n="check" />BOT</span> ont été relus par l'équipe Zouplin.</p>
      <input autoComplete="off" className="big-search" placeholder="Rechercher un bot…" value={q} onChange={(e) => setQ(e.target.value)} />
      {list && !list.length && <Empty icon={<Ic n="bot" />} title="Aucun bot public trouvé" />}
      <div className="bot-dir">
        {list?.map((b) => (
          <div key={b.id} className="card">
            <header>
              <Avatar user={b} size={40} />
              <div><b translate="no">{b.username}</b> <span className={`bot-tag ${b.verified ? 'verified' : ''}`}>{b.verified && <Ic n="check" />}BOT</span><br /><small>{b.servers} serveur(s){b.owner ? ` · par ${b.owner.username}` : ''}</small></div>
            </header>
            <p>{b.description || 'Aucune description.'}</p>
            {b.commands.length > 0 && <div className="cmds">{b.commands.map((c: any) => (c.type === 'slash' ? '/' : '☰ ') + c.name).join('  ')}</div>}
            {managed.length > 0 ? (
              <div className="row">
                {managed.length > 1 && (
                  <select className="grow" value={pick[b.id] ?? managed[0].id} onChange={(e) => setPick({ ...pick, [b.id]: e.target.value })}>
                    {managed.map((sv: any) => <option translate="no" key={sv.id} value={sv.id}>{sv.name}</option>)}
                  </select>
                )}
                <button className="primary" onClick={() => void add(b)}><Ic n="plus" /> Ajouter{managed.length === 1 ? ` à ${managed[0].name}` : ''}</button>
              </div>
            ) : <small className="hint">Créez ou gérez un serveur pour ajouter ce bot.</small>}
          </div>
        ))}
      </div>
    </>
  );
}
