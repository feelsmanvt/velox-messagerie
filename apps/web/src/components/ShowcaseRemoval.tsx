// Owner de Zouplin : retirer un serveur de la vitrine et de Découvrir, avec une raison.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Ic } from './Icon';
import { Modal, Spinner } from './ui';

/** `server` : adresse de la page publique, ou « id:12 ». */
export function TakeDownModal({ server, onClose, onDone }: { server: string; onClose: () => void; onDone: () => void }) {
  const [d, setD] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [channel, setChannel] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/admin/showcase/${encodeURIComponent(server)}`;
  useEffect(() => void api(path).then((r) => { setD(r); setChannel(String(r.channels[0]?.id ?? '')); }, (e) => setError(e.message)), [path]);
  const send = async () => {
    setBusy(true);
    try { await api(path, { body: { reason, channel_id: channel ? Number(channel) : null } }); onDone(); } catch (e: any) { setError(e.message); setBusy(false); }
  };
  return (
    <Modal title={d ? `Retirer ${d.name} de la vitrine` : 'Retirer de la vitrine'} onClose={onClose} footer={<><button onClick={onClose}>Annuler</button><button className="danger" disabled={busy || !d || !reason.trim()} onClick={() => void send()}>Retirer</button></>}>
      {!d && !error ? <Spinner /> : d && (
        <>
          <label>Raison<textarea autoFocus rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <label>Envoyer la raison
            <select value={channel} onChange={(e) => setChannel(e.target.value)}>
              {d.channels.map((c: any) => <option key={c.id} value={c.id}>Dans {c.name}</option>)}
              <option value="">À son propriétaire</option>
            </select>
          </label>
          <div className="fact-box">
            <div><Ic n="eyeOff" /> Absent de la vitrine et de Découvrir</div>
            <div><Ic n="check" /> Garde sa page publique, ses liens, ses membres et ses boosts</div>
          </div>
          <p className="hint">Le serveur reste retiré jusqu'à ce que vous le remettiez. S'il n'a pas de salon d'annonces, la raison est envoyée à son propriétaire.</p>
        </>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
    </Modal>
  );
}

/** Serveurs retirés, à remettre d'un clic. */
export function RemovedList({ reload, onChange }: { reload: number; onChange: () => void }) {
  const [list, setList] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api('/admin/showcase').then(setList, () => {}), [reload]);
  if (!list.length) return null;
  return (
    <section className="removed-list">
      <h2><Ic n="eyeOff" /> Retirés de la vitrine</h2>
      {list.map((s) => (
        <div key={s.id} className="vx-line">
          <span><b translate="no">{s.name}</b><small translate="no">{s.reason}</small></span>
          {s.slug && <a className="btn-link" href={`/server/${s.slug}`}>Voir la page</a>}
          <button disabled={busy} onClick={async () => { setBusy(true); await api(`/admin/showcase/id:${s.id}`, { method: 'DELETE' }).catch(() => {}); setBusy(false); onChange(); }}>Remettre</button>
        </div>
      ))}
    </section>
  );
}
