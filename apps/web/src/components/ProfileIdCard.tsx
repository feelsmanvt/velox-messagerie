// VELOX Identity : la carte de profil elle-même. Le même affichage sert dans l'application, dans les messages,
// sur la page publique et pour l'image enregistrée. Tailles en em : tout suit la taille du texte de la carte.
import { forwardRef } from 'react';
import { cardMedia, cardShape, cardVars, type CardData, type Qr } from '../lib/card';
import { extImg } from '../lib/extimg';
import { fillCss, NAME_FONTS, nameStyle } from '../lib/profileStyle';
import { AchievementBadge } from './Badges';
import { Ic } from './Icon';

export function QrCode({ qr, className }: { qr: Qr; className?: string }) {
  return (
    <svg className={`idc-qr ${className ?? ''}`} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="QR code" shapeRendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#fff" /><path d={qr.path} fill="#000" />
    </svg>
  );
}

export const VeloxMark = () => (
  <svg className="idc-v" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#000" /><path d="M14 16h10l8 20 8-20h10L36 48h-8z" fill="#fafafa" /></svg>
);

const month = (s: string) => { const [y, m] = s.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }); };

export const ProfileIdCard = forwardRef<HTMLDivElement, { card: CardData; qr: Qr }>(function ProfileIdCard({ card: c, qr }, ref) {
  const shape = cardShape(c.design);
  const name = c.display_name || c.username;
  const bg = fillCss(c.style?.bg);
  const font = NAME_FONTS.find((f) => f.id === c.style?.font && f.id !== 'default')?.css;
  const named = c.style?.name?.colors?.length ? nameStyle({ style: c.style } as any) : font ? { fontFamily: font } : undefined;
  const banner = (
    <div className="idc-banner" style={bg ? { background: bg } : undefined}>
      {c.banner_url ? <img src={cardMedia(c.banner_url)} alt="" /> : !bg && (
        <svg viewBox="0 0 800 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">{Array.from({ length: 14 }, (_, k) => <circle key={k} cx="620" cy="210" r={24 + k * 30} />)}</svg>
      )}
    </div>
  );
  const avatar = (
    <span className={`avatar idc-avatar ${c.frame && c.frame !== 'none' ? 'frame-' + c.frame : ''}`}>
      {c.avatar_url ? <img src={extImg(c.avatar_url).src} alt="" /> : <span className="idc-letter">{name.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
  const id = (
    <div className="idc-id">
      <b className="idc-name" style={named}>{name}</b>
      <span className="idc-user">@{c.username}{c.status ? ` · ${c.status}` : ''}</span>
    </div>
  );
  const b = c.badges;
  const badges = (
    <div className="idc-badges">
      {b?.is_owner && <span className="idc-badge"><Ic n="crown" />Fondateur</span>}
      {b?.staff && <span className="idc-badge"><Ic n="shieldCheck" />Équipe</span>}
      {b?.plus && <span className="idc-badge"><Ic n="gem" />VELOX+</span>}
      {c.level != null && shape !== 'horizontal' && shape !== 'collection' && <span className="idc-badge">Niveau {c.level}</span>}
    </div>
  );
  const server = c.server && <span className="idc-server"><Ic n="users" />{c.server.vanity ? `velox/${c.server.vanity}` : c.server.name}</span>;
  const meta = (c.since || server) && <div className="idc-meta">{c.since && <span>Depuis {month(c.since)}</span>}{server}</div>;
  const icons = !!c.achievements?.length && <div className="idc-icons">{c.achievements.map((a) => <span key={a.code} className="idc-ach-ico"><AchievementBadge code={a.code} size={26} title={a.name} /></span>)}</div>;
  const bio = c.bio && <p className="idc-bio">{c.bio}</p>;
  const foot = <div className="idc-foot"><span className="idc-logo"><VeloxMark />VELOX Identity</span><span className="idc-number">{c.number}</span></div>;
  const code = <div className="idc-code"><QrCode qr={qr} /><small>Scannez pour m'ajouter</small></div>;
  const level = c.level != null && <span className="idc-level">Niveau <b>{c.level}</b></span>;

  return (
    <div ref={ref} className={`idc idc-${shape}`} style={cardVars(c.design)}>
      {shape === 'collection' ? (
        <div className="idc-in">
          <div className="idc-top">{id}{level}</div>
          <div className="idc-window">{banner}{avatar}</div>
          {(b || meta) && <div className="idc-line">{badges}{meta}</div>}
          {!!c.achievements?.length && <div className="idc-achs">{c.achievements.map((a) => <span key={a.code} className="idc-ach"><AchievementBadge code={a.code} size={20} /><b>{a.name}</b><small>{a.description}</small></span>)}</div>}
          <div className="idc-bottom">{bio || <span className="idc-bio" />}<QrCode qr={qr} /></div>
          {foot}
        </div>
      ) : (
        <>
          {banner}{icons}
          <div className="idc-main">
            {shape === 'vertical' ? <>{avatar}{id}{bio}{badges}{meta}{code}</> : (
              <>
                <div className="idc-left"><div className="idc-face">{avatar}{shape === 'horizontal' && meta}</div>{id}{bio}{badges}{shape === 'square' && meta}</div>
                <div className="idc-right">{shape === 'horizontal' && level}{code}</div>
              </>
            )}
          </div>
          {foot}
        </>
      )}
    </div>
  );
});

/** Carte ajustée à la largeur disponible. */
export const FitCard = forwardRef<HTMLDivElement, { card: CardData; qr: Qr; size?: number }>(function FitCard({ size = 16, ...p }, ref) {
  return <div className="idc-fit" style={{ ['--idc-size' as any]: `${size}px` }}><ProfileIdCard ref={ref} {...p} /></div>;
});
