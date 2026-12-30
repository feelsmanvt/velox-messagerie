// Tout faire au clavier : F6 passe d'une zone à l'autre, les flèches parcourent les messages,
// R répond, E réagit, L lit à voix haute, Échap revient à la saisie, « ? » montre les touches.
import { openModal, S } from './store';

const ZONES = ['.server-rail', '.sidebar', '.messages', '.composer', '.right-panel'];
const shown = (e: Element | null): e is HTMLElement => !!e && (e as HTMLElement).offsetParent !== null;
const typing = (e: Element | null) => !!e && (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || (e as HTMLElement).isContentEditable);
const messages = () => [...document.querySelectorAll<HTMLElement>('.messages .msg[id^="msg-"]')].filter(shown);

function select(m?: HTMLElement) {
  if (!m) return;
  m.tabIndex = -1;
  m.focus({ preventScroll: true });
  m.scrollIntoView({ block: 'nearest' });
}

export const goToMessages = () => select(messages().at(-1));
export const goToComposer = () => [...document.querySelectorAll<HTMLElement>('.composer textarea')].filter(shown).at(-1)?.focus();

function enter(zone: string) {
  if (zone === '.messages') { const l = messages(); if (!l.length) return false; select(l.at(-1)); return true; }
  const z = [...document.querySelectorAll(zone)].find(shown);
  const to = zone === '.composer' ? z?.querySelector<HTMLElement>('textarea') : z?.querySelector<HTMLElement>('.active:is(button, a, [tabindex]), button:not(:disabled), a[href], [tabindex="0"]');
  if (!to) return false;
  to.focus();
  return true;
}

export function startKeyNav() {
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || !S().me) return;
    const on = document.activeElement as HTMLElement | null;
    if (document.querySelector('.modal-backdrop, .ctx-menu')) return;
    if (e.key === 'F6') {
      e.preventDefault();
      const at = ZONES.findIndex((z) => on?.closest(z));
      for (let i = 1; i <= ZONES.length; i++) if (enter(ZONES[(at + (e.shiftKey ? -i : i) + ZONES.length * 2) % ZONES.length])) return;
      return;
    }
    if (e.key === '?' && !typing(on)) { e.preventDefault(); e.stopImmediatePropagation(); return openModal('keys'); }
    const m = on?.matches('.msg') ? on : null;
    if (!m) return;
    const act = { r: 'reply', e: 'react', l: 'speak' }[e.key.toLowerCase()];
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const l = messages();
      select(l[Math.max(0, Math.min(l.length - 1, l.indexOf(m) + (e.key === 'ArrowUp' ? -1 : 1)))]);
    } else if (e.key === 'Escape') { e.preventDefault(); goToComposer(); }
    else if (act) {
      // Rien n'est écrit dans la saisie, même si l'action n'existe pas pour ce message.
      e.preventDefault();
      e.stopImmediatePropagation();
      m.querySelector<HTMLElement>(`.msg-actions [data-act="${act}"]`)?.click();
    }
  }, true);
}
