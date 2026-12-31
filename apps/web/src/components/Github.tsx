// Bot GitHub : réglages (dépôts reliés, adresse à coller) et cartes publiées dans le salon.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { extImg } from '../lib/extimg';
import { openModal, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { ago } from './Moderation';
import { ContextMenu, copy, Modal, Spinner, Toggle } from './ui';

type Forge = 'github' | 'gitlab' | 'codeberg';
type Repo = { id: number; forge: Forge; repo: string; channel_id: number | null; events: string[]; linked_at: string | null; last_event_at: string | null };
type BotState = { enabled: boolean; config: any };

const MAX = 10;
/** Site : nom, adresse, page des webhooks d'un dépôt, où coller. */
const FORGES: Record<Forge, { name: string; url: string; hooks: string; where: string; paste: string }> = {
  github: { name: 'GitHub', url: 'https://github.com/', hooks: '/settings/hooks/new', where: 'Settings, puis Webhooks, puis Add webhook. Il faut gérer le dépôt.', paste: 'Collez l\'adresse dans « Payload URL »' },
  gitlab: { name: 'GitLab', url: 'https://gitlab.com/', hooks: '/-/hooks', where: 'Settings, puis Webhooks, puis Add new webhook. Il faut gérer le projet.', paste: 'Collez l\'adresse dans « URL » et le jeton dans « Secret token »' },
  codeberg: { name: 'Codeberg', url: 'https://codeberg.org/', hooks: '/settings/hooks/forgejo/new', where: 'Paramètres, puis Webhooks, puis Ajouter un webhook, puis Forgejo. Il faut gérer le dépôt.', paste: 'Collez l\'adresse dans « URL cible »' },
};
const site = (r?: { forge?: Forge } | null) => FORGES[r?.forge ?? 'github'];
const EVENTS: [string, string][] = [
  ['push', 'Commits'], ['refs', 'Branches et étiquettes'], ['release', 'Versions publiées'], ['pr', 'Pull requests'], ['issue', 'Tickets'],
  ['comment', 'Commentaires'], ['star', 'Étoiles'], ['fork', 'Copies (forks)'], ['run', 'Résultats de compilation'],
];
const fail = (e: any) => toast(e.message, 'error');

/** Ligne du bot dans l'onglet « Bots ». */
export function GithubSettings({ serverId, state, onSave }: { serverId: number; state: BotState; onSave: (s: BotState) => void }) {
  return (
    <section className="bot-card" data-bot="github">
      <header><Ic n="folderGit" /><div><b>GitHub, GitLab et Codeberg</b><small>Annonce les nouvelles de vos dépôts dans un salon : commits, versions, pull requests, tickets.</small></div>
        <Toggle checked={state.enabled} onChange={(v) => onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          <button className="primary" onClick={() => openModal('github', { serverId, state })}><Ic n="settings" /> Gérer les dépôts</button>
        </div>
      )}
    </section>
  );
}

