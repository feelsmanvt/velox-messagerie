import { api, mediaUrl } from './api';
import { setLanguage } from './i18n';
import { syncPush } from './push';
import { S, setS, useStore } from './store';

export type Theme = { bg: string; bg2: string; bg3: string; accent: string; text: string; muted: string };

export const THEMES: Record<string, Theme> = {
  'Zouplin Sombre': { bg: '#1a1a1d', bg2: '#212125', bg3: '#2c2c31', accent: '#fafafa', text: '#ededed', muted: '#a3a3ab' },
  'Zouplin Nuit': { bg: '#000000', bg2: '#0a0a0a', bg3: '#161616', accent: '#fafafa', text: '#ededed', muted: '#8f8f8f' },
  'Minuit bleu': { bg: '#0a1020', bg2: '#101a30', bg3: '#18243f', accent: '#3b82f6', text: '#e6edf8', muted: '#8da0c0' },
  Braise: { bg: '#120c0a', bg2: '#1c1310', bg3: '#281b16', accent: '#f97316', text: '#f3e9e4', muted: '#a8928a' },
  Forêt: { bg: '#0b120e', bg2: '#111c16', bg3: '#182820', accent: '#22c55e', text: '#e5f0ea', muted: '#8aa597' },
  Néon: { bg: '#07070c', bg2: '#0f0f19', bg3: '#171726', accent: '#ec4899', text: '#f2eaf7', muted: '#9a8fae' },
  Clair: { bg: '#ffffff', bg2: '#fafafa', bg3: '#ededed', accent: '#0a0a0a', text: '#0a0a0a', muted: '#6b6b6b' },
};

export const FONTS: Record<string, string> = {
  Système: "'Inter Variable', 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
  'Segoe UI': "'Segoe UI', system-ui, sans-serif",
  Verdana: 'Verdana, Geneva, sans-serif',
  Georgia: "Georgia, 'Times New Roman', serif",
  'Trebuchet MS': "'Trebuchet MS', sans-serif",
  Monospace: "Consolas, 'Cascadia Code', 'Courier New', monospace",
};

/** Thème fait avec l'éditeur sans code. */
export type MyTheme = { id: string; name: string; bg: string; bg2: string; text: string; accent: string; radius: number; gap: number; size: number; font: string };

