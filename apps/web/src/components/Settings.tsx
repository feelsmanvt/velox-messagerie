import { MyFiles } from './MyFiles';
import { LanguagePicker, startTour } from './Help';
import { openIdeas } from './Ideas';
import { canSpeak, localVoices, RATES, setVoice, useSpeech } from '../lib/speech';
import { BubbleSettings, PcTab, ShortcutsTab } from './Shortcuts';
import { BotKits } from './BotKits';
import { ThemeEditor } from './ThemeEditor';
import { BirthdaySection, ReferralTab } from './Social';
import { canOverlay } from '../lib/overlay';
import { OverlaySettings } from './OverlaySettings';
import { ColorAssist, FlashAssist } from './Assist';
import { ClockTab } from './Clock';
import { LoansTab } from './Loans';
import { PlaytimeTab } from './Playtime';
import { OfflineSettings } from './Offline';
import { PasskeySection } from './Passkeys';
import { LockTab, ProtectedNote, PwnedNote } from './Security';
import { lockSupported } from '../lib/lock';
import { DeviceList } from './Devices';
import { LANGS } from '../lib/ai';
import { syncPush } from '../lib/push';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { UpdateCheck } from './UpdatePrompt';
import { Ic } from './Icon';
import { ProfileEffect, RewardPicker } from './ProfileEffects';
import { HELP_URL, openExternal } from '../lib/external';
import { TimezoneSelect } from './TimezoneSelect';
import { openProcessedMic, type Mic } from '../lib/noise';
import { reloadMic } from '../lib/voice';
import { cropImage } from '../lib/crop';
import { bannerStyle, fillCss, NAME_FONTS, nameStyle, PRESETS, profileCardStyle, styleOf, type Fill, type ProfileStyle } from '../lib/profileStyle';
import { clientKind } from '../lib/api';
// Paramètres utilisateur : profil, profils multiples, compte & 2FA, sessions, confidentialité,
// apparence, sons, notifications, Mode Développeur, données personnelles (RGPD), succès.
import React, { useEffect, useRef, useState } from 'react';
import { api, mediaUrl, uploadFile } from '../lib/api';
import { rewrapForNewPassword } from '../lib/crypto';
import { refreshActivity } from '../lib/activity';
import { logout } from '../lib/session';
import { deviceZoom, discordPresence, isDesktopApp, setDiscordPresence, zoomSupported, DEFAULTS, FONTS, setDeviceZoom, settings, THEMES, updateSettings, useSettings } from '../lib/settings';
import { playSound, SOUNDS } from '../lib/sounds';
import { LANGUAGES, loc, t as tr } from '../lib/i18n';
import { openModal, getUser, displayName, S, setS, toast, useStore } from '../lib/store';
import { SettingsShell, type SettingsGroup } from './SettingsShell';
import { Avatar, Badge, copy, fmtDate, Modal, Toggle, useNarrow } from './ui';
import { canPickOutput, reapplySinks } from '../lib/audioOut';
import { AchievementBadge, PlusBadge } from './Badges';

import { DevPortal, ThemeGallery } from './Features';
import CardStudio from './CardStudio';
import ConnectedSites from './ConnectedSites';
import { DiscordLinkRow } from './DiscordLink';
import IdentityDev from './IdentityDev';
import { PttSettings } from './Voice2';

/** « Ne pas déranger » programmé : aucune notification push sur ces heures (fuseau du compte). */
function DndSchedule() {
  const cur = (useStore((st) => st.me?.settings as any)?.dndSchedule) ?? { enabled: false, from: '22:00', to: '08:00' };
  const set = (patch: any) => void updateSettings({ dndSchedule: { ...cur, ...patch } } as any);
  return (
    <>
      <h3>Ne pas déranger programmé</h3>
      <Toggle checked={!!cur.enabled} onChange={(v) => set({ enabled: v })} label="Couper les notifications chaque jour"
        hint="Pendant cette plage horaire, aucune notification n'est envoyée sur vos appareils. Les messages restent dans l'app." />
      {cur.enabled && (
        <div className="row">
          <label>De<input type="time" value={cur.from} onChange={(e) => set({ from: e.target.value })} /></label>
          <label>À<input type="time" value={cur.to} onChange={(e) => set({ to: e.target.value })} /></label>
        </div>
      )}
    </>
  );
}

type Tab = 'clock' | 'loans' | 'playtime' | 'files' | 'shortcuts' | 'pc' | 'profile' | 'referral' | 'plus' | 'profiles' | 'account' | 'sessions' | 'privacy' | 'appearance' | 'accessibility' | 'voice' | 'sounds' | 'notifications' | 'achievements' | 'developer' | 'data' | 'update' | 'themes' | 'bots' | 'sites' | 'identity' | 'card' | 'lock';

const GROUPS: SettingsGroup<Tab>[] = [
  ['Mon compte', [
    { key: 'profile', icon: 'user', label: 'Mon profil', words: 'pseudo nom avatar photo banniere biographie anniversaire couleur' },
    { key: 'account', icon: 'lock', label: 'Compte & sécurité', words: 'mot de passe mail e-mail double authentification cle acces empreinte supprimer' },
    { key: 'sessions', icon: 'screen', label: 'Appareils & connexions', words: 'session deconnecter qr code scanner ordinateur prete perdu effacer' },
    { key: 'clock', icon: 'clock', label: 'Statut et heure', words: 'fuseau horaire presence absent travail dormir programme' },
    { key: 'loans', icon: 'handshake', label: 'Prêts', words: 'preter emprunter rendre objet ami' },
    { key: 'playtime', icon: 'game', label: 'Temps de jeu', words: 'heures jeu partie minutes' },
    { key: 'privacy', icon: 'eyeOff', label: 'Confidentialité', words: 'bloquer qui peut message ami' },
    { key: 'lock', icon: 'fingerprint', label: 'Verrouillage et écran', words: 'code capture empreinte urgence' },
    { key: 'profiles', icon: 'users', label: 'Profils multiples' },
    { key: 'card', icon: 'idCard', label: 'Zouplin Identity', words: 'carte qr code' },
  ]],
  ['Avantages', [
    { key: 'plus', icon: 'gem', label: 'Zouplin+' },
    { key: 'achievements', icon: 'trophy', label: 'Niveaux & succès', words: 'xp badge' },
    { key: 'referral', icon: 'userPlus', label: 'Parrainage', words: 'inviter ami lien' },
  ]],
  ['Affichage et son', [
    { key: 'appearance', icon: 'palette', label: 'Apparence', words: 'theme langue couleur sombre clair fond police' },
    { key: 'themes', icon: 'sparkles', label: 'Galerie de thèmes' },
    { key: 'accessibility', icon: 'accessibility', label: 'Accessibilité', words: 'taille texte dyslexie voix haute animation contraste' },
    { key: 'notifications', icon: 'bell', label: 'Notifications', words: 'bulle ne pas deranger silence' },
    { key: 'sounds', icon: 'volume', label: 'Sons' },
    { key: 'voice', icon: 'mic', label: 'Voix & vidéo', words: 'micro casque camera appel bruit' },
  ]],
  ['Application', [
    { key: 'shortcuts', icon: 'keyboard', label: 'Raccourcis clavier', words: 'touche' },
    { key: 'pc', icon: 'screen', label: 'Application PC', words: 'demarrage windows jeu' },
    { key: 'sites', icon: 'link2', label: 'Sites connectés' },
    { key: 'files', icon: 'hardDrive', label: 'Mes fichiers', words: 'place stockage gros supprimer video photo' },
    { key: 'data', icon: 'download', label: 'Mes données', words: 'exporter stockage hors ligne' },
    { key: 'update', icon: 'retry', label: 'Mises à jour', words: 'version' },
  ]],
  ['Développeurs', [
    { key: 'developer', icon: 'tools', label: 'Mode Développeur', words: 'css personnalise' },
    { key: 'bots', icon: 'bot', label: 'Mes bots', words: 'developpeurs jeton' },
    { key: 'identity', icon: 'key', label: 'Zouplin Connect' },
  ]],
  ['Aide', [
    { icon: 'help', label: "Centre d'aide", run: () => openExternal(HELP_URL) },
    { icon: 'compass', label: 'Refaire la visite guidée', run: () => startTour() },
    { icon: 'bulb', label: 'Boîte à idées', run: () => openIdeas() },
    { icon: 'bug', label: 'Signaler un bug', run: () => openModal('bug') },
    { icon: 'logout', label: 'Déconnexion', danger: true, run: async () => { if (await uiConfirm('Se déconnecter ?')) void logout(); } },
  ]],
];

