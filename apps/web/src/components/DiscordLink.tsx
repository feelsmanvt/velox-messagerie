import { useCallback, useEffect, useState } from 'react';
import { t } from '../lib/i18n';
import { api, publicBase, setToken } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { openExternal } from '../lib/external';
import { loadConfig } from '../lib/session';
import { S, toast } from '../lib/store';
import Auth from './Auth';
import { Ic } from './Icon';
import { Spinner } from './ui';

// Page `/connexion/discord` : bouton « Se connecter au compte » que Discord montre sur l'activité Zouplin.
// Comme la page d'autorisation, elle remplace toute l'application.

const PAGE = '/connexion/discord';
export const isDiscordPage = () => location.pathname.replace(/\/$/, '') === PAGE;

type Status = { available: boolean; linked: { username: string; linked_at: string } | null };

export function DiscordLinkPage() {
  const [back] = useState(() => {
    const q = new URLSearchParams(location.search);
    return { code: q.get('code') ?? '', state: q.get('state') ?? '', error: q.get('error') ?? '' };
  });
  const [name, setName] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [login, setLogin] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLogin(false);
    try {
      const me = await api('/me');
      setName((me.user ?? me).username);
      setStatus(await api('/me/discord'));
    } catch (e: any) {
      if (e.status === 401) setLogin(true);
      else setError(e.message);
    }
  }, []);
  useEffect(() => {
    document.title = t('Lier Discord à Zouplin');
    // Le code de Discord ne reste ni dans l'adresse ni dans l'historique.
    history.replaceState(null, '', PAGE);
    if (back.error) setError(back.error === 'access_denied' ? 'Vous avez annulé sur Discord. Rien n’a été lié.' : 'Discord a refusé la demande. Rien n’a été lié.');
    void loadConfig().then(load);
  }, [load, back]);

  const start = async () => {
    setBusy(true);
    try { location.href = (await api('/me/discord/start', { method: 'POST' })).url; } catch (e: any) { setError(e.message); setBusy(false); }
  };
  const finish = async () => {
    setBusy(true);
    try { setDone((await api('/me/discord/finish', { body: { code: back.code, state: back.state } })).username); } catch (e: any) { back.code = ''; setError(e.message); } finally { setBusy(false); }
  };

  if (login)
    return (
      <div className="vi-login">
        <div className="vi-login-for"><Ic n="link2" /> <span>Connectez-vous à Zouplin pour lier votre compte Discord</span></div>
        <Auth onAuthed={() => void load()} onPick={(a) => { setToken(a.token); void load(); }} />
      </div>
    );
  const home = <button className="big" onClick={() => location.replace('/')}>Ouvrir Zouplin</button>;
  return (
    <div className="auth-page"><div className="auth-glow" />
      <main className="auth-card sec-card" data-discord-link>
        <div className="sec-brand"><img src="/logo.svg" alt="" width={28} height={28} /> Zouplin</div>
        {done ? <><h1>Discord est lié</h1><p>Le compte Discord <b>{done}</b> est lié à <b translate="no">@{name}</b>.</p>{home}</>
          : error ? <><h1>Liaison impossible</h1><p role="alert">{error}</p>{status?.available && <button className="primary big" disabled={busy} onClick={() => { setError(''); }}>Recommencer</button>}{home}</>
          : !status ? <Spinner />
          : !status.available ? <><h1>Liaison indisponible</h1><p>La liaison avec Discord n’est pas configurée sur ce serveur.</p>{home}</>
          : back.code ? <><h1>Terminer la liaison</h1><p>Lier ce compte Discord à <b translate="no">@{name}</b> ?</p><button className="primary big" disabled={busy} onClick={() => void finish()}>Lier à @{name}</button>{home}</>
          : status.linked ? <><h1>Discord est déjà lié</h1><p><b translate="no">{status.linked.username}</b> est lié à <b translate="no">@{name}</b>.</p><button className="primary big" disabled={busy} onClick={() => void start()}>Lier un autre compte</button>{home}</>
          : <><h1>Lier Discord à Zouplin</h1><p>Compte Zouplin : <b translate="no">@{name}</b>. Zouplin garde seulement l’identifiant et le pseudo Discord. Ils ne sont pas affichés sur votre profil.</p><button className="primary big" disabled={busy} onClick={() => void start()}>Continuer avec Discord</button><button onClick={() => setLogin(true)}>Utiliser un autre compte Zouplin</button></>}
      </main>
    </div>
  );
}

/** Paramètres → Confidentialité : compte Discord lié. */
export function DiscordLinkRow() {
  const [s, setStatus] = useState<Status | null>(null);
  const load = () => api('/me/discord').then(setStatus).catch(() => {});
  useEffect(() => {
    void load();
    const again = () => { if (!document.hidden) void load(); };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  if (!s || (!s.available && !s.linked)) return null;
  const unlink = async () => {
    if (!(await uiConfirm('Délier votre compte Discord ? Pour retirer aussi l’autorisation, ouvrez Discord : Paramètres → Applications autorisées.', { ok: 'Délier', danger: true }))) return;
    try { await api('/me/discord', { method: 'DELETE' }); toast('Compte Discord délié'); void load(); } catch (e: any) { toast(e.message, 'error'); }
  };
  return (
    <div className="card row" data-discord-row>
      <div className="grow"><b><Ic n="link2" /> Compte Discord</b><p className="hint">{s.linked ? `Lié à ${s.linked.username}. Non affiché sur votre profil.` : 'Aucun compte lié.'}</p></div>
      {s.linked ? <button onClick={() => void unlink()}>Délier</button> : <button onClick={() => openExternal(publicBase(S().config?.public_url as string | undefined) + PAGE)}>Lier</button>}
    </div>
  );
}
