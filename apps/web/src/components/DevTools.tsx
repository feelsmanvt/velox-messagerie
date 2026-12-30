import { Ic } from './Icon';
// Mode Développeur : panneau d'inspection (Ctrl+Maj+D) et overlay de performances.
// Toutes les données affichées proviennent de `devlog`, déjà passé par `redact()`.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { API_BASE, clientKind } from '../lib/api';
import { devlog, NetEntry, subscribeDev } from '../lib/devtools';
import { e2eeReady } from '../lib/crypto';
import { settings, updateSettings } from '../lib/settings';
import { currentChannelId, useStore } from '../lib/store';
import { copy, fmtBytes } from './ui';
import { loc } from '../lib/i18n';

let ver = 0;
const unsub = subscribeDev(() => ver++);
void unsub;
function useDev() {
  return useSyncExternalStore(
    (l) => subscribeDev(l) as unknown as () => void,
    () => ver,
  );
}

type Tab = 'network' | 'ws' | 'console' | 'state' | 'info';

export default function DevTools() {
  const me = useStore((s) => s.me);
  const dev = !!me && settings().devMode;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd' && settings().devMode) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const open = () => setOpen(true);
    window.addEventListener('keydown', h);
    window.addEventListener('velox:devtools', open);
    return () => {
      window.removeEventListener('keydown', h);
      window.removeEventListener('velox:devtools', open);
    };
  }, []);
  if (!dev || !open) return null;
  return <DevPanel onClose={() => setOpen(false)} />;
}