export default function SettingsModal({ tab: initial }: { tab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initial ?? 'profile');
  const narrow = useNarrow();
  // Zouplin Connect en bêta privée : rubriques visibles des comptes invités, ou déjà reliés à un site.
  const identityOn = !!useStore((s) => s.config)?.features?.identity;
  const [identity, setIdentity] = useState<{ member: boolean; sites: unknown[] } | null>(null);
  useEffect(() => {
    if (identityOn) api('/me/identity').then(setIdentity).catch(() => {});
  }, [identityOn]);
  const shown = (k: Tab) => (k === 'pc' ? isDesktopApp() : k === 'shortcuts' ? !narrow : k === 'lock' ? lockSupported() : k === 'identity' ? !!identity?.member : k === 'sites' ? !!identity && (identity.member || identity.sites.length > 0) : true);
  return (
    <SettingsShell title="Paramètres" tab={tab} setTab={setTab} direct={!!initial}
      groups={GROUPS.map(([name, items]) => [name, items.filter((i) => !i.key || shown(i.key))])}>
      {tab === 'profile' && <><ProfileTab /><BirthdaySection /></>}
      {tab === 'clock' && <ClockTab />}
      {tab === 'loans' && <LoansTab />}
      {tab === 'playtime' && <PlaytimeTab />}
      {tab === 'referral' && <ReferralTab />}
      {tab === 'plus' && <PlusTab />}
      {tab === 'profiles' && <ProfilesTab />}
      {tab === 'card' && <CardStudio />}
      {tab === 'achievements' && <AchievementsTab />}
      {tab === 'account' && <AccountTab />}
      {tab === 'sessions' && <SessionsTab />}
      {tab === 'privacy' && <PrivacyTab />}
      {tab === 'lock' && <LockTab />}
      {tab === 'appearance' && <AppearanceTab />}
      {tab === 'accessibility' && <AccessibilityTab />}
      {tab === 'voice' && <><VoiceTab /><h3>Appuyer pour parler</h3><PttSettings /></>}
      {tab === 'sounds' && <SoundsTab />}
      {tab === 'notifications' && <><NotificationsTab /><BubbleSettings /><DndSchedule /></>}
      {tab === 'shortcuts' && <ShortcutsTab />}
      {tab === 'pc' && <PcTab />}
      {tab === 'developer' && <DeveloperTab />}
      {tab === 'themes' && <><h3>Galerie de thèmes</h3><ThemeGallery /></>}
      {tab === 'bots' && <><h3>Mes bots</h3><DevPortal /><BotKits /></>}
      {tab === 'sites' && <ConnectedSites />}
      {tab === 'identity' && <IdentityDev />}
      {tab === 'files' && <MyFiles />}
      {tab === 'data' && <DataTab />}
      {tab === 'update' && <><h3>Mises à jour</h3><UpdateCheck /></>}
    </SettingsShell>
  );
}


