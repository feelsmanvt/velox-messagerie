// Visite guidée, signalement d'un bug, touches du clavier et choix de la langue.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { LANGUAGES } from '../lib/i18n';
import { isDesktopApp, settings, updateSettings, useSettings } from '../lib/settings';
import { SHORTCUTS, keysOf } from '../lib/shortcuts';
import { closeModal, openModal, S, toast } from '../lib/store';
import { buildLabel } from '../lib/update';
import { Hare } from './Hare';
import { Ic } from './Icon';
import { Keys } from './Shortcuts';
import { Modal, Toggle, useNarrow } from './ui';

// ------------------------------------------------------------------ Visite guidée

const STEPS: { title: string; text: string; at: string }[] = [
  { title: 'Vos serveurs', text: 'Chaque onglet en haut est un serveur. Le premier ouvre vos messages privés, et le plus en crée ou en rejoint un.', at: '.server-rail' },
  { title: 'Les salons', text: 'Un salon correspond à un sujet. Le haut-parleur indique un salon vocal : on y entre d’un appui.', at: '.sidebar' },
  { title: 'Écrivez ici', text: 'Le bouton plus ajoute une photo, un sondage ou un rappel. Rien ne part tant que vous n’appuyez pas sur Entrée.', at: '.composer' },
  { title: 'Votre compte', text: 'Votre statut, votre micro et vos paramètres sont ici. Vous pouvez y changer le thème et la taille du texte.', at: '.user-bar' },
  { title: 'Besoin d’aide ?', text: 'Appuyez sur Ctrl K pour aller n’importe où. Le centre d’aide et cette visite restent dans les paramètres.', at: '' },
];

/** Proposée une fois aux nouveaux comptes, puis depuis les paramètres. */
export function Tour() {
  const [step, setStep] = useState(-1);
  const narrow = useNarrow();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const start = () => { closeModal(); setStep(0); };
    window.addEventListener('velox:tour', start);
    const me: any = S().me;
    const young = me?.created_at && Date.now() - Date.parse(me.created_at) < 86400_000;
    const t = young && !settings().tourDone ? setTimeout(() => { if (!S().modal) setStep(0); }, 4000) : 0;
    return () => { window.removeEventListener('velox:tour', start); clearTimeout(t); };
  }, []);
  useEffect(() => {
    const el = step >= 0 && STEPS[step].at ? [...document.querySelectorAll<HTMLElement>(STEPS[step].at)].find((e) => e.offsetParent) : undefined;
    el?.classList.add('tour-target');
    if (step >= 0) box.current?.querySelector<HTMLElement>('.primary')?.focus();
    return () => el?.classList.remove('tour-target');
  }, [step]);
  if (step < 0) return null;
  const end = () => { setStep(-1); void updateSettings({ tourDone: true }); };
  const s = STEPS[step];
  return (
    <div ref={box} className="tour" role="dialog" aria-label="Visite guidée" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); end(); } }}>
      <div className="row"><Hare size={narrow ? 48 : 60} /><div className="grow"><small>Étape {step + 1} sur {STEPS.length}</small><b>{s.title}</b></div></div>
      <p>{narrow ? s.text.replace('Appuyez sur Ctrl K pour aller n’importe où. ', '').replace('sur Entrée', 'sur Envoyer') : s.text}</p>
      <progress max={STEPS.length} value={step + 1} aria-hidden="true" />
      <div className="row"><button onClick={end}>Passer la visite</button><span className="grow" />{step > 0 && <button onClick={() => setStep(step - 1)}>Retour</button>}<button className="primary" onClick={() => (step === STEPS.length - 1 ? end() : setStep(step + 1))}>{step === STEPS.length - 1 ? 'Terminer' : 'Suivant'}</button></div>
    </div>
  );
}
export const startTour = () => window.dispatchEvent(new Event('velox:tour'));

// ------------------------------------------------------------------ Signaler un bug

