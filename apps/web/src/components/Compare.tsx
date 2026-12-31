// Avant / après : deux images superposées, séparées par une barre à faire glisser.
import { useState } from 'react';

export function Compare({ before, after, ratio, onOpen }: { before: string; after: string; ratio?: string; onOpen: (after: boolean) => void }) {
  const [x, setX] = useState(50);
  return (
    <div className="compare" style={{ aspectRatio: ratio, '--x': x + '%' } as React.CSSProperties} onDoubleClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onOpen(((e.clientX - r.left) / r.width) * 100 > x); }}>
      <img src={after} alt="Après" draggable={false} />
      <img className="compare-before" src={before} alt="Avant" draggable={false} />
      <span className="compare-tag">Avant</span><span className="compare-tag right">Après</span>
      <i aria-hidden="true" />
      <input type="range" min={0} max={100} step={0.5} value={x} aria-label="Comparer avant et après" onChange={(e) => setX(Number(e.target.value))} onTouchStart={(e) => e.stopPropagation()} />
    </div>
  );
}