function ImagePick({ label, value, onChange, round }: { label: string; value?: string | null; onChange: (url: string | null) => void; round?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="image-pick">
      <small>{label}</small>
      <div className={`ip-preview ${round ? 'round' : ''}`} style={value ? { backgroundImage: `url(${mediaUrl(value)})` } : undefined} />
      <div className="row">
        <label className="btn">
          {busy ? 'Envoi…' : 'Choisir'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            hidden
            onChange={async (e) => {
              const picked = e.target.files?.[0];
              e.target.value = '';
              if (!picked) return;
              if (picked.size > 8 * 1024 * 1024) return toast('Image trop lourde (8 Mo max)', 'error');
              const f = await cropImage(picked, round ? 'avatar' : 'banner');
              if (!f) return;
              setBusy(true);
              try {
                onChange((await uploadFile(f, f.name)).url);
              } catch (er: any) {
                toast(er.message, 'error');
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
        {value && <button onClick={() => onChange(null)}>Retirer</button>}
      </div>
    </div>
  );
}

/** Choix : aucune, couleur unie ou dégradé (2-3 couleurs, angle, modèles). */
function FillEditor({ label, value, onChange }: { label: string; value?: Fill; onChange: (f: Fill | undefined) => void }) {
  const n = value?.colors.length ?? 0;
  const mode = n === 0 ? 'none' : n === 1 ? 'solid' : 'gradient';
  const cols = value?.colors ?? [];
  const setCol = (i: number, c: string) => onChange({ ...value, colors: cols.map((x, j) => (j === i ? c : x)) });
  return (
    <div className="fill-editor">
      <span className="fill-label">{label}</span>
      <div className="seg">
        <button type="button" className={mode === 'none' ? 'active' : ''} onClick={() => onChange(undefined)}>Aucune</button>
        <button type="button" className={mode === 'solid' ? 'active' : ''} onClick={() => onChange({ colors: [cols[0] ?? '#ffffff'] })}>Couleur</button>
        <button type="button" className={mode === 'gradient' ? 'active' : ''} onClick={() => onChange({ colors: cols.length > 1 ? cols : [cols[0] ?? '#f72585', '#4cc9f0'], angle: value?.angle ?? 90 })}>Dégradé</button>
      </div>
      {mode !== 'none' && (
        <div className="fill-row">
          {cols.map((c, i) => <input key={i} type="color" value={c} onChange={(e) => setCol(i, e.target.value)} />)}
          {mode === 'gradient' && cols.length < 3 && <button type="button" className="small" onClick={() => onChange({ ...value!, colors: [...cols, '#ffffff'] })}><Ic n="plus" /></button>}
          {mode === 'gradient' && cols.length > 2 && <button type="button" className="small" onClick={() => onChange({ ...value!, colors: cols.slice(0, 2) })}><Ic n="x" /></button>}
          <span className="fill-swatch" style={{ background: fillCss(value) }} />
        </div>
      )}
      {mode === 'gradient' && (
        <>
          <label className="fill-angle">Angle {value?.angle ?? 90}°
            <input type="range" min={0} max={360} step={5} value={value?.angle ?? 90} onChange={(e) => onChange({ ...value!, angle: Number(e.target.value) })} />
          </label>
          <div className="fill-presets">
            {PRESETS.map((p) => (
              <button type="button" key={p.label} title={p.label} style={{ background: fillCss({ colors: p.colors, angle: 90 }) }} onClick={() => onChange({ colors: p.colors, angle: value?.angle ?? 90 })} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ProfileTab() {
  const me = useStore((s) => s.me)!;
  const [rewards, setRewards] = useState<any>(null);
  const [d, setD] = useState({
    display_name: me.display_name ?? '',
    bio: me.bio ?? '',
    avatar_url: me.avatar_url ?? null,
    banner_url: me.banner_url ?? null,
    accent_color: me.accent_color ?? '#262626',
    frame: me.frame ?? 'none',
    profile_effect: me.profile_effect ?? 'none',
    timezone: me.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const [style, setStyle] = useState<ProfileStyle>(() => ({ ...styleOf(me) }));
  useEffect(() => {
    api('/rewards').then(setRewards).catch(() => {});
  }, []);
  const save = async () => {
    try {
      const u = await api('/me', { method: 'PATCH', body: { ...d, avatar_url: d.avatar_url ?? '', banner_url: d.banner_url ?? '', style } });
      setS({ me: { ...S().me!, ...u }, users: { ...S().users, [u.id]: { ...S().users[u.id], ...u } } });
      toast('Profil enregistré');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const preview = { ...me, ...d, style };
  return (
    <div className="settings-split">
      <div className="col">
        <h3>Mon profil</h3>
        <label>Nom affiché<input value={d.display_name} maxLength={32} onChange={(e) => setD({ ...d, display_name: e.target.value })} placeholder={me.username} /></label>
        <label>Biographie (Markdown)<textarea rows={4} maxLength={500} value={d.bio} onChange={(e) => setD({ ...d, bio: e.target.value })} /></label>
        <div className="row wrap image-picks">
          <ImagePick label="Avatar" round value={d.avatar_url} onChange={(v) => setD({ ...d, avatar_url: v })} />
          <ImagePick label="Bannière" value={d.banner_url} onChange={(v) => setD({ ...d, banner_url: v })} />
        </div>
        <label>Couleur d'accent
          <span className="hint">Colore votre nom (si aucun style de nom n'est choisi), le contour de votre carte de profil et la bannière quand vous n'avez pas d'image.</span>
          <span className="row"><input type="color" value={d.accent_color} onChange={(e) => setD({ ...d, accent_color: e.target.value })} />
            <button type="button" className="small" onClick={() => setD({ ...d, accent_color: '' })}>Aucune</button></span>
        </label>
        <FillEditor label="Couleur du nom" value={style.name} onChange={(f) => setStyle({ ...style, name: f })} />
        <FillEditor label="Fond du profil" value={style.bg} onChange={(f) => setStyle({ ...style, bg: f })} />
        <label>Police du nom
          <select value={style.font ?? 'default'} onChange={(e) => setStyle({ ...style, font: e.target.value })}>
            {NAME_FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
        <Toggle checked={!!style.glow} onChange={(v) => setStyle({ ...style, glow: v })} label="Halo lumineux autour du nom" />
        <label>Fuseau horaire<TimezoneSelect value={d.timezone} onChange={(tz) => setD({ ...d, timezone: tz })} /></label>
        {rewards && (
          <>
            <div className="field">
              <span className="field-label">Cadre d'avatar</span>
              <RewardPicker kind="frame" list={rewards.frames} me={me} value={d.frame} onChange={(v) => setD({ ...d, frame: v })} />
            </div>
            <div className="field">
              <span className="field-label">Effet de profil</span>
              <RewardPicker kind="effect" list={rewards.effects} me={me} value={d.profile_effect} onChange={(v) => setD({ ...d, profile_effect: v })} />
            </div>
          </>
        )}
        <button className="primary" onClick={() => void save()}>Enregistrer</button>
      </div>
      <div className={`profile-mini effect-${preview.profile_effect}`} style={profileCardStyle(preview)}>
        <ProfileEffect code={preview.profile_effect} color={preview.accent_color} />
        <div className="pm-banner" style={bannerStyle(preview, mediaUrl)} />
        <Avatar user={preview} size={80} />
        <h3><span style={nameStyle(preview)}>{preview.display_name || me.username}</span></h3>
        <small>@{me.username}</small>
        <div className="pm-level">Niveau {me.level} · {me.title}</div>
        <small className="hint">Aperçu</small>
      </div>
    </div>
  );
}

function PlusTab() {
  const me = useStore((s) => s.me)!;
  const [rewards, setRewards] = useState<any>(null);
  const [shields, setShields] = useState<any>(null);
  useEffect(() => void api('/rewards').then(setRewards).catch(() => {}), []);
  useEffect(() => void api('/me/flame-shields').then(setShields).catch(() => {}), []);
  const active = !!me.plus;
  return (
    <div className="col">
      <div className="plus-hero">
        <PlusBadge size={40} />
        <div>
          <h3>Zouplin+</h3>
          <p className="hint">{active ? `Actif jusqu'au ${fmtDate(me.plus_until)}.` : "5 € par mois. Le paiement en ligne arrive bientôt : pour l'instant, Zouplin+ est offert par l'équipe."}</p>
        </div>
      </div>
      <h4>Inclus</h4>
      <ul className="plus-perks">
        <li><Ic n="upload" /> <span>Fichiers jusqu'à <b>500 Mo</b> au lieu de 50 Mo</span></li>
        <li><Ic n="screen" /> <span>Partage d'écran en <b>1080p 60 i/s</b>, jusqu'à la 4K selon votre écran (720p 30 i/s en gratuit)</span></li>
        <li><Ic n="user" /> <span><b>Profil par serveur</b> : un avatar, une bannière et une bio différents sur chaque serveur</span></li>
        <li><Ic n="shieldCheck" /> <span><b>1 bouclier de flamme par mois</b>, utilisé tout seul pour ne pas perdre une série</span></li>
        <li><Ic n="alarm" /> <span>Rappels et messages programmés <b>illimités</b> (10 en attente en gratuit)</span></li>
        <li><Ic n="stats" /> <span><b>Statistiques avancées</b> sur vos serveurs : heures d'activité, rétention, sources d'invitation</span></li>
        <li><Ic n="rocket" /> <span><b>2 boosts de serveur</b>, à placer sur les serveurs de votre choix</span></li>
        <li><Ic n="sparkles" /> <span>5 cadres d'avatar et 5 effets de profil exclusifs</span></li>
        <li><PlusBadge size={16} /> <span>Le badge Zouplin+, affiché en plus de votre badge de succès</span></li>
        <li><Ic n="users" /> <span>10 profils multiples au lieu de 3</span></li>
      </ul>
      {shields && (
        <p className="hint"><Ic n="shieldCheck" /> {active ? <>Bouclier de flamme du mois : <b>{shields.monthly ? 'disponible' : 'déjà utilisé'}</b>. </> : null}Boucliers en réserve : <b>{shields.extra}</b>.</p>
      )}
      <table className="plus-compare">
        <thead><tr><th /><th>Gratuit</th><th>Zouplin+</th></tr></thead>
        <tbody>
          <tr><td>Taille des fichiers</td><td>50 Mo</td><td>500 Mo</td></tr>
          <tr><td>Partage d'écran</td><td>720p 30 i/s</td><td>1080p 60 i/s · 4K</td></tr>
          <tr><td>Rappels et messages programmés</td><td>10 en attente</td><td>Illimités</td></tr>
          <tr><td>Profils multiples</td><td>3</td><td>10</td></tr>
          <tr><td>Profil par serveur</td><td>—</td><td>✓</td></tr>
          <tr><td>Bouclier de flamme</td><td>—</td><td>1 par mois</td></tr>
          <tr><td>Boosts de serveur inclus</td><td>—</td><td>2</td></tr>
          <tr><td>Chiffrement, double authentification, modération</td><td>✓</td><td>✓</td></tr>
        </tbody>
      </table>
      <p className="hint">La sécurité et la vie privée ne sont jamais payantes : chiffrement de bout en bout, double authentification et outils de modération restent gratuits pour tous.</p>
      {rewards && (
        <>
          <h4>Cadres exclusifs</h4>
          <div className="plus-frames">
            {rewards.frames.filter((f: any) => f.plus).map((f: any) => (
              <div key={f.code} className="plus-frame">
                <Avatar user={{ ...me, frame: f.code }} size={56} />
                <small>{f.name}</small>
              </div>
            ))}
          </div>
          <h4>Effets exclusifs</h4>
          <div className="plus-frames">
            {rewards.effects.filter((f: any) => f.plus).map((f: any) => (
              <div key={f.code} className="plus-effect"><ProfileEffect code={f.code} color={me.accent_color} /><small>{f.name}</small></div>
            ))}
          </div>
          {active && <p className="hint">Choisissez-les dans Mon profil (cadre d'avatar et effet de profil). Le profil par serveur se règle depuis votre profil sur chaque serveur : « Profil sur ce serveur ».</p>}
        </>
      )}
    </div>
  );
}

function ProfilesTab() {
  const [list, setList] = useState<any[]>([]);
  const [name, setName] = useState('');
  const load = () => api('/me/profiles').then(setList).catch(() => {});
  useEffect(() => void load(), []);
  const me = useStore((s) => s.me)!;
  return (
    <div className="col">
      <h3>Profils multiples</h3>
      <p className="hint">Préparez plusieurs identités visuelles (travail, jeux, amis…) et basculez de l'une à l'autre en un clic. Votre pseudo et vos conversations restent les mêmes.</p>
      <small className="hint">{list.length} / {me.plus || me.is_owner ? 10 : 3} profils{!(me.plus || me.is_owner) && ' · 10 avec Zouplin+'}</small>
      {list.map((p) => (
        <div key={p.id} className="friend-row">
          <Avatar user={{ ...me, avatar_url: p.avatar_url, frame: p.frame }} size={36} />
          <div className="row-info"><b>{p.name}</b><small>{p.display_name || me.username}</small></div>
          <button className="primary" onClick={async () => {
            const u = await api(`/me/profiles/${p.id}/activate`, { body: {} });
            setS({ me: { ...S().me!, ...u } });
            toast(`Profil « ${p.name} » activé`);
          }}>Activer</button>
          <button className="icon-btn danger" onClick={async () => { await api(`/me/profiles/${p.id}`, { method: 'DELETE' }); void load(); }}><Ic n="trash" /></button>
        </div>
      ))}
      <form className="row" onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api('/me/profiles', { body: { name, display_name: me.display_name, avatar_url: me.avatar_url, banner_url: me.banner_url, bio: me.bio, accent_color: me.accent_color, frame: me.frame, profile_effect: me.profile_effect } });
          setName('');
          void load();
        } catch (er: any) {
          toast(er.message, 'error');
        }
      }}>
        <input placeholder="Nom du profil (ex. Travail)" value={name} onChange={(e) => setName(e.target.value)} maxLength={32} />
        <button disabled={!name.trim()}>Enregistrer l'apparence actuelle</button>
      </form>
    </div>
  );
}

function AchievementsTab() {
  const me = useStore((s) => s.me)!;
  const [catalog, setCatalog] = useState<any[]>([]);
  const [mine, setMine] = useState<any[]>([]);
  const [rewards, setRewards] = useState<any>(null);
  useEffect(() => {
    api('/achievements').then(setCatalog).catch(() => {});
    api('/me/achievements').then(setMine).catch(() => {});
    api('/rewards').then(setRewards).catch(() => {});
  }, []);
  const p = me.xp_progress ?? { current_level_xp: 0, next_level_xp: 100 };
  const pct = Math.min(100, (100 * ((me.xp ?? 0) - p.current_level_xp)) / Math.max(1, p.next_level_xp - p.current_level_xp));
  const unlocked = new Map(mine.map((a) => [a.code, a.unlocked_at]));
  const setBadge = async (badge: string) => {
    try {
      setS({ me: { ...S().me!, ...(await api('/me', { method: 'PATCH', body: { badge } })) } });
      toast(badge ? 'Badge affiché sur votre profil' : 'Badge retiré du profil');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="col">
      <h3>Niveau {me.level} — {me.title}</h3>
      <p className="hint">Touchez l'étoile d'un succès débloqué pour l'afficher à côté de votre nom (un seul à la fois).</p>
      <div className="xp-bar"><span style={{ width: `${pct}%` }} /></div>
      <small className="hint">{me.xp} XP · prochain niveau à {p.next_level_xp} XP</small>
      {rewards && (
        <p className="hint">Titres : {rewards.titles.map((t: any) => `${tr(t.title)} (niv. ${t.level})`).join(' · ')}</p>
      )}
      <h4>Succès ({mine.length}/{catalog.length})</h4>
      <div className="achievements">
        {catalog.map((a) => {
          const featured = (me as any).style?.badge === a.code;
          return (
            <div key={a.code} className={`achievement ${unlocked.has(a.code) ? 'unlocked' : ''} ${featured ? 'featured' : ''}`}>
              <span className="ach-icon"><AchievementBadge code={a.code} size={34} /></span>
              <div className="grow">
                <b>{a.name}</b>
                <small>{a.description}</small>
                {unlocked.has(a.code) && <small className="ok-text">Débloqué le {fmtDate(unlocked.get(a.code))}</small>}
              </div>
              {unlocked.has(a.code) && (
                <button className={`icon-btn ${featured ? 'active' : ''}`} title={featured ? 'Retirer du profil' : 'Afficher sur mon profil'} onClick={() => void setBadge(featured ? '' : a.code)}>
                  <Ic n="star" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Changement de @ : accepté seulement s'il n'est pas déjà pris (le nom affiché, lui, est libre). */
function UsernameEditor() {
  const me = useStore((s) => s.me)!;
  const [name, setName] = useState(me.username);
  const [state, setState] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const clean = name.trim().replace(/^@/, '');
  const same = clean === me.username;

  useEffect(() => {
    setState(null);
    if (same || !clean) return;
    if (!/^[A-Za-z0-9]{3,32}$/.test(clean)) {
      setState({ ok: false, msg: '3 à 32 caractères : lettres et chiffres uniquement, sans caractère spécial' });
      return;
    }
    const t = setTimeout(async () => {
      try {
        const r = await api(`/users/username-available?username=${encodeURIComponent(clean)}`);
        setState(r.available ? { ok: true, msg: 'Disponible' } : { ok: false, msg: r.reason ?? 'Ce @ est déjà pris' });
      } catch (e: any) {
        setState({ ok: false, msg: e.message });
      }
    }, 350);
    return () => clearTimeout(t);
  }, [clean, same]);

  const save = async () => {
    setBusy(true);
    try {
      const updated = await api('/me/username', { method: 'PUT', body: { username: clean } });
      setS({ me: { ...S().me!, ...updated } });
      toast(`Votre @ est maintenant @${clean}`);
      setState(null);
    } catch (e: any) {
      setState({ ok: false, msg: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h4>Changer de @</h4>
      <p className="hint">Votre @ est unique : il ne peut pas être déjà utilisé par un autre compte. Le nom affiché n'a pas cette limite.</p>
      <div className="username-edit">
        <span className="username-at">@</span>
        <input value={name} maxLength={33} autoComplete="off" spellCheck={false} onChange={(e) => setName(e.target.value)} />
      </div>
      {state && <small className={state.ok ? 'username-ok' : 'username-bad'}><Ic n={state.ok ? 'check' : 'x'} /> {state.msg}</small>}
      <button disabled={busy || same || !state?.ok} onClick={() => void save()}>Modifier le @</button>
    </>
  );
}

function AccountTab() {
  const me = useStore((s) => s.me)!;
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [setup, setSetup] = useState<any>(null);
  const [code, setCode] = useState('');
  const [enablePw, setEnablePw] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disable, setDisable] = useState({ password: '', code: '' });

  const changePassword = async () => {
    try {
      if (pw.next !== pw.confirm) throw new Error('Les mots de passe ne correspondent pas');
      const rewrapped = await rewrapForNewPassword(pw.current, pw.next).catch(() => null);
      await api('/me/password', { body: { current_password: pw.current, new_password: pw.next, new_password_confirm: pw.confirm, e2ee_private_key_enc: rewrapped } });
      setPw({ current: '', next: '', confirm: '' });
      setS({ me: { ...S().me!, login_protected: false } as any });
      toast('Mot de passe modifié — les autres sessions ont été déconnectées');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const startSetup = async () => {
    try {
      setSetup(await api('/me/2fa/setup', { body: {} }));
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const enable = async () => {
    try {
      const r = await api('/me/2fa/enable', { body: { code, password: enablePw } });
      setCodes(r.backup_codes);
      setSetup(null);
      setCode('');
      setEnablePw('');
      setS({ me: { ...S().me!, totp_enabled: true } });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const doDisable = async () => {
    try {
      await api('/me/2fa/disable', { body: disable });
      setS({ me: { ...S().me!, totp_enabled: false } });
      setDisable({ password: '', code: '' });
      toast('Double authentification désactivée');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const regen = async () => {
    const c = (await uiPrompt('Code de votre application d\'authentification :'));
    if (!c) return;
    try {
      setCodes((await api('/me/2fa/backup-codes', { body: { code: c } })).backup_codes);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  return (
    <div className="col">
      <h3>Compte</h3>
      <dl>
        <dt>Pseudo</dt><dd>@{me.username} {me.is_owner && <Badge color="var(--accent)">Owner</Badge>}</dd>
        <dt>E-mail</dt><dd>{me.email} {me.email_verified ? <Badge color="var(--ok)">Vérifiée</Badge> : <Badge>Non vérifiée</Badge>}</dd>
        <dt>Identifiant</dt><dd>{me.id}</dd>
        <dt>Membre depuis</dt><dd>{fmtDate(me.created_at)}</dd>
      </dl>

      <UsernameEditor />

      <ProtectedNote />
      <h4>Changer de mot de passe</h4>
      <input type="password" placeholder="Mot de passe actuel" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
      <input type="password" placeholder="Nouveau mot de passe (10 caractères min.)" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
      <input type="password" placeholder="Confirmer le nouveau mot de passe" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
      <PwnedNote password={pw.next} min={10} />
      <button disabled={!pw.current || pw.next.length < 10} onClick={() => void changePassword()}>Modifier le mot de passe</button>
      <small className="hint">Votre clé de chiffrement de bout en bout est automatiquement ré-chiffrée avec le nouveau mot de passe.</small>

      <PasskeySection />

      <EmailSecurity />

      <h4>Double authentification (TOTP) {me.totp_enabled ? <Badge color="var(--ok)">Activée</Badge> : <Badge>Désactivée</Badge>}</h4>
      {codes && (
        <div className="card">
          <b>Codes de secours — conservez-les en lieu sûr, ils ne seront plus affichés :</b>
          <pre className="backup-codes">{codes.join('\n')}</pre>
          <div className="row">
            <button onClick={() => copy(codes.join('\n'))}><Ic n="copy" /> Copier</button>
            <button onClick={() => setCodes(null)}>J'ai noté mes codes</button>
          </div>
        </div>
      )}
      {!me.totp_enabled && !setup && <button className="primary" onClick={() => void startSetup()}>Activer la 2FA (gratuite)</button>}
      {setup && (
        <div className="card twofa-setup">
          <p>1. Scannez ce QR code avec Google Authenticator, Aegis, Authy, 1Password…</p>
          <img src={`data:image/png;base64,${setup.qr_png_base64}`} alt="QR code 2FA" width={180} height={180} />
          <details>
            <summary>Saisie manuelle</summary>
            <code className="mono">{setup.secret}</code>
          </details>
          <p>2. Entrez votre mot de passe et le code à 6 chiffres affiché :</p>
          <input type="password" placeholder="Mot de passe" autoComplete="current-password" value={enablePw} onChange={(e) => setEnablePw(e.target.value)} />
          <div className="row">
            <input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="123456" />
            <button className="primary" disabled={code.length !== 6 || !enablePw} onClick={() => void enable()}>Valider</button>
            <button onClick={() => setSetup(null)}>Annuler</button>
          </div>
        </div>
      )}
      {me.totp_enabled && (
        <>
          <button onClick={() => void regen()}>Régénérer les codes de secours</button>
          <div className="card col">
            <b>Désactiver la 2FA</b>
            <input type="password" placeholder="Mot de passe" value={disable.password} onChange={(e) => setDisable({ ...disable, password: e.target.value })} />
            <input placeholder="Code 2FA ou code de secours" value={disable.code} onChange={(e) => setDisable({ ...disable, code: e.target.value })} />
            <button className="danger" disabled={!disable.password || !disable.code} onClick={() => void doDisable()}>Désactiver</button>
          </div>
        </>
      )}
    </div>
  );
}

function SessionsTab() {
  const [sessions, setSessions] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const load = () => {
    api('/me/sessions').then(setSessions).catch(() => {});
    api('/me/login-history').then(setHistory).catch(() => {});
  };
  useEffect(load, []);
  const icon = (c: string) => <Ic n={({ web: 'globe', android: 'phoneDevice' } as const)[c as 'web'] ?? 'screen'} />;
  return (
    <div className="col">
      <ProtectedNote />
      <DeviceList sessions={sessions} reload={load} />
      {sessions.filter((s) => !s.wipe_requested_at).length > 1 && (
        <button className="danger" onClick={async () => {
          const r = await api('/me/sessions/others', { method: 'DELETE' });
          toast(`${r.revoked} session(s) déconnectée(s)`);
          load();
        }}>Déconnecter tous les autres appareils</button>
      )}
      <h3>Historique des connexions</h3>
      <table className="table login-table">
        <thead><tr><th>Date</th><th>Résultat</th><th>Client</th><th>Appareil</th><th>Localisation</th><th>IP</th></tr></thead>
        <tbody>
          {history.map((h, i) => (
            <tr key={i} className={h.success ? '' : 'err'}>
              <td>{new Date(h.created_at).toLocaleString(loc())}</td><td>{h.success ? 'Réussie' : 'Échec'}</td>
              <td>{icon(h.client)} {h.client}</td><td>{h.device}</td><td>{h.location}</td><td className="mono">{h.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small className="hint">Une connexion inconnue ? Changez immédiatement votre mot de passe et activez la 2FA.</small>
    </div>
  );
}

function PrivacyTab() {
  const s = useSettings();
  const [discord, setDiscord] = useState(discordPresence);
  const me = useStore((st) => st.me)!;
  return (
    <div className="col">
      <h3>Confidentialité</h3>
      <Toggle checked={!!me.activity_visible} onChange={async (v) => {
        await api('/me', { method: 'PATCH', body: { activity_visible: v } });
        setS({ me: { ...S().me!, activity_visible: v } });
        refreshActivity();
      }} label="Afficher mon activité (rich presence)" hint="Jeu, musique ou application en cours, visible par vos contacts." />
      <Toggle checked={s.shareActivity} onChange={async (v) => { await updateSettings({ shareActivity: v }); refreshActivity(); }} label="Détecter automatiquement mon activité" hint="Sur l'application Windows uniquement. Aucune donnée n'est envoyée si désactivé." />
      {isDesktopApp() && <Toggle checked={discord} onChange={(v) => { setDiscordPresence(v); setDiscord(v); }} label="Afficher Zouplin sur mon profil Discord" hint="Tant que l'application est ouverte, Discord affiche « Joue à Zouplin » avec un bouton « Rejoindre Zouplin ». Passe par Discord installé sur ce PC : aucune donnée n'est envoyée à Zouplin. Réglage de cet ordinateur." />}
      <DiscordLinkRow />
      <Toggle checked={s.linkPreviews !== false} onChange={(v) => void updateSettings({ linkPreviews: v })} label="Aperçus des liens" hint="Affiche une carte sous les liens (YouTube, TikTok, sites). Le lien est lu par le serveur Zouplin, jamais par votre appareil : les sites ne voient pas votre adresse IP. Dans les conversations chiffrées, le serveur voit donc les liens prévisualisés." />
      <Toggle checked={s.privacyMode} onChange={(v) => void updateSettings({ privacyMode: v })} label="Mode confidentialité" hint="Floute les messages et aperçus jusqu'au survol. Raccourci : Ctrl+Maj+P." />
      <Toggle checked={!s.showPreviews} onChange={(v) => void updateSettings({ showPreviews: !v })} label="Masquer le contenu des notifications" hint="Désactivé (par défaut) : la notification montre la personne, sa photo et le texte du message. Activé : seulement « Nouveau message », sans le texte. Le mode confidentialité masque aussi l'expéditeur." />
      <div className="card">
        <b><Ic n="lock" /> Chiffrement de bout en bout</b>
        <p className="hint">Vos messages privés et de groupe sont chiffrés sur votre appareil. Ni Zouplin, ni l'administration ne peuvent les lire.</p>
      </div>
    </div>
  );
}

function AppearanceTab() {
  const s = useSettings();
  const custom = s.customTheme ?? THEMES[DEFAULTS.theme];
  return (
    <div className="col">
      <h3>Langue</h3>
      <LanguagePicker />
      <h3>Thème</h3>
      <div className="themes">
        {[...Object.entries(THEMES), ['Personnalisé', custom] as const].map(([name, t]) => (
          <button key={name} className={`theme-card ${s.theme === name ? 'active' : ''}`} style={{ background: t.bg, color: t.text, borderColor: t.accent }} onClick={() => void updateSettings({ theme: name, themeHours: s.themeHours && { ...s.themeHours, on: false }, ...(name === 'Personnalisé' ? { customTheme: custom } : {}) })}>
            <span style={{ background: t.accent }} className="theme-dot" /> {name}
          </button>
        ))}
      </div>
      {s.theme === 'Personnalisé' && (
        <div className="row wrap">
          {(['bg', 'bg2', 'bg3', 'accent', 'text', 'muted'] as const).map((k) => (
            <label key={k} className="color-pick">{{ bg: 'Fond', bg2: 'Fond 2', bg3: 'Fond 3', accent: 'Accent', text: 'Texte', muted: 'Secondaire' }[k]}
              <input type="color" value={custom[k]} onChange={(e) => void updateSettings({ customTheme: { ...custom, [k]: e.target.value } })} />
            </label>
          ))}
        </div>
      )}
      <ThemeEditor />
      <h3>Saisons</h3>
      <Toggle checked={s.seasonDecor !== false} onChange={(v) => void updateSettings({ seasonDecor: v, seasonSeen: '' })} label="Décor de saison" hint="Noël, Halloween et l'été : une carte discrète sur la page Amis, avec des autocollants à récupérer." />
      <h3>Texte</h3>
      <label>Police
        <select value={s.font} onChange={(e) => void updateSettings({ font: e.target.value })}>
          {Object.keys(FONTS).map((f) => <option key={f}>{f}</option>)}
        </select>
      </label>
      <p className="hint">Taille du texte, zoom et contraste : onglet Accessibilité.</p>
      <h3>Disposition</h3>
      <Toggle checked={s.compact} onChange={(v) => void updateSettings({ compact: v })} label="Mode compact" hint="Réduit l'espacement et la taille des avatars." />
      <Toggle checked={s.showMembers} onChange={(v) => { void updateSettings({ showMembers: v }); setS({ rightPanel: v ? 'members' : null }); }} label="Afficher la liste des membres par défaut" />
      <Toggle checked={s.hideSidebar} onChange={(v) => void updateSettings({ hideSidebar: v })} label="Masquer la barre latérale des salons" />
      <label>Largeur de la barre latérale : {s.sidebarWidth} px
        <input type="range" min={200} max={380} value={s.sidebarWidth} onChange={(e) => void updateSettings({ sidebarWidth: Number(e.target.value) })} />
      </label>
      <button onClick={() => void updateSettings({ theme: DEFAULTS.theme, font: DEFAULTS.font, compact: false, sidebarWidth: DEFAULTS.sidebarWidth, hideSidebar: false, reduceMotion: false })}>Réinitialiser l'apparence</button>
    </div>
  );
}

/** Lecture à voix haute et dictée. */
function VoiceSettings() {
  const s = useSettings();
  const { voice, rate } = useSpeech();
  const transcribe = useStore((x) => !!x.config?.features?.transcribe);
  const [voices, setVoices] = useState(localVoices);
  useEffect(() => { const on = () => setVoices(localVoices()); window.speechSynthesis?.addEventListener?.('voiceschanged', on); return () => window.speechSynthesis?.removeEventListener?.('voiceschanged', on); }, []);
  return (
    <><h4>Écouter et dicter</h4>
      {canSpeak() && <Toggle checked={!!s.readAloud} onChange={(v) => void updateSettings({ readAloud: v })} label="Lire les messages à voix haute" hint="Un bouton apparaît sur chaque message. La voix de l'appareil est utilisée : le texte ne sort pas d'ici." />}
      {s.readAloud && canSpeak() && <div className="row wrap">{voices.length > 0 && <label className="grow">Voix<select className="no-i18n" value={voice} onChange={(e) => setVoice({ voice: e.target.value })}><option value="">Voix de l'appareil</option>{voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name}</option>)}</select></label>}
        <label>Vitesse<select value={String(rate)} onChange={(e) => setVoice({ rate: Number(e.target.value) })}>{RATES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label></div>}
      {transcribe && <Toggle checked={s.dictation !== false} onChange={(v) => void updateSettings({ dictation: v })} label="Dicter un message" hint="Transcrit sur le serveur Zouplin. Le son est effacé juste après." />}
    </>
  );
}

function AccessibilityTab() {
  const s = useSettings();
  const [zoom, setZoom] = useState(deviceZoom());
  const pct = (v: number) => `${Math.round(v * 100)} %`;
  return (
    <div className="col">
      <h3>Accessibilité</h3>
      <div className="a11y-preview">
        <b>Aperçu</b>
        <p>Les réglages ci-dessous s'appliquent tout de suite. <a href="#" onClick={(e) => e.preventDefault()}>Exemple de lien</a></p>
      </div>
      <h4>Taille</h4>
      {zoomSupported() ? (
        <>
          <label>Zoom de l'interface : {pct(zoom)}
            <input type="range" min={0.8} max={1.5} step={0.05} value={zoom} onChange={(e) => { const z = Number(e.target.value); setZoom(z); setDeviceZoom(z); }} />
          </label>
          <p className="hint">Agrandit toute l'interface (boutons, avatars, texte). Propre à cet appareil : le téléphone et l'ordinateur gardent chacun le leur. Le zoom à deux doigts est désactivé sur téléphone.</p>
        </>
      ) : (
        <p className="hint">Zoom de l'interface : dans un navigateur, utilisez Ctrl + et Ctrl − (Ctrl 0 pour revenir à 100 %). Le réglage est disponible ici dans les applications Windows et Android.</p>
      )}
      <label>Taille du texte : {pct(s.fontScale)}
        <input type="range" min={0.8} max={1.6} step={0.05} value={s.fontScale} onChange={(e) => void updateSettings({ fontScale: Number(e.target.value) })} />
      </label>
      <label>Interligne
        <select value={String(s.lineHeight)} onChange={(e) => void updateSettings({ lineHeight: Number(e.target.value) })}>
          <option value="1.3">Serré</option>
          <option value="1.45">Normal</option>
          <option value="1.7">Aéré</option>
          <option value="2">Très aéré</option>
        </select>
      </label>
      <h4>Lisibilité</h4>
      <Toggle checked={s.letterSpacing} onChange={(v) => void updateSettings({ letterSpacing: v })} label="Espacer les lettres et les mots" hint="Aide à la lecture, notamment en cas de dyslexie." />
      <Toggle checked={s.highContrast} onChange={(v) => void updateSettings({ highContrast: v })} label="Contraste élevé" hint="Textes secondaires et bordures plus marqués." />
      <Toggle checked={s.underlineLinks} onChange={(v) => void updateSettings({ underlineLinks: v })} label="Souligner les liens" />
      <Toggle checked={s.focusRing} onChange={(v) => void updateSettings({ focusRing: v })} label="Contour de sélection bien visible" hint="Pour naviguer au clavier (Tab)." />
      <Toggle checked={!!s.dyslexicFont} onChange={(v) => void updateSettings({ dyslexicFont: v })} label="Police pour la dyslexie" hint="Lettres plus lourdes en bas, plus faciles à distinguer." />
      <ColorAssist />
      <Toggle checked={s.reduceMotion} onChange={(v) => void updateSettings({ reduceMotion: v })} label="Réduire les animations" />
      <FlashAssist />
      <VoiceSettings />
      <button onClick={() => openModal('keys')}><Ic n="keyboard" /> Voir les touches</button>
      <button onClick={() => { setZoom(1); setDeviceZoom(1); void updateSettings({ fontScale: 1, lineHeight: 1.45, letterSpacing: false, colorVision: '', colorLevel: 'normal', colorShapes: false, roleNames: false, highContrast: false, underlineLinks: false, focusRing: false, reduceMotion: false, dyslexicFont: false }); }}>Réinitialiser l'accessibilité</button>
    </div>
  );
}

function VoiceTab() {
  const s = useSettings();
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [outs, setOuts] = useState<MediaDeviceInfo[]>([]);
  const [level, setLevel] = useState<number | null>(null);
  const test = useRef<{ stream: MediaStream; timer: number; ctx: AudioContext; mic: Mic; echo: HTMLAudioElement } | null>(null);
  const [hear, setHear] = useState(false);
  const listen = useRef(false);
  useEffect(() => {
    void navigator.mediaDevices?.enumerateDevices().then((d) => { setMics(d.filter((x) => x.kind === 'audioinput')); setOuts(d.filter((x) => x.kind === 'audiooutput')); });
    return () => stopTest();
  }, []);
  const stopTest = () => {
    const t = test.current;
    if (!t) return;
    clearInterval(t.timer);
    t.echo.pause();
    t.echo.srcObject = null;
    t.mic.stop();
    t.stream.getTracks().forEach((x) => x.stop());
    void t.ctx.close();
    test.current = null;
    setLevel(null);
  };
  const startTest = async () => {
    if (test.current) return stopTest();
    try {
      const mic = await openProcessedMic();
      const stream = mic.stream;
      const ctx = new AudioContext();
      void ctx.resume();
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(512);
      const timer = window.setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        setLevel(Math.sqrt(sum / buf.length));
      }, 60);
      const echo = new Audio();
      echo.srcObject = stream;
      echo.muted = !listen.current;
      void echo.play().catch(() => {});
      test.current = { stream, timer, ctx, mic, echo };
      void navigator.mediaDevices.enumerateDevices().then((d) => { setMics(d.filter((x) => x.kind === 'audioinput')); setOuts(d.filter((x) => x.kind === 'audiooutput')); });
    } catch {
      toast('Micro inaccessible : vérifiez les autorisations', 'error');
    }
  };
  const pct = (v: number) => Math.min(100, (v / 0.2) * 100);
  return (
    <div className="col">
      <h3>Voix & vidéo</h3>
      <label>Micro
        <select value={s.micDeviceId} onChange={async (e) => {
          const id = e.target.value;
          await updateSettings({ micDeviceId: id, micLabel: mics.find((m) => m.deviceId === id)?.label ?? '' });
          await reloadMic();
          if (test.current) { stopTest(); void startTest(); }
        }}>
          <option value="">Par défaut</option>
          {mics.map((m, i) => <option key={m.deviceId || i} value={m.deviceId}>{m.label || `Micro ${i + 1}`}</option>)}
        </select>
      </label>
      {canPickOutput ? (
        <label>Sortie son
          <select value={s.speakerDeviceId} onChange={async (e) => {
            const id = e.target.value;
            await updateSettings({ speakerDeviceId: id, speakerLabel: outs.find((o) => o.deviceId === id)?.label ?? '' });
            reapplySinks();
            playSound(settings().notifySound);
          }}>
            <option value="">Par défaut</option>
            {outs.filter((o) => o.deviceId && o.deviceId !== 'default' && o.deviceId !== 'communications').map((o, i) => <option key={o.deviceId} value={o.deviceId}>{o.label || `Sortie ${i + 1}`}</option>)}
          </select>
        </label>
      ) : (
        <p className="hint">Sortie son : celle choisie par votre appareil (haut-parleur, casque ou Bluetooth).</p>
      )}
      {canPickOutput && outs.length > 0 && !outs.some((o) => o.label) && <p className="hint">Les noms des sorties apparaissent après « Tester le micro ».</p>}
      <label>Suppression de bruit
        <select value={s.noiseMode} onChange={async (e) => {
          await updateSettings({ noiseMode: e.target.value as any });
          await reloadMic();
          if (test.current) { stopTest(); void startTest(); }
        }}>
          <option value="browser">Standard (recommandée, aucun délai)</option>
          <option value="gate">Porte de bruit (standard + coupure pendant les silences)</option>
          <option value="off">Désactivée (son brut)</option>
        </select>
      </label>
      <p className="hint">Standard : la suppression intégrée de votre appareil, sans délai ajouté. Porte de bruit : coupe aussi le micro quand vous ne parlez pas. Désactivée : son brut, utile pour la musique ou un micro de qualité.</p>
      {s.noiseMode === 'gate' && (
        <label>Seuil de la porte de bruit : {Math.round(pct(s.gateThreshold))} %
          <input type="range" min={0.005} max={0.15} step={0.005} value={s.gateThreshold} onChange={(e) => void updateSettings({ gateThreshold: Number(e.target.value) })} />
        </label>
      )}
      <Toggle checked={s.echoCancellation} onChange={async (v) => { await updateSettings({ echoCancellation: v }); await reloadMic(); }} label="Annulation d'écho" hint="Empêche votre micro de renvoyer la voix des autres (recommandé)." />
      <Toggle checked={s.echoGuard} onChange={async (v) => { await updateSettings({ echoGuard: v }); await reloadMic(); }} label="Anti-écho renforcé" hint="Baisse automatiquement votre micro quand l'autre parle, pour qu'il ne s'entende pas en double si vous êtes sur haut-parleur. Si vous parlez fort en même temps, votre voix passe quand même." />
      <Toggle checked={s.autoGain} onChange={(v) => void updateSettings({ autoGain: v })} label="Réglage automatique du volume du micro" />
      <div className="row">
        <button onClick={() => void startTest()}><Ic n={level === null ? 'mic' : 'stop'} /> {level === null ? 'Tester le micro' : 'Arrêter le test'}</button>
      </div>
      <Toggle checked={hear} onChange={(v) => { setHear(v); listen.current = v; if (test.current?.echo) test.current.echo.muted = !v; }} label="M'entendre pendant le test" hint="Avec un casque, pour comparer les modes de suppression du bruit" />
      {level !== null && (
        <div className="mic-meter">
          <div className="mic-meter-fill" style={{ width: pct(level) + '%' }} />
          {s.noiseMode === 'gate' && <div className="mic-meter-gate" style={{ left: pct(s.gateThreshold) + '%' }} title="Seuil" />}
        </div>
      )}
      <p className="hint">La suppression du bruit s'applique tout de suite, même pendant un appel.</p>
      {canOverlay() && <OverlaySettings />}
    </div>
  );
}

function SoundsTab() {
  const s = useSettings();
  const people = Object.keys(s.personSounds ?? {}).map(Number);
  const uploadCustom = async (key: 'customNotifyUrl' | 'customCallUrl', file?: File) => {
    if (!file) return;
    if (file.size > 1024 * 1024) return toast('Son trop lourd (1 Mo max)', 'error');
    try {
      const up = await uploadFile(file, file.name);
      void updateSettings({ [key]: up.url, [key === 'customNotifyUrl' ? 'notifySound' : 'callSound']: 'custom' } as any);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="col">
      <h3>Sons</h3>
      <label>Volume : {Math.round(s.soundVolume * 100)} %
        <input type="range" min={0} max={1} step={0.05} value={s.soundVolume} onChange={(e) => void updateSettings({ soundVolume: Number(e.target.value) })} />
      </label>
      <label>Son des notifications
        <div className="row">
          <select value={s.notifySound} onChange={(e) => void updateSettings({ notifySound: e.target.value })}>
            {Object.entries(SOUNDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <button title="Écouter" onClick={() => playSound(s.notifySound, s.customNotifyUrl)}><Ic n="volume" /></button>
          <label className="btn">Importer…<input hidden type="file" accept="audio/*" onChange={(e) => void uploadCustom('customNotifyUrl', e.target.files?.[0])} /></label>
        </div>
      </label>
      <label>Sonnerie d'appel
        <div className="row">
          <select value={s.callSound} onChange={(e) => void updateSettings({ callSound: e.target.value })}>
            {Object.entries(SOUNDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <button title="Écouter" onClick={() => playSound(s.callSound, s.customCallUrl)}><Ic n="volume" /></button>
          <label className="btn">Importer…<input hidden type="file" accept="audio/*" onChange={(e) => void uploadCustom('customCallUrl', e.target.files?.[0])} /></label>
        </div>
      </label>
      <h4>Sons par personne</h4>
      {people.length ? (
        <div className="quiz-list">{people.map((id) => <div key={id}><span><b>{displayName(getUser(id))}</b></span><button className="small" onClick={() => openModal('personSounds', { userId: id })}>Modifier</button></div>)}</div>
      ) : <p className="hint">Clic droit sur une conversation privée (ou appui long), puis « Sons de… ».</p>}
    </div>
  );
}

async function testPush() {
  try {
    await syncPush();
    const r = await api<{ sent: number; removed: number; errors: string[] }>('/me/push/test', { method: 'POST' });
    if (r.sent) toast(`Notification de test envoyée à ${r.sent} navigateur(s)`);
    else toast(r.errors[0] ? `Échec : ${r.errors[0]}` : 'Abonnement expiré : rechargez la page', 'error');
  } catch (e: any) {
    toast(e.message ?? 'Envoi impossible', 'error');
  }
}

function NotificationsTab() {
  const s = useSettings();
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  return (
    <div className="col">
      <h3>Notifications</h3>
      <Toggle checked={s.desktopNotifications} onChange={(v) => void updateSettings({ desktopNotifications: v })} label="Notifications système" hint={perm === 'granted' ? 'Autorisées par le système' : 'Non autorisées par le navigateur'} />
      {perm !== 'granted' && typeof Notification !== 'undefined' && <button onClick={async () => setPerm(await Notification.requestPermission())}>Autoriser les notifications</button>}
      {clientKind() === 'android' && <Toggle checked={s.androidBackground} onChange={(v) => void updateSettings({ androidBackground: v })} label="Rester connecté en arrière-plan" hint="Reçoit messages privés et appels même application fermée (une notification discrète « Zouplin connecté » reste affichée)." />}
      {clientKind() === 'web' && perm === 'granted' && s.desktopNotifications && (
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <p className="muted">Les notifications arrivent aussi quand aucun onglet Zouplin n'est ouvert (Web Push).</p>
          <button onClick={() => void testPush()}><Ic n="bell" /> Envoyer une notification de test</button>
        </div>
      )}
      <Toggle checked={!s.showPreviews} onChange={(v) => void updateSettings({ showPreviews: !v })} label="Masquer le contenu des notifications" hint="Désactivé (par défaut) : la notification montre la personne, sa photo et le texte du message. Activé : seulement « Nouveau message », sans le texte. Le mode confidentialité masque aussi l'expéditeur." />
      <label>Traduction automatique vers
        <select value={s.autoTranslateLang} onChange={(e) => void updateSettings({ autoTranslateLang: e.target.value })}>
          {LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </label>
      <Toggle checked={s.autoTranscribe} onChange={(v) => void updateSettings({ autoTranscribe: v })} label="Afficher le texte des messages vocaux sans demander" hint="Transcrit sur le serveur Zouplin, sans service extérieur. Dans les conversations chiffrées, il faut d'abord demander un texte une première fois." />
    </div>
  );
}

function DeveloperTab() {
  const s = useSettings();
  const [css, setCss] = useState(s.customCss);
  const [wpBusy, setWpBusy] = useState(false);
  const wpInput = useRef<HTMLInputElement>(null);
  // Fond d'écran : le fichier est envoyé sur le serveur, puis sa ligne --wallpaper est placée en tête du CSS.
  const setWallpaper = (url: string) => {
    const line = `:root { --wallpaper: url("${url.replace(/["\\\n]/g, '')}"); }`;
    const rest = css.replace(/^:root \{ --wallpaper: url\("[^"]*"\); \}\n?/m, '');
    const next = url ? line + '\n' + rest : rest;
    setCss(next);
    void updateSettings({ customCss: next });
  };
  const pickWallpaper = async (f: File | undefined) => {
    if (!f) return;
    if (!/^(image|video)\//.test(f.type)) { toast('Choisissez une image, un GIF ou une vidéo.', 'error'); return; }
    setWpBusy(true);
    try {
      const r = await uploadFile(f, f.name);
      setWallpaper(new URL(mediaUrl(r.url), location.href).href);
      toast("Fond d'écran appliqué");
    } catch (e: any) {
      toast(e?.message ?? "Envoi impossible", 'error');
    } finally {
      setWpBusy(false);
      if (wpInput.current) wpInput.current.value = '';
    }
  };
  return (
    <div className="col">
      <h3>Mode Développeur</h3>
      <Toggle checked={s.devMode} onChange={(v) => void updateSettings({ devMode: v })} label="Activer le Mode Développeur" hint="Identifiants copiables, inspection JSON, console réseau (Ctrl+Maj+D), CSS personnalisé." />
      {s.devMode && (
        <>
          <button onClick={() => window.dispatchEvent(new CustomEvent('velox:devtools'))}>Ouvrir les outils développeur</button>
          <Toggle checked={s.perfOverlay} onChange={(v) => void updateSettings({ perfOverlay: v })} label="Overlay de performances" hint="FPS, latence, mémoire." />
          <a className="doc-link" href="https://chat.velox-panel.org/docs/css.html" target="_blank" rel="noopener noreferrer"
            onClick={(e) => { const w = window as any; if (w.VeloxAndroid?.openUrl || w.__TAURI__?.opener?.openUrl) { e.preventDefault(); w.VeloxAndroid?.openUrl ? w.VeloxAndroid.openUrl(e.currentTarget.href) : void w.__TAURI__.opener.openUrl(e.currentTarget.href); } }}>
            <Ic n="help" /> Guide : créer un thème CSS personnalisé (variables, classes, exemples)
          </a>
          <div className="col wallpaper-box">
            <b>Fond d'écran</b>
            <small className="hint">Une image, un GIF ou une vidéo (MP4, WebM) derrière toute l'interface. Réglages possibles dans le CSS : <code>--wallpaper-dim</code>, <code>--wallpaper-blur</code>, <code>--panel-opacity</code>.</small>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <input ref={wpInput} type="file" accept="image/*,video/mp4,video/webm" hidden onChange={(e) => void pickWallpaper(e.target.files?.[0])} />
              <button disabled={wpBusy} onClick={() => wpInput.current?.click()}><Ic n="image" /> {wpBusy ? 'Envoi…' : 'Choisir un fichier'}</button>
              <button onClick={async () => { const u = await uiPrompt("Adresse de l'image ou de la vidéo (https://…)", ''); if (u && /^https:\/\//i.test(u.trim())) setWallpaper(u.trim()); else if (u) toast('Adresse https:// attendue', 'error'); }}><Ic n="link" /> Depuis une adresse</button>
              {/--wallpaper:/.test(css) && <button onClick={() => setWallpaper('')}><Ic n="x" /> Retirer</button>}
            </div>
          </div>
          <label>CSS personnalisé
            <textarea className="mono" rows={10} value={css} onChange={(e) => setCss(e.target.value)} placeholder={'.msg { border-radius: 12px; }'} spellCheck={false} />
          </label>
          <div className="row">
            <button className="primary" onClick={() => void updateSettings({ customCss: css })}>Appliquer</button>
            <button onClick={() => { setCss(''); void updateSettings({ customCss: '' }); }}>Réinitialiser</button>
          </div>
          <small className="hint"><Ic n="lock" /> Les outils développeur n'affichent jamais vos mots de passe, jetons, secrets 2FA ni clés privées.</small>
        </>
      )}
    </div>
  );
}

function DataTab() {
  const [password, setPassword] = useState('');
  const identityOn = !!useStore((s) => s.config)?.features?.identity;
  const [eraseSites, setEraseSites] = useState(false);
  const exportData = async () => {
    try {
      const data = await api('/me/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `velox-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const del = async () => {
    if (!(await uiConfirm('Supprimer définitivement votre compte ? Cette action est irréversible.'))) return;
    try {
      await api('/me/delete', { body: { password, erase_sites: eraseSites } });
      await logout(true);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="col">
      <OfflineSettings />
      <h3>Mes données (RGPD)</h3>
      <p>Téléchargez une copie de vos données : profil, paramètres, relations, serveurs, historique de connexion et messages publics. Les messages chiffrés sont exportés sous leur forme chiffrée.</p>
      <button onClick={() => void exportData()}><Ic n="download" /> Exporter mes données</button>
      <div className="card danger-zone col">
        <b>Supprimer mon compte</b>
        <p className="hint">Votre compte, vos sessions et vos données personnelles seront supprimés. Vos messages dans les serveurs seront anonymisés.</p>
        <input type="password" placeholder="Mot de passe" value={password} onChange={(e) => setPassword(e.target.value)} />
        {identityOn && <Toggle checked={eraseSites} onChange={setEraseSites} label="Demander aussi aux sites connectés d'effacer mes données" hint="Vos accès sont retirés dans tous les cas. La demande part vers les sites compatibles avec Zouplin Connect." />}
        <button className="danger" disabled={!password} onClick={() => void del()}>Supprimer définitivement</button>
      </div>
    </div>
  );
}

/** Vérification de l'adresse e-mail et code de connexion envoyé par e-mail. */
function EmailSecurity() {
  const me = useStore((s) => s.me)!;
  const emailOn = !!useStore((s) => s.config)?.features?.email;
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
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
  if (!emailOn) return null;
  return (
    <>
      <h4>E-mails de Zouplin</h4>
      <Toggle
        label="Recevoir les e-mails de Zouplin"
        hint={me.email_verified
          ? 'Nouveautés et informations importantes. Chaque e-mail contient un lien pour se désinscrire.'
          : "Vérifiez d'abord votre adresse e-mail ci-dessous pour pouvoir les recevoir."}
        checked={!!me.email_news}
        onChange={(v: boolean) => {
          if (busy || (v && !me.email_verified)) return toast("Vérifiez d'abord votre adresse e-mail", 'error');
          void run(async () => {
            const r = await api('/me/email/news', { body: { enabled: v } });
            useStore.setState({ me: { ...useStore.getState().me!, email_news: r.email_news } as any });
            toast(r.email_news ? 'Vous recevrez les e-mails de Zouplin' : 'Vous ne recevrez plus les e-mails de Zouplin');
          });
        }}
      />

      <h4>
        Code de connexion par e-mail {me.email_2fa ? <Badge color="var(--ok)">Activé</Badge> : <Badge>Désactivé</Badge>}
      </h4>
      {!me.email_verified ? (
        <div className="card col">
          <span><Ic n="mail" /> Vérifiez d'abord votre adresse e-mail <b>{me.email}</b> pour pouvoir recevoir des codes de connexion.</span>
          {!sent ? (
            <button className="primary" disabled={busy} onClick={() => void run(async () => {
              await api('/me/email/send-code', { body: {} });
              setSent(true);
              toast('Code envoyé : regardez votre boîte mail (et les spams).');
            })}>Envoyer un code de vérification</button>
          ) : (
            <div className="row">
              <input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="123456" />
              <button className="primary" disabled={busy || code.length !== 6} onClick={() => void run(async () => {
                await api('/me/email/verify', { body: { code } });
                useStore.setState({ me: { ...useStore.getState().me!, email_verified: true } as any });
                setCode('');
                toast('Adresse e-mail vérifiée');
              })}>Vérifier</button>
              <button disabled={busy} onClick={() => void run(async () => {
                await api('/me/email/send-code', { body: {} });
                toast('Nouveau code envoyé');
              })}>Renvoyer</button>
            </div>
          )}
        </div>
      ) : (
        <div className="card col">
          <span>
            {me.email_2fa
              ? 'À chaque connexion, un code à 6 chiffres est envoyé à votre adresse e-mail après le mot de passe.'
              : 'Ajoutez une étape à la connexion : après le mot de passe, un code à 6 chiffres est envoyé à votre adresse e-mail.'}
            {me.totp_enabled && " Votre application 2FA reste prioritaire tant qu'elle est activée."}
          </span>
          <input type="password" placeholder="Mot de passe" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          <button className={me.email_2fa ? 'danger' : 'primary'} disabled={busy || !pw} onClick={() => void run(async () => {
            const r = await api('/me/email/2fa', { body: { enabled: !me.email_2fa, password: pw } });
            useStore.setState({ me: { ...useStore.getState().me!, email_2fa: r.email_2fa } as any });
            setPw('');
            toast(r.email_2fa ? 'Code de connexion par e-mail activé' : 'Code de connexion par e-mail désactivé');
          })}>{me.email_2fa ? 'Désactiver' : 'Activer'}</button>
        </div>
      )}
    </>
  );
}
