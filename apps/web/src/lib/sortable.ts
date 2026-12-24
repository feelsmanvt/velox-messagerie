// Tri par appui long (souris et tactile) : rester appuyé ~0,4 s sur un élément le « soulève »,
// puis on le glisse au-dessus / au-dessous d'un autre élément du même groupe.
import React, { useEffect, useRef, useState } from 'react';

export type SortDrop = { id: string; overId: string; before: boolean; into?: boolean; group: string; overGroup: string };
type Over = { id: string; before: boolean; into?: boolean; group: string };

/** Vrai pendant un glissement : sert à ignorer le clic et le menu contextuel qui suivent. */
export const sortActive = { current: false };

// axis 'x' : liste horizontale (onglets). Un élément marqué data-sort-into accepte qu'on dépose « dedans »
// (moitié centrale) : sert à ranger un serveur dans un dossier.
// Un élément peut aussi être déposé dans d'autres groupes (option also) : la cible est le groupe dont la
// zone contient le pointeur, son propre groupe en priorité. Chaque élément
// peut porter son axe (option axis), sinon celui du hook.
export function useLongPressSort(onDrop: (d: SortDrop) => void, enabled = true, axis: 'x' | 'y' = 'y') {
  const [drag, setDrag] = useState<{ id: string; group: string; also: string[]; y: number } | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const timer = useRef<number>(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cb = useRef(onDrop);
  cb.current = onDrop;

  useEffect(() => {
    if (!drag) return;
    const overIn = (group: string, x: number, y: number, band = true): Over | null | undefined => {
      const els = [...document.querySelectorAll<HTMLElement>(`[data-sort-group="${group}"]`)];
      if (!els.length) return undefined;
      const ax = (els[0].dataset.sortAxis as 'x' | 'y') || axis;
      const rs = els.map((el) => el.getBoundingClientRect());
      // Zone du groupe : rectangle qui englobe ses éléments, élargi de 12 px (48 px dans le sens de la liste).
      const mx = ax === 'x' ? 48 : 12, my = ax === 'x' ? 12 : 48;
      const inX = x >= Math.min(...rs.map((r) => r.left)) - mx && x <= Math.max(...rs.map((r) => r.right)) + mx;
      const inY = y >= Math.min(...rs.map((r) => r.top)) - my && y <= Math.max(...rs.map((r) => r.bottom)) + my;
      if (band && !(inX && inY)) return undefined;
      let best: Over | null = null;
      const p = ax === 'x' ? x : y;
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const r = rs[i];
        const lo = ax === 'x' ? r.left : r.top;
        const len = ax === 'x' ? r.width : r.height;
        if (el.dataset.sortInto && el.dataset.sortId !== drag.id && p >= lo + len * 0.25 && p <= lo + len * 0.75) {
          best = { id: el.dataset.sortId!, before: false, into: true, group };
          break;
        }
        if (p < lo + len / 2) {
          best = { id: el.dataset.sortId!, before: true, group };
          break;
        }
        best = { id: el.dataset.sortId!, before: false, group };
      }
      return best && best.id !== drag.id ? best : null;
    };
    const overAt = (x: number, y: number) => {
      let best: Over | null | undefined;
      for (const g of [drag.group, ...drag.also]) {
        best = overIn(g, x, y);
        if (best !== undefined) break;
      }
      // Hors de toutes les bandes : comme avant, on vise son propre groupe.
      if (best === undefined) best = overIn(drag.group, x, y, false);
      setOver(best ?? null);
      setDrag((d) => (d ? { ...d, y } : d));
    };
    const move = (e: PointerEvent) => overAt(e.clientX, e.clientY);
    const touch = (e: TouchEvent) => {
      e.preventDefault(); // pas de défilement pendant le glissement
      overAt(e.touches[0].clientX, e.touches[0].clientY);
    };
    const end = () => {
      setDrag(null);
      setOver((o) => {
        if (o) cb.current({ id: drag.id, overId: o.id, before: o.before, into: o.into, group: drag.group, overGroup: o.group });
        return null;
      });
      window.setTimeout(() => (sortActive.current = false), 50);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('touchmove', touch, { passive: false });
    window.addEventListener('pointerup', end);
    window.addEventListener('touchend', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('touchmove', touch);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('touchend', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [drag?.id, drag?.group, drag?.also.join(','), axis]);

  /** Propriétés à poser sur chaque élément triable. */
  const bind = (id: string | number, group: string, into = false, opt: { axis?: 'x' | 'y'; also?: string[] } = {}) => {
    const sid = String(id);
    const cls = [
      drag?.id === sid ? 'sort-dragging' : '',
      over?.id === sid ? (over.into ? 'sort-over-into' : over.before ? 'sort-over-before' : 'sort-over-after') : '',
    ].join(' ');
    return {
      'data-sort-id': sid,
      'data-sort-group': group,
      'data-sort-into': into ? '1' : undefined,
      'data-sort-axis': opt.axis,
      className: cls,
      onPointerDown: (e: React.PointerEvent) => {
        if (!enabled || e.button > 0) return;
        start.current = { x: e.clientX, y: e.clientY };
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          sortActive.current = true;
          navigator.vibrate?.(15);
          setDrag({ id: sid, group, also: opt.also ?? [], y: start.current?.y ?? 0 });
        }, 400);
      },
      onPointerMove: (e: React.PointerEvent) => {
        // Un vrai déplacement avant la fin de l'appui = défilement ou clic, pas un tri.
        if (start.current && !drag && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 8) clearTimeout(timer.current);
      },
      onPointerUp: () => clearTimeout(timer.current),
      onPointerLeave: () => !drag && clearTimeout(timer.current),
      onClickCapture: (e: React.MouseEvent) => {
        if (sortActive.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      onContextMenuCapture: (e: React.MouseEvent) => {
        if (sortActive.current || drag) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
    };
  };

  return { bind, dragging: drag?.id ?? null };
}

/** Applique un déplacement à une liste d'identifiants. */
export function applyMove<T>(list: T[], id: T, overId: T, before: boolean): T[] {
  const out = list.filter((x) => x !== id);
  const i = out.indexOf(overId);
  if (i < 0) return list;
  out.splice(before ? i : i + 1, 0, id);
  return out;
}