export type Settings = {
  myThemes?: MyTheme[];
  /** Thème différent le jour et la nuit, à l'heure de l'appareil. */
  themeHours?: { on: boolean; from: string; to: string; day: string; night: string };
  /** Décor de saison (activé au départ) et dernière carte de saison rangée. */
  seasonDecor?: boolean;
  seasonSeen?: string;
  theme: string;
  customTheme?: Theme;
  font: string;
  fontScale: number;
  compact: boolean;
  showMembers: boolean;
  sidebarWidth: number;
  hideSidebar: boolean;
  devMode: boolean;
  customCss: string;
  /** Thème installé depuis la galerie (CSS vérifié par le serveur, actif sans le Mode Développeur). */
  galleryCss?: string;
  galleryThemeId?: number | null;
  galleryThemeName?: string;
  /** « Ne pas déranger » programmé (heures locales, fuseau du compte). */
  dndSchedule?: { enabled: boolean; from: string; to: string };
  /** Appuyer pour parler en vocal. */
  pushToTalk?: boolean;
  pttKey?: string;
  perfOverlay: boolean;
  notifySound: string;
  callSound: string;
  customNotifyUrl?: string;
  customCallUrl?: string;
  soundVolume: number;
  desktopNotifications: boolean;
  /** Android : garder une connexion légère en arrière-plan pour recevoir les messages. */
  androidBackground: boolean;
  showPreviews: boolean;
  /** Aperçus des liens (YouTube, TikTok, sites) sous les messages. */
  linkPreviews: boolean;
  privacyMode: boolean;
  autoTranslateLang: string;
  /** Salons traduits automatiquement (pour soi seul). */
  autoTranslateChannels: number[];
  /** Messages vocaux : afficher le texte sans le demander. */
  autoTranscribe: boolean;
  /** Accord donné pour traduire ou transcrire dans les conversations chiffrées. */
  aiPrivateOk: boolean;
  reduceMotion: boolean;
  /** Accessibilité : interligne (1,45 par défaut), espacement des lettres, contraste, liens, focus. */
  lineHeight: number;
  letterSpacing: boolean;
  highContrast: boolean;
  underlineLinks: boolean;
  focusRing: boolean;
  /** Police OpenDyslexic dans toute l'interface. */
  dyslexicFont: boolean;
  /** Couleurs d'état adaptées à une vision des couleurs. */
  colorVision: '' | 'deutan' | 'protan' | 'tritan';
  colorLevel: 'normal' | 'strong';
  colorShapes: boolean;
  roleNames: boolean;
  flash?: { on: boolean; calls: boolean; mentions: boolean; dms: boolean; color: string; torch: boolean };
  /** Bouton « Lire à voix haute » sur les messages. */
  readAloud: boolean;
  /** Dictée dans la zone de saisie (si le serveur Zouplin sait transcrire). */
  dictation: boolean;
  /** Visite guidée terminée ou passée. */
  tourDone: boolean;
  /** Sortie son (haut-parleurs / casque) des appels et des sons. */
  speakerDeviceId: string;
  speakerLabel: string;
  shareActivity: boolean;
  /** Suppression de bruit : celle du navigateur, renforcée (navigateur + porte de bruit) ou aucune. */
  noiseMode: 'browser' | 'gate' | 'off';
  echoCancellation: boolean;
  autoGain: boolean;
  /** Seuil de la porte de bruit (volume RMS 0–0,2) : en dessous, le micro est coupé. */
  gateThreshold: number;
  micDeviceId: string;
  /** Nom du micro choisi : le retrouve si son identifiant change (mise à jour, autre appareil USB…). */
  micLabel: string;
  /** Volume par personne dans les appels (1 = 100 %, de 0 à 4). */
  userVolumes: Record<string, number>;
  /** Sonnerie et son de message par personne. */
  personSounds: Record<string, import('./sounds').PersonSound>;
  /** Anti-écho renforcé : baisse le micro quand l'autre parle (en plus de l'annulation d'écho). */
  echoGuard: boolean;
  /** Langue de l'interface (fr, en, ja, es). */
  language: string;
  /** GIF favoris (100 max). */
  /** Favoris des GIF reçus en conversation chiffrée : liste chiffrée pour soi seul. */
  privateGifFavs: string;
  /** Conversations privées dont les notifications sont coupées. */
  mutedChannels: number[];
  /** Notifications par serveur (« s12 ») ou par salon / MP (« c34 ») : niveau et son. */
  notifPrefs: Record<string, { level?: 'all' | 'mentions' | 'none'; sound?: boolean }>;
  /** Ordre des serveurs dans la barre, avec dossiers (nombre = serveur seul). */
  serverLayout: (number | { id: string; name: string; servers: number[] })[];
  /** MP fermés : id → dernier message au moment de la fermeture (rouverts au message suivant). */
  hiddenDms: Record<string, number>;
  /** Discussions masquées : liste écrite par le serveur seulement, avec leur code (lib/masked.ts). */
  maskedDms?: number[];
  /** Contacts vérifiés, chiffrés pour soi seul (lib/verify.ts). */
  verifiedContacts?: string;
  /** Plateforme de GIF choisie en dernier (GIPHY, KLIPY…). */
  gifSource?: string;
  favoriteGifs: { id: string; url: string; preview?: string; width?: number; height?: number; title?: string }[];
};

