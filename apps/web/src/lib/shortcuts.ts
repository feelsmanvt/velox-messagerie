// Raccourcis clavier au choix. Réglage propre à cet appareil. Micro, son et affichage en jeu marchent aussi
// quand Zouplin est réduit, dans l'application PC et seulement pendant un appel : le reste du temps, les
// touches restent libres pour les autres programmes.
import { create } from 'zustand';
import { closeModal, navigate, openModal, S, toast } from './store';
import { isDesktopApp, settings, updateSettings } from './settings';
import { useGameReply, writeInGame } from './gameReply';
import { setOverlay, useOverlay } from './overlay';
import { toggleDeafen, toggleMute, useVoice } from './voice';
import { t } from './i18n';

type Def = { id: string; label: string; keys: string; global?: boolean; run: () => void };

const toggleModal = (type: string, props?: any) => (S().modal?.type === type ? closeModal() : openModal(type as any, props));
const inCall = (f: () => void) => () => { if (useVoice.getState().channelId) f(); };

/** Salon ou conversation d'à côté, dans l'ordre affiché. */
function step(by: number) {
  const links = [...document.querySelectorAll<HTMLElement>('.sidebar .chan, .sidebar .dm-item')].filter((e) => e.offsetParent !== null);
  const at = links.findIndex((e) => e.classList.contains('active') || e.querySelector('.active'));
  const next = links[at < 0 ? 0 : (at + by + links.length) % links.length];
  if (!next) return;
  (next.matches('button, a') ? next : next.querySelector<HTMLElement>('button, a') ?? next).click();
  next.scrollIntoView({ block: 'nearest' });
}

export const SHORTCUTS: Def[] = [
  { id: 'goto', label: 'Aller à un salon ou une personne', keys: 'ctrl+k', run: () => toggleModal('goto') },
  { id: 'search', label: 'Rechercher dans les messages', keys: 'ctrl+shift+k', run: () => { const r = S().route as any; toggleModal('search', r.view === 'server' ? { serverId: r.serverId } : undefined); } },
  { id: 'mute', label: 'Couper le micro', keys: 'ctrl+shift+m', global: true, run: inCall(toggleMute) },
  { id: 'deafen', label: 'Couper le son', keys: 'ctrl+shift+s', global: true, run: inCall(toggleDeafen) },
  { id: 'overlay', label: 'Affichage en jeu', keys: 'ctrl+shift+o', global: true, run: inCall(() => setOverlay({ on: !useOverlay.getState().on })) },
  ...(isDesktopApp() ? [{ id: 'reply', label: 'Répondre depuis le jeu', keys: 'alt+r', global: true, run: writeInGame }] : []),
  { id: 'prev', label: 'Salon précédent', keys: 'alt+arrowup', run: () => step(-1) },
  { id: 'next', label: 'Salon suivant', keys: 'alt+arrowdown', run: () => step(1) },
  { id: 'home', label: 'Messages privés', keys: 'alt+h', run: () => navigate({ view: 'home' } as any) },
  { id: 'privacy', label: 'Mode confidentialité', keys: 'ctrl+shift+p', run: () => void updateSettings({ privacyMode: !settings().privacyMode }) },
  { id: 'settings', label: 'Ouvrir les paramètres', keys: 'ctrl+,', run: () => toggleModal('settings') },
  { id: 'keys', label: 'Voir les raccourcis', keys: 'ctrl+/', run: () => openModal('settings', { tab: 'shortcuts' }) },
];

const KEY = 'velox-raccourcis';
const read = (): Record<string, string> => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
export const useShortcuts = create<{ mine: Record<string, string>; /** Touches prises par un autre programme. */ taken: string[]; recording: boolean }>(() => ({ mine: read(), taken: [], recording: false }));

export const keysOf = (id: string): string => useShortcuts.getState().mine[id] ?? SHORTCUTS.find((s) => s.id === id)?.keys ?? '';

export function setKeys(id: string, keys: string | null) {
  const mine = { ...useShortcuts.getState().mine };
  if (keys === null || keys === SHORTCUTS.find((s) => s.id === id)?.keys) delete mine[id];
  else mine[id] = keys;
  save(mine);
}
export const resetKeys = () => save({});
function save(mine: Record<string, string>) {
  try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch { /* stockage refusé */ }
  useShortcuts.setState({ mine });
  syncHotkeys();
}

