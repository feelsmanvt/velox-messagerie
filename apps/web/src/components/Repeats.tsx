// Messages qui se répètent dans un salon : chaque jour, chaque semaine ou chaque mois.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { loc, t } from '../lib/i18n';
import { closeModal, hasPerm, PERMS, S, toast } from '../lib/store';
import { Ic } from './Icon';
import { Modal, Toggle } from './ui';

const DAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
type Rule = { id?: number; channel_id: number; content: string; every: 'day' | 'week' | 'month'; days: number[]; at_minute: number; until_day: string | null; replace: boolean; active?: boolean; next_at?: string };
const hm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

/** Prochain envoi, comme le calcule le serveur. */
function nextAt(r: Rule): Date | null {
  const d = new Date();
  for (let i = 0; i < 64; i++) {
    const at = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, Math.floor(r.at_minute / 60), r.at_minute % 60);
    if (r.until_day && at > new Date(`${r.until_day}T23:59:59`)) return null;
    const last = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
    const ok = r.every === 'day' || (r.every === 'week' ? r.days.includes(at.getDay() || 7) : at.getDate() === Math.min(r.days[0] ?? 1, last));
    if (ok && at > d) return at;
  }
  return null;
}

export function RepeatModal({ serverId, channelId, text }: { serverId: number; channelId: number; text?: string }) {
  const blank = (): Rule => ({ channel_id: channelId, content: text ?? '', every: 'week', days: [new Date().getDay() || 7], at_minute: 18 * 60, until_day: null, replace: false });
  const [r, setR] = useState<Rule>(blank);
  const [list, setList] = useState<Rule[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<Rule[]>(`/servers/${serverId}/repeats`).then(setList).catch((e) => { toast(e.message, 'error'); setList([]); });
  useEffect(() => void load(), []);
  const set = (p: Partial<Rule>) => setR((x) => ({ ...x, ...p }));
  const channels = (S().servers[serverId]?.channels ?? []).filter((c: any) => ['text', 'announcement'].includes(c.kind) && !c.ticket_owner && hasPerm(serverId, PERMS.MANAGE_MESSAGES, c.id));
  const next = nextAt(r);
  const chan = (id: number) => channels.find((c: any) => c.id === id)?.name ?? '';
  const how = (x: Rule) => (x.every === 'day' ? t('Chaque jour') : x.every === 'week' ? x.days.map((d) => t(DAYS[d - 1])).join(', ') : `${t('Chaque mois')}, ${x.days[0]}`) + `, ${hm(x.at_minute)}`;
  const save = async () => {
    setBusy(true);
    const { id, until_day, channel_id, content, every, days, at_minute, replace } = r;
    try {
      await api(`/servers/${serverId}/repeats${id ? `/${id}` : ''}`, { method: id ? 'PATCH' : 'POST', body: { channel_id, content, every, days, at_minute, replace, until: until_day, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
      toast('Message répété enregistré');
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title="Répéter ce message" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !r.content.trim() || !next} onClick={() => void save()}>Enregistrer</button></>}>
      <label>Message<textarea autoFocus rows={3} maxLength={4000} value={r.content} onChange={(e) => set({ content: e.target.value })} /></label>
      <div className="vx-two">
        <label>Salon<select value={r.channel_id} onChange={(e) => set({ channel_id: Number(e.target.value) })}>{channels.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Répéter<select value={r.every} onChange={(e) => { const every = e.target.value as Rule['every']; set({ every, days: every === 'week' ? [new Date().getDay() || 7] : every === 'month' ? [new Date().getDate()] : [] }); }}>
          <option value="day">Chaque jour</option><option value="week">Chaque semaine</option><option value="month">Chaque mois</option></select></label>
      </div>
      {r.every === 'week' && <><small className="muted">Le</small><div className="vx-chips">{DAYS.map((d, i) => <button key={d} className={r.days.includes(i + 1) ? 'on' : ''} aria-pressed={r.days.includes(i + 1)} onClick={() => set({ days: r.days.includes(i + 1) ? r.days.filter((x) => x !== i + 1) : [...r.days, i + 1].sort() })}>{d}</button>)}</div></>}
      {r.every === 'month' && <label>Jour du mois<input type="number" min={1} max={31} value={r.days[0] ?? 1} onChange={(e) => set({ days: [Math.max(1, Math.min(31, Number(e.target.value) || 1))] })} /></label>}
      <div className="vx-two">
        <label>À<input type="time" value={hm(r.at_minute)} onChange={(e) => { const [h, m] = e.target.value.split(':').map(Number); if (Number.isFinite(h + m)) set({ at_minute: h * 60 + m }); }} /></label>
        <label>Jusqu'au (facultatif)<input type="date" value={r.until_day ?? ''} onChange={(e) => set({ until_day: e.target.value || null })} /></label>
      </div>
      <Toggle checked={r.replace} onChange={(replace) => set({ replace })} label="Remplacer le message précédent" hint="L'ancien est supprimé à chaque envoi." />
      <small className="hint">{next ? `Prochain envoi : ${next.toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' })} à ${next.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })}.` : 'Aucun envoi prévu avec ces réglages.'} Réservé aux personnes qui gèrent les messages, 10 au maximum par serveur.</small>
      {!!list?.length && <>
        <div className="row"><h4>Déjà enregistrés</h4>{r.id && <button onClick={() => setR(blank())}><Ic n="plus" /> Nouveau</button>}</div>
        {list.map((x) => (
          <div key={x.id} className={`vx-line ${x.id === r.id ? 'on' : ''}`}><Ic n="sync" /><span><b translate="no">{x.content.slice(0, 80)}</b><small><span translate="no">{chan(x.channel_id)}</span> · {how(x)}</small></span>
            {!x.active && <span className="vx-tag">Arrêté</span>}
            <button className="icon-btn" title="Modifier" aria-label="Modifier" onClick={() => setR(x)}><Ic n="edit" /></button>
            <button className="icon-btn" title="Supprimer" aria-label="Supprimer" onClick={async () => { if (await uiConfirm('Arrêter et supprimer ce message répété ?', { danger: true, ok: 'Supprimer' })) { await api(`/servers/${serverId}/repeats/${x.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error')); if (r.id === x.id) setR(blank()); void load(); } }}><Ic n="trash" /></button>
          </div>
        ))}
      </>}
    </Modal>
  );
}
