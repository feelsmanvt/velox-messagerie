// Mise à jour de Zouplin sans réinstallation.
// - Interface : le site publie `version.json` ; une version plus récente se charge avec un simple
//   rechargement. Sur PC, l'application télécharge et vérifie les fichiers avant de les utiliser.
// - Application elle-même (rare) : installation silencieuse sur PC, confirmation Android sur téléphone.
import { create } from 'zustand';
import { API_BASE, clientKind } from './api';
import { S, navigate, setS, type Route } from './store';
import { loc } from './i18n';

declare const __BUILD_TIME__: string;
export const BUILD_AT = Date.parse(__BUILD_TIME__);
export const buildLabel = () => new Date(BUILD_AT).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' });

const MARK = 'velox.maj';
/** Temps laissé à l'écran « Mise à jour en cours » pour s'afficher avant le rechargement. */
const PAINT_MS = 700;

export const useUpdate = create<{ running: boolean }>(() => ({ running: false }));

export function invokeApp<T>(cmd: string, args?: unknown): Promise<T> {
  const w = window as any;
  const f = w.__TAURI_INTERNALS__?.invoke ?? w.__TAURI__?.core?.invoke;
  return f ? f(cmd, args) : Promise.reject(new Error('Application PC absente'));
}

/** Une interface plus récente est-elle prête ? (sur PC : téléchargée et vérifiée) */
export async function interfaceReady(): Promise<boolean> {
  if (import.meta.env.DEV) return false;
  if (clientKind() === 'desktop') return invokeApp<boolean>('ui_update_check', { built: BUILD_AT });
  const res = await fetch('/version.json', { cache: 'no-store' });
  if (!res.ok) return false;
  const built = Number((await res.json()).built);
  return built > 0 && built !== BUILD_AT;
}

/** L'interface a démarré : l'application PC garde la version téléchargée. */
export function confirmInterface() {
  if (clientKind() === 'desktop') void invokeApp('ui_update_ok').catch(() => {});
}

type Mark = { at: number; from: number; userId?: number; route: Route; threadId: number | null };

/** Affiche l'écran de mise à jour, retient la page ouverte, puis lance `step`. */
async function run(step: () => Promise<void>) {
  if (useUpdate.getState().running) return;
  useUpdate.setState({ running: true });
  const st = S();
  const mark: Mark = { at: Date.now(), from: BUILD_AT, userId: st.me?.id, route: st.route, threadId: st.threadId };
  // localStorage : l'installation silencieuse sur PC ferme l'application, ce qui vide sessionStorage.
  localStorage.setItem(MARK, JSON.stringify(mark));
  await new Promise((r) => setTimeout(r, PAINT_MS));
  try {
    await step();
  } catch (e) {
    localStorage.removeItem(MARK);
    useUpdate.setState({ running: false });
    throw e;
  }
}

export const reloadInterface = () =>
  run(async () => {
    if (clientKind() === 'desktop') await invokeApp('ui_update_apply');
    location.reload();
  });

/** Application PC : télécharge la nouvelle version signée, l'installe et relance Zouplin. */
export const installDesktop = () => run(() => invokeApp('native_update'));

/** Après une mise à jour : revient à la page quittée. Renvoie vrai si Zouplin vient d'être mis à jour. */
export function resumeAfterUpdate(): boolean {
  const raw = localStorage.getItem(MARK);
  if (!raw) return false;
  localStorage.removeItem(MARK);
  try {
    const m: Mark = JSON.parse(raw);
    if (Date.now() - m.at > 10 * 60_000 || m.userId !== S().me?.id) return false;
    // Une notification ou une invitation ouverte entre-temps passe avant.
    if (S().route.view === 'home' && !(S().route as any).channelId && m.route) {
      navigate(m.route);
      if (m.threadId) setS({ threadId: m.threadId });
    }
    return m.from !== BUILD_AT;
  } catch {
    return false;
  }
}

export const newsUrl = () => (API_BASE || location.origin) + '/aide/annonces.html';
