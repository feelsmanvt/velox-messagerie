// Outils développeur : journal réseau (REST + WebSocket), console de diagnostic, statistiques.
// RÈGLE STRICTE : tout ce qui est journalisé passe par `redact()` — jamais de mot de passe,
// de secret TOTP, de clé privée E2EE ni de jeton de session.

export type NetEntry = {
  id: number;
  kind: 'http' | 'ws-in' | 'ws-out';
  method?: string;
  url?: string;
  status?: number;
  ms?: number;
  size?: number;
  at: number;
  body?: unknown;
  response?: unknown;
};
export type LogEntry = { id: number; level: 'info' | 'warn' | 'error'; message: string; at: number };

const SECRET_KEY = /(pass(word)?|token|secret|private|totp|backup|authorization|ticket|otpauth|qr_png|key_enc|encrypted_private_key|nonce)/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 12) return '…';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '[masqué]' : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) return value.slice(0, 2000) + '… (tronqué)';
  return value;
}

type Listener = () => void;
let seq = 0;
const listeners = new Set<Listener>();
export const devlog = {
  net: [] as NetEntry[],
  logs: [] as LogEntry[],
  bytesIn: 0,
  bytesOut: 0,
  latency: [] as number[],
  wsState: 'déconnecté' as string,
};

function emit() {
  listeners.forEach((l) => l());
}
export function subscribeDev(l: Listener) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function logNet(e: Omit<NetEntry, 'id' | 'at'>) {
  const entry: NetEntry = { ...e, id: ++seq, at: Date.now(), body: redact(e.body), response: redact(e.response) };
  devlog.net.unshift(entry);
  if (devlog.net.length > 400) devlog.net.length = 400;
  if (e.kind === 'ws-in' || e.kind === 'http') devlog.bytesIn += e.size ?? 0;
  if (e.kind === 'ws-out') devlog.bytesOut += e.size ?? 0;
  emit();
}

export function logDiag(level: LogEntry['level'], message: string) {
  devlog.logs.unshift({ id: ++seq, level, message: message.slice(0, 4000), at: Date.now() });
  if (devlog.logs.length > 500) devlog.logs.length = 500;
  emit();
}

export function recordLatency(ms: number) {
  devlog.latency.push(ms);
  if (devlog.latency.length > 60) devlog.latency.shift();
  emit();
}

export function setWsState(s: string) {
  devlog.wsState = s;
  emit();
}

// Capture des erreurs et avertissements du client.
let installed = false;
export function installConsoleCapture() {
  if (installed) return;
  installed = true;
  const fmt = (args: unknown[]) =>
    args.map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(redact(a)); } catch { return String(a); } })())).join(' ');
  const origWarn = console.warn.bind(console);
  const origErr = console.error.bind(console);
  console.warn = (...a: unknown[]) => { logDiag('warn', fmt(a)); origWarn(...a); };
  console.error = (...a: unknown[]) => { logDiag('error', fmt(a)); origErr(...a); };
  window.addEventListener('error', (e) => logDiag('error', `${e.message} (${e.filename}:${e.lineno})`));
  window.addEventListener('unhandledrejection', (e) => logDiag('error', `Promesse rejetée : ${String((e as PromiseRejectionEvent).reason)}`));
  logDiag('info', 'Console de diagnostic Zouplin initialisée');
}
