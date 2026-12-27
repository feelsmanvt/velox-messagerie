// Contacts vérifiés : le code de sécurité comparé en personne (ou par QR code) prouve que personne ne s'est
// glissé entre les deux clés. La liste est chiffrée pour soi seul : le serveur ne peut ni la lire ni l'écrire.
import { useEffect, useState } from 'react';
import { acceptKeys, decryptPayload, encryptPayload, onVerifiedCheck, safetyCode } from './crypto';
import { settings, updateSettings } from './settings';
import { displayName, getUser, S, useStore } from './store';

/** `code` : celui qui a été comparé. `next` : nouveau code vu depuis, `sent` si l'envoi a été accepté malgré lui. */
export type Verified = { code: string; at: number; next?: { code: string; at: number; sent?: boolean } };
type Book = Record<string, Verified>;
export type Trust = { state: 'none' | 'ok' | 'changed'; v?: Verified };

let cache: { env: string; me: number; book: Book } | null = null;

async function book(): Promise<Book> {
  const env = settings().verifiedContacts ?? '';
  const me = S().me?.id ?? 0;
  if (!env) return {};
  if (cache?.env === env && cache.me === me) return cache.book;
  try {
    // `author` : seule une liste chiffrée par soi-même est acceptée.
    const b = JSON.parse((await decryptPayload(env, { author: me })).text);
    if (!b || typeof b !== 'object') return {};
    cache = { env, me, book: b };
    return b;
  } catch {
    return {}; // clés verrouillées, ou remplacées après une réinitialisation
  }
}

let saving: Promise<unknown> = Promise.resolve();
function change(f: (b: Book) => Book) {
  const run = saving.then(async () => {
    const next = f({ ...(await book()) });
    const env = await encryptPayload({ text: JSON.stringify(next) }, []);
    cache = { env, me: S().me!.id, book: next };
    await updateSettings({ verifiedContacts: env });
    window.dispatchEvent(new CustomEvent('velox:trust'));
  });
  saving = run.catch(() => {});
  return run;
}

export async function markVerified(id: number, code: string) {
  await acceptKeys([id]);
  await change((b) => ({ ...b, [id]: { code, at: Date.now() } }));
}
export const forgetVerified = (id: number) => change((b) => { delete b[id]; return b; });

export async function trustOf(id: number): Promise<Trust> {
  const v = (await book())[id];
  if (!v) return { state: 'none' };
  const code = await safetyCode(id);
  if (code === v.code) return { state: 'ok', v };
  if (v.next?.code !== code) {
    await change((b) => (b[id] ? { ...b, [id]: { ...b[id], next: { code, at: Date.now() } } } : b)).catch(() => {});
    return { state: 'changed', v: (await book())[id] ?? v };
  }
  return { state: 'changed', v };
}

/** Contacts vérifiés dont le code a changé, et à qui on n'a pas encore accepté d'écrire. */
export async function heldBy(ids: number[]): Promise<number[]> {
  const b = await book();
  const out: number[] = [];
  for (const id of ids) if (id !== S().me?.id && b[id]) {
    const t = await trustOf(id);
    if (t.state === 'changed' && !t.v?.next?.sent) out.push(id);
  }
  return out;
}

/** « Envoyer quand même » : l'envoi reprend, mais le contact reste à vérifier de nouveau. */
export async function sendAnyway(ids: number[]) {
  await acceptKeys(ids);
  await change((b) => {
    for (const id of ids) if (b[id]?.next) b[id] = { ...b[id], next: { ...b[id].next!, sent: true } };
    return b;
  });
}

// Tous les envois passent par ici (messages vocaux, transferts, sondages…), pas seulement la zone d'écriture.
onVerifiedCheck(async (ids) => {
  const held = await heldBy(ids);
  if (!held.length) return;
  window.dispatchEvent(new CustomEvent('velox:held', { detail: held }));
  throw new Error(`Rien n'est parti : le code de sécurité de ${held.map((id) => displayName(getUser(id))).join(', ')} a changé`);
});

export function useTrust(id?: number | null): Trust {
  const [t, setT] = useState<Trust>({ state: 'none' });
  const env = useStore((s) => (s.me?.settings as any)?.verifiedContacts);
  useEffect(() => {
    let on = true;
    const load = () => { if (id) void trustOf(id).then((x) => on && setT(x)).catch(() => on && setT({ state: 'none' })); };
    setT({ state: 'none' });
    load();
    window.addEventListener('velox:keys', load);
    window.addEventListener('velox:trust', load);
    return () => { on = false; window.removeEventListener('velox:keys', load); window.removeEventListener('velox:trust', load); };
  }, [id, env]);
  return t;
}

// ------------------------------------------------------------------ QR code

export const qrText = (me: number, other: number, code: string) => `velox-verify:1:${me}:${other}:${code}`;

/** Compare le QR code lu sur l'autre téléphone avec le code calculé ici. */
export function readVerifyQr(text: string, me: number, other: number, code: string): 'same' | 'different' | 'person' | 'unknown' {
  const m = /^velox-verify:1:(\d+):(\d+):(\d{60})$/.exec(text);
  if (!m) return 'unknown';
  if (Number(m[1]) !== other || Number(m[2]) !== me) return 'person';
  return m[3] === code ? 'same' : 'different';
}
