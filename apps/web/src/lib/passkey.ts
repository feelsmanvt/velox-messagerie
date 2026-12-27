// Clés d'accès (WebAuthn) : connexion avec l'empreinte, le visage ou le code de l'appareil.
import { api, clientKind } from './api';

const enc = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** L'application PC a sa propre adresse locale : une clé liée au site ne peut pas y fonctionner. */
export const passkeysSupported = () => clientKind() !== 'desktop' && (clientKind() !== 'android' || (window as any).VeloxAndroid?.passkeys?.() === true) && window.isSecureContext && typeof window.PublicKeyCredential === 'function' && !!navigator.credentials;

// Comptes dont une clé d'accès vit sur cet appareil : la clé de leurs messages privés y reste après une
// déconnexion, l'empreinte suffit alors pour revenir. Jamais pour une clé lue sur un autre appareil
// (QR code, clé USB) : l'ordinateur utilisé peut être partagé.
const KEPT = 'velox.passkeyDevice';
export function passkeyAccounts(): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEPT) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : [];
  } catch {
    return [];
  }
}
export function setPasskeyAccount(id: number, on: boolean) {
  const v = passkeyAccounts().filter((x) => x !== id);
  if (on) v.push(id);
  if (v.length) localStorage.setItem(KEPT, JSON.stringify(v));
  else localStorage.removeItem(KEPT);
}

function explain(e: any): Error {
  if (e?.name === 'InvalidStateError') return new Error('Cet appareil a déjà une clé pour ce compte');
  if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return new Error('Demande annulée ou expirée');
  if (e?.name === 'NotSupportedError' || e?.name === 'SecurityError') return new Error("Cet appareil ne peut pas utiliser de clé d'accès ici");
  return e instanceof Error ? e : new Error("La clé d'accès n'a pas pu être utilisée");
}

/** Nom proposé pour la clé : l'appareil utilisé. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Téléphone Android';
  if (/Windows/.test(ua)) return 'PC Windows';
  if (/Mac OS/.test(ua)) return 'Mac';
  if (/Linux/.test(ua)) return 'PC Linux';
  return 'Cet appareil';
}

export async function loginWithPasskey(): Promise<any> {
  const o = await api('/auth/passkey/options', { body: {} });
  let c: PublicKeyCredential | null;
  try {
    c = (await navigator.credentials.get({ publicKey: { ...o.publicKey, challenge: dec(o.publicKey.challenge) } })) as PublicKeyCredential | null;
  } catch (e) {
    throw explain(e);
  }
  if (!c) throw new Error('Demande annulée ou expirée');
  const r = c.response as AuthenticatorAssertionResponse;
  const res = await api('/auth/passkey', {
    body: { flow: o.flow, id: enc(c.rawId), client_data: enc(r.clientDataJSON), authenticator_data: enc(r.authenticatorData), signature: enc(r.signature), user_handle: r.userHandle ? enc(r.userHandle) : '' },
  });
  // Compte protégé : un code reçu par mail est encore demandé, le compte n'est pas connu ici.
  if (res.user && c.authenticatorAttachment === 'platform') setPasskeyAccount(res.user.id, true);
  return res;
}

/** Renvoie `null` si un code de double authentification est demandé. */
export async function addPasskey(userId: number, password: string, code: string, name: string): Promise<{ keys: any[] } | null> {
  const o = await api('/me/passkeys/options', { body: { password, code } });
  if (o.mfa_required) return null;
  const pk = o.publicKey;
  let c: PublicKeyCredential | null;
  try {
    c = (await navigator.credentials.create({
      publicKey: {
        ...pk,
        challenge: dec(pk.challenge),
        user: { ...pk.user, id: dec(pk.user.id) },
        excludeCredentials: pk.excludeCredentials.map((x: any) => ({ ...x, id: dec(x.id) })),
      },
    })) as PublicKeyCredential | null;
  } catch (e) {
    throw explain(e);
  }
  if (!c) throw new Error('Demande annulée ou expirée');
  const r = c.response as AuthenticatorAttestationResponse;
  const res = await api('/me/passkeys', { body: { flow: o.flow, name, client_data: enc(r.clientDataJSON), attestation: enc(r.attestationObject) } });
  if (c.authenticatorAttachment === 'platform') setPasskeyAccount(userId, true);
  return res;
}
