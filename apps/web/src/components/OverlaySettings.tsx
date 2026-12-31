// Paramètres → Voix & vidéo : affichage en jeu.
import { OVERLAY_SIZES, setOverlay, useOverlay, type Corner } from '../lib/overlay';
import { setGameReply, useGameReply } from '../lib/gameReply';
import { keysOf } from '../lib/shortcuts';
import { Keys } from './Shortcuts';
import { hue, Toggle } from './ui';

const CORNERS: [Corner, string][] = [['top-left', 'En haut à gauche'], ['top-right', 'En haut à droite'], ['bottom-left', 'En bas à gauche'], ['bottom-right', 'En bas à droite']];

export function OverlaySettings() {
  const o = useOverlay();
  const reply = useGameReply();
  const demo = [{ n: 'Camille', on: false }, { n: 'Lina', on: true }, { n: 'Noé', on: false }].filter((p) => !o.talkingOnly || p.on);
  const s = OVERLAY_SIZES[o.size] * 0.7;
  return (
    <>
      <h3>Affichage en jeu</h3>
      <p className="hint">Une petite fenêtre montre qui parle au-dessus de votre jeu.</p>
      <Toggle checked={o.on} onChange={(on) => setOverlay({ on })} label="Afficher qui parle au-dessus du jeu" hint="Seulement pendant un appel, quand Zouplin n'est pas au premier plan. Les clics passent au travers." />
      {o.on && o.old && <p className="hint" role="alert">Cette option demande la prochaine version de l'application PC.</p>}
      <div className="overlay-set">
        <div>Position
          <div className="overlay-pos" role="radiogroup" aria-label="Position">
            {CORNERS.map(([c, l]) => <button key={c} role="radio" aria-checked={o.corner === c} aria-label={l} title={l} className={`${c} ${o.corner === c ? 'on' : ''}`} onClick={() => setOverlay({ corner: c })} />)}
          </div>
        </div>
        <div>Aperçu
          <div className={`overlay-demo ${o.corner}`} aria-hidden="true">
            <div>{demo.map((p, i) => <span key={p.n} className={p.on ? 'on' : ''}><i style={{ width: s, height: s, fontSize: s * 0.38, background: `hsl(${hue(i + 3)} 55% 42%)` }}>{p.n.slice(0, 2).toUpperCase()}</i><b style={{ fontSize: s * 0.44 }}>{p.n}</b></span>)}</div>
          </div>
        </div>
      </div>
      <label>Taille
        <select value={o.size} onChange={(e) => setOverlay({ size: e.target.value as any })}><option value="small">Petite</option><option value="medium">Moyenne</option><option value="large">Grande</option></select>
      </label>
      <Toggle checked={o.talkingOnly} onChange={(talkingOnly) => setOverlay({ talkingOnly })} label="Seulement les personnes qui parlent" />
      <Toggle checked={reply.on} onChange={setGameReply} label="Répondre depuis le jeu" hint="Un message privé ou une mention s'affiche 10 secondes pendant une partie. Rien ne s'affiche pendant un partage d'écran, ni si l'aperçu des messages est coupé." />
      {reply.on && <div className="row"><Keys combo={keysOf('reply')} /><small className="hint">pour écrire la réponse, puis Entrée pour envoyer.</small></div>}
      {reply.on && reply.old && <p className="hint" role="alert">Cette option demande la prochaine version de l'application PC.</p>}
      <p className="hint"><b>Le jeu doit être en fenêtré ou en « plein écran fenêtré ».</b> Zouplin pose une fenêtre par-dessus et ne touche pas au jeu. En plein écran exclusif, elle ne se voit pas.</p>
    </>
  );
}
