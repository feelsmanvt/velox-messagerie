// Discussions masquées : fenêtre « Masquer cette conversation », nouveau code et bandeau.
import { useState } from 'react';
import { api } from '../lib/api';
import { isLockCode } from '../lib/lock';
import { isMasked, maskChannel, openMasked, unmaskChannel } from '../lib/masked';
import { useSettings } from '../lib/settings';
import { closeModal, S, setS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { PasswordInput } from './PasswordInput';
import { Modal } from './ui';

function CodeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <label>{label}<input className="code-input" autoFocus inputMode="numeric" autoComplete="off" maxLength={6} placeholder="000000" value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} /></label>;
}

export function MaskModal({ channelId, name }: { channelId: number; name: string }) {
  const has = useStore((s) => !!(s.me as any)?.masked_code);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setError('');
    if ((forgot || !has) && isLockCode(code)) return setError('Choisissez un code différent de celui qui ouvre Zouplin.');
    setBusy(true);
    try {
      if (forgot) {
        await api('/me/masked/code', { method: 'PUT', body: { code, password } });
        setS({ me: { ...S().me!, masked_code: true } as any });
      }
      await maskChannel(channelId, code);
      toast('Conversation masquée');
      closeModal();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Masquer cette conversation">
      <form className="mask" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p><b translate="no">{name}</b><br /><span className="hint">Disparaîtra de la liste et de la recherche</span></p>
        <CodeInput value={code} onChange={setCode} label={forgot ? 'Nouveau code des discussions masquées' : 'Code des discussions masquées'} />
        <small className="hint">6 chiffres, différents du code qui ouvre Zouplin. Le même code sert pour toutes vos conversations masquées.</small>
        {forgot && <label>Mot de passe Zouplin<PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>}
        <ul className="mask-info">
          <li><Ic n="search" /> Pour la retrouver, ouvrez « Discussions masquées », en bas de vos messages privés, et tapez ce code.</li>
          <li><Ic n="bell" /> Les notifications disent seulement « Nouveau message », sans nom.</li>
        </ul>
        {has && !forgot && <p className="hint">Code oublié ? <button type="button" className="link" onClick={() => { setForgot(true); setCode(''); setError(''); }}>Votre mot de passe Zouplin permet d'en choisir un autre.</button></p>}
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="vf-foot"><button type="button" onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || code.length !== 6 || (forgot && !password)}>Masquer</button></div>
      </form>
    </Modal>
  );
}

/** « Discussions masquées » : demande le code, puis les montre à la place de la liste. */
export function MaskedOpenModal() {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const open = async (typed: string) => {
    if (busy) return;
    setError('');
    if (forgot && isLockCode(typed)) return setError('Choisissez un code différent de celui qui ouvre Zouplin.');
    setBusy(true);
    try {
      if (forgot) await api('/me/masked/code', { method: 'PUT', body: { code: typed, password } });
      if (await openMasked(typed)) return closeModal();
      setError("Ce n'est pas le bon code.");
      setCode('');
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Discussions masquées">
      <form className="mask" onSubmit={(e) => { e.preventDefault(); void open(code); }}>
        <CodeInput key={String(forgot)} value={code} onChange={(v) => { setCode(v); if (!forgot && v.length === 6) void open(v); }} label={forgot ? 'Nouveau code' : 'Votre code à 6 chiffres'} />
        {forgot ? <label>Mot de passe Zouplin<PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
          : <p className="hint">Code oublié ? <button type="button" className="link" onClick={() => { setForgot(true); setCode(''); setError(''); }}>Votre mot de passe Zouplin permet d'en choisir un autre.</button></p>}
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="vf-foot"><button type="button" onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || code.length !== 6 || (forgot && !password)}>Ouvrir</button></div>
      </form>
    </Modal>
  );
}

export function MaskedBar({ channelId }: { channelId: number }) {
  useSettings();
  if (!isMasked(channelId)) return null;
  return <div className="masked-bar"><Ic n="eyeOff" /> <span>Conversation masquée</span><button onClick={() => void unmaskChannel(channelId)}>Ne plus masquer</button></div>;
}
