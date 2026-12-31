// Un son différent selon la personne, entendu par soi seulement.
import { useRef, useState } from 'react';
import { uploadFile } from '../lib/api';
import { settings, updateSettings } from '../lib/settings';
import { playSound, SOUNDS, type PersonSound } from '../lib/sounds';
import { closeModal, displayName, getUser, toast } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { Modal } from './ui';

export function PersonSoundsModal({ userId }: { userId: number }) {
  const name = displayName(getUser(userId));
  const [p, setP] = useState<PersonSound>(settings().personSounds?.[userId] ?? {});
  const [busy, setBusy] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const which = useRef<'call' | 'msg'>('call');
  const save = async (v: PersonSound | null) => {
    const all = { ...(settings().personSounds ?? {}) };
    if (v && (v.call || v.msg)) all[userId] = v; else delete all[userId];
    try {
      await updateSettings({ personSounds: all });
      toast(v && (v.call || v.msg) ? `Sons de ${name} enregistrés` : 'Vos sons habituels sont remis');
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const upload = async (f?: File) => {
    const k = which.current;
    if (!f) return;
    if (!f.type.startsWith('audio/')) return toast('Choisissez un fichier audio', 'error');
    if (f.size > 1024 * 1024) return toast('Son trop lourd (1 Mo max)', 'error');
    setBusy(k);
    try {
      const up = await uploadFile(f, f.name);
      setP((o) => ({ ...o, [k]: 'custom', [k + 'Url']: up.url, [k + 'Name']: f.name.slice(0, 80) }));
    } catch (e: any) { toast(e.message, 'error'); }
    setBusy('');
  };
  const choose = (k: 'call' | 'msg') => { which.current = k; file.current?.click(); };
  const row = (k: 'call' | 'msg', icon: IconName, title: string, hint: string) => (
    <>
      <div className="ps-row">
        <Ic n={icon} /><span><b>{title}</b><small className="muted">{hint}</small></span>
        <select value={p[k] ?? ''} aria-label={title} onChange={(e) => { const v = e.target.value; if (v === 'custom' && !p[`${k}Url`]) choose(k); else setP({ ...p, [k]: v || undefined }); }}>
          <option value="">Mon son habituel</option>
          {Object.entries(SOUNDS).map(([id, l]) => <option key={id} value={id}>{id === 'custom' ? 'Mon fichier…' : l}</option>)}
        </select>
        <button className="icon-btn" title="Écouter" aria-label="Écouter" onClick={() => { const s = settings(); playSound(p[k] ?? (k === 'call' ? s.callSound : s.notifySound), p[k] ? p[`${k}Url`] : k === 'call' ? s.customCallUrl : s.customNotifyUrl); }}><Ic n="play" /></button>
      </div>
      {p[k] === 'custom' && <div className="ps-file"><Ic n="music" /><span><b>{p[`${k}Name`] ?? 'Votre son'}</b><small className="muted">Votre fichier</small></span><button className="small" disabled={!!busy} onClick={() => choose(k)}><Ic n="upload" /> {busy === k ? 'Envoi…' : 'Changer'}</button></div>}
    </>
  );
  return (
    <Modal title={`Sons de ${name}`} footer={<><button onClick={() => void save(null)}>Remettre mes sons habituels</button><button className="primary" disabled={!!busy} onClick={() => void save(p)}>Enregistrer</button></>}>
      <div className="ps">
        {row('call', 'phone', `Quand ${name} appelle`, 'Remplace votre sonnerie')}
        {row('msg', 'message', `Quand ${name} écrit`, 'Remplace votre son de notification')}
        <input ref={file} type="file" accept="audio/*" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
        <small className="muted">Vous seul entendez ces sons, quand Zouplin est ouvert. Ne pas déranger les coupe tous ; une conversation muette coupe le son des messages.</small>
      </div>
    </Modal>
  );
}