function device() {
  const ua = navigator.userAgent;
  const os = /Android ([\d.]+)/.exec(ua)?.[0] ?? (/iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Système inconnu');
  const app = (window as any).VeloxAndroid?.version ? `Application Android ${(window as any).VeloxAndroid.version()}` : isDesktopApp() ? 'Application PC' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navigateur';
  return `VELOX du ${buildLabel()} · ${app} · ${os} · fenêtre ${innerWidth} × ${innerHeight}`;
}

export function BugModal({ what: start = '' }: { what?: string }) {
  const [what, setWhat] = useState(start);
  const [how, setHow] = useState('');
  const [join, setJoin] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const info = device();
  const send = async () => {
    setBusy(true);
    const form = new FormData();
    form.append('what', what);
    form.append('how', how);
    if (join) form.append('device', info);
    if (file) form.append('file', file);
    try { await api('/bugs', { form }); toast("Merci, l'équipe VELOX a reçu votre signalement"); closeModal(); } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title="Signaler un bug" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || what.trim().length < 10} onClick={() => void send()}>Envoyer</button></>}>
      <label>Que s'est-il passé ?<textarea autoFocus rows={3} maxLength={2000} value={what} onChange={(e) => setWhat(e.target.value)} /></label>
      <label>Comment le refaire<textarea rows={2} maxLength={2000} value={how} onChange={(e) => setHow(e.target.value)} /></label>
      {file ? <div className="vx-line"><Ic n="image" /><span><b translate="no">{file.name}</b><small>{Math.max(1, Math.round(file.size / 1024))} Ko</small></span><button className="small" onClick={() => setFile(null)}>Retirer</button></div>
        : <label className="btn bug-file"><Ic n="image" /> Ajouter une capture<input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>}
      <Toggle checked={join} onChange={setJoin} label="Joindre les informations de l'appareil" hint={info} />
      <small className="hint">Aucun message, contact ou mot de passe n'est joint. Regardez votre capture avant d'envoyer.</small>
    </Modal>
  );
}

// ------------------------------------------------------------------ Touches

export function KeysModal() {
  const line = (k: string, t: string) => <div key={k + t} className="key-line"><span>{t}</span><Keys combo={k} /></div>;
  return (
    <Modal title="Touches du clavier" wide>
      <div className="keys-grid">
        <section><h4>Message sélectionné</h4>{line('r', 'Répondre')}{line('e', 'Réagir')}{line('l', 'Lire à voix haute')}{line('arrowup', 'Message précédent')}{line('arrowdown', 'Message suivant')}{line('escape', 'Revenir à la saisie')}</section>
        <section><h4>Partout</h4>{line('f6', 'Zone suivante')}{line('shift+f6', 'Zone précédente')}{line('?', 'Toutes les touches')}{SHORTCUTS.filter((s) => keysOf(s.id)).map((s) => line(keysOf(s.id), s.label))}</section>
      </div>
      <button onClick={() => openModal('settings', { tab: 'shortcuts' })}><Ic n="keyboard" /> Changer les raccourcis</button>
    </Modal>
  );
}

// ------------------------------------------------------------------ Langue

export function LanguagePicker() {
  const s = useSettings();
  return (
    <>
      <div className="lang-grid" role="radiogroup" aria-label="Langue">{LANGUAGES.map((l) => <button key={l.code} role="radio" aria-checked={s.language === l.code} className={`vx-line ${s.language === l.code ? 'on' : ''}`} onClick={() => void updateSettings({ language: l.code })}><span><b className="no-i18n">{l.label}</b><small>{l.hint}</small></span>{s.language === l.code && <Ic n="check" />}</button>)}</div>
      <small className="hint">L'allemand et le portugais n'ont pas encore été relus par une personne dont c'est la langue.</small>
      <div><button onClick={() => openModal('bug', { what: `Mauvaise traduction (${LANGUAGES.find((l) => l.code === s.language)?.label}) : ` })}><Ic n="flag" /> Signaler une mauvaise traduction</button></div>
    </>
  );
}
