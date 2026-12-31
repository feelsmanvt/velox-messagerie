// « Heure chez l'autre » et statuts programmés selon l'heure (Paramètres → Statut et heure).
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { currentLang, loc, t } from '../lib/i18n';
import { displayName, getUser, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Spinner, Toggle } from './ui';

type Slot = { id: number; label: string; emoji: string; status: 'online' | 'idle' | 'dnd'; days: number; start_min: number; end_min: number };
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
/** Lundi à dimanche, dans la langue de l'interface (le 4 janvier 2027 est un lundi). */
const dayNames = (style: 'long' | 'short') => Array.from({ length: 7 }, (_, i) => new Date(2027, 0, 4 + i).toLocaleDateString(loc(), { weekday: style }));
const STATUS = { online: 'En ligne', idle: 'Absent', dnd: 'Ne pas déranger' } as const;

function daysText(days: number) {
  if (days === 127) return t('Tous les jours');
  if (days === 31) return t('Du lundi au vendredi');
  if (days === 96) return t('Le week-end');
  return new Intl.ListFormat(currentLang(), { type: 'conjunction' }).format(dayNames('long').filter((_, i) => (days >> i) & 1));
}

export function ClockTab() {
  const [d, setD] = useState<{ audience: string; timezone: string; slots: Slot[] } | null>(null);
  const [edit, setEdit] = useState<Slot | null>(null);
  useEffect(() => void api('/me/clock').then(setD, (e: any) => toast(e.message, 'error')), []);
  if (!d) return <Spinner />;
  const save = (p: Partial<typeof d>) => api('/me/clock', { method: 'PUT', body: { audience: d.audience, slots: d.slots, ...p } }).then((x) => { setD(x); setEdit(null); }, (e: any) => toast(e.message, 'error'));
  return (
    <div className="col"><h3>Mon heure</h3>
      <Toggle checked={d.audience !== 'off'} onChange={(on) => void save({ audience: on ? 'friends' : 'off' })} label="Montrer l'heure qu'il est chez moi" hint="Seule l'heure est visible, jamais la ville." />
      {d.audience !== 'off' && <label>À qui<select value={d.audience} onChange={(e) => void save({ audience: e.target.value })}><option value="friends">Mes amis</option><option value="all">Toutes les personnes à qui j'écris</option></select></label>}
      <div className="row"><h3 className="grow">Statut selon l'heure</h3><button disabled={!!edit || d.slots.length >= 20} onClick={() => setEdit({ id: 0, label: '', emoji: '', status: 'dnd', days: 31, start_min: 540, end_min: 1020 })}><Ic n="plus" /> Ajouter</button></div>
      {edit?.id === 0 && <SlotEdit slot={edit} onCancel={() => setEdit(null)} onSave={(s) => void save({ slots: [...d.slots, s] })} />}
      {!d.slots.length && !edit && <p className="hint">Par exemple « Au travail », du lundi au vendredi, de 9:00 à 17:00.</p>}
      {d.slots.map((s) => edit?.id === s.id
        ? <SlotEdit key={s.id} slot={edit} onCancel={() => setEdit(null)} onSave={(n) => void save({ slots: d.slots.map((x) => (x.id === s.id ? n : x)) })} onDelete={() => void save({ slots: d.slots.filter((x) => x.id !== s.id) })} />
        : <div key={s.id} className="vx-line"><i className={`presence-dot static ${s.status}`} /><span><b translate="no">{s.label}</b><small>{daysText(s.days)} · <span className="no-i18n">{hhmm(s.start_min)} – {hhmm(s.end_min)}</span></small></span><span className="vx-tag">{STATUS[s.status]}</span>
          <button className="icon-btn" aria-label="Modifier ce statut" title="Modifier" disabled={!!edit} onClick={() => setEdit(s)}><Ic n="edit" /></button></div>)}
      <small className="hint">Un statut choisi à la main passe toujours avant. Votre statut d'avant est remis à la fin de la plage horaire.</small>
      <small className="hint">Votre fuseau horaire : <span translate="no">{d.timezone}</span>. Il se change dans « Mon profil ».</small>
    </div>
  );
}

function SlotEdit({ slot, onSave, onCancel, onDelete }: { slot: Slot; onSave: (s: Slot) => void; onCancel: () => void; onDelete?: () => void }) {
  const [s, setS] = useState(slot);
  const set = (p: Partial<Slot>) => setS({ ...s, ...p });
  const long = dayNames('long');
  return (
    <div className="vx-box col">
      <div className="vx-two"><label>Texte du statut<input autoFocus maxLength={60} value={s.label} placeholder="Au travail" onChange={(e) => set({ label: e.target.value })} /></label>
        <label>Présence<select value={s.status} onChange={(e) => set({ status: e.target.value as Slot['status'] })}>{Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></div>
      <div className="vx-chips" role="group" aria-label="Jours">{dayNames('short').map((n, i) => <button key={i} className={`no-i18n ${(s.days >> i) & 1 ? 'on' : ''}`} aria-pressed={!!((s.days >> i) & 1)} aria-label={long[i]} onClick={() => set({ days: s.days ^ (1 << i) })}>{n}</button>)}</div>
      <div className="vx-two"><label>De<input type="time" value={hhmm(s.start_min)} onChange={(e) => e.target.value && set({ start_min: mins(e.target.value) })} /></label><label>À<input type="time" value={hhmm(s.end_min)} onChange={(e) => e.target.value && set({ end_min: mins(e.target.value) })} /></label></div>
      {s.end_min < s.start_min && <small className="hint">Se termine le lendemain.</small>}
      <div className="row">{onDelete && <button className="danger" onClick={onDelete}><Ic n="trash" /> Supprimer</button>}<span className="grow" /><button onClick={onCancel}>Annuler</button>
        <button className="primary" disabled={!s.label.trim() || !s.days || s.start_min === s.end_min} onClick={() => onSave({ ...s, label: s.label.trim() })}>Enregistrer</button></div>
    </div>
  );
}

/** Au-dessus de la zone de saisie : l'heure chez l'autre, si elle diffère de la mienne ou s'il y fait nuit. */
export function ClockHint({ userId }: { userId: number }) {
  const [offset, setOffset] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const name = useStore(() => displayName(getUser(userId)));
  const dnd = useStore((s) => s.presences[userId] === 'dnd');
  useEffect(() => {
    let live = true;
    setOffset(null);
    void api(`/users/${userId}/clock`).then((x) => live && setOffset(x?.offset ?? null), () => {});
    const i = setInterval(() => setNow(Date.now()), 20_000);
    return () => { live = false; clearInterval(i); };
  }, [userId]);
  if (offset === null) return null;
  const there = new Date(now + offset * 60_000);
  const h = there.getUTCHours();
  const night = h < 7 || h >= 23;
  if (offset === -new Date().getTimezoneOffset() && !night) return null;
  const time = there.toLocaleTimeString(loc(), { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  return <div className="clock-hint"><Ic n={night ? 'moon' : 'sun'} /><span>{`Il est ${time} chez ${name}.`}</span>{dnd && <span>Cette personne ne veut pas être dérangée : votre message arrivera sans son.</span>}</div>;
}
