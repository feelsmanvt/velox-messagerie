import { useEffect, useRef, type ReactNode } from 'react';
import { calm } from '../lib/flash';

/** Images d'une bordure : deux moitiés animées, leurs versions fixes, et le fil qui comble une carte longue. */
const animated = import.meta.glob<string>('../bordures/*.avif', { query: '?url', import: 'default' });
const still = import.meta.glob<string>('../bordures/*.webp', { query: '?url', import: 'default' });
const CODES = new Set(Object.keys(still).map((k) => k.replace(/^.*\/|-(haut|bas|fil)\.webp$/g, '')));
export const hasBorder = (code?: string | null): code is string => !!code && code !== 'none' && CODES.has(code);

const image = async (load: (() => Promise<string>) | undefined) => {
  if (!load) throw new Error('bordure');
  const im = new Image();
  im.alt = '';
  im.src = await load();
  await im.decode();
  return im;
};

/** Bordure posée autour de son parent. `fixed` : image fixe (vignettes) ; c'est aussi le cas avec les animations réduites. */
export function CardBorder({ code, fixed }: { code?: string | null; fixed?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    if (!box || !hasBorder(code)) return;
    let gone = false;
    const halves = ['haut', 'bas'] as const;
    const show = async (moving: boolean) => {
      const at = (part: string, ext: string) => `../bordures/${code}-${part}.${ext}`;
      const [top, bottom, l1, l2] = await Promise.all([
        ...halves.map((p) => image(moving ? animated[at(p, 'avif')] : still[at(p, 'webp')])),
        ...halves.map(() => image(still[at('fil', 'webp')])),
      ]);
      if (gone) return;
      box.replaceChildren(...[[top, l1], [l2, bottom]].map((pair, i) => {
        const half = document.createElement('div');
        half.className = `cb-${halves[i]}`;
        pair[i ? 0 : 1].className = 'cb-fil';
        half.append(...pair);
        return half;
      }));
    };
    const moving = !fixed && !calm();
    show(moving).catch(() => { if (moving && !gone) void show(false).catch(() => {}); }); // navigateur sans AVIF, ou coupure
    return () => { gone = true; box.replaceChildren(); };
  }, [code, fixed]);
  if (!hasBorder(code)) return null;
  return <div ref={ref} className={`card-border card-border-${code}`} aria-hidden />;
}

/** Petite carte de profil avec sa bordure autour ; sans bordure, rien ne change. */
export function Bordered({ code, children }: { code?: string | null; children: ReactNode }) {
  if (!hasBorder(code)) return <>{children}</>;
  return <div className="profile-framed">{children}<CardBorder code={code} /></div>;
}

/** Choix de la bordure : quatre vignettes fixes, l'aperçu à côté est animé. */
export function BorderPicker({ list, value, onChange }: { list: { code: string; name: string }[]; value: string; onChange: (code: string) => void }) {
  return (
    <div className="reward-picker">
      <div className="row"><span className="hint grow">Elle entoure votre carte, sans cacher le texte. Elle se porte avec un cadre d'avatar et un effet.</span><span className="vx-tag">Gratuites pour tout le monde</span></div>
      <div className="reward-grid border">
        {list.map((b) => (
          <button type="button" key={b.code} className={`reward-tile${value === b.code ? ' on' : ''}`} onClick={() => onChange(b.code)} aria-pressed={value === b.code}>
            <span className="border-thumb"><CardBorder code={b.code} fixed /></span>
            <small>{b.name}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
