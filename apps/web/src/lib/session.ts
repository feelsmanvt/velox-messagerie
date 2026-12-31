import { api, getToken, onAccountPaused, setApiHandlers, setToken } from './api';
import './lock';
import './masked';
import './verify';
import { forgetAccountKeys, loadLocalKeys, clearLocalKeys, onKeyChange } from './crypto';
import { uiConfirm } from './dialog';
import { forgetAccount, rememberAccount, savedAccounts } from './accounts';
import { passkeyAccounts, setPasskeyAccount } from './passkey';
import { connectGateway, disconnectGateway } from './gateway';
import { applySettings, settings, updateSettings } from './settings';
import { cacheUsers, displayName, getUser, setS, useStore } from './store';
import { leaveVoice } from './voice';
import { startActivityReporter } from './activity';
import { startPlaytime } from './playtime';
import { stopPush, syncPush } from './push';
import { borrowedUntil, endBorrow, leftovers } from './borrow';
import { decoyErase } from './decoy';
import { clearOffline, restore, startOffline } from './offline';

type Phase = 'loading' | 'auth' | 'app' | 'unreachable';
let setPhase: (p: Phase) => void = () => {};
export function bindPhase(fn: (p: Phase) => void) {
  setPhase = fn;
}

export async function loadConfig() {
  try {
    const config = await api('/config');
    setS({ config, announcements: config.announcements ?? [], maintenance: config.maintenance });
  } catch {
    setS({ config: { turnstile_site_key: '', features: {} } });
  }
}

export async function boot() {
  setApiHandlers({ unauthorized: (wipe) => { if (useStore.getState().me) void logout(wipe, wipe); }, maintenance: (message) => setS({ maintenance: { enabled: true, message } }) });
  onAccountPaused((p) => setS({ paused: { reason: p.reason ?? '', until: p.until ?? null, contact: p.contact ?? null } }));
  await loadConfig();
  // Ordinateur prêté, navigateur fermé sans se déconnecter : ce qui restait part maintenant.
  if (leftovers() && !getToken()) {
    await clearLocalKeys().catch(() => {});
    endBorrow();
  }
  if (!getToken()) return setPhase('auth');
  try {
    const me = await api('/me');
    if (!borrowedUntil()) rememberAccount(me, getToken()!);
    if (decoyErase) await clearOffline(me.id, true);
    cacheUsers([me]);
    const unlocked = await loadLocalKeys(me.id);
    setS({ me, e2eeLocked: !unlocked, offline: null });
    await startOffline();
    applySettings();
    // Nouveau réglage par défaut (07/12/2026) : contenu des notifications visible. Appliqué une fois.
    if (!(me.settings as any)?.notifDefaultsV2) void updateSettings({ showPreviews: true, notifDefaultsV2: true } as any);
    const notifications = await api('/me/notifications').catch(() => []);
    setS({ notifications });
    connectGateway((wipe) => void logout(wipe, wipe));
    startActivityReporter();
    startPlaytime();
    askOnKeyChange();
    if (settings().desktopNotifications && 'Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission().then(() => syncPush());
    }
    void syncPush();
    setPhase('app');
  } catch (e: any) {
    // Effacement demandé depuis un autre appareil : tout part, puis l'appareil le confirme.
    if (e?.code === 'wipe') return void (await logout(true, true));
    // Session expirée : on retire ce compte de la liste des comptes enregistrés.
    if (e?.status === 401) forgetAccount({ token: getToken() ?? '' });
    // Serveur injoignable : la session est gardée. Zouplin s'ouvre avec ce qui est enregistré sur l'appareil.
    else if (e?.status === 0 || e?.status >= 500) return void (await bootOffline());
    setToken(null);
    setPhase('auth');
  }
}

function askOnKeyChange() {
  onKeyChange(async (list) => uiConfirm(
    `La clé de chiffrement de ${list.map((x) => `${displayName(getUser(x.id))} (${x.print})`).join(', ')} a changé. C'est normal après une réinitialisation de mot de passe. En cas de doute, vérifiez avec cette personne par un autre moyen. Envoyer quand même ?`,
    { ok: 'Envoyer' },
  ));
}

async function bootOffline() {
  if (!(await restore().catch(() => false))) return setPhase('unreachable');
  const me = useStore.getState().me!;
  setS({ e2eeLocked: !(await loadLocalKeys(me.id)) });
  await startOffline();
  applySettings();
  connectGateway((wipe) => void logout(wipe, wipe));
  // Le reste du démarrage attend le retour du réseau.
  const back = () => {
    window.removeEventListener('velox:reconnected', back);
    if (useStore.getState().me?.id !== me.id) return;
    void loadConfig();
    startActivityReporter();
    startPlaytime();
    void syncPush();
  };
  window.addEventListener('velox:reconnected', back);
  setPhase('app');
}

/** Coupe tout ce qui appartient au compte actif, sans fermer sa session côté serveur. */
async function detachCurrent() {
  await stopPush().catch(() => {});
  await leaveVoice();
  disconnectGateway();
  useStore.setState({
    me: null, servers: {}, serverList: [], privateChannels: [], messages: {}, users: {}, presences: {},
    notifications: [], members: {}, flames: {}, route: { view: 'home' }, modal: null, voiceStates: {}, offline: null, savedAt: {}, hasMore: {}, past: {}, threadInfo: {},
  });
  document.getElementById('velox-custom-css')?.remove();
}

/** Passe sur un autre compte enregistré. */
export async function switchAccount(id: number) {
  const acc = savedAccounts().find((a) => a.id === id);
  if (!acc || acc.token === getToken()) return;
  setPhase('loading');
  await detachCurrent();
  setToken(acc.token);
  await boot();
}

/** Ouvre l'écran de connexion pour ajouter un compte ; le compte actif reste enregistré. */
export async function addAccount() {
  await detachCurrent();
  setToken(null);
  setPhase('auth');
}

/** `forget` : compte supprimé, plus rien ne reste sur l'appareil. */
let leaving: Promise<void> | null = null;
/** `wiped` : effacement demandé à distance, à confirmer une fois terminé. */
export function logout(forget = false, wiped = false): Promise<void> {
  // Deux raisons de sortir en même temps (pause, session coupée) : une seule déconnexion.
  return (leaving ??= doLogout(forget, wiped).finally(() => { leaving = null; }));
}

async function doLogout(forget: boolean, wiped: boolean) {
  const borrowed = !!borrowedUntil();
  await stopPush().catch(() => {});
  try {
    if (!wiped) await api('/auth/logout', { method: 'POST' });
  } catch {
    /* session déjà invalide */
  }
  const myId = useStore.getState().me?.id ?? savedAccounts().find((a) => a.token === getToken())?.id;
  await detachCurrent();
  if (myId) {
    forgetAccount({ id: myId });
    if (forget) setPasskeyAccount(myId, false);
    // Clé d'accès sur cet appareil : l'empreinte suffira pour revenir et relire ses messages privés.
    await forgetAccountKeys(myId, passkeyAccounts().includes(myId));
    await clearOffline(myId, true);
  }
  forgetAccount({ token: getToken() ?? '' });
  if (wiped) await api('/auth/wiped', { method: 'POST' }).catch(() => {});
  setToken(null);
  if (borrowed) endBorrow();
  // Plus aucun compte enregistré : on efface toutes les clés de l'appareil.
  const others = savedAccounts();
  if (!others.length) {
    await clearLocalKeys(passkeyAccounts());
    return setPhase('auth');
  }
  // Sinon on bascule sur le compte suivant.
  setPhase('loading');
  setToken(others[0].token);
  await boot();
}
