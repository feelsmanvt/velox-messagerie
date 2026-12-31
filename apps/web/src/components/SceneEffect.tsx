import { useEffect, useRef } from 'react';
import { calm } from '../lib/flash';
import meduseEntree from '../effets/meduse-entree.avif';
import meduseBoucle from '../effets/meduse-boucle.avif';
import meduseFixe from '../effets/meduse-fixe.webp';
import montEntree from '../effets/montgolfieres-entree.avif';
import montBoucle from '../effets/montgolfieres-boucle.avif';
import montFixe from '../effets/montgolfieres-fixe.webp';

/** Effets illustrés : une arrivée jouée une fois (`ms`), puis une boucle sans fin. Images transparentes de 450 × 880. */
export const SCENES: Record<string, { entree: string; boucle: string; fixe: string; ms: number }> = {
  'scene-meduse': { entree: meduseEntree, boucle: meduseBoucle, fixe: meduseFixe, ms: 4600 },
  'scene-montgolfieres': { entree: montEntree, boucle: montBoucle, fixe: montFixe, ms: 5000 },
};

/** Arrivées déjà vues dans le panneau de droite : elles ne se rejouent pas à chaque changement de discussion. */
const seen = new Set<string>();

/** `once` : clé pour ne jouer l'arrivée qu'une fois depuis l'ouverture de l'application. */
export function SceneEffect({ code, once }: { code: string; once?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    const scene = SCENES[code];
    if (!box || !scene) return;
    const still = () => {
      const im = new Image();
      im.alt = '';
      im.src = scene.fixe;
      box.replaceChildren(im);
    };
    // Vignettes de choix et animations réduites : l'image fixe suffit, rien d'autre n'est téléchargé.
    if (calm() || box.closest('.reward-tile, .plus-effect, .shop-card-preview')) {
      still();
      return () => box.replaceChildren();
    }
    let timer = 0;
    const abort = new AbortController();
    const urls: string[] = [];
    // Une adresse neuve à chaque ouverture fait repartir l'animation de sa première image.
    const load = async (src: string) => {
      const res = await fetch(src, { signal: abort.signal });
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: 'image/avif' }));
      urls.push(url);
      if (abort.signal.aborted) URL.revokeObjectURL(url);
      const im = new Image();
      im.alt = '';
      im.src = url;
      await im.decode();
      return im;
    };
    const key = once && `${once}:${code}`;
    const arrival = !key || !seen.has(key);
    void Promise.all([arrival ? load(scene.entree) : null, load(scene.boucle)])
      .then(([first, loop]) => {
        if (abort.signal.aborted) return;
        if (key) seen.add(key);
        if (!first) return box.replaceChildren(loop);
        box.replaceChildren(first);
        // Remplacée une image avant sa fin : l'arrivée recommencerait toute seule.
        timer = window.setTimeout(() => first.replaceWith(loop), scene.ms - 1000 / 15);
      })
      .catch(() => { if (!abort.signal.aborted) still(); }); // navigateur sans AVIF, ou coupure du réseau
    return () => {
      abort.abort();
      clearTimeout(timer);
      box.replaceChildren();
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [code, once]);
  return <div ref={ref} className={`pfx pfx-scene pfx-${code}`} aria-hidden />;
}
