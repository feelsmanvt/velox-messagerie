// Annonces entre serveurs : suivre un salon d'annonces, serveurs alliés et leur canal, salons compteurs.
import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { joinBySlug, joinServer } from '../lib/join';
import { closeModal, hasPerm, navigate, openModal, PERMS, refreshServer, S, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Empty, Modal, Spinner } from './ui';
import { loc, f, t } from '../lib/i18n';

export function Mini({ sv, size = 42 }: { sv: { name: string; icon_url?: string | null }; size?: number }) {
  return <span className="sp-icon" style={{ width: size, height: size, fontSize: size / 3 }}>{sv.icon_url ? <img src={mediaUrl(sv.icon_url)} alt="" /> : sv.name.slice(0, 2).toUpperCase()}</span>;
}
const writable = (serverId: number) => (S().servers[serverId]?.channels ?? []).filter((c: any) => (c.kind === 'text' || c.kind === 'announcement') && !c.ticket_owner);

// ------------------------------------------------------------------ Suivre un salon d'annonces

/** Serveurs où l'on gère les salons ; ceux jamais ouverts sont chargés une fois. */
function useManaged(except: number) {
  const list = useStore((s) => s.serverList);
  const servers = useStore((s) => s.servers);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let on = true;
    void (async () => {
      for (const s of list) if (on && !S().servers[s.id]) await refreshServer(s.id);
      if (on) setReady(true);
    })();
    return () => { on = false; };
  }, []);
  return { ready, managed: list.filter((s: any) => s.id !== except && servers[s.id] && hasPerm(s.id, PERMS.MANAGE_CHANNELS)) };
}

/** À droite du nom d'un salon d'annonces. Suivi fermé : l'équipe peut l'ouvrir d'ici. */
export function FollowButton({ serverId, channel }: { serverId: number; channel: any }) {
  const follow = async () => {
    if (!channel.followable) {
      if (!hasPerm(serverId, PERMS.MANAGE_CHANNELS)) return toast("L'équipe de ce serveur n'autorise pas le suivi de ce salon");
      if (!(await uiConfirm(`Autoriser les autres serveurs à suivre #${channel.name} ? Vous voyez qui le suit et pouvez y mettre fin.`))) return;
      try {
        await api(`/servers/${serverId}/channels/${channel.id}`, { method: 'PATCH', body: { followable: true } });
        await refreshServer(serverId);
      } catch (e: any) { return toast(e.message, 'error'); }
    }
    openModal('follow', { serverId, channelId: channel.id });
  };
  return <button className="follow-btn" aria-label="Suivre" title="Suivre : recevoir ces annonces dans un salon de votre serveur" onClick={() => void follow()}><Ic n="rss" /> <span>Suivre</span></button>;
}

