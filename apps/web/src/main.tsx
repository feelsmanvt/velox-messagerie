import { Component, StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import Authorize, { isAuthorizePage } from './components/Authorize';
import { CardPage } from './components/CardView';
import { DiscordLinkPage, isDiscordPage } from './components/DiscordLink';
import { isSecurityPage, SecurityPage } from './components/Security';
import ServerPages from './components/ServerPages';
import { cardPageCode } from './lib/card';
import { getToken } from './lib/api';
import { onLanguage } from './lib/i18n';
import { serverPage } from './lib/join';
import { catchReferral } from './lib/social';
import { installConsoleCapture } from './lib/devtools';
import { applyDiscordPresence } from './lib/settings';
import { startBubble } from './lib/phone';
import { startShortcuts } from './lib/shortcuts';
import { startKeyNav } from './lib/keynav';
import IdeasPage, { isIdeasPage } from './components/Ideas';
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './styles.css';

installConsoleCapture();
// Lien de parrainage /parrain/<code> : gardé le temps de l'inscription.
catchReferral(!!getToken());
// Application Windows : présence Discord coupée tout de suite si l'utilisateur l'a désactivée.
applyDiscordPresence();
startShortcuts();
startKeyNav();
startBubble();
// Certains WebView (app PC) se déclarent « sans survol » même avec une souris : on détecte la vraie souris.
const pointerKind = (e: PointerEvent) => document.documentElement.classList.toggle('mouse', e.pointerType === 'mouse');
window.addEventListener('pointermove', pointerKind, { passive: true });
window.addEventListener('pointerdown', pointerKind, { passive: true });
/** Dernier garde-fou : une erreur d'affichage non rattrapée ailleurs ne laisse jamais un écran vide
 *  (ou le seul fond d'écran) ; on propose de recharger l'application. */
class AppCrash extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error("Erreur d'affichage de l'application", error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="app-crash" role="alert">
        <b>Zouplin a rencontré une erreur d'affichage.</b>
        <small>{this.state.error.message}</small>
        <div className="row">
          <button onClick={() => this.setState({ error: null })}>Réessayer</button>
          <button className="primary" onClick={() => location.reload()}>Recharger</button>
        </div>
      </div>
    );
  }
}

/** Page demandée, refaite quand la langue change : les dates et les textes composés suivent. */
function Page() {
  const [, redraw] = useState(0);
  useEffect(() => onLanguage(() => redraw((n) => n + 1)), []);
  return isAuthorizePage() ? <Authorize /> : isIdeasPage() ? <IdeasPage /> : isSecurityPage() ? <SecurityPage /> : isDiscordPage() ? <DiscordLinkPage /> : cardPageCode() ? <CardPage /> : serverPage() !== null ? <ServerPages /> : <App />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppCrash>
      <Page />
    </AppCrash>
  </StrictMode>,
);
