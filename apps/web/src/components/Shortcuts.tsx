// Raccourcis clavier, application PC (démarrage avec Windows) et bulles du téléphone.
import { useEffect, useState } from 'react';
import { canBubble, loadFriends, setBubbles, useBubbles } from '../lib/phone';
import { withoutMasked } from '../lib/masked';
import { comboOf, keyNames, keysOf, reserved, resetKeys, setKeys, SHORTCUTS, usable, useShortcuts } from '../lib/shortcuts';
import { isDesktopApp } from '../lib/settings';
import { closeModal, displayName, openModal, S, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Modal, Toggle } from './ui';
import { t } from '../lib/i18n';

export const Keys = ({ combo }: { combo: string }) => <span className="keys">{keyNames(combo).map((k, i) => <kbd key={i} className="key">{k}</kbd>)}</span>;

export function ShortcutsTab() {
  const { mine, taken } = useShortcuts();
  const [q, setQ] = useState('');
  const [rec, setRec] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    useShortcuts.setState({ recording: !!rec });
    if (!rec) return;
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey) return setRec(null);
      const c = comboOf(e);
      if (!c) return;
      if (!usable(c)) return setError('Ajoutez Ctrl ou Alt, ou choisissez une touche F1 à F12');
      if (reserved(c)) return setError('Ces touches servent déjà au système ou à écrire');
      setKeys(rec, c);
      setRec(null);
    };
    window.addEventListener('keydown', on, true);
    return () => { window.removeEventListener('keydown', on, true); useShortcuts.setState({ recording: false }); };
  }, [rec]);
  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const shown = SHORTCUTS.filter((s) => norm(s.label + ' ' + keyNames(keysOf(s.id)).join(' ')).includes(norm(q)));
  return (
    <div className="col">
      <div className="row"><h3 className="grow">Raccourcis clavier</h3><button disabled={!Object.keys(mine).length} onClick={resetKeys}><Ic n="retry" /> Tout remettre</button></div>
      <input value={q} placeholder="Rechercher un raccourci" aria-label="Rechercher un raccourci" onChange={(e) => setQ(e.target.value)} />
      {shown.map((s) => {
        const k = keysOf(s.id);
        const twin = SHORTCUTS.find((x) => x.id !== s.id && k && keysOf(x.id) === k);
        const note = rec === s.id ? error || 'Appuyez sur les touches voulues' : twin ? `Déjà utilisé par « ${t(twin.label)} »` : taken.includes(s.id) ? 'Pris par un autre programme' : s.global && isDesktopApp() ? 'Marche aussi quand Zouplin est réduit, pendant un appel' : '';
        return (
          <div key={s.id} className="vx-line shortcut" data-state={rec === s.id ? 'rec' : twin || taken.includes(s.id) ? 'warn' : undefined}><Ic n="keyboard" /><span><b>{s.label}</b>{note && <small role={rec === s.id ? 'status' : undefined}>{note}</small>}</span>
            {rec === s.id ? <><span className="vx-tag">En attente…</span><button className="small" onClick={() => setRec(null)}>Annuler</button></>
              : <><Keys combo={k} />{mine[s.id] !== undefined && <button className="icon-btn" aria-label={`Remettre ${t(s.label)}`} title="Remettre" onClick={() => setKeys(s.id, null)}><Ic n="retry" /></button>}<button className="small" aria-label={`Changer ${t(s.label)}`} onClick={() => { setError(''); setRec(s.id); }}>Changer</button></>}</div>
        );
      })}
      <small className="hint">Réglage de cet appareil. Tab et les flèches parcourent toute l'application, Échap ferme une fenêtre.</small>
    </div>
  );
}

// ------------------------------------------------------------------ Démarrage avec Windows

const invoke = (cmd: string, args?: unknown): Promise<any> => (window as any).__TAURI_INTERNALS__.invoke(cmd, args);
const ASKED = 'velox-demarrage-demande';

/** Question posée une seule fois, à la première ouverture (application assez récente seulement). */
export async function askAutostart() {
  if (!isDesktopApp() || localStorage.getItem(ASKED)) return;
  const st = await invoke('autostart_get').catch(() => null);
  if (!st || st.on) return;
  // Visite guidée ou autre fenêtre en cours : on attend qu'elle soit finie.
  if (S().modal || document.querySelector('.tour')) return void setTimeout(() => void askAutostart(), 5000);
  localStorage.setItem(ASKED, '1');
  openModal('autostart');
}