export const DEFAULTS: Settings = {
  theme: 'Zouplin Sombre',
  font: 'Système',
  fontScale: 1,
  compact: false,
  showMembers: true,
  sidebarWidth: 248,
  hideSidebar: false,
  devMode: false,
  customCss: '',
  perfOverlay: false,
  notifySound: 'ping',
  callSound: 'ring',
  soundVolume: 0.6,
  desktopNotifications: true,
  androidBackground: true,
  showPreviews: true,
  linkPreviews: true,
  privacyMode: false,
  autoTranslateLang: (navigator.language || 'fr').slice(0, 2),
  autoTranslateChannels: [],
  autoTranscribe: false,
  aiPrivateOk: false,
  reduceMotion: false,
  lineHeight: 1.45,
  letterSpacing: false,
  highContrast: false,
  underlineLinks: false,
  focusRing: false,
  dyslexicFont: false,
  colorVision: '',
  colorLevel: 'normal',
  colorShapes: false,
  roleNames: false,
  readAloud: false,
  dictation: true,
  tourDone: false,
  speakerDeviceId: '',
  speakerLabel: '',
  shareActivity: false,
  noiseMode: 'browser',
  echoCancellation: true,
  autoGain: true,
  gateThreshold: 0.03,
  micDeviceId: '',
  micLabel: '',
  userVolumes: {},
  personSounds: {},
  echoGuard: false,
  language: 'fr',
  mutedChannels: [],
  notifPrefs: {},
  serverLayout: [],
  hiddenDms: {},
  favoriteGifs: [],
  privateGifFavs: '',
};

/** Lecture réactive des paramètres (re-rendu quand ils changent). */
export function useSettings(): Settings {
  useStore((s) => s.me?.settings);
  return settings();
}

export function settings(): Settings {
  const mine: Partial<Settings> = S().me?.settings ?? {};
  const s = { ...DEFAULTS, ...mine };
  // Thèmes enregistrés avant le changement de nom de l'application (« Velox Sombre », « Velox Nuit »).
  const renamed = (n: string) => n.replace(/^Velox /, 'Zouplin ');
  s.theme = renamed(s.theme);
  if (s.themeHours) s.themeHours = { ...s.themeHours, day: renamed(s.themeHours.day), night: renamed(s.themeHours.night) };
  // Un CSS personnalisé ou de la galerie a été écrit par-dessus l'ancien thème par défaut (noir) :
  // tant que l'utilisateur n'a pas choisi de thème, il garde cette base et son rendu ne change pas.
  if (!mine.theme && (mine.galleryCss || (mine.devMode && mine.customCss))) s.theme = 'Zouplin Nuit';
  // L'ancien mode « IA (RNNoise) » a été retiré : il ajoutait du délai et étouffait la voix.
  if ((s.noiseMode as string) === 'ai') s.noiseMode = 'browser';
  return s;
}

export async function updateSettings(patch: Partial<Settings>) {
  const me = S().me;
  if (!me) return;
  setS({ me: { ...me, settings: { ...me.settings, ...patch } } });
  applySettings();
  if ('desktopNotifications' in patch || 'androidBackground' in patch) void syncPush();
  try {
    await api('/me/settings', { method: 'PATCH', body: patch });
  } catch (e) {
    console.warn('Synchronisation des paramètres impossible', e);
  }
}

const hexOf = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);
/** Mélange deux couleurs (`k` = part de la seconde). */
export const mixHex = (a: string, b: string, k: number) => {
  const x = hexOf(a), y = hexOf(b);
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('');
};

/** Variables d'un thème fait sans code : les couleurs qui manquent sont calculées. */
function myVars(t: MyTheme): Record<string, string> {
  const r = t.radius;
  return {
    '--bg': t.bg, '--bg2': t.bg2, '--bg3': mixHex(t.bg2, t.text, 0.07), '--text': t.text, '--muted': mixHex(t.text, t.bg, 0.35),
    '--accent': t.accent, '--accent-fg': contrast(t.accent, '#000000') > contrast(t.accent, '#ffffff') ? '#000000' : '#ffffff',
    '--radius': r + 'px', '--vx-radius-s': r + 'px', '--vx-radius-m': Math.round(r * 1.3) + 'px', '--vx-radius-l': Math.round(r * 1.8) + 'px',
    '--vx-line-radius': Math.round(r * 1.5) + 'px', '--vx-card-radius': Math.round(r * 1.5) + 'px',
    '--vx-msg-gap': t.gap + 'px', '--font': FONTS[t.font] ?? FONTS['Système'],
  };
}
export const themeCss = (t: MyTheme) => `/* ${t.name.replace(/[*/]/g, '')} */\n:root {\n${Object.entries(myVars(t)).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`;

