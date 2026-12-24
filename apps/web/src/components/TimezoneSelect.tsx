// Choix d'un fuseau horaire dans une liste (ville + décalage UTC actuel) au lieu de le taper.
// La liste vient du navigateur (toutes les zones IANA), triée par décalage puis par ville,
// avec une recherche par ville, pays ou « UTC+1 ».
import { useMemo, useState } from 'react';

const FALLBACK = [
  'Pacific/Honolulu', 'America/Anchorage', 'America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York',
  'America/Sao_Paulo', 'Atlantic/Azores', 'Europe/London', 'Europe/Paris', 'Europe/Brussels', 'Europe/Berlin', 'Europe/Madrid',
  'Europe/Rome', 'Africa/Casablanca', 'Africa/Algiers', 'Africa/Tunis', 'Africa/Dakar', 'Africa/Abidjan', 'Europe/Athens',
  'Africa/Cairo', 'Europe/Istanbul', 'Europe/Moscow', 'Asia/Dubai', 'Indian/Reunion', 'Asia/Karachi', 'Asia/Kolkata',
  'Asia/Bangkok', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Noumea', 'Pacific/Auckland', 'Pacific/Tahiti',
  'America/Martinique', 'America/Guadeloupe', 'America/Cayenne', 'Indian/Mayotte', 'America/Montreal', 'UTC',
];

/** Décalage actuel d'une zone, en minutes. */
function offsetMinutes(tz: string, at = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(at);
    const v = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
    const m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(v);
    if (!m) return 0;
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
  } catch {
    return 0;
  }
}

function fmtOffset(min: number): string {
  if (min === 0) return 'UTC';
  const s = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  return `UTC${s}${Math.floor(a / 60)}${a % 60 ? ':' + String(a % 60).padStart(2, '0') : ''}`;
}

type Zone = { id: string; city: string; region: string; offset: number; label: string };

let cache: Zone[] | null = null;
function zones(): Zone[] {
  if (cache) return cache;
  let ids: string[] = [];
  try {
    ids = (Intl as any).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    /* ancien navigateur */
  }
  if (!ids.length) ids = FALLBACK;
  if (!ids.includes('UTC')) ids = [...ids, 'UTC'];
  cache = ids
    .map((id) => {
      const parts = id.split('/');
      const city = parts[parts.length - 1].replace(/_/g, ' ');
      const region = parts.length > 1 ? parts[0] : '';
      const offset = offsetMinutes(id);
      return { id, city, region, offset, label: `${city} (${fmtOffset(offset)})` };
    })
    .sort((a, b) => a.offset - b.offset || a.city.localeCompare(b.city));
  return cache;
}

export function TimezoneSelect({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const [q, setQ] = useState('');
  const all = zones();
  const list = useMemo(() => {
    const t = q.trim().toLowerCase().replace(/\s+/g, '');
    if (!t) return all;
    return all.filter((z) => (z.id + z.label + fmtOffset(z.offset).replace('UTC', 'GMT')).toLowerCase().replace(/[\s_]/g, '').includes(t));
  }, [q, all]);
  const current = all.find((z) => z.id === value);
  return (
    <div className="tz-select">
      <input type="search" placeholder="Rechercher une ville ou « UTC+1 »…" value={q} onChange={(e) => setQ(e.target.value)} />
      <select value={value} onChange={(e) => onChange(e.target.value)} size={q ? Math.min(8, Math.max(2, list.length)) : undefined}>
        {!current && <option value={value}>{value}</option>}
        {list.map((z) => (
          <option key={z.id} value={z.id}>{z.label}{z.region ? ` — ${z.region}` : ''}</option>
        ))}
      </select>
    </div>
  );
}
