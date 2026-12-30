// GIF favoris : partagés entre le sélecteur de GIF et les GIF reçus dans les messages.
//  - GIF publics (GIPHY, KLIPY, Tenor, fichiers non chiffrés) : liste « favoriteGifs » des paramètres.
//  - GIF reçus dans une conversation chiffrée : liste séparée, elle-même chiffrée de bout en bout
//    pour soi seul (clé + iv du fichier), stockée dans « privateGifFavs ». Le serveur ne peut pas la lire.
import { create } from 'zustand';
import { decryptPayload, encryptPayload, type EncAttachment } from './crypto';
import { settings, updateSettings } from './settings';

export type Gif = { id: string; url: string; preview?: string; width?: number; height?: number; title?: string };
export type PrivateGif = Pick<EncAttachment, 'url' | 'key' | 'iv' | 'mime' | 'width' | 'height'>;

/** Identifiant GIPHY / Tenor déduit de l'adresse (sinon l'adresse elle-même). */
export function gifIdFromUrl(url: string): string {
  const m = /giphy\.com\/media\/(?:v1\.[^/]+\/)?([A-Za-z0-9]+)\//.exec(url) ?? /media\.tenor\.com\/([^/]+)\//.exec(url);
  return m ? m[1] : url;
}

/** Adresse publique d'un GIF de GIPHY, KLIPY ou Tenor. */
export function isGifSource(url?: string | null): url is string {
  return !!url && (isKlipy(url) || /^https:\/\/([a-z0-9-]+\.)*(giphy\.com|tenor\.com)\//i.test(url));
}

/** GIF de KLIPY. Ses conditions interdisent d'en garder une copie : dans une conversation chiffrée,
 *  c'est son adresse, chiffrée comme le texte, qui est envoyée. */
export function isKlipy(url?: string | null): url is string {
  return !!url && /^https:\/\/static\.klipy\.com\/[^\s\"'<>()]+\.(gif|webp)$/i.test(url);
}

export const GIF_SOURCES: Record<string, string> = { giphy: 'GIPHY', klipy: 'KLIPY', tenor: 'Tenor' };

export function toggleFavGif(g: Gif) {
  const id = String(g.id);
  const favs = settings().favoriteGifs ?? [];
  const next = favs.some((f) => f.id === id)
    ? favs.filter((f) => f.id !== id)
    : [{ id, url: g.url, preview: g.preview, width: g.width, height: g.height, title: g.title }, ...favs].slice(0, 100);
  void updateSettings({ favoriteGifs: next });
}

// ------------------------------------------------------------------ favoris chiffrés

export const usePrivateGifs = create<{ list: PrivateGif[]; loadedFrom: string | null }>(() => ({ list: [], loadedFrom: null }));

/** Déchiffre la liste privée si elle a changé (appelé à l'ouverture du sélecteur et au survol). */
export async function loadPrivateGifs(): Promise<PrivateGif[]> {
  const env = settings().privateGifFavs ?? '';
  const st = usePrivateGifs.getState();
  if (st.loadedFrom === env) return st.list;
  let list: PrivateGif[] = [];
  if (env) {
    try {
      const p = await decryptPayload(env);
      const parsed = JSON.parse(p.text);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = st.list; // clés verrouillées : on garde ce qu'on a
    }
  }
  usePrivateGifs.setState({ list, loadedFrom: env });
  return list;
}

export async function togglePrivateGif(a: PrivateGif) {
  const cur = await loadPrivateGifs();
  const has = cur.some((x) => x.url === a.url);
  const list = has ? cur.filter((x) => x.url !== a.url) : [{ url: a.url, key: a.key, iv: a.iv, mime: a.mime, width: a.width, height: a.height }, ...cur].slice(0, 100);
  const env = await encryptPayload({ text: JSON.stringify(list) }, []);
  usePrivateGifs.setState({ list, loadedFrom: env });
  await updateSettings({ privateGifFavs: env });
  return !has;
}
