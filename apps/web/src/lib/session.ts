import { api, getToken, setApiHandlers, setToken } from './api';
import { forgetAccountKeys, loadLocalKeys, clearLocalKeys, onKeyChange } from './crypto';
import { uiConfirm } from './dialog';
import { forgetAccount, rememberAccount, savedAccounts } from './accounts';
import { connectGateway, disconnectGateway } from './gateway';
import { applySettings, settings, updateSettings } from './settings';
import { cacheUsers, displayName, getUser, setS, useStore } from './store';
import { leaveVoice } from './voice';
import { startActivityReporter } from './activity';
import { stopPush, syncPush } from './push';

type Phase = 'loading' | 'auth' | 'app';
let setPhase: (p: Phase) => void = () => {};
export function bindPhase(fn: (p: Phase) => void) {
  setPhase = fn;
}

export async function loadConfig() {
  try {
    const config = await api('/config');
    setS({ config, announcements: config.announcements ?? [], maintenance: config.maintenance });
  } catch {
    setS({ config: { turnstile_site_key: '', initialized: true, features: {} } });
  }
}

export async function boot() {
  setApiHandlers({ unauthorized: () => { if (useStore.getState().me) void logout(); }, maintenance: (message) => setS({ maintenance: { enabled: true, message } }) });
  await loadConfig();
  if (!getToken()) return setPhase('auth');
  try {
    const me = await api('/me');
    rememberAccount(me, getToken()!);
    cacheUsers([me]);
    const unlocked = await loadLocalKeys(me.id);
    setS({ me, e2eeLocked: !unlocked });
    applySettings();
    // Nouveau réglage par défaut (07/12/2026) : contenu des notifications visible. Appliqué une fois.
    if (!(me.settings as any)?.notifDefaultsV2) void updateSettings({ showPreviews: true, notifDefaultsV2: true } as any);
    const notifications = await api('/me/notifications').catch(() => []);
    setS({ notifications });
    connectGateway(() => void logout());
    startActivityReporter();
    onKeyChange(async (list) => uiConfirm(
      `La clé de chiffrement de ${list.map((x) => `${displayName(getUser(x.id))} (${x.print})`).join(', ')} a changé. C'est normal après une réinitialisation de mot de passe. En cas de doute, vérifiez avec cette personne par un autre moyen. Envoyer quand même ?`,
      { ok: 'Envoyer' },
    ));
    if (settings().desktopNotifications && 'Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission().then(() => syncPush());
    }
    void syncPush();
    setPhase('app');
  } catch (e: any) {
    // Session expirée : on retire ce compte de la liste des comptes enregistrés.
    if (e?.status === 401) forgetAccount({ token: getToken() ?? '' });
    setToken(null);
    setPhase('auth');
  }
}

/** Coupe tout ce qui appartient au compte actif, sans fermer sa session côté serveur. */
async function detachCurrent() {
  await stopPush().catch(() => {});
  await leaveVoice();
  disconnectGateway();
  useStore.setState({
    me: null, servers: {}, serverList: [], privateChannels: [], messages: {}, users: {}, presences: {},
    notifications: [], members: {}, flames: {}, route: { view: 'home' }, modal: null, voiceStates: {},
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

export async function logout() {
  await stopPush().catch(() => {});
  try {
    await api('/auth/logout', { method: 'POST' });
  } catch {
    /* session déjà invalide */
  }
  const myId = useStore.getState().me?.id;
  await detachCurrent();
  if (myId) {
    forgetAccount({ id: myId });
    await forgetAccountKeys(myId);
  }
  forgetAccount({ token: getToken() ?? '' });
  setToken(null);
  // Plus aucun compte enregistré : on efface toutes les clés de l'appareil.
  const others = savedAccounts();
  if (!others.length) {
    await clearLocalKeys();
    return setPhase('auth');
  }
  // Sinon on bascule sur le compte suivant.
  setPhase('loading');
  setToken(others[0].token);
  await boot();
}
