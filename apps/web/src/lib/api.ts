import { logNet } from './devtools';
import { decoyAnswer, decoyClean, decoyRefuses } from './decoy';

// Base de l'API : même origine sur le Web. L'application PC utilise les mêmes fichiers que le site,
// depuis une adresse locale : elle vise alors le serveur officiel (VITE_API_URL pour un autre serveur).
const inDesktopApp = location.protocol === 'tauri:' || location.hostname === 'tauri.localhost';
export const API_BASE: string =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || (inDesktopApp ? 'https://chat.velox-panel.org' : '');

export function clientKind(): 'web' | 'desktop' | 'android' {
  const w = window as any;
  if (w.__TAURI_INTERNALS__ || w.__TAURI__) return 'desktop';
  if (w.VeloxAndroid) return 'android';
  return 'web';
}

/** Adresse publique du site, pour les liens à partager (invitations, lien court).
 *  Dans l'app PC (tauri.localhost) ou Android, l'origine de la page n'est pas une vraie adresse web :
 *  on prend alors la configuration du serveur, puis l'API, puis l'adresse officielle. */
export function publicBase(configured?: string | null): string {
  const clean = (u?: string | null) => (u && /^https?:\/\//i.test(u) ? u.replace(/\/$/, '') : '');
  const origin = window.location.origin;
  const local = /^(https?:\/\/)?(tauri\.localhost|localhost|127\.0\.0\.1|\[::1\])(:|$|\/)/i.test(origin) || !/^https?:/i.test(origin);
  if (clientKind() === 'web' && !local) return clean(origin);
  return clean(configured) || clean(API_BASE) || (local && clientKind() === 'web' ? clean(origin) : '') || 'https://chat.velox-panel.org';
}

export function mediaUrl(url?: string | null): string {
  if (!url) return '';
  return url.startsWith('/media/') ? API_BASE + url : url;
}

export function wsUrl(): string {
  const base = API_BASE || window.location.origin;
  return base.replace(/^http/, 'ws') + '/api/ws';
}

/** Session sur un ordinateur prêté (voir borrow.ts) : le jeton reste dans l'onglet. */
export const BORROWED = 'velox.borrowed';
const store = () => (sessionStorage.getItem(BORROWED) ? sessionStorage : localStorage);
let token: string | null = store().getItem('velox.token');
export const getToken = () => token;
export function setToken(t: string | null) {
  token = t;
  if (t) return store().setItem('velox.token', t);
  localStorage.removeItem('velox.token');
  sessionStorage.removeItem('velox.token');
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) {
    super(message);
  }
}

type Opts = { method?: string; body?: unknown; form?: FormData; raw?: boolean };

/** Refus d'une modification avant l'envoi (aperçu d'un rôle) : renvoie la raison, ou null. */
let writeGuard: ((path: string) => string | null) | null = null;
export const setWriteGuard = (f: typeof writeGuard) => { writeGuard = f; };

let onUnauthorized: ((wipe: boolean) => void) | null = null;
let onMaintenance: ((msg: string) => void) | null = null;
let onPaused: ((p: { reason: string; until: string | null; contact?: string | null }) => void) | null = null;
/** Compte en pause : la page qui l'explique s'affiche, quel que soit le moyen de connexion. */
export const onAccountPaused = (f: typeof onPaused) => { onPaused = f; };

