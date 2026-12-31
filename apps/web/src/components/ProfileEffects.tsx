import type { CSSProperties } from 'react';
import { Avatar } from './ui';
import { Ic } from './Icon';
import { SCENES, SceneEffect } from './SceneEffect';

/** Nombre de particules par effet (les autres effets n'utilisent que des calques). */
const PARTS: Record<string, number> = { etincelles: 10, particules: 12, pluie_etoiles: 15, braises_plus: 12, neige: 16, orbite: 3, confettis: 16, petales: 12, eclairs: 3, bulles: 12 };

/** Pseudo-aléatoire stable : les particules gardent la même place d'un rendu à l'autre. */
function rnd(i: number, salt: number) {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Couleur d'accent utilisable pour un effet lumineux : une couleur trop sombre ne se verrait pas. */
function glowColor(c?: string | null): string | undefined {
  if (!c || !/^#[0-9a-f]{6}$/i.test(c)) return undefined;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.25 ? undefined : c;
}

/**
 * Effet de profil : calque animé posé au-dessus de la carte (et non plus en fond),
 * pour rester visible quel que soit le fond ou la bannière choisis.
 */
export function ProfileEffect({ code, color, once }: { code?: string | null; color?: string | null; once?: string }) {
  if (!code || code === 'none') return null;
  if (SCENES[code]) return <SceneEffect code={code} once={once} />;
  const n = PARTS[code] ?? 0;
  return (
    <div className={`pfx pfx-${code}`} aria-hidden style={glowColor(color) ? ({ '--pfx-c': glowColor(color) } as CSSProperties) : undefined}>
      <span className="pfx-layer" />
      <span className="pfx-layer2" />
      {Array.from({ length: n }, (_, i) => (
        <i key={i} style={{
          '--x': `${(rnd(i, 1) * 100).toFixed(1)}%`,
          '--y': `${(rnd(i, 2) * 100).toFixed(1)}%`,
          '--s': (0.5 + rnd(i, 3)).toFixed(2),
          '--d': `${(-rnd(i, 4) * 10).toFixed(2)}s`,
          '--t': `${(0.7 + rnd(i, 5) * 0.6).toFixed(2)}`,
        } as CSSProperties} />
      ))}
    </div>
  );
}

type Reward = { code: string; name: string; level: number; plus?: boolean; shop?: boolean };

/** Ce que la personne possède déjà : débloqué par son niveau, ou par Zouplin+. */
export function ownedRewards(list: Reward[], me: any): Reward[] {
  const plus = !!(me.plus || me.is_owner);
  const lvl = me.level ?? 1;
  const items: string[] = me.items ?? [];
  return list.filter((f) => (f.shop ? items.includes(f.code) || !!me.is_owner : f.plus ? plus : lvl >= f.level));
}

/** Sélecteur en grille d'aperçus, comme une galerie de photos. N'affiche que ce que l'on possède. */
export function RewardPicker({ kind, list, me, value, onChange }: { kind: 'frame' | 'effect'; list: Reward[]; me: any; value: string; onChange: (code: string) => void }) {
  const owned = ownedRewards(list, me);
  const locked = list.length - owned.length;
  return (
    <div className="reward-picker">
      <div className={`reward-grid ${kind}`}>
        {owned.map((f) => (
          <button type="button" key={f.code} className={`reward-tile${value === f.code ? ' on' : ''}`} onClick={() => onChange(f.code)} aria-pressed={value === f.code} title={f.name}>
            {kind === 'frame' ? (
              <span className="reward-thumb"><Avatar user={{ ...me, frame: f.code }} size={52} /></span>
            ) : (
              <span className="reward-thumb fx">
                <span className="fx-avatar"><Avatar user={me} size={28} /></span>
                <ProfileEffect code={f.code} color={me.accent_color} />
              </span>
            )}
            <small>{f.name}</small>
            {value === f.code && <span className="reward-check"><Ic n="check" /></span>}
          </button>
        ))}
      </div>
      {locked > 0 && <span className="hint">{locked} autre{locked > 1 ? 's' : ''} à débloquer avec les niveaux, Zouplin+ ou la boutique.</span>}
    </div>
  );
}
