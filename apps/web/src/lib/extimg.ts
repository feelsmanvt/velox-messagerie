// Images externes choisies par un bot ou l'auteur d'une note : jamais chargées en direct (l'hôte
// verrait l'adresse IP de chaque lecteur). Le serveur Zouplin les récupère et les relaie.
import { api, mediaUrl } from './api';

/** Image transparente affichée le temps d'obtenir l'adresse relayée. */
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
/** Le serveur garde une adresse relayée 6 h : on la redemande un peu avant. */
const KEEP = 5 * 3600 * 1000;

const known = new Map<string, { at: number; url: string }>();
const asking = new Set<string>();

/** Fichier hébergé sur Zouplin (chemin, ou adresse complète de ce serveur) : chargé directement. */
function own(url: string): boolean {
  // Chemin de ce serveur (« //hote » et « /\\hote » mènent ailleurs), ou image incluse dans le texte.
  if (/^(\/(?![\/\\])|data:image\/|blob:)/i.test(url)) return true;
  try {
    const o = new URL(url).origin;
    return o === location.origin || o === new URL(mediaUrl('/media/x'), location.href).origin;
  } catch {
    return false;
  }
}

async function ask(url: string) {
  if (asking.has(url)) return;
  asking.add(url);
  try {
    const r = await api<{ url: string }>('/embed/image', { body: { url } });
    known.set(url, { at: Date.now(), url: mediaUrl(r.url) });
    // Les images déjà affichées (React ou HTML généré) sont complétées sur place.
    document.querySelectorAll<HTMLImageElement>('img[data-ext]').forEach((i) => {
      if (i.dataset.ext === url) i.src = known.get(url)!.url;
    });
  } catch {
    /* image refusée ou serveur injoignable : l'emplacement reste vide */
  } finally {
    asking.delete(url);
  }
}

/** Attributs d'une balise <img> : `src` à afficher, et `data-ext` tant que l'image vient d'ailleurs. */
export function extImg(url: string): { src: string; 'data-ext'?: string } {
  if (own(url)) return { src: mediaUrl(url) };
  const hit = known.get(url);
  if (hit && Date.now() - hit.at < KEEP) return { src: hit.url, 'data-ext': url };
  void ask(url);
  return { src: BLANK, 'data-ext': url };
}
