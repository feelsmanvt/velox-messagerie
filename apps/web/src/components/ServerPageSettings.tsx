// Paramètres du serveur → Page publique.
import { useEffect, useState } from 'react';
import { api, publicBase } from '../lib/api';
import { S, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { copy, Spinner, Toggle } from './ui';

export function PageTab({ serverId }: { serverId: number }) {
  const boosts = useStore((s) => s.servers[serverId]?.server.boosts ?? 0);
  const [d, setD] = useState<any>(null);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const take = (r: any) => { setD(r); setSaved(JSON.stringify(r)); };
  useEffect(() => void api(`/servers/${serverId}/page`).then(take, (e) => toast(e.message, 'error')), [serverId]);
  if (!d) return <Spinner />;
  const set = (n: any) => setD({ ...d, ...n });
  const site = publicBase(S().config?.public_url);
  const base = site.replace(/^https:\/\//, '');
  const save = async (next = d) => {
    setBusy(true);
    try {
      take(await api(`/servers/${serverId}/page`, { method: 'PUT', body: next }));
      toast(next.enabled ? 'Page publique enregistrée' : 'Page publique désactivée');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally { setBusy(false); }
  };
  const live = JSON.parse(saved).enabled;
  const removed = d.removed as string | null;
  return (
    <div className="col page-set">
      {removed && <div className="vx-note"><Ic n="eyeOff" /><div><b>Retiré de la vitrine et de Découvrir</b><small>Raison donnée par l'équipe Zouplin : {removed}</small><small>La page, les liens et les membres ne changent pas. Corrigez le problème, puis prévenez l'équipe Zouplin.</small></div></div>}
      <Toggle checked={d.enabled} onChange={(v) => set({ enabled: v })} label="Activer la page publique" hint="Toute personne qui a le lien peut la lire, même sans compte." />
      <label>Adresse
        <span className="page-slug"><span>{base}/server/</span><input value={d.slug} maxLength={32} spellCheck={false} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-') })} />
          <button type="button" disabled={!live} onClick={() => void copy(`${site}/server/${JSON.parse(saved).slug}`)}><Ic n="copy" /> Copier</button></span>
      </label>
      <label>Présentation<textarea rows={3} maxLength={1000} value={d.intro} onChange={(e) => set({ intro: e.target.value })} /></label>
      <h4>Ce qui est affiché</h4>
      <Toggle checked={d.show_rules} onChange={(v) => set({ show_rules: v })} label="Règles" />
      <Toggle checked={d.show_members} onChange={(v) => set({ show_members: v })} label="Nombre de membres" />
      <Toggle checked={d.show_channels} onChange={(v) => set({ show_channels: v })} label="Noms des salons publics" />
      <Toggle checked={d.show_announcement} onChange={(v) => set({ show_announcement: v })} label="Dernière annonce" />
      <Toggle checked={d.listed} onChange={(v) => set({ listed: v })} label="Apparaître dans la vitrine" hint="La liste publique des serveurs, sur /server." />
      {d.listed && !removed && <div className="vx-note"><Ic n="rocket" /><div><b>{boosts} boost{boosts > 1 ? 's' : ''}</b><small>Plus vos membres boostent votre serveur, plus il monte sur la page d’accueil. Un boost est gratuit.</small></div></div>}
      <div className="row end">
        {live && <a className="btn-link" href={`${site}/server/${JSON.parse(saved).slug}`} target="_blank" rel="noopener">Voir la page</a>}
        <button className="primary" disabled={busy || !d.slug || JSON.stringify(d) === saved} onClick={() => void save()}>Enregistrer</button>
      </div>
    </div>
  );
}
