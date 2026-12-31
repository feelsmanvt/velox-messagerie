// Pages lisibles sans compte : `/server` (vitrine) et `/server/<nom>` (page d'un serveur).
import { useEffect, useState } from 'react';
import { api, getToken, mediaUrl } from '../lib/api';
import { rememberServer, serverPage } from '../lib/join';
import { renderMarkdown } from '../lib/markdown';
import { Ic, type IconName } from './Icon';
import { VeloxMark } from './ProfileIdCard';
import { RatingSummary, RatingTag, ReviewList } from './Reviews';
import { RemovedList, TakeDownModal } from './ShowcaseRemoval';
import { displayName } from '../lib/store';
import { Avatar, ContextMenu, Empty, Spinner } from './ui';
import { loc, t } from '../lib/i18n';

const go = (path: string) => { location.href = path; };
const people = (n: number) => `${n.toLocaleString(loc())} membre${n > 1 ? 's' : ''}`;

/** Compte connecté, lu une fois : ces pages s'affichent hors de l'application. */
function useMe() {
  const [me, setMe] = useState<any>(null);
  useEffect(() => { if (getToken()) api('/me').then(setMe, () => {}); }, []);
  return me;
}

function Top({ slug, me }: { slug?: string; me?: any }) {
  const logged = !!getToken();
  // Venu pour ce serveur : l'entrée est proposée après la connexion.
  const enter = (path: string) => { if (slug) rememberServer(slug); go(path); };
  return (
    <header className="sp-top">
      <a className="sp-logo" href="/"><VeloxMark />Zouplin</a>
      <a className="sp-link" href="/server">Serveurs</a>
      <span className="grow" />
      {logged ? <>{me && <span className="sp-me"><Avatar user={me} size={28} /><b translate="no">{displayName(me)}</b>{me.is_owner && <span className="vx-tag">OWNER</span>}</span>}<button onClick={() => go('/')}>Ouvrir Zouplin</button></> : (
        <>
          <button onClick={() => enter('/')}>Se connecter</button>
          <button className="primary" onClick={() => enter('/?inscription')}>Créer un compte</button>
        </>
      )}
    </header>
  );
}

function Icon({ sv, size }: { sv: any; size: number }) {
  return <span className="sp-icon" style={{ width: size, height: size, fontSize: size / 2.9 }}>{sv.icon_url ? <img src={mediaUrl(sv.icon_url)} alt="" /> : String(sv.name).slice(0, 2).toUpperCase()}</span>;
}
const banner = (sv: any) => (sv.banner_url ? { backgroundImage: `url("${mediaUrl(sv.banner_url)}")` } : undefined);

export default function ServerPages() {
  const slug = serverPage();
  return <div className="sp-page">{slug ? <Page slug={slug} /> : <Showcase />}</div>;
}

const KIND_ICON: Record<string, IconName> = { announcement: 'megaphone', gallery: 'gallery', voice: 'volume', stage: 'stage', project: 'kanban' };

function Page({ slug }: { slug: string }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const me = useMe();
  const [tab, setTab] = useState(location.hash === '#avis' ? 'avis' : '');
  useEffect(() => void api(`/server-pages/${encodeURIComponent(slug)}`).then(setD, (e) => setError(e.message)), [slug]);
  useEffect(() => { if (d) document.title = `${d.name} · Zouplin`; }, [d]);
  if (error) return <><Top /><main className="sp-main"><Empty icon={<Ic n="compass" />} title={error}><button onClick={() => go('/server')}>Voir les serveurs</button></Empty></main></>;
  if (!d) return <><Top slug={slug} /><main className="sp-main center"><Spinner /></main></>;
  const join = () => { rememberServer(slug); go(getToken() ? '/' : '/?inscription'); };
  const tabs = [['', 'Présentation'], ...(d.rules ? [['regles', 'Règles']] : []), ['avis', 'Avis']];
  const tabBar = <div className="vx-tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>;
  if (tab === 'avis') return (
    <>
      <Top slug={slug} me={me} />
      <main className="sp-main sp-reviews">
        <div className="sp-side">
          <div className="sp-who"><Icon sv={d} size={64} /><div><h1 translate="no">{d.name}</h1>{d.members !== undefined && <small className="hint">{people(d.members)}</small>}</div></div>
          {tabBar}
          <RatingSummary s={d.rating} bars />
          <div className="sp-join"><button className="primary big" onClick={join}>Rejoindre le serveur</button></div>
          <small className="hint">On peut donner son avis après 7 jours dans le serveur.</small>
        </div>
        <ReviewList path={`/server-pages/${encodeURIComponent(slug)}/reviews`} />
      </main>
    </>
  );
  return (
    <>
      <Top slug={slug} me={me} />
      <div className="sp-banner" style={banner(d)} />
      <main className="sp-main sp-server">
        <div className="sp-about">
          <div className="sp-title"><Icon sv={d} size={96} /><h1 translate="no">{d.name}</h1></div>
          {tabBar}
          {tab === '' && <>
          {d.intro && <p className="sp-intro">{d.intro}</p>}
          {d.tags.length > 0 && <div className="sp-tags">{d.tags.map((t: string) => <span key={t}>{t}</span>)}</div>}
          {d.announcement && <section className="sp-card"><h2><Ic n="megaphone" /> Dernière annonce</h2><p translate="no" className="sp-news">{d.announcement.text}</p><small className="hint">{new Date(d.announcement.at).toLocaleDateString(loc(), { day: 'numeric', month: 'long' })}</small></section>}
          </>}
          {tab === 'regles' && <section className="sp-card"><h2><Ic n="book" /> Règles du serveur</h2><div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(d.rules) }} /></section>}
        </div>
        <aside>
          <section className="sp-card">
            <div className="sp-stats">
              {d.members !== undefined && <div><b>{d.members.toLocaleString(loc())}</b><small>membre{d.members > 1 ? 's' : ''}</small></div>}
              {d.online !== undefined && <div><b>{d.online.toLocaleString(loc())}</b><small>en ligne</small></div>}
              <div><b>{d.year}</b><small>création</small></div>
            </div>
            <button className="sp-rating" onClick={() => setTab('avis')}><RatingTag rating={d.rating} /> <small>{d.rating.count ? `${d.rating.count} avis` : 'Aucun avis'}</small></button>
            <div className="sp-join"><button className="primary big" onClick={join}>Rejoindre le serveur</button></div>
            {!getToken() && <small className="hint">Il faut un compte Zouplin. La création est gratuite.</small>}
          </section>
          {d.channels?.length > 0 && (
            <section className="sp-card">
              <h2>Un aperçu des salons</h2>
              {d.channels.map((c: any, i: number) => <div key={i} className="sp-chan"><Ic n={KIND_ICON[c.kind] ?? 'hash'} /> {c.name}</div>)}
              <small className="hint">Aucun message n'est visible sans rejoindre.</small>
            </section>
          )}
        </aside>
      </main>
    </>
  );
}

