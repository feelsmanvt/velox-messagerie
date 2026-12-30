// Paramètres du serveur → Sauvegarde (propriétaire seulement).
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { refreshServer, toast } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { ContextMenu, Modal, Spinner, Toggle } from './ui';

const s = (n: number) => (n > 1 ? 's' : '');
const and = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} et ${l[l.length - 1]}`);
const few = (l: string[]) => (l.length > 6 ? `${l.slice(0, 5).join(', ')} et ${l.length - 5} autres` : and(l));
const day = (at: string) => new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
function when(at: string) {
  const d = new Date(at);
  return `${d.toDateString() === new Date().toDateString() ? "Aujourd'hui" : day(at)} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}

export function BackupsTab({ serverId }: { serverId: number }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; b: any } | null>(null);
  const [restore, setRestore] = useState<any>(null);
  const base = `/servers/${serverId}/backups`;
  const load = () => api(base).then(setD, (e) => setError(e.message));
  useEffect(() => void load(), [serverId]);
  const run = async (p: Promise<any>, ok?: string) => {
    setBusy(true);
    try { setD(await p); if (ok) toast(ok); } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  if (error) return <p className="hint">{error}</p>;
  if (!d) return <Spinner />;
  const make = async () => {
    const name = await uiPrompt('Nom de la copie (facultatif)', '');
    if (name === null) return;
    if (d.items.length >= d.max && !(await uiConfirm(`Seules les ${d.max} dernières copies sont gardées : la plus ancienne sera remplacée.`))) return;
    void run(api(base, { body: { name } }), 'Copie enregistrée');
  };
  return (
    <div className="col">
      <p>Une copie garde les salons, les rôles, les permissions et les réglages. Les messages et les membres n'en font pas partie.</p>
      <Toggle checked={d.auto} onChange={(v) => void run(api(base, { method: 'PUT', body: { auto: v } }))} label="Copie automatique chaque semaine" hint={`Le dimanche dans la nuit. Les ${d.max} dernières copies sont gardées.`} />
      <div className="row"><h4 className="grow">Copies ({d.items.length} sur {d.max})</h4><button className="primary" disabled={busy} onClick={() => void make()}><Ic n="plus" /> Faire une copie</button></div>
      {d.items.map((b: any) => (
        <div key={b.id} className="vx-line backup-line">
          <Ic n="archive" />
          <span><b>{b.name}</b><small>{when(b.at)}{b.by ? `, par ${b.by}` : ''} · {b.channels} salon{s(b.channels)}, {b.roles} rôle{s(b.roles)}</small></span>
          <button onClick={() => setRestore(b)}>Restaurer</button>
          <button className="icon-btn" aria-label={`Actions pour « ${b.name} »`} onClick={(e) => setMenu({ x: e.clientX, y: e.clientY, b })}><Ic n="more" /></button>
        </div>
      ))}
      {!d.items.length && <p className="hint">Aucune copie pour l'instant.</p>}
      <small className="hint">Seul le propriétaire du serveur peut voir cette page, faire une copie et la restaurer.</small>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
        { label: 'Renommer', onClick: async () => { const n = await uiPrompt('Nom de la copie', menu.b.name); if (n !== null) void run(api(`${base}/${menu.b.id}`, { method: 'PATCH', body: { name: n } })); } },
        { label: 'Supprimer la copie', danger: true, onClick: async () => { if (await uiConfirm(`Supprimer la copie « ${menu.b.name} » ? Le serveur n'est pas modifié.`)) void run(api(`${base}/${menu.b.id}`, { method: 'DELETE' }), 'Copie supprimée'); } },
      ]} />}
      {restore && <RestoreModal serverId={serverId} backup={restore} onClose={() => { setRestore(null); void load(); }} />}
    </div>
  );
}

function RestoreModal({ serverId, backup, onClose }: { serverId: number; backup: any; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [on, setOn] = useState({ channels: true, roles: true, names: true, settings: true });
  const [busy, setBusy] = useState(false);
  const path = `/servers/${serverId}/backups/${backup.id}/restore`;
  useEffect(() => void api(path).then(setD, (e) => { toast(e.message, 'error'); onClose(); }), [path]);
  const send = async () => {
    setBusy(true);
    try {
      await api(path, { body: on });
      await refreshServer(serverId);
      toast('Copie restaurée');
      onClose();
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  const rows: [keyof typeof on, IconName, string, string][] = [];
  if (d) {
    const nc = d.channels.length, nk = d.categories.length, nr = d.roles.length, nn = d.names.length;
    if (nc + nk) rows.push(['channels', 'plus', `Recréer ${[nc ? `${nc} salon${s(nc)}` : '', nk ? `${nk} catégorie${s(nk)}` : ''].filter(Boolean).join(' et ')}`, few([...d.channels, ...d.categories]) + (nc ? `, vide${s(nc)} : les messages ne reviennent pas` : '')]);
    if (nr) rows.push(['roles', 'shield', `Recréer ${nr} rôle${s(nr)}`, `${few(d.roles)}, à redonner aux membres`]);
    if (nn) rows.push(['names', 'edit', nn > 1 ? `Remettre ${nn} noms et permissions` : 'Remettre 1 nom et ses permissions', few(d.names)]);
    if (d.settings.length) { const t = and(d.settings); rows.push(['settings', 'settings', 'Remettre les réglages du serveur', t[0].toUpperCase() + t.slice(1)]); }
  }
  const kept = d ? [d.kept_channels.length ? `${d.kept_channels.length > 1 ? 'Les salons' : 'Le salon'} ${few(d.kept_channels)}` : '', d.kept_roles.length ? `${d.kept_roles.length > 1 ? 'les rôles' : 'le rôle'} ${few(d.kept_roles)}` : ''].filter(Boolean) : [];
  const many = d && d.kept_channels.length + d.kept_roles.length > 1;
  const keptText = kept.length ? `${kept.join(' et ').replace(/^l/, 'L')}, créé${many ? 's' : ''} depuis, reste${many ? 'nt' : ''}. ` : '';
  return (
    <Modal title={`Restaurer la copie du ${day(backup.at)}`} onClose={onClose} footer={<><button onClick={onClose}>{d && !rows.length ? 'Fermer' : 'Annuler'}</button>{(!d || rows.length > 0) && <button className="primary" disabled={busy || !rows.some((r) => on[r[0]])} onClick={() => void send()}>Restaurer</button>}</>}>
      {!d ? <Spinner /> : !rows.length ? <p>Rien n'a changé depuis cette copie : il n'y a rien à restaurer.</p> : (
        <div className="col">
          {rows.map(([k, icon, title, hint]) => (
            <label key={k} className="vx-line restore-line"><Ic n={icon} /><span><b>{title}</b><small>{hint}</small></span><input type="checkbox" className="switch" checked={on[k]} onChange={(e) => setOn({ ...on, [k]: e.target.checked })} /></label>
          ))}
          <div className="vx-note"><Ic n="check" /><div><b>Rien n'est supprimé</b><small>{keptText}Une copie de l'état actuel est faite avant.</small></div></div>
        </div>
      )}
    </Modal>
  );
}
