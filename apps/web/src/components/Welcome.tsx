// Première connexion après une inscription : choix de l'apparence, avec aperçu immédiat.
import { useState } from 'react';
import { THEMES, updateSettings, useSettings } from '../lib/settings';
import { Ic } from './Icon';

const KEY = 'velox.bienvenue';
/** Posé à l'inscription, relu une fois l'application ouverte. */
export const askAppearance = () => sessionStorage.setItem(KEY, '1');

export default function Welcome() {
  const [open, setOpen] = useState(() => sessionStorage.getItem(KEY) === '1');
  const s = useSettings();
  if (!open) return null;
  const done = () => {
    sessionStorage.removeItem(KEY);
    setOpen(false);
  };
  return (
    <div className="modal-backdrop welcome-backdrop">
      <div className="modal wide welcome-modal" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
        <div className="modal-head"><h2 id="welcome-title">Choisissez votre apparence</h2></div>
        <div className="modal-body">
          <p>L'interface change dès que vous cliquez sur un thème.</p>
          <div className="welcome-themes">
            {Object.entries(THEMES).map(([name, t]) => (
              <button
                key={name}
                className={'welcome-theme' + (s.theme === name ? ' active' : '')}
                aria-pressed={s.theme === name}
                onClick={() => void updateSettings({ theme: name })}
              >
                <span className="wt-preview" style={{ background: t.bg }} aria-hidden="true">
                  <span className="wt-side" style={{ background: t.bg2 }}>
                    <i style={{ background: t.accent }} /><i style={{ background: t.muted }} /><i style={{ background: t.muted }} />
                  </span>
                  <span className="wt-chat">
                    <i style={{ background: t.bg3 }} /><i className="own" style={{ background: t.accent }} /><i style={{ background: t.bg3 }} />
                  </span>
                </span>
                <span className="wt-name">{s.theme === name && <Ic n="check" />} <span translate="no">{name}</span></span>
              </button>
            ))}
          </div>
          <p className="hint">Vous pourrez changer à tout moment dans Paramètres, onglet Apparence.</p>
        </div>
        <div className="modal-foot"><button className="primary" autoFocus onClick={done}>Continuer</button></div>
      </div>
    </div>
  );
}