export function AutostartAsk() {
  const [small, setSmall] = useState(true);
  return (
    <Modal title="Ouvrir Zouplin au démarrage ?" footer={<><button onClick={closeModal}>Non merci</button><button className="primary" onClick={() => void invoke('autostart_set', { on: true, small }).then(() => { toast('Zouplin démarrera avec Windows'); closeModal(); }, (e) => toast(String(e), 'error'))}>Activer</button></>}>
      <p>Zouplin peut démarrer avec Windows, réduit près de l'horloge. Vous recevez vos messages et vos appels sans ouvrir la fenêtre.</p>
      <Toggle checked={small} onChange={setSmall} label="Démarrer réduit" hint="Aucune fenêtre ne s'ouvre." />
      <small className="hint">La question n'est posée qu'une fois. Le choix se change dans Paramètres, Application PC.</small>
    </Modal>
  );
}

export function PcTab() {
  const [st, setSt] = useState<{ on: boolean; small: boolean } | null | undefined>();
  useEffect(() => void invoke('autostart_get').then(setSt, () => setSt(null)), []);
  const set = (p: Partial<{ on: boolean; small: boolean }>) => { const n = { on: false, small: true, ...st, ...p }; void invoke('autostart_set', n).then(() => setSt(n), (e) => toast(String(e), 'error')); };
  return (
    <div className="col"><h3>Application PC</h3>
      {st === null ? <p className="hint">Mettez l'application à jour pour choisir son démarrage.</p> : st && <>
        <Toggle checked={st.on} onChange={(on) => set({ on })} label="Lancer Zouplin avec Windows" hint="Zouplin reste près de l'horloge, prêt à recevoir messages et appels." />
        {st.on && <Toggle checked={st.small} onChange={(small) => set({ small })} label="Démarrer réduit" hint="Aucune fenêtre ne s'ouvre." />}</>}
      <button onClick={() => openModal('settings', { tab: 'shortcuts' })}><Ic n="keyboard" /> Raccourcis clavier</button>
    </div>
  );
}

// ------------------------------------------------------------------ Bulles (Android)

export function BubbleSettings() {
  const b = useBubbles();
  const lists = useStore((s) => s.friendLists);
  const dms = useStore((s) => s.privateChannels);
  const [friends, setFriends] = useState(0);
  useEffect(() => void (canBubble() && loadFriends().then(setFriends)), []);
  if (!canBubble()) return null;
  const radio = (on: boolean, pick: () => void, label: string, hint: string, key: string | number) => <label key={key} className="vx-line radio"><input type="radio" name="bulles" checked={on} onChange={pick} /><span><b>{label}</b><small>{hint}</small></span></label>;
  return (
    <section className="col"><h3>Bulles</h3>
      <Toggle checked={b.on} onChange={(on) => setBubbles({ on })} label="Bulles de discussion" hint="La conversation reste ouverte par-dessus les autres applications." />
      {b.on && <><b>Qui peut ouvrir une bulle</b>
        {lists.map((l) => radio(b.who === 'close' && b.list === l.id, () => setBubbles({ who: 'close', list: l.id }), l.name, `${l.members.length} personne${l.members.length > 1 ? 's' : ''}`, l.id))}
        {radio(b.who === 'friends', () => setBubbles({ who: 'friends' }), 'Tous mes amis', `${friends} personne${friends > 1 ? 's' : ''}`, 'f')}
        {radio(b.who === 'chosen', () => setBubbles({ who: 'chosen' }), 'Je choisis', 'Conversation par conversation', 'c')}
        {b.who === 'chosen' && withoutMasked(dms).filter((c: any) => c.kind === 'dm').slice(0, 50).map((c: any) => { const u = c.members?.find((x: any) => x.id !== S().me?.id); return u && <label key={c.id} className="check"><input type="checkbox" checked={b.chosen.includes(c.id)} onChange={(e) => setBubbles({ chosen: e.target.checked ? [...b.chosen, c.id] : b.chosen.filter((x) => x !== c.id) })} /> {displayName(u)}</label>; })}</>}
      <small className="hint">Une conversation masquée n'ouvre jamais de bulle. Android peut demander une autorisation la première fois.</small>
    </section>
  );
}