export function FollowModal({ serverId, channelId }: { serverId: number; channelId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const { ready, managed } = useManaged(serverId);
  const [target, setTarget] = useState(0);
  const [chan, setChan] = useState(0);
  const [busy, setBusy] = useState(false);
  const sid = target || managed[0]?.id || 0;
  const chans = writable(sid);
  const cid = chans.some((c: any) => c.id === chan) ? chan : chans[0]?.id ?? 0;
  const name = sp?.server.name ?? '';
  const follow = async () => {
    setBusy(true);
    try {
      await api(`/channels/${channelId}/follow`, { body: { channel_id: cid } });
      toast('Salon suivi : ses prochaines annonces arriveront chez vous');
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title={`Suivre #${sp?.channels.find((c) => c.id === channelId)?.name ?? 'annonces'} de ${name}`} footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !cid} onClick={() => void follow()}>Suivre</button></>}>
      <p>Les prochaines annonces de ce salon seront publiées dans le vôtre.</p>
      {!managed.length ? (ready ? <p className="hint">Il faut gérer les salons d'un autre serveur pour y recevoir ces annonces.</p> : <Spinner />) : (
        <>
          <label>Votre serveur<select value={sid} onChange={(e) => setTarget(Number(e.target.value))}>{managed.map((s: any) => <option translate="no" key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Salon où les publier<select value={cid} onChange={(e) => setChan(Number(e.target.value))}>{chans.map((c: any) => <option translate="no" key={c.id} value={c.id}># {c.name}</option>)}</select></label>
        </>
      )}
      <small className="hint">Les mentions sont retirées : personne n'est notifié en masse. L'équipe de {name} voit que vous suivez ce salon et peut y mettre fin.</small>
    </Modal>
  );
}

/** Dans les réglages d'un salon : qui le suit, et ce qu'il reçoit d'autres serveurs. */
export function ChannelFollows({ channelId }: { channelId: number }) {
  const [d, setD] = useState<{ followers: any[]; following: any[] } | null>(null);
  const load = () => api(`/channels/${channelId}/follows`).then(setD, () => {});
  useEffect(() => void load(), [channelId]);
  if (!d || (!d.followers.length && !d.following.length)) return null;
  const end = async (f: any, ask: string) => { if (await uiConfirm(ask)) await api(`/follows/${f.id}`, { method: 'DELETE' }).then(load, (e) => toast(e.message, 'error')); };
  return (
    <div className="field">
      {d.followers.length > 0 && <b>Serveurs qui suivent ce salon ({d.followers.length})</b>}
      {d.followers.map((f) => <div key={f.id} className="vx-line"><Mini sv={{ name: f.server, icon_url: f.icon_url }} size={30} /><span><b>{f.server}</b></span><button type="button" onClick={() => void end(f, `${f.server} ne recevra plus vos annonces. Continuer ?`)}>Retirer</button></div>)}
      {d.following.length > 0 && <b>Annonces reçues ici</b>}
      {d.following.map((f) => <div key={f.id} className="vx-line"><Mini sv={{ name: f.server, icon_url: f.icon_url }} size={30} /><span><b>{f.server}</b><small>{f.channel}</small></span><button type="button" onClick={() => void end(f, `Ne plus suivre ${f.channel} de ${f.server} ?`)}>Ne plus suivre</button></div>)}
    </div>
  );
}

// ------------------------------------------------------------------ Alliés

type Ally = { id: number; server_id: number; name: string; icon_url: string | null; members?: number; since?: string; last?: { text: string; at: string } | null; slug?: string | null; public?: boolean; message?: string };
type Data = { channel_id: number | null; allies: Ally[]; received: Ally[]; sent: Ally[] };

const day = (iso: string) => {
  const d = new Date(iso);
  const n = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400_000);
  if (n === 0) return f('à {0}', d.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' }));
  return n === 1 ? t('hier') : f('le {0}', d.toLocaleDateString(loc(), { day: 'numeric', month: 'long' }));
};

function useAllies(serverId: number) {
  const [d, setD] = useState<Data | null>(null);
  const load = () => api(`/servers/${serverId}/allies`).then(setD, (e) => toast(e.message, 'error'));
  useEffect(() => { setD(null); void load(); }, [serverId]);
  return { d, load };
}

function visit(a: Ally) {
  if (S().serverList.some((s: any) => s.id === a.server_id)) { closeModal(); navigate({ view: 'server', serverId: a.server_id }); }
  else if (a.public) void joinServer(`/servers/${a.server_id}/join`).catch((e) => toast(e.message, 'error'));
  else if (a.slug) void joinBySlug(a.slug).catch((e) => toast(e.message, 'error'));
}

export function AlliesTab({ serverId }: { serverId: number }) {
  const { d, load } = useAllies(serverId);
  if (!d) return <Spinner />;
  const run = (p: Promise<any>, ok?: string) => p.then(() => { if (ok) toast(ok); return load(); }, (e) => toast(e.message, 'error'));
  const inside = (a: Ally) => S().serverList.some((s: any) => s.id === a.server_id);
  return (
    <div className="col">
      <div className="row"><h3 className="grow">Serveurs alliés</h3><button className="primary" onClick={() => openModal('allyPropose', { serverId })}><Ic n="handshake" /> Proposer une alliance</button></div>
      <label>Canal des alliés<select value={d.channel_id ?? ''} onChange={(e) => void run(api(`/servers/${serverId}/allies-channel`, { method: 'PUT', body: { channel_id: Number(e.target.value) || null } }), 'Canal des alliés enregistré')}><option value="">Aucun</option>{writable(serverId).map((c: any) => <option translate="no" key={c.id} value={c.id}># {c.name}</option>)}</select></label>
      <small className="hint">Les annonces de vos alliés y arrivent, et les vôtres arrivent dans le leur.</small>
      {d.received.length > 0 && <h4>{d.received.length > 1 ? 'Demandes reçues' : 'Demande reçue'}</h4>}
      {d.received.map((a) => <div key={a.id} className="vx-line"><Mini sv={a} /><span><b translate="no">{a.name}</b>{a.message && <small translate="no">« {a.message} »</small>}</span><button onClick={() => void run(api(`/servers/${serverId}/allies/${a.id}`, { body: { accept: false } }))}>Refuser</button><button className="primary" onClick={() => void run(api(`/servers/${serverId}/allies/${a.id}`, { body: { accept: true } }), `Vous êtes alliés avec ${a.name}`)}>Accepter</button></div>)}
      <h4>Alliés ({d.allies.length})</h4>
      {!d.allies.length && <p className="hint">Aucun allié pour le moment.</p>}
      {d.allies.map((a) => (
        <div key={a.id} className="vx-line"><Mini sv={a} /><span><b translate="no">{a.name}</b><small>Alliés depuis le {new Date(a.since!).toLocaleDateString(loc(), { day: 'numeric', month: 'long' })}{a.last && ` · dernière annonce ${day(a.last.at)}`}</small></span>
          {inside(a) ? <button onClick={() => visit(a)}>Voir</button> : a.slug && <a className="btn-link" href={`/server/${a.slug}`} target="_blank" rel="noopener">Voir</a>}
          <button onClick={async () => { if (await uiConfirm(`Mettre fin à l'alliance avec ${a.name} ?`)) void run(api(`/servers/${serverId}/allies/${a.id}`, { method: 'DELETE' })); }}>Mettre fin</button></div>
      ))}
      {d.sent.length > 0 && <h4>{d.sent.length > 1 ? 'Demandes envoyées' : 'Demande envoyée'}</h4>}
      {d.sent.map((a) => <div key={a.id} className="vx-line"><Mini sv={a} /><span><b translate="no">{a.name}</b><small>En attente de leur réponse</small></span><button onClick={() => void run(api(`/servers/${serverId}/allies/${a.id}`, { method: 'DELETE' }))}>Annuler</button></div>)}
      <small className="hint">L'alliance commence quand les deux serveurs ont accepté. Chacun peut y mettre fin à tout moment.</small>
    </div>
  );
}

export function ProposeModal({ serverId }: { serverId: number }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<any[] | null>(null);
  const [pick, setPick] = useState<any>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const back = () => openModal('serverSettings', { serverId, tab: 'allies' });
  useEffect(() => {
    if (!q.trim()) return setList(null);
    let on = true;
    const t = setTimeout(() => api(`/servers/${serverId}/allies/search?q=${encodeURIComponent(q)}`).then((l) => on && setList(l), (e) => toast(e.message, 'error')), 350);
    return () => { on = false; clearTimeout(t); };
  }, [q, serverId]);
  const send = async () => {
    setBusy(true);
    try {
      await api(`/servers/${serverId}/allies`, { body: { server_id: pick.id, message } });
      toast(`Demande envoyée à ${pick.name}`);
      back();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title="Proposer une alliance" onClose={back} footer={<><button onClick={back}>Annuler</button><button className="primary" disabled={!pick || busy} onClick={() => void send()}>Envoyer la demande</button></>}>
      <label>Serveur<input autoFocus type="search" placeholder="Nom du serveur ou adresse de sa page" maxLength={100} value={q} onChange={(e) => { setQ(e.target.value); setPick(null); }} /></label>
      {pick ? <div className="vx-line on"><Mini sv={pick} size={34} /><span><b translate="no">{pick.name}</b><small>{pick.members} membre{pick.members > 1 ? 's' : ''}</small></span><Ic n="check" /></div>
        : list?.map((s) => <button key={s.id} className="vx-line" onClick={() => setPick(s)}><Mini sv={s} size={34} /><span><b translate="no">{s.name}</b><small>{s.members} membre{s.members > 1 ? 's' : ''}</small></span></button>)}
      {!pick && list?.length === 0 && <p className="hint">Aucun serveur trouvé. On peut proposer une alliance aux serveurs publics, à ceux qui ont une page publique et aux vôtres.</p>}
      <label>Message (facultatif)<textarea rows={2} maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)} /></label>
    </Modal>
  );
}

/** Panneau de droite du canal des alliés. */
export function AlliesPanel({ serverId }: { serverId: number }) {
  const { d } = useAllies(serverId);
  const mine = useStore((s) => s.serverList);
  if (!d) return <Spinner />;
  if (!d.allies.length) return <Empty icon={<Ic n="handshake" />} title="Aucun allié pour le moment" />;
  return (
    <div className="ally-list">
      {d.allies.map((a) => {
        const inside = mine.some((s: any) => s.id === a.server_id);
        return (
          <div key={a.id} className="ally-card">
            <div className="row"><Mini sv={a} size={38} /><span><b translate="no">{a.name}</b><small>{a.members} membre{a.members! > 1 ? 's' : ''}</small></span></div>
            {a.last && <p>Dernière annonce : {a.last.text.length > 140 ? a.last.text.slice(0, 140) + '…' : a.last.text}</p>}
            {(inside || a.public || a.slug) && <button onClick={() => visit(a)}>{inside ? 'Ouvrir' : 'Rejoindre'}</button>}
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ Compteurs (bot)

const WHAT: [string, string, string][] = [['members', 'Membres', 'Membres : {n}'], ['online', 'Personnes en ligne', 'En ligne : {n}'], ['boosts', 'Boosts', 'Boosts : {n}'], ['role', "Membres d'un rôle", 'Rôle : {n}'], ['flame', 'Jours de flamme', 'Flamme : {n} jours']];

export function CounterModal({ serverId, channel, categoryId }: { serverId: number; channel?: any; categoryId?: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const c = channel?.counter;
  const [d, setD] = useState({ what: c?.what ?? 'members', role_id: c?.role_id ?? null, text: (c?.text ?? 'Membres : {n}').replace('{n}', '[nombre]'), category_id: channel?.category_id ?? categoryId ?? null });
  const [busy, setBusy] = useState(false);
  if (!sp) return null;
  const roles = sp.roles.filter((r: any) => !r.is_default);
  const sample = d.what === 'members' ? sp.server.member_count : d.what === 'boosts' ? sp.server.boosts ?? 0 : d.what === 'flame' ? (sp.flame as any)?.count ?? 0 : 12;
  const save = async () => {
    setBusy(true);
    try {
      await api(`/servers/${serverId}/counters${channel ? '/' + channel.id : ''}`, { method: channel ? 'PUT' : 'POST', body: { ...d, text: d.text.replace('[nombre]', '{n}') } });
      await refreshServer(serverId);
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!(await uiConfirm('Supprimer ce compteur ?'))) return;
    await api(`/servers/${serverId}/channels/${channel.id}`, { method: 'DELETE' }).then(async () => { await refreshServer(serverId); closeModal(); }, (e) => toast(e.message, 'error'));
  };
  return (
    <Modal title={channel ? 'Modifier le compteur' : 'Ajouter un compteur'} footer={<>{channel && <button className="danger" onClick={() => void remove()}>Supprimer</button>}<span className="grow" /><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !d.text.includes('[nombre]') || (d.what === 'role' && !d.role_id)} onClick={() => void save()}>{channel ? 'Enregistrer' : 'Ajouter'}</button></>}>
      <label>Ce qu'il compte<select value={d.what} onChange={(e) => { const w = WHAT.find((x) => x[0] === e.target.value)!; const auto = WHAT.some((x) => x[2].replace('{n}', '[nombre]') === d.text); setD({ ...d, what: w[0], text: auto ? w[2].replace('{n}', '[nombre]') : d.text }); }}>{WHAT.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {d.what === 'role' && <label>Rôle<select value={d.role_id ?? ''} onChange={(e) => { const r = roles.find((x: any) => x.id === Number(e.target.value)); setD({ ...d, role_id: r?.id ?? null, text: d.text === 'Rôle : [nombre]' && r ? `${r.name.slice(0, 30)} : [nombre]` : d.text }); }}><option value="">Choisir un rôle</option>{roles.map((r: any) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
      <label>Nom affiché<input value={d.text} maxLength={48} onChange={(e) => setD({ ...d, text: e.target.value })} /><small className="hint">[nombre] est remplacé par le compte.</small></label>
      {sp.categories.length > 0 && <label>Catégorie<select value={d.category_id ?? ''} onChange={(e) => setD({ ...d, category_id: Number(e.target.value) || null })}><option value="">Aucune</option>{sp.categories.map((x: any) => <option translate="no" key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
      <div className="field"><b>Aperçu</b><div className="counter-demo"><Ic n="lock" /> {d.text.replace('[nombre]', Number(sample).toLocaleString(loc()))}</div></div>
      <small className="hint">Personne ne peut l'ouvrir ni y écrire. Le nombre se met à jour toutes les 5 minutes au plus.</small>
    </Modal>
  );
}
