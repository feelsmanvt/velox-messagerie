// Accessibilité : couleurs adaptées, formes en plus des couleurs, signal visuel.
import { calm, flashSettings, tryFlash, useFlash, type FlashSettings } from '../lib/flash';
import { updateSettings, useSettings } from '../lib/settings';
import { Ic } from './Icon';
import { Toggle } from './ui';

export function ColorAssist() {
  const s = useSettings();
  return (
    <>
      <h4>Couleurs</h4>
      <div className="vx-two">
        <label>Adapter les couleurs<select value={s.colorVision ?? ''} onChange={(e) => void updateSettings({ colorVision: e.target.value as '' })}>
          <option value="">Non</option><option value="deutan">Rouge et vert (deutéranopie)</option><option value="protan">Rouge et vert (protanopie)</option><option value="tritan">Bleu et jaune (tritanopie)</option></select></label>
        <label>Intensité<select value={s.colorLevel ?? 'normal'} disabled={!s.colorVision} onChange={(e) => void updateSettings({ colorLevel: e.target.value as 'normal' })}><option value="normal">Normale</option><option value="strong">Forte</option></select></label>
      </div>
      <Toggle checked={!!s.colorShapes} onChange={(v) => void updateSettings({ colorShapes: v })} label="Ajouter des formes" hint="Une forme différente en plus de chaque couleur." />
      <div className="shape-list" data-shapes={!!s.colorShapes}>
        <div><b>Statuts</b>{[['online', 'En ligne'], ['idle', 'Absent'], ['dnd', 'Ne pas déranger'], ['offline', 'Hors ligne']].map(([k, l]) => <span key={k}><i className={`presence-dot static ${k}`} />{l}</span>)}</div>
        <div><b>Messages</b><span className="ok"><Ic n="check" />Réussi</span><span className="warn"><Ic n="alert" />Attention</span><span className="bad"><Ic n="x" />Erreur</span></div>
      </div>
      <Toggle checked={!!s.roleNames} onChange={(v) => void updateSettings({ roleNames: v })} label="Afficher le nom du rôle à côté du pseudo" hint="Les couleurs des rôles restent celles du serveur." />
    </>
  );
}

const COLORS: [string, string][] = [['#ffffff', 'Blanc'], ['#ffd84d', 'Jaune'], ['#4da3ff', 'Bleu'], ['#ff8a1f', 'Orange']];
export function FlashAssist() {
  useSettings();
  const f = flashSettings();
  const set = (p: Partial<FlashSettings>) => void updateSettings({ flash: { ...f, ...p } });
  return (
    <>
      <h4>Signal visuel</h4>
      <Toggle checked={f.on} onChange={(on) => set({ on })} label="Éclairer l'écran" hint="Un cadre lumineux apparaît doucement autour de Zouplin." />
      {f.on && <>
        <Toggle checked={f.calls} onChange={(calls) => set({ calls })} label="Appels" hint="Jusqu'à la réponse" />
        <Toggle checked={f.mentions} onChange={(mentions) => set({ mentions })} label="Mentions et réponses" hint="Une fois" />
        <Toggle checked={f.dms} onChange={(dms) => set({ dms })} label="Messages privés" hint="Une fois" />
        <label>Couleur<select value={f.color} onChange={(e) => set({ color: e.target.value })}>{COLORS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {matchMedia('(pointer: coarse)').matches && <Toggle checked={f.torch} onChange={(torch) => set({ torch })} label="Lumière de l'appareil photo" hint="Seulement quand Zouplin est ouvert. Demande l'accès à la caméra ; aucune image n'est gardée." />}
        <button onClick={tryFlash}><Ic n="eye" /> Aperçu du signal</button>
      </>}
      <small className="hint">Une lueur lente, jamais plus d'une fois par seconde, pour ne pas gêner les personnes sensibles aux flashs. Suit « Réduire les animations ».</small>
    </>
  );
}

/** Cadre lumineux, au-dessus de tout et sans gêner les clics. */
export function FlashFrame() {
  const { n } = useFlash();
  if (!n) return null;
  return <div key={calm() ? 'fixe' : n} className={`flash-frame ${calm() ? 'still' : ''}`} style={{ '--flash': flashSettings().color } as React.CSSProperties} aria-hidden="true" />;
}
