// Connexion par QR code. L'ordinateur met sa clé jetable dans le QR code ; le téléphone chiffre la clé des
// messages privés pour elle. Le serveur ne fait que transporter l'enveloppe, sans pouvoir l'ouvrir.
import { api } from './api';

const subtle = crypto.subtle;
const ALG = { name: 'ECDH', namedCurve: 'P-256' };
const enc = new TextEncoder();
const out = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const back = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export type Sealed = { epk: string; iv: string; ct: string };
export type QrTicket = { id: string; secret: string; text: string; code: string; until: number; key: CryptoKey };

/** Quatre chiffres tirés de la clé de l'ordinateur : les mêmes des deux côtés. */
async function digits(id: string, epk: string): Promise<string> {
  const h = new DataView(await subtle.digest('SHA-256', enc.encode(`velox-qr|${id}|${epk}`)));
  return String(h.getUint32(0) % 10000).padStart(4, '0').replace(/(..)(..)/, '$1 $2');
}

async function sealKey(mine: CryptoKey, other: CryptoKey, id: string, usage: KeyUsage) {
  const bits = await subtle.deriveBits({ name: 'ECDH', public: other }, mine, 256);
  const base = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(id), info: enc.encode('velox-qr-v1') }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

export async function startQr(): Promise<QrTicket> {
  const pair = (await subtle.generateKey(ALG, false, ['deriveBits'])) as CryptoKeyPair;
  const epk = out(await subtle.exportKey('raw', pair.publicKey));
  const r = await api('/qr-login', { body: {} });
  return { id: r.id, secret: r.secret, text: `velox-login:1:${r.id}:${epk}`, code: await digits(r.id, epk), until: Date.now() + r.expires_in * 1000, key: pair.privateKey };
}

export async function openSealed(t: QrTicket, s: Sealed): Promise<ArrayBuffer> {
  const other = await subtle.importKey('raw', back(s.epk), ALG, false, []);
  return subtle.decrypt({ name: 'AES-GCM', iv: back(s.iv), additionalData: enc.encode(t.id) }, await sealKey(t.key, other, t.id, 'decrypt'), back(s.ct));
}

export type Scanned = { id: string; epk: string; code: string };
/** Lit le texte d'un QR code de connexion, ou null. */
export async function readQrLogin(text: string): Promise<Scanned | null> {
  const m = /^velox-login:1:([A-Za-z0-9_-]{10,64}):([A-Za-z0-9_-]{87})$/.exec(text);
  return m ? { id: m[1], epk: m[2], code: await digits(m[1], m[2]) } : null;
}

export async function seal(s: Scanned, pkcs8: ArrayBuffer): Promise<Sealed> {
  const pair = (await subtle.generateKey(ALG, false, ['deriveBits'])) as CryptoKeyPair;
  const other = await subtle.importKey('raw', back(s.epk), ALG, false, []);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(s.id) }, await sealKey(pair.privateKey, other, s.id, 'encrypt'), pkcs8);
  return { epk: out(await subtle.exportKey('raw', pair.publicKey)), iv: out(iv), ct: out(ct) };
}

// ------------------------------------------------------------------ Coffre du téléphone (Android)

type Vault = { vaultReady(uid: number): boolean; vaultSave(uid: number, key: string): void; vaultOpen(uid: number): void; vaultForget(uid: number): void };
const vault = (): Vault | null => {
  const b = (window as any).VeloxAndroid;
  return typeof b?.vaultOpen === 'function' ? b : null;
};
/** La clé est dans le coffre, et le téléphone sait vérifier qui le tient. */
export const vaultReady = (uid: number) => { try { return vault()?.vaultReady(uid) === true; } catch { return false; } };
export const vaultSave = (uid: number, pkcs8: ArrayBuffer) => { try { vault()?.vaultSave(uid, out(pkcs8)); } catch { /* ancienne version */ } };
export const vaultForget = (uid: number) => { try { vault()?.vaultForget(uid); } catch { /* ancienne version */ } };
/** Demande l'empreinte ou le code, puis donne la clé. `null` : annulé. */
export function vaultOpen(uid: number): Promise<ArrayBuffer | null> {
  return new Promise((done) => {
    (window as any).__veloxVault = (k: string | null) => { delete (window as any).__veloxVault; done(k ? (back(k).buffer as ArrayBuffer) : null); };
    vault()!.vaultOpen(uid);
  });
}
