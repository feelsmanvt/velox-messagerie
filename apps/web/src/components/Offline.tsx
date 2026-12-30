// Lecture hors ligne : bandeau dans une conversation et réglages (Paramètres → Mes données).
import { useEffect, useState } from 'react';
import { uiConfirm } from '../lib/dialog';
import { cancelQueued, clearOffline, imagesSupported, offlinePrefs, offlineUsage, setOfflinePrefs } from '../lib/offline';
import { S, toast, useStore, type Message } from '../lib/store';
import { Ic } from './Icon';
import { fmtBytes, Toggle } from './ui';
import { loc, f } from '../lib/i18n';

const clock = (at: number) => {
  const d = new Date(at);
  const t = d.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? f('à {0}', t) : f('le {0} à {1}', d.toLocaleDateString(loc(), { day: 'numeric', month: 'long' }), t);
};

export function OfflineBar({ channelId }: { channelId: number }) {
  const off = useStore((s) => s.offline);
  const at = useStore((s) => s.savedAt[channelId]);
  if (!off) return null;
  return (
    <div className="offline-bar" role="status">
      <Ic n="wifiOff" />
      <span><b>Hors ligne</b><small>Messages enregistrés {clock(at ?? off.at)}</small></span>
    </div>
  );
}

export function QueuedNote({ m }: { m: Message }) {
  return <small className="queued-note"><Ic n="clock" /> En attente du réseau · <button className="link-btn" onClick={() => void cancelQueued(m)}>Annuler</button></small>;
}

export function OfflineSettings() {
  const [p, setP] = useState(offlinePrefs());
  const [use, setUse] = useState<{ bytes: number; channels: number; at: number } | null>(null);
  const refresh = () => void offlineUsage().then(setUse).catch(() => setUse({ bytes: 0, channels: 0, at: 0 }));
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, []);
  const save = async (n: typeof p) => {
    setP(n);
    await setOfflinePrefs(n);
    refresh();
  };
  return (
    <>
      <h4>Lecture hors ligne</h4>
      <Toggle checked={p.on} onChange={(on) => void save({ ...p, on })} label="Garder mes derniers messages sur cet appareil" hint="Les 100 derniers messages de vos 30 conversations les plus récentes." />
      {p.on && imagesSupported() && <Toggle checked={p.images} onChange={(images) => void save({ ...p, images })} label="Garder aussi les images" hint="Seulement en Wi-Fi, 200 Mo au maximum." />}
      <div className="card offline-use">
        <Ic n="hardDrive" />
        <span><b>{use ? (use.bytes ? `${fmtBytes(use.bytes)} utilisés sur cet appareil` : 'Rien n’est gardé sur cet appareil') : 'Calcul…'}</b>
          {!!use?.channels && <small className="muted">{use.channels} conversation{use.channels > 1 ? 's' : ''} · mis à jour {clock(use.at)}</small>}</span>
        <button disabled={!use?.bytes} onClick={async () => {
          if (!(await uiConfirm('Effacer les messages gardés sur cet appareil ? Ils restent disponibles en ligne.', { danger: true, ok: 'Effacer' }))) return;
          await clearOffline(S().me!.id);
          refresh();
          toast('Messages effacés de cet appareil');
        }}>Tout effacer</button>
      </div>
      <div className="info-box"><Ic n="lock" /><span><b>Vos messages privés restent chiffrés</b><small className="muted">Ils sont enregistrés chiffrés et s'ouvrent avec votre clé. Tout est effacé quand vous vous déconnectez.</small></span></div>
    </>
  );
}
