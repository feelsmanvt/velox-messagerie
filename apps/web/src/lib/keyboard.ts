// Hauteur du clavier du téléphone, déduite de la place que l'écran perd quand il s'ouvre.
// Sert à afficher les emojis, GIF et options exactement à sa place, sans faire bouger la zone de saisie.
import { useEffect, useState } from 'react';

const KEY = 'velox.keyboardH';
const viewport = () => Math.round(window.visualViewport?.height ?? window.innerHeight);
let full = 0;
let width = 0;
let usual = 300;

/** Place occupée en ce moment par le clavier (0 : fermé). */
function measure(): number {
  const h = viewport();
  if (window.innerWidth !== width) { width = window.innerWidth; full = h; } // rotation de l'écran
  full = Math.max(full, h);
  const now = full - h;
  const field = document.activeElement?.matches('input, textarea, [contenteditable]');
  if (field && now > 150 && now < full * 0.7 && now !== usual) {
    usual = now;
    try { localStorage.setItem(KEY, String(now)); } catch { /* stockage indisponible */ }
  }
  return now;
}

if (typeof window !== 'undefined') {
  try { usual = Math.min(480, Math.max(220, Number(localStorage.getItem(KEY)) || 300)); } catch { /* stockage indisponible */ }
  measure();
  window.addEventListener('resize', measure);
  window.visualViewport?.addEventListener('resize', measure);
}

/** Place du panneau : celle du clavier, avec un minimum pour voir assez d'emojis. */
const room = () => Math.max(usual, Math.min(360, Math.round(full * 0.45)));

/** Hauteur du panneau qui remplace le clavier : il occupe la place que le clavier n'a pas (encore) libérée. */
export function useDockHeight(open: boolean, dock: () => HTMLElement | null): number {
  const [height, setHeight] = useState(usual);
  useEffect(() => {
    if (!open) return;
    const fit = () => {
      const now = measure();
      // Recherche dans le panneau : clavier et panneau sont affichés ensemble.
      const searching = !!dock()?.contains(document.activeElement) && !!document.activeElement?.matches('input');
      setHeight(searching && now > 0 ? Math.round(Math.min(usual, viewport() * 0.45)) : Math.max(0, room() - now));
    };
    fit();
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    document.addEventListener('focusin', fit);
    return () => {
      window.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('resize', fit);
      document.removeEventListener('focusin', fit);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return height;
}
