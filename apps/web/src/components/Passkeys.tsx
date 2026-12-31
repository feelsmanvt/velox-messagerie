// Paramètres → Compte et sécurité → Clés d'accès.
import { useEffect, useState } from 'react';
import { api, clientKind } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { addPasskey, deviceName, passkeysSupported, setPasskeyAccount } from '../lib/passkey';
import { S, toast } from '../lib/store';
import { Ic } from './Icon';
import { PasswordInput } from './PasswordInput';
import { loc } from '../lib/i18n';

type Key = { id: number; name: string; mobile: boolean; created_at: string; last_used_at?: string | null };

function day(iso: string) {
  const d = new Date(iso);
  const n = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);
  if (n <= 0) return "aujourd'hui";
  if (n === 1) return 'hier';
  return 'le ' + d.toLocaleDateString(loc(), { day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

export function PasskeySection() {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [form, setForm] = useState<{ password: string; code: string; name: string; mfa: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // Plus aucune clé d'accès : la clé des messages privés ne survit plus à une déconnexion.
  const show = (list: Key[]) => {
    setKeys(list);
    if (!list.length) setPasskeyAccount(S().me!.id, false);
  };
  useEffect(() => {
    api('/me/passkeys').then((r) => show(r.keys)).catch(() => setKeys([]));
  }, []);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const add = () => run(async () => {
    if (!form) return;
    const r = await addPasskey(S().me!.id, form.password, form.code, form.name);
    if (!r) return setForm({ ...form, mfa: true });
    show(r.keys);
    setForm(null);
    toast("Clé d'accès ajoutée");
  });
  const n = keys?.length ?? 0;
  const ok = passkeysSupported();
  return (
    <>
      <h4 id="passkeys">Clés d'accès</h4>
      <small className="hint">Connectez-vous avec l'empreinte, le visage ou le code de votre appareil, sans taper votre mot de passe. Zouplin ne reçoit jamais votre empreinte ni votre visage.</small>
      <div className="card passkeys">
        <div className="passkeys-head">
          <span><b>Vos clés</b><small className="muted">{!keys ? 'Chargement…' : n ? `${n} clé${n > 1 ? 's' : ''} enregistrée${n > 1 ? 's' : ''}` : 'Aucune clé pour le moment'}</small></span>
          {ok && !form && <button className="primary" onClick={() => setForm({ password: '', code: '', name: deviceName(), mfa: false })}>Ajouter une clé</button>}
        </div>
        {!ok && <small className="muted">{clientKind() === 'desktop' ? "Les clés s'ajoutent et s'utilisent depuis le site ou l'application Android, pas depuis l'application PC." : "Ce navigateur ne propose pas les clés d'accès."}</small>}
        {form && (
          <form className="passkeys-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <label>Nom de la clé<input maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>Votre mot de passe<PasswordInput autoFocus autoComplete="current-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
            {form.mfa && <label>Code de double authentification<input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} required /></label>}
            <div className="row"><button className="primary" disabled={busy || !form.password}>Continuer</button><button type="button" onClick={() => setForm(null)}>Annuler</button></div>
          </form>
        )}
        {keys?.map((k) => (
          <div key={k.id} className="passkey-row">
            <Ic n={k.mobile ? 'phoneDevice' : 'laptop'} />
            <span><b translate="no">{k.name}</b><small className="muted">Ajoutée {day(k.created_at)}{k.last_used_at ? ` · utilisée ${day(k.last_used_at)}` : ' · jamais utilisée'}</small></span>
            <button disabled={busy} onClick={async () => {
              const name = await uiPrompt('Nom de la clé', k.name);
              if (name?.trim()) void run(async () => setKeys((await api(`/me/passkeys/${k.id}`, { method: 'PATCH', body: { name } })).keys));
            }}>Renommer</button>
            <button className="danger" disabled={busy} onClick={async () => {
              if (!(await uiConfirm(`Retirer la clé « ${k.name} » ? Elle ne permettra plus de se connecter.`, { danger: true, ok: 'Retirer' }))) return;
              void run(async () => show((await api(`/me/passkeys/${k.id}`, { method: 'DELETE' })).keys));
            }}>Retirer</button>
          </div>
        ))}
      </div>
      <div className="info-box"><Ic n="key" /><span><b>Votre mot de passe reste utile</b><small className="muted">Il protège vos messages privés. Zouplin le demande une seule fois sur un nouvel appareil, et il permet toujours de se connecter si vous perdez une clé.</small></span></div>
    </>
  );
}