export function GithubModal({ serverId, state }: { serverId: number; state: BotState }) {
  const back = () => openModal('serverSettings', { serverId, tab: 'bots' });
  const base = `/servers/${serverId}/github`;
  const all = useStore((s) => s.servers[serverId]?.channels) ?? [];
  const channels = all.filter((c: any) => (c.kind === 'text' || c.kind === 'announcement') && !c.ticket_owner);
  const [on, setOn] = useState(state.enabled);
  const [list, setList] = useState<Repo[] | null>(null);
  // Changements pas encore enregistrés, par dépôt.
  const [draft, setDraft] = useState<Record<number, Partial<Repo>>>({});
  const [open, setOpen] = useState(0);
  const [link, setLink] = useState<{ repo?: Repo; url?: string; secret?: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; r: Repo } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<Repo[]>(base).then((l) => { setList(l); setOpen((o) => (l.some((r) => r.id === o) ? o : l[0]?.id ?? 0)); return l; }), [base]);
  useEffect(() => void load().catch((e) => { fail(e); back(); }), [load]);

  if (link) return <LinkRepo base={base} channels={channels} start={link} onDone={() => { setLink(null); void load().catch(fail); }} />;

  const edit = (id: number, patch: Partial<Repo>) => setDraft((d) => ({ ...d, [id]: { ...d[id], ...patch } }));
  const save = async () => {
    setBusy(true);
    try {
      for (const [id, body] of Object.entries(draft)) await api(`${base}/${id}`, { method: 'PATCH', body });
      if (on !== state.enabled) {
        await api(`/servers/${serverId}/bots/github`, { method: 'PUT', body: { ...state, enabled: on } });
      }
      toast('Réglages enregistrés');
      back();
    } catch (e) { fail(e); setBusy(false); }
  };
  const readdress = async (r: Repo) => {
    if (r.linked_at && !(await uiConfirm(`L'adresse actuelle de « ${r.repo} » cessera de fonctionner. Il faudra coller la nouvelle sur ${site(r).name}.`, { ok: "Changer l'adresse" }))) return;
    await api(`${base}/${r.id}/token`, { body: {} }).then((x: any) => setLink({ repo: r, url: x.url, secret: x.secret }), fail);
  };
  const remove = async (r: Repo) => {
    if (!(await uiConfirm(`Ne plus suivre « ${r.repo} » ? Les messages déjà publiés restent. Pensez à retirer aussi le webhook sur ${site(r).name}.`, { ok: 'Retirer' }))) return;
    await api(`${base}/${r.id}`, { method: 'DELETE' }).then(load).catch(fail);
  };
  const cur = list?.find((r) => r.id === open);
  const shown = cur && { ...cur, ...draft[cur.id] };
  return (
    <Modal title="Bot des dépôts" onClose={back} footer={<><button onClick={back}>Annuler</button><button className="primary" disabled={busy || !list} onClick={() => void save()}>Enregistrer</button></>}>
      <div className="col github-bot">
        <Toggle checked={on} onChange={setOn} label="Activer le bot" hint="Annonce les nouvelles de vos dépôts GitHub, GitLab ou Codeberg dans un salon." />
        {!list ? <Spinner /> : <>
          <div className="row"><h4 className="grow">{`Dépôts reliés (${list.length} sur ${MAX})`}</h4>
            <button className="primary" disabled={list.length >= MAX || !channels.length} onClick={() => setLink({})}><Ic n="plus" /> Relier un dépôt</button></div>
          {!list.length && <p className="hint">Aucun dépôt pour l'instant. Il faut gérer le dépôt sur son site pour le relier.</p>}
          {list.map((r) => {
            const chan = channels.find((c: any) => c.id === (draft[r.id]?.channel_id ?? r.channel_id));
            return (
              <div key={r.id} className={`vx-line ${r.id === open ? 'on' : ''}`} data-repo={r.id}>
                <button className="vx-line-main" aria-expanded={r.id === open} onClick={() => setOpen(r.id)}>
                  <Ic n="folderGit" />
                  <span><b translate="no">{r.repo}</b><small>{chan ? <>Dans <span translate="no">{chan.name}</span></> : 'Salon supprimé'} · <span>{!r.linked_at ? `en attente du premier message de ${site(r).name}` : r.last_event_at ? `dernière nouvelle ${ago(r.last_event_at)}` : 'aucune nouvelle pour le moment'}</span></small></span>
                </button>
                <span className="vx-tag">{r.linked_at ? 'Relié' : 'En attente'}</span>
                <button className="icon-btn" title="Actions" aria-label={`Actions pour « ${r.repo} »`} onClick={(e) => setMenu({ x: e.clientX, y: e.clientY, r })}><Ic n="more" /></button>
              </div>
            );
          })}
          {shown && (
            <div className="github-repo">
              <div className="row"><b className="grow" translate="no">{shown.repo}</b>
                <select aria-label="Salon" value={channels.some((c: any) => c.id === shown.channel_id) ? shown.channel_id! : ''} onChange={(e) => e.target.value && edit(shown.id, { channel_id: Number(e.target.value) })}>
                  <option value="" disabled>Choisir un salon…</option>
                  {channels.map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}
                </select></div>
              <small className="muted">Nouvelles à envoyer</small>
              <div className="github-events">
                {EVENTS.map(([k, label]) => (
                  <label key={k} className="check"><input type="checkbox" checked={shown.events.includes(k)} onChange={(e) => edit(shown.id, { events: e.target.checked ? [...shown.events, k] : shown.events.filter((x) => x !== k) })} /><span>{label}</span></label>
                ))}
              </div>
            </div>
          )}
        </>}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
        { label: menu.r.linked_at ? "Changer l'adresse" : 'Terminer la connexion', onClick: () => void readdress(menu.r) },
        { label: `Ouvrir sur ${site(menu.r).name}`, onClick: () => void window.open(site(menu.r).url + menu.r.repo, '_blank', 'noopener') },
        { label: 'Retirer ce dépôt', danger: true, onClick: () => void remove(menu.r) },
      ]} />}
    </Modal>
  );
}