/** Touches appuyées sous forme de texte (« ctrl+shift+m »), ou null si une touche manque encore. */
export function comboOf(e: KeyboardEvent): string | null {
  const k = e.key.toLowerCase();
  if (['control', 'shift', 'alt', 'altgraph', 'meta', 'dead', 'process', 'unidentified'].includes(k)) return null;
  const mods = [(e.ctrlKey || e.metaKey) && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift'].filter(Boolean) as string[];
  // Signe obtenu avec Maj (« / » en AZERTY) : le signe suffit.
  if (k.length === 1 && !/[a-z0-9]/.test(k) && mods.includes('shift')) mods.splice(mods.indexOf('shift'), 1);
  return [...mods, k === ' ' ? 'space' : k].join('+');
}

const NAMES: Record<string, string> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Maj', arrowup: 'Haut', arrowdown: 'Bas', arrowleft: 'Gauche', arrowright: 'Droite', escape: 'Échap', enter: 'Entrée', space: 'Espace', delete: 'Suppr', backspace: 'Retour', tab: 'Tab', home: 'Début', end: 'Fin', pageup: 'Page haut', pagedown: 'Page bas' };
export const keyNames = (combo: string) => (combo ? (combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo.split('+')).map((k) => NAMES[k] ?? k.toUpperCase()) : []);

/** Une touche seule gênerait l'écriture : il faut Ctrl ou Alt, ou une touche F1 à F24. */
export const usable = (combo: string) => /^(ctrl|alt)\+/.test(combo) || /^(shift\+)?f([1-9]|1\d|2[0-4])$/.test(combo);
/** Gardés par le navigateur, le système ou l'écriture. */
export const reserved = (combo: string) => /^ctrl\+([acvxzytnw]|f4)$/.test(combo) || ['alt+f4', 'ctrl+shift+n', 'ctrl+shift+t', 'ctrl+shift+w', 'alt+tab'].includes(combo);

export function startShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.defaultPrevented || useShortcuts.getState().recording || !S().me) return;
    const c = comboOf(e);
    if (!c || !usable(c)) return;
    // Mode Développeur : Ctrl+Maj+D reste aux outils (DevTools.tsx).
    const s = SHORTCUTS.find((x) => keysOf(x.id) === c);
    if (!s) return;
    e.preventDefault();
    s.run();
  });
  if (!isDesktopApp()) return;
  (window as any).__veloxHotkey = (id: string) => {
    const s = SHORTCUTS.find((x) => x.global && x.id === id);
    // Zouplin au premier plan : la touche est déjà traitée par la page.
    if (s) s.run();
  };
  let was = false;
  useVoice.subscribe((v) => { if (!!v.channelId !== was) { was = !!v.channelId; syncHotkeys(); } });
  useGameReply.subscribe((a, b) => { if ((!!a.message && !a.writing) !== (!!b.message && !b.writing)) syncHotkeys(); });
  window.addEventListener('focus', syncHotkeys);
  window.addEventListener('blur', syncHotkeys);
}

/** Touches réservées auprès de Windows : pendant un appel, quand Zouplin n'est pas au premier plan. */
function syncHotkeys() {
  const w = window as any;
  if (!isDesktopApp() || !w.__TAURI_INTERNALS__?.invoke) return;
  // La réponse en jeu n'a sa touche que pendant les secondes où un message est affiché.
  const reply = useGameReply.getState(), waiting = !!reply.message && !reply.writing, call = !!useVoice.getState().channelId;
  const list = !document.hasFocus() ? SHORTCUTS.filter((s) => s.global && (s.id === 'reply' ? waiting : call)).map((s) => ({ id: s.id, keys: keysOf(s.id) })).filter((x) => usable(x.keys)) : [];
  w.__TAURI_INTERNALS__.invoke('set_hotkeys', { list }).then((taken: string[]) => {
    if (!list.length) return;
    const fresh = taken.filter((t) => !useShortcuts.getState().taken.includes(t));
    useShortcuts.setState({ taken });
    if (fresh.length) toast(`Raccourci déjà pris par un autre programme : ${fresh.map((id) => t(SHORTCUTS.find((s) => s.id === id)?.label ?? '')).join(', ')}`, 'error');
  }, () => { /* application plus ancienne */ });
}
