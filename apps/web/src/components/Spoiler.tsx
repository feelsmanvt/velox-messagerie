// Image ou vidéo envoyée « en spoiler » : floutée jusqu'à ce qu'on appuie dessus.
import { useState, type ReactNode } from 'react';
import { Ic } from './Icon';

export function SpoilerImage({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  if (!hidden) return <>{children}</>;
  return (
    <div className={`media-spoiler ${shown ? 'shown' : ''}`}>
      {/* Caché : ni clic, ni lecteur d'écran, ni tabulation vers le contenu. */}
      <div className="media-spoiler-in" inert={!shown}>{children}</div>
      {shown ? (
        <button type="button" className="media-spoiler-hide" onClick={() => setShown(false)}><Ic n="eyeOff" /> Cacher</button>
      ) : (
        <button type="button" className="media-spoiler-cover" onClick={() => setShown(true)}><span><Ic n="eye" /> Spoiler : appuyer pour voir</span></button>
      )}
    </div>
  );
}