function DevPanel({ onClose }: { onClose: () => void }) {
  useDev();
  const [tab, setTab] = useState<Tab>('network');
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState<NetEntry | null>(null);
  const [height, setHeight] = useState(320);
  const net = devlog.net.filter((n) => (tab === 'ws' ? n.kind !== 'http' : n.kind === 'http'));
  const shown = net.filter((n) => !filter || JSON.stringify([n.url, n.method, n.body]).toLowerCase().includes(filter.toLowerCase()));

  const startDrag = (e: React.MouseEvent) => {
    const y0 = e.clientY;
    const h0 = height;
    const move = (ev: MouseEvent) => setHeight(Math.max(160, Math.min(window.innerHeight - 80, h0 + y0 - ev.clientY)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <div className="devtools" style={{ height }}>
      <div className="dt-resize" onMouseDown={startDrag} />
      <div className="dt-head">
        <b><Ic n="tools" /> Outils développeur</b>
        {(['network', 'ws', 'console', 'state', 'info'] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => { setTab(t); setSel(null); }}>
            {{ network: 'Réseau', ws: 'WebSocket', console: 'Console', state: 'État', info: 'Infos' }[t]}
          </button>
        ))}
        <input autoComplete="off" placeholder="Filtrer…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="grow" />
        <small><Ic n="lock" /> Secrets masqués</small>
        <button className="icon-btn" onClick={onClose}><Ic n="x" /></button>
      </div>
      <div className="dt-body">
        {(tab === 'network' || tab === 'ws') && (
          <div className="dt-split">
            <table className="dt-table">
              <thead>
                <tr>{tab === 'network' ? <><th>Méthode</th><th>URL</th><th>Statut</th><th>Durée</th><th>Taille</th></> : <><th>Sens</th><th>Événement</th><th>Taille</th><th>Heure</th></>}</tr>
              </thead>
              <tbody>
                {shown.slice(0, 200).map((n) => (
                  <tr key={n.id} className={`${sel?.id === n.id ? 'sel' : ''} ${n.status && n.status >= 400 ? 'err' : ''}`} onClick={() => setSel(n)}>
                    {tab === 'network' ? (
                      <>
                        <td>{n.method}</td><td className="mono">{n.url}</td><td>{n.status ?? '…'}</td><td>{n.ms != null ? `${Math.round(n.ms)} ms` : ''}</td><td>{fmtBytes(n.size ?? 0)}</td>
                      </>
                    ) : (
                      <>
                        <td>{n.kind === 'ws-in' ? <Ic n="download" /> : <Ic n="upload" />}</td><td className="mono">{n.method}</td><td>{fmtBytes(n.size ?? 0)}</td><td>{new Date(n.at).toLocaleTimeString(loc())}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {sel && (
              <div className="dt-detail">
                <div className="row"><b className="mono">{sel.method} {sel.url}</b><button className="icon-btn" onClick={() => copy(JSON.stringify(sel, null, 2))}><Ic n="copy" /></button></div>
                {sel.body !== undefined && <><h5>Requête</h5><pre>{JSON.stringify(sel.body, null, 2)}</pre></>}
                {sel.response !== undefined && <><h5>Réponse</h5><pre>{JSON.stringify(sel.response, null, 2)}</pre></>}
              </div>
            )}
          </div>
        )}
        {tab === 'console' && (
          <div className="dt-console">
            {devlog.logs.filter((l) => !filter || l.message.toLowerCase().includes(filter.toLowerCase())).map((l) => (
              <div key={l.id} className={`dt-log ${l.level}`}>
                <time>{new Date(l.at).toLocaleTimeString(loc())}</time> <span translate="no">{l.message}</span>
              </div>
            ))}
          </div>
        )}
        {tab === 'state' && <StateView />}
        {tab === 'info' && <InfoView />}
      </div>
    </div>
  );
}

function StateView() {
  const s = useStore();
  const snapshot = useMemo(
    () => ({
      route: s.route,
      threadId: s.threadId,
      currentChannel: currentChannelId(),
      servers: Object.keys(s.servers).length,
      privateChannels: s.privateChannels.length,
      cachedUsers: Object.keys(s.users).length,
      loadedChannels: Object.fromEntries(Object.entries(s.messages).map(([k, v]) => [k, v.length])),
      voiceStates: s.voiceStates,
      rightPanel: s.rightPanel,
      maintenance: s.maintenance,
      e2eeLocked: s.e2eeLocked,
    }),
    [s],
  );
  return <pre className="dt-pre">{JSON.stringify(snapshot, null, 2)}</pre>;
}

function InfoView() {
  const me = useStore((s) => s.me);
  const config = useStore((s) => s.config);
  const lat = devlog.latency;
  const avg = lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null;
  const rows: [string, string][] = [
    ['Client', clientKind()],
    ['API', API_BASE || window.location.origin],
    ['Passerelle', devlog.wsState],
    ['Latence moyenne', avg != null ? `${avg} ms` : '—'],
    ['Reçu / envoyé (WS+HTTP)', `${fmtBytes(devlog.bytesIn)} / ${fmtBytes(devlog.bytesOut)}`],
    ['Identifiant utilisateur', String(me?.id ?? '')],
    ['Clés E2EE chargées', e2eeReady() ? 'oui' : 'non'],
    ['Version serveur', config?.versions?.server ?? '—'],
    ['Navigateur', navigator.userAgent],
    ['Mémoire JS', (performance as any).memory ? fmtBytes((performance as any).memory.usedJSHeapSize) : 'n/d'],
  ];
  return (
    <div className="dt-info">
      <table className="dt-table">
        <tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td className="mono">{v}</td></tr>)}</tbody>
      </table>
      <div className="row">
        <button onClick={() => void updateSettings({ perfOverlay: !settings().perfOverlay })}>{settings().perfOverlay ? 'Masquer' : 'Afficher'} l'overlay de performances</button>
        <button onClick={() => { devlog.net.length = 0; devlog.logs.length = 0; ver++; }}>Vider les journaux</button>
      </div>
      <p className="hint">Les mots de passe, jetons, secrets 2FA et clés privées ne sont jamais affichés ni journalisés.</p>
    </div>
  );
}

/** Petit overlay FPS / latence / mémoire (Mode Développeur). */
export function PerfOverlay() {
  const me = useStore((s) => s.me);
  useDev();
  const [fps, setFps] = useState(0);
  const enabled = !!me && settings().devMode && settings().perfOverlay;
  useEffect(() => {
    if (!enabled) return;
    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const loop = (t: number) => {
      frames++;
      if (t - last >= 1000) {
        setFps(Math.round((frames * 1000) / (t - last)));
        frames = 0;
        last = t;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [enabled]);
  if (!enabled) return null;
  const lat = devlog.latency.at(-1);
  const mem = (performance as any).memory?.usedJSHeapSize;
  return (
    <div className="perf-overlay">
      <span>{fps} FPS</span>
      <span>{lat != null ? `${Math.round(lat)} ms` : '— ms'}</span>
      {mem && <span>{fmtBytes(mem)}</span>}
      <span>WS : {devlog.wsState}</span>
    </div>
  );
}
