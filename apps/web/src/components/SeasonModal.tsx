// Salon saisonnier : dates d'ouverture d'un salon.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { closeModal, refreshServer, toast } from '../lib/store';
import { Ic } from './Icon';
import { Modal, Spinner, Toggle } from './ui';
import { loc } from '../lib/i18n';

export const seasonDay = (at: string, month: 'long' | 'short' = 'long') => {
  const d = new Date(at);
  return `${d.getDate() === 1 ? '1er' : d.getDate()} ${d.toLocaleDateString(loc(), { month })}`;
};
/** Étiquette dans la liste des salons, quand le salon est fermé. */
export function SeasonBadge({ at, short }: { at?: string | null; short?: boolean }) {
  const full = at ? `Revient le ${seasonDay(at)}` : 'Fermé';
  return <span className="season-badge" title={full}>{!short && <Ic n="calendar" />} {at && short ? `Revient le ${seasonDay(at, 'short')}` : full}</span>;
}

const pad = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function SeasonModal({ serverId, channel }: { serverId: number; channel: any }) {
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const path = `/servers/${serverId}/channels/${channel.id}/season`;
  useEffect(() => void api(path).then((r) => {
    const from = new Date(); from.setDate(from.getDate() + 1); from.setHours(0, 0, 0, 0);
    const to = new Date(from); to.setDate(to.getDate() + 30); to.setHours(23, 59);
    setD({ had: !!r.season, on: true, news: r.news, opens: local(r.season ? new Date(r.season.opens_at) : from), closes: local(r.season ? new Date(r.season.closes_at) : to), yearly: r.season?.yearly ?? false, announce: r.season?.announce ?? false });
  }, (e) => { toast(e.message, 'error'); closeModal(); }), [path]);
  if (!d) return <Modal title={`Dates d'ouverture de ${channel.name}`}><Spinner /></Modal>;
  const ok = !d.on || (d.opens && d.closes && d.closes > d.opens);
  const save = async () => {
    setBusy(true);
    try {
      if (!d.on) { if (d.had) await api(path, { method: 'DELETE' }); }
      else await api(path, { method: 'PUT', body: { opens_at: new Date(d.opens).toISOString(), closes_at: new Date(d.closes).toISOString(), yearly: d.yearly, announce: d.announce && !!d.news } });
      await refreshServer(serverId);
      toast(d.on ? 'Dates enregistrées' : 'Le salon est toujours ouvert');
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title={`Dates d'ouverture de ${channel.name}`} footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !ok} onClick={() => void save()}>Enregistrer</button></>}>
      <Toggle checked={d.on} onChange={(v) => setD({ ...d, on: v })} label="Salon saisonnier" hint="Ouvert seulement entre deux dates." />
      {d.on && (
        <>
          <div className="vx-two">
            <label>Ouvre le<input type="datetime-local" value={d.opens} onChange={(e) => setD({ ...d, opens: e.target.value })} /></label>
            <label>Ferme le<input type="datetime-local" value={d.closes} min={d.opens} onChange={(e) => setD({ ...d, closes: e.target.value })} /></label>
          </div>
          {!ok && <p className="error-text" role="alert">La fermeture doit venir après l'ouverture.</p>}
          <Toggle checked={d.yearly} onChange={(v) => setD({ ...d, yearly: v })} label="Revenir chaque année" hint="Aux mêmes dates, avec les anciens messages." />
          {d.news ? <Toggle checked={d.announce} onChange={(v) => setD({ ...d, announce: v })} label="Annoncer l'ouverture" hint={`Un message dans ${d.news}, sans mention.`} />
            : <p className="hint">Pour annoncer l'ouverture, créez un salon d'annonces visible par tout le monde.</p>}
          <div className="fact-box">
            <small>En dehors de ces dates</small>
            <div><Ic n="eyeOff" /> Les membres ne voient plus le salon</div>
            <div className="muted"><Ic n="hash" /> {channel.name} <SeasonBadge at={d.opens ? new Date(d.opens).toISOString() : null} /></div>
            <small>L'équipe le voit ainsi dans la liste.</small>
          </div>
        </>
      )}
    </Modal>
  );
}