/** Identifiant tiré au hasard, envoyé seulement à la connexion : évite d'alerter pour un appareil déjà utilisé. */
function deviceId(): string {
  let id = localStorage.getItem('velox.device');
  if (!id) localStorage.setItem('velox.device', (id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')));
  return id;
}
export function setApiHandlers(h: { unauthorized: (wipe: boolean) => void; maintenance: (m: string) => void }) {
  onUnauthorized = h.unauthorized;
  onMaintenance = h.maintenance;
}

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const method = opts.method ?? (opts.body || opts.form ? 'POST' : 'GET');
  const blocked = method !== 'GET' && writeGuard?.(path);
  if (blocked) throw new ApiError(0, 'preview', blocked);
  if (decoyRefuses(method, path)) throw new ApiError(503, 'unavailable', 'Service momentanément indisponible. Réessayez plus tard.');
  const faked = decoyAnswer(method, path);
  if (faked !== undefined) return faked as T;
  const headers: Record<string, string> = { 'X-Velox-Client': clientKind() };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (path.startsWith('/auth/') || path.startsWith('/qr-login/')) headers['X-Velox-Device'] = deviceId();
  let body: BodyInit | undefined;
  if (opts.form) body = (window as any).VeloxAndroid ? await inMemoryForm(opts.form) : opts.form;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(API_BASE + '/api' + path, { method, headers, body });
  } catch (e) {
    logNet({ kind: 'http', method, url: path, status: 0, ms: performance.now() - t0, body: opts.body });
    // Pour un envoi de fichier, la cause précise aide à comprendre (fichier illisible, connexion coupée…).
    const why = opts.form && e instanceof Error && e.message ? ` (${e.message})` : '';
    throw new ApiError(0, 'network', 'Impossible de joindre le serveur Zouplin' + why);
  }
  if (opts.raw) {
    logNet({ kind: 'http', method, url: path, status: res.status, ms: performance.now() - t0 });
    if (!res.ok) throw new ApiError(res.status, 'error', 'Erreur ' + res.status);
    return res as unknown as T;
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  logNet({ kind: 'http', method, url: path, status: res.status, ms: performance.now() - t0, size: text.length, body: opts.form ? '[formulaire]' : opts.body, response: data });
  if (!res.ok) {
    const code = data?.error ?? 'error';
    const message = data?.message ?? `Erreur ${res.status}`;
    if (res.status === 401 && token && !path.startsWith('/auth/')) onUnauthorized?.(code === 'wipe');
    if (res.status === 503 && code === 'maintenance') onMaintenance?.(message);
    if (code === 'paused') onPaused?.(data.details ?? {});
    throw new ApiError(res.status, code, message, data?.details);
  }
  return decoyClean(path, data) as T;
}

/**
 * Android : certaines galeries (Xiaomi…) donnent à la WebView un fichier qu'elle ne sait pas relire
 * au moment de l'envoi (« Failed to fetch »). On le copie en mémoire avant l'envoi.
 */
async function inMemoryForm(form: FormData): Promise<FormData> {
  const out = new FormData();
  for (const [k, v] of form.entries()) {
    if (v instanceof File) {
      let buf: ArrayBuffer;
      try {
        buf = await v.arrayBuffer();
      } catch {
        throw new ApiError(0, 'file', `Impossible de lire « ${v.name} » sur l'appareil. Réessayez depuis une autre appli (Fichiers, Galerie).`);
      }
      out.append(k, new Blob([buf], { type: v.type }), v.name);
    } else out.append(k, v);
  }
  return out;
}

/** Taille au-delà de laquelle un fichier part en morceaux (Cloudflare limite une requête à 100 Mo). */
const CHUNKED_FROM = 45 * 1024 * 1024;

export type UploadProgress = (sent: number, total: number) => void;

export async function uploadFile(file: Blob, name = 'fichier', onProgress?: UploadProgress): Promise<{ url: string; name: string; size: number; mime: string }> {
  if (file.size > CHUNKED_FROM) return uploadChunked(file, name, onProgress);
  const form = new FormData();
  form.append('file', file, name);
  const r = await api<{ url: string; name: string; size: number; mime: string }>('/media', { form });
  onProgress?.(file.size, file.size);
  return r;
}

/** Taille maximale d'un fichier, pour tout le monde. */
export const MAX_FILE_MB = 500;

/** Envoi en morceaux de 16 Mo. */
async function uploadChunked(file: Blob, name: string, onProgress?: UploadProgress) {
  const mime = file.type || 'application/octet-stream';
  const start = await api<{ id: string; chunk_size: number; chunks: number }>('/media/uploads', { body: { name, size: file.size, mime } });
  for (let i = 0; i < start.chunks; i++) {
    const part = file.slice(i * start.chunk_size, Math.min(file.size, (i + 1) * start.chunk_size));
    let tries = 0;
    for (;;) {
      try {
        const headers: Record<string, string> = { 'X-Velox-Client': clientKind(), 'Content-Type': 'application/octet-stream' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(`${API_BASE}/api/media/uploads/${start.id}/${i}`, { method: 'PUT', headers, body: await part.arrayBuffer() });
        if (!res.ok) {
          const d = await res.json().catch(() => null);
          throw new ApiError(res.status, d?.error ?? 'error', d?.message ?? `Erreur ${res.status}`);
        }
        break;
      } catch (e) {
        if (++tries >= 3 || (e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
        await new Promise((r) => setTimeout(r, 1000 * tries));
      }
    }
    onProgress?.(Math.min(file.size, (i + 1) * start.chunk_size), file.size);
  }
  return api<{ url: string; name: string; size: number; mime: string }>(`/media/uploads/${start.id}/complete`, { method: 'POST' });
}
