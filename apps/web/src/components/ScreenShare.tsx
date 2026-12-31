// Fenêtre « Partager votre écran » : propre à Zouplin, avant la liste du système.
// On y choisit le type de source (application, écran entier, onglet), le mode (fluide, net ou
// personnalisé : résolution et images par seconde) et le partage du son. Pendant un partage, la
// même fenêtre règle la qualité en direct et permet d'arrêter.
import { useState } from 'react';
import { Ic, type IconName } from './Icon';
import { Modal, Toggle } from './ui';
import { screenLimits, startScreen, stopScreen, updateScreen, useVoice, type ScreenOptions } from '../lib/voice';

type Mode = 'fluid' | 'sharp' | 'custom';
const KEY = 'velox.screenShare';

const isDesktopApp = () => !!(window as unknown as { __TAURI__?: unknown }).__TAURI__;

const SURFACES: { id: ScreenOptions['surface']; label: string; icon: IconName; hint: string }[] = [
  { id: 'window', label: 'Applications', icon: 'appWindow', hint: 'Une seule fenêtre : jeu, navigateur, lecteur' },
  { id: 'monitor', label: 'Écran entier', icon: 'screen', hint: 'Tout ce qui est affiché, son du PC compris' },
  { id: 'browser', label: 'Onglet', icon: 'globe', hint: "Un onglet du navigateur, avec son son" },
];

const MODES: { id: Mode; label: string; hint: string; icon: IconName }[] = [
  { id: 'fluid', label: 'Fluide', hint: 'Jeux et vidéos', icon: 'game' },
  { id: 'sharp', label: 'Net', hint: 'Texte et code', icon: 'textSize' },
  { id: 'custom', label: 'Personnalisé', hint: 'Résolution et images/s', icon: 'settings' },
];

const HEIGHTS = [720, 1080, 1440, 0];
const FPS: ScreenOptions['fps'][] = [15, 30, 60];

type Saved = { surface: ScreenOptions['surface']; mode: Mode; height: number; fps: ScreenOptions['fps']; audio: boolean };

function load(): Saved {
  const d: Saved = { surface: 'monitor', mode: 'fluid', height: 1080, fps: 60, audio: true };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return d;
  }
}

/** Réglages effectifs d'un mode, dans les limites du compte. */
function resolve(s: Saved): ScreenOptions {
  const lim = screenLimits();
  const cap = (h: number) => (lim.maxHeight && (!h || h > lim.maxHeight) ? lim.maxHeight : h);
  const capF = (f: ScreenOptions['fps']) => (f > lim.maxFps ? (lim.maxFps as ScreenOptions['fps']) : f);
  if (s.mode === 'fluid') return { surface: s.surface, height: cap(1080), fps: capF(60), hint: 'motion', audio: s.audio };
  if (s.mode === 'sharp') return { surface: s.surface, height: cap(0), fps: 15, hint: 'detail', audio: s.audio };
  return { surface: s.surface, height: cap(s.height), fps: capF(s.fps), hint: s.fps >= 30 ? 'motion' : 'detail', audio: s.audio };
}

const heightLabel = (h: number) => (h ? `${h}p` : 'Source');

export function ScreenSharePicker() {
  const open = useVoice((v) => v.screenPicker);
  const live = useVoice((v) => !!v.screenStream);
  if (!open) return null;
  return <Picker live={live} />;
}

function Picker({ live }: { live: boolean }) {
  const [s, setS] = useState<Saved>(load);
  const [busy, setBusy] = useState(false);
  const lim = screenLimits();
  const close = () => useVoice.setState({ screenPicker: false });
  const set = (p: Partial<Saved>) => {
    const next = { ...s, ...p };
    setS(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  };
  const eff = resolve(s);
  const surfaces = SURFACES.filter((x) => x.id !== 'browser' || !isDesktopApp());

  const go = async () => {
    setBusy(true);
    if (live) {
      await updateScreen(eff);
      close();
    } else {
      close();
      await startScreen(eff);
    }
    setBusy(false);
  };

  return (
    <Modal
      title={live ? 'Réglages du partage' : 'Partager votre écran'}
      onClose={close}
      footer={
        <>
          {live ? (
            <button className="danger" onClick={() => { stopScreen(); close(); }}><Ic n="screenOff" /> Arrêter le partage</button>
          ) : (
            <button onClick={close}>Annuler</button>
          )}
          <button className="primary" disabled={busy} onClick={() => void go()}>
            <Ic n={live ? 'check' : 'screen'} /> {live ? 'Appliquer' : 'Choisir la source'}
          </button>
        </>
      }
    >
      <div className="share-pick">
        {!live && (
          <>
            <div className="share-label">Source</div>
            <div className="share-seg" role="tablist">
              {surfaces.map((x) => (
                <button key={x.id} role="tab" aria-selected={s.surface === x.id} className={s.surface === x.id ? 'active' : ''} onClick={() => set({ surface: x.id })}>
                  <Ic n={x.icon} /> <span>{x.label}</span>
                </button>
              ))}
            </div>
            <p className="hint">{surfaces.find((x) => x.id === s.surface)?.hint}</p>
          </>
        )}

        <div className="share-label">Mode de partage</div>
        <div className="share-modes">
          {MODES.map((m) => (
            <button key={m.id} className={`share-mode ${s.mode === m.id ? 'active' : ''}`} onClick={() => set({ mode: m.id })}>
              <Ic n={m.icon} />
              <b>{m.label}</b>
              <small>{m.hint}</small>
            </button>
          ))}
        </div>

        {s.mode === 'custom' && (
          <div className="share-custom">
            <div className="share-row">
              <span>Résolution</span>
              <div className="share-chips">
                {HEIGHTS.map((h) => {
                  const locked = !!lim.maxHeight && (!h || h > lim.maxHeight);
                  return (
                    <button key={h} disabled={locked} className={s.height === h ? 'active' : ''} onClick={() => set({ height: h })} title={locked ? 'Réservé à Zouplin+' : undefined}>
                      {locked && <Ic n="lock" />} {heightLabel(h)}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="share-row">
              <span>Images par seconde</span>
              <div className="share-chips">
                {FPS.map((f) => {
                  const locked = f > lim.maxFps;
                  return (
                    <button key={f} disabled={locked} className={s.fps === f ? 'active' : ''} onClick={() => set({ fps: f })} title={locked ? 'Réservé à Zouplin+' : undefined}>
                      {locked && <Ic n="lock" />} {f}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        <div className="share-summary">
          <Ic n="info" />
          <span>
            {heightLabel(eff.height)} · {eff.fps} images/s{!lim.plus && ' · 1080p, 1440p et 60 images/s avec Zouplin+'}
          </span>
        </div>

        {!live && (
          <>
            <Toggle checked={s.audio} onChange={(audio) => set({ audio })} label="Partager le son" hint="Musique, vidéo ou jeu entendus par les autres (écran entier ou onglet)" />
            <p className="hint share-next"><Ic n="right" /> La liste de votre système s'ouvre ensuite pour désigner {s.surface === 'window' ? 'la fenêtre' : s.surface === 'browser' ? "l'onglet" : "l'écran"} exact{s.surface === 'window' ? 'e' : ''}.</p>
          </>
        )}
      </div>
    </Modal>
  );
}
