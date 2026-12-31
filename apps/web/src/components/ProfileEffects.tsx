import { useState, type CSSProperties } from 'react';
import { api } from '../lib/api';
import { f as tr, t } from '../lib/i18n';
import { S, setS, toast, useStore } from '../lib/store';
import { uiConfirm } from '../lib/dialog';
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

type Reward = { code: string; name: string; level: number; shop?: boolean };

/** Ce que la personne possède déjà : ouvert à son niveau, ou obtenu (boutique, quêtes). */
export function ownedRewards(list: Reward[], me: any): Reward[] {
  const items: string[] = me.items ?? [];
  return list.filter((f) => (f.shop ? items.includes(f.code) || !!me.is_owner : (me.level ?? 1) >= f.level));
}

function EffectThumb({ code, me }: { code: string; me: any }) {
  return (
    <span className="reward-thumb fx">
      <span className="fx-avatar"><Avatar user={me} size={28} /></span>
      <ProfileEffect code={code} color={me.accent_color} />
    </span>
  );
}

/** Prend un effet avec une quête finie, après confirmation : le choix est définitif. */
export async function chooseEffect(f: Reward) {
  if (!(await uiConfirm(tr('Prendre « {0} » ? Cet effet restera à vous pour toujours.', t(f.name)), { danger: false }))) return false;
  try {
    const u = await api('/me/quests/effect', { body: { code: f.code } });
    setS({ me: { ...S().me!, ...u } });
    toast('Effet ajouté : portez-le dans Mon profil');
    return true;
  } catch (e: any) {
    toast(e.message, 'error');
    return false;
  }
}

/** Effets de profil : ceux que l'on a se portent, les autres se choisissent avec une quête finie. */
export function EffectGrid({ list, value, onWear }: { list: Reward[]; value?: string; onWear?: (code: string) => void }) {
  const me = useStore((s) => s.me)! as any;
  const [busy, setBusy] = useState(false);
  const owned = ownedRewards(list, me);
  const choose = async (f: Reward) => {
    setBusy(true);
    if (await chooseEffect(f)) onWear?.(f.code);
    setBusy(false);
  };
  return (
    <div className="reward-grid effect choose">
      {list.map((f) => {
        const mine = owned.includes(f);
        const on = mine && value === f.code;
        const label = on ? 'Porté' : mine ? 'Porter' : 'Choisir';
        return (
          <div key={f.code} className={`reward-tile${on ? ' on' : ''}`}>
            <EffectThumb code={f.code} me={me} />
            <b>{f.name}</b>
            <button type="button" className={!mine && me.effects_left > 0 ? 'primary' : ''} disabled={busy || (!mine && !me.effects_left)} aria-pressed={mine ? on : undefined}
              title={!mine && !me.effects_left ? 'Finissez une quête pour choisir un effet' : undefined} aria-label={`${t(label)} : ${t(f.name)}`}
              onClick={() => (mine ? onWear?.(f.code) : void choose(f))}>{on && <Ic n="check" />} {label}</button>
          </div>
        );
      })}
    </div>
  );
}

/** Sélecteur en grille d'aperçus : les cadres obtenus, ou tous les effets avec « Porter » et « Choisir ». */
export function RewardPicker({ kind, list, me, value, onChange }: { kind: 'frame' | 'effect'; list: Reward[]; me: any; value: string; onChange: (code: string) => void }) {
  const owned = ownedRewards(list, me);
  const locked = list.length - owned.length;
  if (kind === 'effect') {
    return (
      <div className="reward-picker">
        <div className="row"><span className="hint grow">Chaque quête de la semaine terminée vous offre un effet, celui que vous voulez.</span>
          {locked > 0 && <span className="vx-tag">{me.effects_left ? `${me.effects_left} effet${me.effects_left > 1 ? 's' : ''} à choisir` : 'Aucun effet à choisir'}</span>}</div>
        <EffectGrid list={[...owned, ...list.filter((f) => !owned.includes(f))]} value={value} onWear={onChange} />
      </div>
    );
  }
  return (
    <div className="reward-picker">
      <div className="reward-grid frame">
        {owned.map((f) => (
          <button type="button" key={f.code} className={`reward-tile${value === f.code ? ' on' : ''}`} onClick={() => onChange(f.code)} aria-pressed={value === f.code} title={f.name}>
            <span className="reward-thumb"><Avatar user={{ ...me, frame: f.code }} size={52} /></span>
            <small>{f.name}</small>
            {value === f.code && <span className="reward-check"><Ic n="check" /></span>}
          </button>
        ))}
      </div>
      {locked > 0 && <span className="hint">{locked} autre{locked > 1 ? 's' : ''} à débloquer avec les niveaux ou la boutique.</span>}
    </div>
  );
}