const TABS: [string, string][] = [['', 'Tous'], ['jeux', 'Jeux'], ['creatif', 'Créatif'], ['etudes', 'Études'], ['technologie', 'Technologie'], ['musique', 'Musique']];

function Showcase() {
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [list, setList] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const me = useMe();
  const [turn, setTurn] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; slug: string } | null>(null);
  const [take, setTake] = useState<string | null>(null);
  useEffect(() => { document.title = t('Trouver un serveur · Zouplin'); }, []);
  useEffect(() => {
    let on = true;
    const t = setTimeout(() => {
      api(`/server-pages?${new URLSearchParams({ q, tag })}`).then((l) => { if (on) { setList(l); setError(''); } }, (e) => { if (on) { setList([]); setError(e.message); } });
    }, q ? 250 : 0);
    return () => { on = false; clearTimeout(t); };
  }, [q, tag, turn]);
  const front = (list ?? []).filter((s) => s.boosted);
  const rest = (list ?? []).filter((s) => !s.boosted);
  const card = (s: any) => (
    <a key={s.slug} className={`sp-tile ${s.boosted ? 'boosted' : ''}`} href={`/server/${s.slug}`}>
      <div className="sp-tile-banner" style={banner(s)}>{me?.is_owner && <button className="icon-btn sp-more" aria-label={`Actions pour ${s.name}`} onClick={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, slug: s.slug }); }}><Ic n="more" /></button>}</div>
      <div className="sp-tile-head">
        <Icon sv={s} size={38} />
        <div><b translate="no">{s.name}</b><small>{s.members != null && <>{people(s.members)} · </>}<RatingTag rating={s.rating} /></small></div>
        {s.boosted && <span className="sp-boost"><Ic n="rocket" /> Boosté</span>}
      </div>
      {s.intro && <p>{s.intro}</p>}
      {s.boosted && s.tags.length > 0 && <div className="sp-tags">{s.tags.slice(0, 3).map((t: string) => <span key={t}>{t}</span>)}</div>}
    </a>
  );
  return (
    <>
      <Top me={me} />
      <main className="sp-main">
        <div className="sp-search"><h1>Trouver un serveur</h1><label><Ic n="search" /><input type="search" aria-label="Chercher un serveur" placeholder="Nom, sujet ou étiquette" value={q} maxLength={60} onChange={(e) => setQ(e.target.value)} /></label></div>
        <div className="vx-tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tag === k} className={tag === k ? 'active' : ''} onClick={() => setTag(k)}>{l}</button>)}</div>
        {!list ? <Spinner /> : !list.length ? <Empty icon={<Ic n="compass" />} title={error || 'Aucun serveur trouvé'} /> : (
          <>
            {front.length > 0 && <><h2>En avant</h2><div className="sp-grid front">{front.map(card)}</div></>}
            {rest.length > 0 && <><h2>{front.length ? 'Tous les serveurs' : 'Serveurs'}</h2><div className="sp-grid">{rest.map(card)}</div></>}
          </>
        )}
        {me?.is_owner && <RemovedList reload={turn} onChange={() => setTurn(turn + 1)} />}
      </main>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[{ label: 'Ouvrir la page', onClick: () => go(`/server/${menu.slug}`) }, { label: 'Retirer de la vitrine', danger: true, onClick: () => setTake(menu.slug) }]} />}
      {take && <TakeDownModal server={take} onClose={() => setTake(null)} onDone={() => { setTake(null); setTurn(turn + 1); }} />}
    </>
  );
}
