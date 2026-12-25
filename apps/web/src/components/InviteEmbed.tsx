// Carte d'invitation affichée sous un message contenant un lien d'invitation VELOX :
// nom, icône et nombre de membres du serveur, avec un bouton pour rejoindre sans ouvrir le lien.
import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { navigate, refreshServerList, S, setS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { ServerIcon } from './Boost';

const RE = /(?:https?:\/\/[^\s/]+)?\/invite\/([A-Za-z0-9_-]{4,32})/g;
const cache = new Map<string, Promise<any>>();

/** Codes d'invitation présents dans un texte (3 au maximum). */
export function inviteCodes(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(RE)) out.add(m[1]);
  return [...out].slice(0, 3);
}

// Liens courts de serveurs boostés : « chat.velox-panel.org/identifiant » ou « velox/identifiant ».
const VANITY_RESERVED = new Set(['api', 'media', 'uptime', 'aide', 'docs', 'doc', 'assets', 'invite', 'invites', 'admin', 'login', 'register', 'settings', 'app', 'static', 'download', 'status', 'health', 'discover', 'help', 'support', 'home', 'webhooks']);
const VANITY_RE = /(?:^|[\s(])(?:https?:\/\/)?(?:chat\.velox-panel\.org|velox)\/([a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9]))(?=$|[\s).,!?;:])/gi;

/** Identifiants de liens courts présents dans un texte (3 au maximum). */
export function vanityCodes(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(VANITY_RE)) {
    const v = m[1].toLowerCase();
    if (!VANITY_RESERVED.has(v)) out.add(v);
  }
  return [...out].slice(0, 3);
}

/** Lien vers un lien court VELOX (pas d'aperçu de page web pour ceux-là). */
export const isVanityUrl = (u: string) => /^https?:\/\/chat\.velox-panel\.org\/[a-z0-9-]{3,32}\/?$/i.test(u);

export function InviteEmbed({ code, quiet }: { code: string; quiet?: boolean }) {
  const [inv, setInv] = useState<any>(null);
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const joined = useStore((s) => (inv ? !!s.servers[inv.server.id] : false));

  useEffect(() => {
    if (!cache.has(code)) cache.set(code, api(`/invites/${encodeURIComponent(code)}`));
    cache.get(code)!.then(setInv).catch(() => setErr(true));
  }, [code]);

  if (err) return quiet ? null : <div className="invite-embed invalid"><Ic n="link" /> Invitation invalide ou expirée</div>;
  if (!inv) return <div className="invite-embed loading" />;
  const sv = inv.server;
  const join = async () => {
    if (joined) return navigate({ view: 'server', serverId: sv.id });
    setBusy(true);
    try {
      const sp = await api(`/invites/${encodeURIComponent(code)}/join`, { body: {} });
      setS({ servers: { ...S().servers, [sp.server.id]: sp } });
      await refreshServerList();
      navigate({ view: 'server', serverId: sp.server.id });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="invite-embed">
      <small className="ie-title">{inv.vanity ? <>Lien court · velox/{inv.code}</> : 'Invitation à rejoindre un serveur'}</small>
      <div className="ie-row">
        {sv.icon_effect && sv.boost_level > 0 ? <span className="ie-icon"><ServerIcon sv={sv} size={48} /></span> : sv.icon_url ? <img className="ie-icon" src={mediaUrl(sv.icon_url)} alt="" /> : <div className="ie-icon ie-letter">{sv.name.slice(0, 2).toUpperCase()}</div>}
        <div className="ie-info">
          <b>{sv.name}</b>
          <small><span className="ie-dot" /> {sv.member_count} membre{sv.member_count > 1 ? 's' : ''}</small>
        </div>
        <button className={joined ? '' : 'primary'} disabled={busy} onClick={() => void join()}>{joined ? 'Ouvrir' : 'Rejoindre'}</button>
      </div>
    </div>
  );
}