/** Thème à afficher maintenant : celui choisi, ou celui de l'heure. */
export function currentTheme(s: Settings, d = new Date()): string {
  const h = s.themeHours;
  if (!h?.on) return s.theme;
  const now = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = h.from < h.to ? now >= h.from && now < h.to : now >= h.from || now < h.to;
  return day ? h.day : h.night;
}

/** Réussi, attention, erreur : [normal, fort, sur fond clair]. */
const trio = (ok: string, warn: string, danger: string) => ({ '--ok': ok, '--warn': warn, '--danger': danger });
const VISION: Record<string, Record<string, string>[]> = {
  deutan: [trio('#4da3ff', '#ffd84d', '#ff8a1f'), trio('#7cc0ff', '#ffe98a', '#ff9d2e'), trio('#0b5fc2', '#7a5c00', '#b84a00')],
  protan: [trio('#4da3ff', '#ffe04d', '#ffa53d'), trio('#7cc0ff', '#fff08a', '#ffb85c'), trio('#0b5fc2', '#7a5c00', '#a85200')],
  tritan: [trio('#2dd4bf', '#ff9ebb', '#ff4d5e'), trio('#5eead4', '#ffc2d4', '#ff7080'), trio('#0b7a6c', '#9b3a5e', '#c21f33')],
};

let shownTheme = '';
setInterval(() => { if (S().me && currentTheme(settings()) !== shownTheme) applySettings(); }, 30_000);

export function applySettings() {
  const s = settings();
  const name = (shownTheme = currentTheme(s));
  const own = name.startsWith('mine:') ? s.myThemes?.find((t) => 'mine:' + t.id === name) : undefined;
  const t = name === 'Personnalisé' && s.customTheme ? s.customTheme : THEMES[name] ?? THEMES[DEFAULTS.theme];
  // Variables du thème dans une feuille :root placée AVANT le CSS personnalisé (et non en style direct
  // sur <html>), pour que les variables d'un thème CSS personnalisé puissent les remplacer.
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(t)) vars['--' + k] = v;
  // Texte lisible sur l'accent : noir sur un accent clair, blanc sur un accent foncé.
  vars['--accent-fg'] = luminance(t.accent) > 0.55 ? '#000000' : '#ffffff';
  vars['--font'] = FONTS[s.font] ?? FONTS['Système'];
  if (own) Object.assign(vars, myVars(own));
  // Avant le CSS personnalisé : un thème peut encore choisir ses propres couleurs.
  const vision = VISION[s.colorVision];
  if (vision) Object.assign(vars, vision[(own ? luminance(own.bg) > 0.5 : name === 'Clair') ? 2 : s.colorLevel === 'strong' ? 1 : 0]);
  vars['--scale'] = String(own ? +(s.fontScale * (own.size / 15)).toFixed(3) : s.fontScale);
  vars['--line'] = String(s.lineHeight || 1.45);
  vars['--sidebar-w'] = s.sidebarWidth + 'px';
  const root = document.documentElement;
  for (const k of Object.keys(vars)) root.style.removeProperty(k);
  let varsStyle = document.getElementById('velox-theme-vars') as HTMLStyleElement | null;
  if (!varsStyle) {
    varsStyle = document.createElement('style');
    varsStyle.id = 'velox-theme-vars';
    document.head.appendChild(varsStyle);
  }
  varsStyle.textContent = ':root{' + Object.entries(vars).map(([k, v]) => `${k}:${v};`).join('') + '}';
  document.body.classList.toggle('compact', s.compact);
  document.body.classList.toggle('privacy-mode', s.privacyMode);
  document.body.classList.toggle('reduce-motion', s.reduceMotion);
  document.body.classList.toggle('letter-spaced', !!s.letterSpacing);
  document.body.classList.toggle('high-contrast', !!s.highContrast);
  document.body.classList.toggle('underline-links', !!s.underlineLinks);
  document.body.classList.toggle('focus-ring', !!s.focusRing);
  document.body.classList.toggle('dyslexic', !!s.dyslexicFont);
  document.body.classList.toggle('shapes', !!s.colorShapes);
  // Chargée seulement si elle sert.
  if (s.dyslexicFont) void import('../styles-dyslexic');
  applyZoom();
  document.body.classList.toggle('light', own ? luminance(own.bg) > 0.5 : name === 'Clair');
  let style = document.getElementById('velox-custom-css') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'velox-custom-css';
    document.head.appendChild(style);
  }
  void setLanguage(s.language);
  // Le CSS personnalisé n'est actif qu'en Mode Développeur, et jamais sur la page « Se connecter avec Zouplin » :
  // un thème partagé pourrait y cacher ce qui est demandé.
  style.textContent = /^\/((oauth|c)\/|server(\/|$))/.test(location.pathname) ? '' : (s.galleryCss ?? '') + (s.devMode ? '\n' + s.customCss : '');
  applyWallpaper();
}

