// Aperçu de lien sous un message (titre, description, image) avec lecteur intégré
// pour YouTube et TikTok. Les données et les images passent par le serveur Zouplin :
// les sites visés ne voient pas l'adresse IP des membres.
import { useEffect, useState } from 'react';
import { api, API_BASE } from '../lib/api';
import { Ic } from './Icon';
import { isCardUrl } from '../lib/card';
import { isVanityUrl } from './InviteEmbed';

const URL_RE = /\bhttps?:\/\/[^\s<>]+[^\s<>.,:;"')\]!?]/g;
const INVITE_RE = /\/invite\/[A-Za-z0-9_-]{4,32}/;
const cache = new Map<string, Promise<any>>();

/** Liens à prévisualiser dans un texte (hors code, liens <…> et invitations ; 3 au maximum). */
export function previewUrls(text: string): string[] {
  if (/^\s*\[\[[a-z]+:/.test(text)) return []; // actions, commandes de bots
  const clean = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/<https?:\/\/[^\s>]+>/g, ' ').replace(/\|\|[\s\S]*?\|\|/g, ' ');
  const out = new Set<string>();
  for (const m of clean.matchAll(URL_RE)) {
    const u = m[0];
    if (INVITE_RE.test(u) || isVanityUrl(u) || isCardUrl(u) || /^https?:\/\/(media\.tenor\.com|static\.klipy\.com|[^/]*\.giphy\.com)\//.test(u)) continue;
    out.add(u);
  }
  return [...out].slice(0, 3);
}

function load(url: string): Promise<any> {
  if (!cache.has(url)) cache.set(url, api(`/embed?url=${encodeURIComponent(url)}`).catch(() => null));
  return cache.get(url)!;
}

const img = (u?: string | null) => (u ? API_BASE + u : '');

export function LinkEmbed({ url }: { url: string }) {
  const [e, setE] = useState<any>(undefined);
  const [play, setPlay] = useState(false);
  useEffect(() => {
    let alive = true;
    void load(url).then((v) => alive && setE(v));
    return () => { alive = false; };
  }, [url]);
  if (!e) return null;

  if (e.image_only) {
    return (
      <div className="link-embed image-only">
        <img src={img(e.image)} alt="" loading="lazy" />
      </div>
    );
  }

  const v = e.video;
  const vertical = !!v?.vertical;
  const player = v?.kind === 'youtube'
    ? `https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&rel=0`
    : v?.kind === 'tiktok' ? `https://www.tiktok.com/player/v1/${v.id}?autoplay=1&rel=0&description=0` : null;
  const big = !!v || e.large;

  return (
    <div className="link-embed" style={e.color ? { borderLeftColor: e.color } : undefined}>
      {e.provider && <div className="le-provider">{e.provider}</div>}
      {e.author && <div translate="no" className="le-author">{e.author}</div>}
      {e.title && <a translate="no" href="#" className="le-title" data-link={e.url} rel="noopener noreferrer">{e.title}</a>}
      {e.description && !v && <div translate="no" className="le-desc">{e.description}</div>}
      {player && play && !(window as any).VeloxAndroid ? (
        <div className={`le-media le-player ${vertical ? 'vertical' : ''}`}>
          <iframe src={player} title={e.title ?? 'Vidéo'} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
        </div>
      ) : e.image && big ? (
        <div className={`le-media ${vertical ? 'vertical' : ''}`}>
          <img src={img(e.image)} alt="" loading="lazy" />
          {player && (
            <button className="le-play" title="Lire la vidéo" onClick={() => {
              // Application Android : pas de lecteur intégré. Le pont natif (VeloxAndroid) est injecté
              // dans toutes les iframes de la WebView, donc une page tierce pourrait l'appeler.
              const w = window as any;
              if (w.VeloxAndroid?.openUrl) w.VeloxAndroid.openUrl(e.url);
              else setPlay(true);
            }}>
              <Ic n="play" />
            </button>
          )}
        </div>
      ) : null}
      {e.image && !big && <img className="le-thumb" src={img(e.image)} alt="" loading="lazy" />}
    </div>
  );
}