/** Les trois étapes pour relier un dépôt ; se met à jour dès que GitHub répond. */
function LinkRepo({ base, channels, start, onDone }: { base: string; channels: any[]; start: { repo?: Repo; url?: string; secret?: string }; onDone: () => void }) {
  const [name, setName] = useState(start.repo?.repo ?? '');
  const [chan, setChan] = useState<number>(start.repo?.channel_id ?? (channels.find((c) => /git/i.test(c.name)) ?? channels[0])?.id);
  const [repo, setRepo] = useState<Repo | null>(start.repo ? { ...start.repo, linked_at: null } : null);
  const [url, setUrl] = useState(start.url ?? '');
  const [secret, setSecret] = useState(start.secret ?? '');
  const [forge, setForge] = useState<Forge>(start.repo?.forge ?? 'github');
  const F = FORGES[forge];
  const [busy, setBusy] = useState(false);
  const id = repo?.id;
  const linked = !!repo?.linked_at;
  useEffect(() => {
    if (!id || linked) return;
    const t = setInterval(() => void api<Repo[]>(base).then((l) => { const r = l.find((x) => x.id === id); if (r?.linked_at) setRepo(r); }).catch(() => {}), 3000);
    return () => clearInterval(t);
  }, [base, id, linked]);
  const create = async () => {
    setBusy(true);
    await api(base, { body: { repo: name, forge, channel_id: chan } }).then((r: any) => { setRepo(r); setName(r.repo); setUrl(r.url); setSecret(r.secret ?? ''); }, fail);
    setBusy(false);
  };
  const again = async () => {
    if (linked && !(await uiConfirm(`L'adresse actuelle cessera de fonctionner. Il faudra coller la nouvelle sur ${F.name}.`, { ok: "Changer l'adresse" }))) return;
    await api(`${base}/${id}/token`, { body: {} }).then((r: any) => { setUrl(r.url); setSecret(r.secret ?? ''); setRepo((x) => x && { ...x, linked_at: null }); }, fail);
  };
  return (
    <Modal title="Relier un dépôt" onClose={onDone} onBack={onDone} footer={repo
      ? <><button onClick={() => void again()}>Changer l'adresse</button><button className="primary" onClick={onDone}>Terminé</button></>
      : <><button onClick={onDone}>Annuler</button><button className="primary" disabled={busy || !name.trim() || !chan} onClick={() => void create()}>Continuer</button></>}>
      <form className="col github-link" onSubmit={(e) => { e.preventDefault(); if (!repo && name.trim() && !busy) void create(); }}>
        <div className="vx-tabs" role="tablist">{(Object.keys(FORGES) as Forge[]).map((k) => <button type="button" key={k} role="tab" aria-selected={forge === k} className={`no-i18n ${forge === k ? 'active' : ''}`} disabled={!!repo && forge !== k} onClick={() => setForge(k)}>{FORGES[k].name}</button>)}</div>
        <div className="bot-two">
          <label>Dépôt<input autoFocus={!repo} value={name} disabled={!!repo} maxLength={200} spellCheck={false} autoCapitalize="none" placeholder="compte/dépôt" onChange={(e) => setName(e.target.value)} /></label>
          <label>Salon<select value={chan ?? ''} disabled={!!repo} onChange={(e) => setChan(Number(e.target.value))}>{channels.map((c) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        </div>
        {!repo ? <small className="hint">Vous pouvez aussi coller l'adresse du dépôt. Il faut gérer ce dépôt, public ou privé.</small> : <>
          <ol className="github-steps">
            <li><b>Copiez cette adresse</b><small>Elle est secrète : toute personne qui l'a peut écrire dans ce salon. Elle ne sera plus affichée ensuite.</small>
              <div className="row"><input className="grow no-i18n" readOnly aria-label="Adresse secrète" value={url} onFocus={(e) => e.target.select()} /><button type="button" onClick={() => void copy(url)}><Ic n="copy" /> Copier</button></div>
              {secret && <><b>Jeton secret</b><div className="row"><input className="grow no-i18n" readOnly type="password" autoComplete="off" aria-label="Jeton secret" value={secret} /><button type="button" onClick={() => void copy(secret)}><Ic n="copy" /> Copier</button></div></>}</li>
            <li><b>{`Ouvrez les réglages du dépôt sur ${F.name}`}</b><small>{F.where}</small>
              <a className="btn" href={F.url + repo.repo + F.hooks} target="_blank" rel="noopener noreferrer"><Ic n="external" /> {`Ouvrir sur ${F.name}`}</a></li>
            <li><b>{F.paste}</b><small>{forge === 'github' ? 'Plus bas, choisissez « Send me everything », puis « Add webhook ». Le reste ne change pas : Zouplin garde seulement les nouvelles que vous avez cochées.' : 'Cochez les événements à envoyer, puis enregistrez : Zouplin garde seulement les nouvelles que vous avez cochées.'}</small></li>
          </ol>
          <div className="vx-note" role="status"><Ic n={linked ? 'check' : 'clock'} /><div><b>{linked ? 'Relié' : `En attente du premier signal de ${F.name}`}</b>
            <small>{linked ? 'Le dépôt a répondu : les prochaines nouvelles arriveront dans ce salon.' : 'Cette fenêtre se met à jour toute seule dès que le dépôt répond.'}</small></div></div>
        </>}
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ Carte dans le salon

const TITLES: Record<string, string> = {
  branch_new: 'Nouvelle branche :', branch_del: 'Branche supprimée :', tag_new: 'Nouvelle étiquette :', tag_del: 'Étiquette supprimée :',
  release: 'Nouvelle version :', fork: 'Nouvelle copie :', ok: 'Compilation réussie :', ko: 'Compilation échouée :', off: 'Compilation arrêtée :',
};
const PR: Record<string, (n: number) => string> = {
  opened: (n) => `Pull request ouverte : n°\u00a0${n}`, reopened: (n) => `Pull request rouverte : n°\u00a0${n}`, closed: (n) => `Pull request fermée : n°\u00a0${n}`,
  merged: (n) => `Pull request fusionnée : n°\u00a0${n}`, ready: (n) => `Pull request à relire : n°\u00a0${n}`,
};
const MR: typeof PR = {
  opened: (n) => `Demande de fusion ouverte : n°\u00a0${n}`, reopened: (n) => `Demande de fusion rouverte : n°\u00a0${n}`, closed: (n) => `Demande de fusion fermée : n°\u00a0${n}`,
  merged: (n) => `Demande de fusion acceptée : n°\u00a0${n}`,
};
const ISSUE: Record<string, (n: number) => string> = { opened: (n) => `Ticket ouvert : n°\u00a0${n}`, reopened: (n) => `Ticket rouvert : n°\u00a0${n}`, closed: (n) => `Ticket fermé : n°\u00a0${n}` };

function title(c: any): string {
  if (c.k === 'push') return c.n > 1 ? `${c.n} nouveaux commits` : '1 nouveau commit';
  if (c.k === 'pr') return (c.forge === 'gitlab' ? MR : PR)[c.act]?.(c.num) ?? '';
  if (c.k === 'issue') return ISSUE[c.act]?.(c.num) ?? '';
  if (c.k === 'comment') return `Commentaire sur le n°\u00a0${c.num}`;
  if (c.k === 'star') return `Nouvelle étoile (${c.n} au total)`;
  return TITLES[c.k === 'run' ? c.res : c.k] ?? '';
}

/** Nouvelle d'un dépôt : le nom, la photo et le lien viennent du site du dépôt, jamais du texte du message. */
export function GithubCard({ c }: { c: any }) {
  const head = <><span translate="no">{`[${c.repo}${c.k === 'push' ? ':' + c.branch : ''}]`}</span> <span>{title(c)}</span>{(c.name ?? c.ref) && <> <span translate="no">{c.name ?? c.ref}{c.k === 'run' && c.branch ? ` (${c.branch})` : ''}</span></>}</>;
  return (
    <div className="github-card" data-kind={c.k}>
      <div className="github-who" translate="no">{c.avatar ? <img {...extImg(c.avatar)} alt="" /> : <span className="github-ini">{c.who.slice(0, 2).toUpperCase()}</span>}<b>{c.who}</b></div>
      {c.url ? <a className="github-title" href={c.url} target="_blank" rel="noopener noreferrer">{head}</a> : <b className="github-title">{head}</b>}
      {c.items?.map((x: any, i: number) => (
        <div key={i} className="github-commit" translate="no">{x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer"><code>{x.id}</code></a> : <code>{x.id}</code>}<span title={x.text}>{x.text}</span><small>{x.by}</small></div>
      ))}
      {c.n > c.items?.length && <small className="muted">{`et ${c.n - c.items.length} de plus`}</small>}
      {c.body && <p translate="no">{c.body}</p>}
    </div>
  );
}
