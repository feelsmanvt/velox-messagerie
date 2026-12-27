import { useEffect, useState } from 'react';
import Auth, { UnlockKeys } from './components/Auth';
import { PausedPage } from './components/Security';
import Shell from './components/Shell';
import ShareSheet from './components/ShareSheet';
import UpdatePrompt from './components/UpdatePrompt';
import Welcome from './components/Welcome';
import { Spinner } from './components/ui';
import { api } from './lib/api';
import { bindPhase, boot } from './lib/session';
import { settings, updateSettings } from './lib/settings';
import { setS, useStore } from './lib/store';
import { confirmInterface } from './lib/update';

export default function App() {
  const [phase, setPhase] = useState<'loading' | 'auth' | 'app' | 'unreachable'>('loading');
  const e2eeLocked = useStore((s) => s.e2eeLocked);
  const maintenance = useStore((s) => s.maintenance);
  const me = useStore((s) => s.me);
  const paused = useStore((s) => s.paused);

  useEffect(() => {
    bindPhase(setPhase);
    void boot();
  }, []);

  useEffect(() => {
    if (phase !== 'loading') confirmInterface();
  }, [phase]);

  // Mode confidentialité : Ctrl+Maj+P masque instantanément les contenus sensibles.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        void updateSettings({ privacyMode: !settings().privacyMode });
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  if (paused) return <PausedPage />;
  if (phase === 'loading')
    return (
      <div className="splash">
        <img src="/logo.svg" width={64} height={64} alt="" />
        <Spinner />
      </div>
    );
  if (phase === 'unreachable') return <Unreachable />;
  if (phase === 'auth') return <Auth onAuthed={() => void boot()} />;
  if (maintenance?.enabled && !me?.is_owner) return <Maintenance message={maintenance.message} />;
  return (
    <>
      <Shell />
      <Welcome />
      <ShareSheet />
      <UpdatePrompt />
      {e2eeLocked && <UnlockKeys onDone={() => setS({ e2eeLocked: false })} />}
    </>
  );
}

/** Pas de réseau et rien de gardé sur l'appareil : on réessaie, sans déconnecter la personne. */
function Unreachable() {
  useEffect(() => {
    const again = () => void boot();
    const t = setInterval(again, 10000);
    window.addEventListener('online', again);
    return () => { clearInterval(t); window.removeEventListener('online', again); };
  }, []);
  return (
    <div className="splash">
      <img src="/logo.svg" width={64} height={64} alt="" />
      <h1>VELOX est injoignable</h1>
      <p>Vérifiez votre connexion. Vous restez connecté à votre compte.</p>
      <button className="primary" onClick={() => void boot()}>Réessayer</button>
    </div>
  );
}

function Maintenance({ message }: { message: string }) {
  useEffect(() => {
    const t = setInterval(async () => {
      const c = await api('/config').catch(() => null);
      if (c && !c.maintenance.enabled) {
        setS({ maintenance: c.maintenance });
        location.reload();
      }
    }, 15000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="splash maintenance">
      <div className="maint-icon">🛠️</div>
      <h1>Maintenance en cours</h1>
      <p>{message || 'VELOX revient très vite. Merci de votre patience !'}</p>
      <Spinner />
    </div>
  );
}