// ------------------------------------------------------------------ Zoom (propre à chaque appareil)

const ZOOM_KEY = 'velox_zoom';
const touchDevice = () => matchMedia('(pointer: coarse)').matches;

export function deviceZoom(): number {
  const z = Number(localStorage.getItem(ZOOM_KEY) || 1);
  return z >= 0.7 && z <= 1.6 ? z : 1;
}

export function setDeviceZoom(z: number) {
  localStorage.setItem(ZOOM_KEY, String(z));
  applyZoom();
}

function tauriInvoke(): ((cmd: string, args?: unknown) => Promise<unknown>) | null {
  const w = window as any;
  return w.__TAURI_INTERNALS__?.invoke ?? w.__TAURI__?.core?.invoke ?? null;
}

/** Application Windows ? (présence Discord, zoom natif…) */
export function isDesktopApp(): boolean {
  return !!tauriInvoke();
}

const DISCORD_KEY = 'velox_discord_presence';

/** Présence Discord (« Joue à Zouplin ») : réglage de cet ordinateur, activé par défaut. */
export function discordPresence(): boolean {
  return localStorage.getItem(DISCORD_KEY) !== '0';
}

/** Envoie le réglage à l'application Windows (sans effet ailleurs). */
export function applyDiscordPresence() {
  const invoke = tauriInvoke();
  if (invoke) void invoke('set_discord_presence', { enabled: discordPresence() }).catch(() => {});
}

export function setDiscordPresence(on: boolean) {
  localStorage.setItem(DISCORD_KEY, on ? '1' : '0');
  applyDiscordPresence();
}

/** Le zoom de l'interface est-il réglable ici ? Téléphone (balise viewport) ou application Windows (zoom natif). */
// Rotation de l'écran : la largeur de page suit.
if (typeof window !== 'undefined') window.addEventListener('orientationchange', () => setTimeout(applyZoom, 300));

export function zoomSupported(): boolean {
  return touchDevice() || !!tauriInvoke();
}

/**
 * Zoom de l'interface. Sur téléphone : la page entière est agrandie via la balise viewport,
 * et le zoom à deux doigts reste bloqué (user-scalable=no). Application Windows : zoom natif de
 * la fenêtre. Pas de propriété CSS zoom : elle décalerait les menus ouverts au curseur.
 * Dans un navigateur d'ordinateur, Ctrl + / Ctrl − font la même chose.
 */
