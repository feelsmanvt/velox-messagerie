// Écrans de mise à jour : nouvelle interface (simple rechargement) et, plus rarement, nouvelle
// version de l'application PC ou Android. Sous la version minimale, la mise à jour est obligatoire.
import { useEffect, useRef, useState } from 'react';
import { api, clientKind } from '../lib/api';
import { openExternal } from '../lib/external';
import { S, setS, toast, useStore } from '../lib/store';
import { buildLabel, installDesktop, interfaceReady, newsUrl, reloadInterface, resumeAfterUpdate, useUpdate } from '../lib/update';
import { useVoice } from '../lib/voice';
import { Ic } from './Icon';

/** Compare deux versions « 1.2.3 » : négatif si a < b, 0 si égales, positif si a > b. */
/** Application de bureau : Windows ou Linux (même interface, installateurs différents). */
function desktopPlatform(): 'windows' | 'linux' {
  return /linux/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent) ? 'linux' : 'windows';
}

export function cmpVersion(a: string, b: string): number {
  const pa = a.split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

async function installedVersion(): Promise<string | null> {
  const w = window as any;
  try {
    if (w.VeloxAndroid?.version) return String(w.VeloxAndroid.version());
    if (w.__TAURI__?.app?.getVersion) return String(await w.__TAURI__.app.getVersion());
    if (w.__TAURI_INTERNALS__?.invoke) return String(await w.__TAURI_INTERNALS__.invoke('plugin:app|version'));
  } catch {
    /* version inconnue : pas de proposition */
  }
  return null;
}

function openDownload(url: string) {
  const w = window as any;
  if (w.VeloxAndroid?.openUrl) return w.VeloxAndroid.openUrl(url);
  if (w.__TAURI__?.opener?.openUrl) return void w.__TAURI__.opener.openUrl(url);
  // Android plus ancien : la navigation vers le fichier est confiée au navigateur du téléphone.
  location.href = url;
}

/** Version publiée de l'application PC si elle est plus récente que celle installée. Redemandée au
 *  serveur : la configuration lue à l'ouverture peut dater d'avant la publication. */
async function newerDesktopApp(): Promise<{ installed: string; latest: string; url: string } | null> {
  const cfg = await api<any>('/config');
  setS({ config: { ...S().config, versions: cfg.versions } });
  const v = cfg.versions?.[desktopPlatform()];
  const installed = await installedVersion();
  if (!v?.current || !installed || cmpVersion(installed, v.current) >= 0) return null;
  return { installed, latest: v.current, url: v.url ?? '' };
}

/** Lance la mise à jour de l'application elle-même ; en cas d'échec, repasse par le téléchargement. */
async function updateApp(url: string) {
  if (clientKind() === 'android') {
    const w = window as any;
    if (w.VeloxAndroid?.installUpdate) {
      toast('Téléchargement de la mise à jour…');
      return w.VeloxAndroid.installUpdate(url);
    }
    return openDownload(url);
  }
  try {
    await installDesktop();
  } catch {
    toast("L'installation automatique n'a pas marché : le téléchargement s'ouvre dans votre navigateur.", 'error', { ms: 8000 });
    if (url) openDownload(url);
  }
}

const SKIP_KEY = 'velox:update-skip';
const CHECK_MS = 15 * 60_000;
const SNOOZE_MS = 6 * 3600_000;
const DONE_MS = 10_000;

type AppInfo = { installed: string; latest: string; url: string; forced: boolean };

/** Vrai si un rechargement automatique ferait perdre quelque chose (texte en cours, fenêtre ouverte). */
function busyTyping(): boolean {
  const el = document.activeElement as HTMLInputElement | null;
  const typing = !!el && ((/^(INPUT|TEXTAREA)$/.test(el.tagName) && !!el.value) || el.isContentEditable);
  return typing || !!S().modal || !!document.querySelector('.modal-backdrop');
}

export default function UpdatePrompt() {
  const versions = useStore((s) => s.config?.versions);
  const inCall = useVoice((v) => !!v.channelId);
  const running = useUpdate((u) => u.running);
  const [app, setApp] = useState<AppInfo | null>(null);
  const [ui, setUi] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [done, setDone] = useState(false);
  const kind = clientKind();
  const narrow = window.matchMedia('(max-width: 720px)').matches;

  // Retour après une mise à jour.
  useEffect(() => {
    if (!resumeAfterUpdate()) return;
    setDone(true);
    const t = setTimeout(() => setDone(false), DONE_MS);
    return () => clearTimeout(t);
  }, []);

  // Nouvelle interface : vérifiée toutes les 15 minutes, au retour sur Zouplin et après une reconnexion.
  useEffect(() => {
    let last = 0;
    let found = false;
    const check = () => {
      if (found || Date.now() - last < 60_000) return;
      last = Date.now();
      // Nouvelle application publiée pendant que Zouplin est ouvert : même barre, sans attendre une relance.
      if (kind === 'desktop') void newerDesktopApp().catch(() => {});
      void interfaceReady().then((ok) => { if (ok) { found = true; setUi(true); } }).catch(() => {});
    };
    const visible = () => { if (!document.hidden) check(); };
    // Décalage aléatoire : tout le monde se reconnecte en même temps après un déploiement.
    let late = window.setTimeout(check, 5000);
    const reconnected = () => {
      clearTimeout(late);
      late = window.setTimeout(() => { last = 0; check(); }, 2000 + Math.random() * 15000);
    };
    const t = setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('velox:reconnected', reconnected);
    return () => {
      clearInterval(t);
      clearTimeout(late);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('velox:reconnected', reconnected);
    };
  }, []);

  // Nouvelle version de l'application elle-même (PC ou Android).
  useEffect(() => {
    if (kind === 'web' || !versions) return;
    const v = versions[kind === 'desktop' ? desktopPlatform() : 'android'];
    if (!v?.current) return;
    let alive = true;
    void installedVersion().then((installed) => {
      if (!alive || !installed) return;
      if (cmpVersion(installed, v.current) >= 0) return setApp(null);
      const forced = !!v.minimum && cmpVersion(installed, v.minimum) < 0;
      if (!forced && sessionStorage.getItem(SKIP_KEY) === v.current) return;
      setApp({ installed, latest: v.current, url: v.url ?? '', forced });
    });
    return () => {
      alive = false;
    };
  }, [versions]);

  // « Plus tard » : la barre revient quelques heures après.
  useEffect(() => {
    if (!hidden) return;
    const t = setTimeout(() => setHidden(false), SNOOZE_MS);
    return () => clearTimeout(t);
  }, [hidden]);

  const starting = useRef(false);
  const start = async () => {
    if (starting.current) return;
    starting.current = true;
    try {
      if (kind === 'desktop') {
        // Un seul clic : la nouvelle application contient aussi la nouvelle interface.
        const next = app ?? (await Promise.race([newerDesktopApp(), new Promise<null>((r) => setTimeout(r, 4000, null))]).catch(() => null));
        if (next) return await updateApp(next.url);
      }
      await reloadInterface();
    } catch {
      toast('La mise à jour a échoué. Réessayez dans un instant.', 'error');
    } finally {
      starting.current = false;
    }
  };

  // Mise à jour annoncée pendant un appel : elle se fait quand il se termine.
  const waited = useRef(false);
  const callStart = useRef(0);
  const pending = ui || (!!app && kind === 'desktop');
  useEffect(() => {
    if (inCall) {
      callStart.current ||= Date.now();
      waited.current = pending && !hidden;
      return;
    }
    const lasted = callStart.current ? Date.now() - callStart.current : 0;
    callStart.current = 0;
    if (!waited.current) return;
    waited.current = false;
    // Appel coupé aussitôt (micro refusé, mauvais salon) : on garde la barre, sans recharger d'office.
    if (lasted < 10_000) return;
    const t = setTimeout(() => { if (!busyTyping()) void start(); }, 1500);
    return () => clearTimeout(t);
  }, [inCall, pending, hidden]);

  if (running) return <UpdateScreen />;

  if (app && (app.forced || kind === 'android')) {
    const later = () => {
      sessionStorage.setItem(SKIP_KEY, app.latest);
      setApp(null);
    };
    return (
      <div className="modal-backdrop update-backdrop">
        <div className="modal update-modal" role="dialog" aria-modal="true" aria-labelledby="update-title">
          <div className="update-icon"><Ic n="download" /></div>
          <h2 id="update-title">{app.forced ? 'Mise à jour requise' : 'Nouvelle version Android'}</h2>
          {kind === 'android'
            ? <p>Cette mise à jour touche l'application elle-même. Android vous demandera de confirmer l'installation. Vous restez connecté.</p>
            : <p>Cette version n'est plus prise en charge. Zouplin se met à jour et se relance tout seul. Vous restez connecté.</p>}
          <div className="update-actions">
            {!app.forced && <button onClick={later}>Plus tard</button>}
            <button className="primary" autoFocus disabled={!app.url} onClick={() => { void updateApp(app.url); if (kind === 'android' && !app.forced) setApp(null); }}>Mettre à jour</button>
          </div>
          {!app.url && <p className="hint">Le lien de téléchargement n'est pas encore publié.</p>}
        </div>
      </div>
    );
  }

  if (done)
    return (
      <div className="update-bar" role="status">
        <Ic n="check" />
        <div><b>Zouplin est à jour</b><small>Vous êtes revenu là où vous étiez.</small></div>
        <button onClick={() => { openExternal(newsUrl()); setDone(false); }}>Voir les nouveautés</button>
      </div>
    );

  if (!pending || hidden) return null;
  return (
    <div className="update-bar" role="status">
      <Ic n="retry" />
      <div>
        <b>Mise à jour prête</b>
        <small>{inCall ? 'Elle se fera à la fin de votre appel.' : narrow ? 'Quelques secondes suffisent.' : 'Zouplin se recharge en quelques secondes.'}</small>
      </div>
      <button className={inCall ? '' : 'primary'} onClick={() => void start()}>{inCall ? 'Maintenant' : 'Mettre à jour'}</button>
      <button className="icon-btn" aria-label="Plus tard" title="Plus tard" onClick={() => setHidden(true)}><Ic n="x" /></button>
    </div>
  );
}

/** Plein écran affiché jusqu'au rechargement. */
function UpdateScreen() {
  return (
    <div className="update-screen" role="alertdialog" aria-modal="true" aria-labelledby="update-screen-title">
      <img src="/logo.svg" width={72} height={72} alt="" />
      <h1 id="update-screen-title">Mise à jour en cours</h1>
      <p>{clientKind() === 'desktop' ? 'Zouplin se recharge tout seul dans un instant. Rien à installer.' : 'Zouplin se recharge tout seul dans un instant.'}</p>
      <div className="update-track" aria-hidden="true"><i /></div>
    </div>
  );
}

// ------------------------------------------------------------------ Vérification manuelle (Paramètres → Mises à jour)

type Check = { installed: string | null; latest?: string; url?: string; outdated: boolean; ui?: boolean };

export function UpdateCheck() {
  const kind = clientKind();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Check | null>(null);
  const [err, setErr] = useState('');
  const [installed, setInstalled] = useState<string | null>(null);
  useEffect(() => {
    void installedVersion().then(setInstalled);
  }, []);
  const check = async () => {
    setBusy(true);
    setErr('');
    try {
      const cfg = await api<any>('/config');
      setS({ config: { ...S().config, ...cfg } });
      const out: Check = { installed, outdated: false };
      if (kind !== 'web') {
        const v = cfg.versions?.[kind === 'desktop' ? desktopPlatform() : 'android'];
        if (v?.current && installed) {
          out.latest = v.current;
          out.url = v.url;
          out.outdated = cmpVersion(installed, v.current) < 0;
        }
      }
      out.ui = await interfaceReady().catch(() => false);
      setRes(out);
    } catch (e: any) {
      setErr(e.message ?? 'Vérification impossible');
    } finally {
      setBusy(false);
    }
  };
  const label = kind === 'desktop' ? (desktopPlatform() === 'linux' ? 'Application Linux' : 'Application Windows') : kind === 'android' ? 'Application Android' : 'Site web';
  return (
    <div className="update-check">
      <div className="uc-row">
        <Ic n={kind === 'android' ? 'phoneDevice' : kind === 'desktop' ? 'screen' : 'globe'} />
        <div>
          <b>{label}</b>
          <small>{installed ? `Version installée : ${installed}` : 'Toujours à jour automatiquement'}</small>
          <small>Interface du {buildLabel()}{kind !== 'web' ? ' — se met à jour sans réinstaller' : ''}</small>
        </div>
      </div>
      <button className="primary" disabled={busy} onClick={() => void check()}>
        <Ic n="retry" /> {busy ? 'Vérification…' : 'Vérifier les mises à jour'}
      </button>
      {err && <p className="hint error">{err}</p>}
      {res && (
        <div className={'uc-result' + (res.outdated || res.ui ? ' outdated' : '')}>
          {res.outdated ? (
            <>
              <p>La version <b>{res.latest}</b> est disponible (vous avez la {res.installed}).</p>
              <button className="primary" disabled={!res.url} onClick={() => res.url && void updateApp(res.url)}><Ic n="download" /> Mettre à jour</button>
              {kind === 'android' && <small className="muted">Android vous demandera de confirmer l'installation. Vous restez connecté.</small>}
              {kind === 'desktop' && <small className="muted">Zouplin s'installe et se relance tout seul. Vous restez connecté.</small>}
            </>
          ) : res.ui ? (
            <>
              <p>Une nouvelle version de l'interface est en ligne.</p>
              <button className="primary" onClick={() => void reloadInterface().catch(() => setErr('La mise à jour a échoué. Réessayez dans un instant.'))}><Ic n="retry" /> Mettre à jour</button>
            </>
          ) : (
            <>
              <p><Ic n="check" /> Tout est à jour.</p>
              {res.latest && <small className="muted">Application : {res.latest} (dernière version)</small>}
              <small className="muted">Interface : dernière version, du {buildLabel()}</small>
            </>
          )}
        </div>
      )}
    </div>
  );
}
