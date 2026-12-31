// Mot de passe déjà volé : la liste publique Have I Been Pwned est lue par le serveur Zouplin. L'appareil n'envoie
// que 5 caractères de l'empreinte et cherche lui-même la suite. Service indisponible : rien n'est affiché.
import { useEffect, useState } from 'react';
import { api } from './api';

export async function isPwned(password: string): Promise<boolean> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(password)));
  const hex = Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const list = await api<string>(`/auth/pwned/${hex.slice(0, 5)}`);
  return String(list ?? '').split('\n').includes(hex.slice(5));
}

export function usePwned(password: string, min = 8): boolean {
  const [hit, setHit] = useState('');
  useEffect(() => {
    if (password.length < min) return;
    let on = true;
    const t = setTimeout(() => void isPwned(password).then((x) => on && setHit(x ? password : '')).catch(() => {}), 600);
    return () => { on = false; clearTimeout(t); };
  }, [password, min]);
  return !!password && hit === password;
}