export function applyZoom() {
  const z = deviceZoom();
  if (touchDevice()) {
    // Largeur de page = largeur de l'écran ÷ zoom : la mise en page se refait à la bonne taille
    // (avec width=device-width, la page agrandie dépasserait à droite).
    const width = z === 1 ? 'device-width' : String(Math.round(screen.width / z));
    document.querySelector('meta[name="viewport"]')?.setAttribute('content', `width=${width}, initial-scale=${z}, minimum-scale=${z}, maximum-scale=${z}, user-scalable=no, viewport-fit=cover`);
    return;
  }
  const invoke = tauriInvoke();
  if (invoke) void invoke('set_zoom', { factor: z }).catch(() => {});
}

/** Adresse lue dans `--wallpaper` : url("…"), "…" ou une adresse nue. */
export function wallpaperSrc(): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--wallpaper').trim();
  if (!raw || raw === 'none') return '';
  const m = /^url\(\s*(['"]?)(.*?)\1\s*\)$/i.exec(raw) ?? /^(['"])(.*)\1$/.exec(raw);
  const src = (m ? m[2] : raw).trim();
  if (src.startsWith('/media/')) return mediaUrl(src); // chemin Zouplin : adresse complète (application PC)
  return /^(https?:|data:image\/|blob:|\/)/i.test(src) ? src : '';
}

let wpWatch = false;
/** Fond vidéo : en pause quand l'application est cachée (arrière-plan, écran éteint), reprise au retour. */
function watchWallpaperVisibility() {
  if (wpWatch) return;
  wpWatch = true;
  document.addEventListener('visibilitychange', () => {
    const v = document.querySelector<HTMLVideoElement>('#velox-wallpaper video');
    if (!v) return;
    if (document.hidden) v.pause();
    else void v.play().catch(() => {});
  });
}

/** Fond d'écran des thèmes : image, GIF ou vidéo en boucle, posé derrière toute l'interface. */
export function applyWallpaper() {
  const src = wallpaperSrc();
  let el = document.getElementById('velox-wallpaper');
  document.body.classList.toggle('has-wallpaper', !!src);
  if (!src) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'velox-wallpaper';
    el.setAttribute('aria-hidden', 'true');
    document.body.prepend(el);
  }
  if (el.dataset.src === src) return;
  el.dataset.src = src;
  el.replaceChildren();
  const isVideo = /\.(mp4|webm|m4v|mov|ogv)([?#]|$)/i.test(src);
  if (isVideo) {
    const v = document.createElement('video');
    Object.assign(v, { src, autoplay: true, loop: true, muted: true, playsInline: true, defaultMuted: true });
    v.setAttribute('muted', '');
    v.setAttribute('playsinline', '');
    v.addEventListener('canplay', () => void v.play().catch(() => {}), { once: true });
    el.appendChild(v);
    watchWallpaperVisibility();
  } else {
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    el.appendChild(img);
  }
}

/** Luminance relative WCAG d'une couleur #rrggbb (0 = noir, 1 = blanc). */
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** Rapport de contraste WCAG entre deux couleurs (1 à 21). */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Couleur de nom lisible sur le fond du thème actif (contraste ≥ 2,5), sinon undefined. */
export function readableColor(c?: string | null): string | undefined {
  if (!c || !/^#?[0-9a-f]{6}$/i.test(c.trim())) return undefined;
  const hex = c.startsWith('#') ? c : `#${c}`;
  const bg = getComputedStyle(document.body).getPropertyValue('--bg').trim() || (document.body.classList.contains('light') ? '#ffffff' : '#000000');
  const ref = /^#[0-9a-f]{6}$/i.test(bg) ? bg : '#000000';
  return contrast(hex, ref) >= 2.5 ? hex : undefined;
}

/** Alias pour les écrans qui lisent/écrivent les réglages hors React. */
export const loadSettings = settings;
export const saveSettings = (patch: Partial<Settings>) => void updateSettings(patch);
