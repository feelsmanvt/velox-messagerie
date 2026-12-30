// « Aller à une date » : calendrier du mois, avec un point sur les jours qui ont des messages.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import { jumpToDate, toast } from '../lib/store';
import { Ic } from './Icon';
import { useNarrow } from './ui';
import { loc } from '../lib/i18n';

const daysCount = (y: number, m: number) => new Date(y, m + 1, 0).getDate();
const secs = (d: Date) => Math.max(0, Math.floor(d.getTime() / 1000));

/** `row` : bouton avec texte, dans le panneau « Rechercher » du téléphone. */
export function DateJumpButton({ channelId, row, onJump }: { channelId: number; row?: boolean; onJump?: () => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [channelId]);
  return (
    <>
      {row ? <button ref={btn} className="rp-date" onClick={() => setOpen(true)}><Ic n="dateSearch" /> Aller à une date</button> : <button ref={btn} className={`icon-btn ${open ? 'active' : ''}`} title="Aller à une date" aria-label="Aller à une date" aria-expanded={open} onClick={() => setOpen(!open)}><Ic n="dateSearch" /></button>}
      {open && <DatePanel channelId={channelId} anchor={btn.current} onClose={() => setOpen(false)} onJump={onJump} />}
    </>
  );
}

function DatePanel({ channelId, anchor, onClose, onJump }: { channelId: number; anchor: HTMLElement | null; onClose: () => void; onJump?: () => void }) {
  const phone = useNarrow();
  const now = new Date();
  const [month, setMonth] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [marks, setMarks] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const n = daysCount(month.y, month.m);
  const lead = (new Date(month.y, month.m, 1).getDay() + 6) % 7;
  const current = month.y === now.getFullYear() && month.m === now.getMonth();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  useEffect(() => {
    let alive = true;
    setMarks(new Set());
    // Débuts de jour à l'heure de l'appareil : les changements d'heure sont pris en compte.
    const starts = Array.from({ length: n + 1 }, (_, i) => secs(new Date(month.y, month.m, i + 1)));
    api<number[]>(`/channels/${channelId}/days?starts=${starts.join()}`).then((l) => alive && setMarks(new Set(l))).catch(() => {});
    return () => { alive = false; };
  }, [channelId, month.y, month.m]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const go = async (d: Date | null) => {
    setBusy(true);
    try {
      const at = await jumpToDate(channelId, d ? secs(d) : 0);
      if (!at) toast('Aucun message à partir de cette date');
      else {
        onClose();
        onJump?.();
        if (d && new Date(at).toDateString() !== d.toDateString()) toast(`Aucun message ce jour-là : voici le suivant, du ${new Date(at).toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' })}`);
      }
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const move = (by: number) => { const d = new Date(month.y, month.m + by, 1); setMonth({ y: d.getFullYear(), m: d.getMonth() }); };
  const ago = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days);
  const r = anchor?.getBoundingClientRect();
  const pos = phone || !r ? undefined : { top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) };
  return createPortal(
    <div className={`date-layer ${phone ? 'sheet' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="date-pop" style={pos} role="dialog" aria-label="Aller à une date">
        {phone && <><i className="date-grip" /><b className="date-title">Aller à une date</b></>}
        <div className="date-head">
          <button className="icon-btn" aria-label="Mois précédent" disabled={month.y < 2000} onClick={() => move(-1)}><Ic n="left" /></button>
          <b>{new Date(month.y, month.m, 1).toLocaleDateString(loc(), { month: 'long', year: 'numeric' })}</b>
          <button className="icon-btn" aria-label="Mois suivant" disabled={current} onClick={() => move(1)}><Ic n="right" /></button>
        </div>
        <div className="date-grid">
          {['lu', 'ma', 'me', 'je', 've', 'sa', 'di'].map((x) => <small key={x}>{x}</small>)}
          {Array.from({ length: lead }, (_, i) => <span key={'v' + i} />)}
          {Array.from({ length: n }, (_, i) => {
            const d = new Date(month.y, month.m, i + 1);
            return (
              <button key={i} type="button" className={`${marks.has(i) ? 'has' : ''} ${d.getTime() === today.getTime() ? 'today' : ''}`} disabled={busy || d > today}
                aria-label={d.toLocaleDateString(loc(), { day: 'numeric', month: 'long' }) + (marks.has(i) ? ', avec des messages' : '')} onClick={() => void go(d)}>{i + 1}</button>
            );
          })}
        </div>
        <small className="hint">Un point indique les jours où il y a des messages.</small>
        <div className="date-quick">
          <button disabled={busy} onClick={() => void go(ago(1))}>Hier</button>
          <button disabled={busy} onClick={() => void go(ago(7))}>Il y a une semaine</button>
          <button disabled={busy} onClick={() => void go(null)}>Tout début</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
