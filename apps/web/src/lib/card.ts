// Zouplin Identity : carte de profil. Couleurs, image à enregistrer, partage et lecture des QR codes.
// L'image est fabriquée sur l'appareil, à partir de la carte affichée : seul Zouplin en garde une copie, pour l'aperçu du lien.
import type { CSSProperties } from 'react';
import { api, mediaUrl, publicBase } from './api';
import { downloadFile } from './download';
import { S, toast } from './store';

export type Qr = { size: number; path: string };
export type CardDesign = { kind: 'member' | 'collection'; format: 'horizontal' | 'vertical' | 'square'; colors: { bg?: string; text?: string; accent?: string } };
export type CardData = {
  username: string; display_name?: string | null; avatar_url?: string | null; banner_url?: string | null; accent_color?: string | null; style?: any; frame?: string | null;
  bio?: string | null; level?: number; since?: string; badges?: { plus: boolean; staff?: string | null; is_owner: boolean }; status?: string | null;
  achievements?: { code: string; name: string; description: string }[]; server?: { name: string; icon_url?: string | null; vanity?: string | null } | null;
  number: string; design: CardDesign;
};

export const CARD_PRESETS: { label: string; bg: string; text: string; accent: string }[] = [
  { label: 'Nuit', bg: '#141417', text: '#f4f4f5', accent: '#fafafa' },
  { label: 'Papier', bg: '#f7f5ef', text: '#1a1a1d', accent: '#1a1a1d' },
  { label: 'Dunes', bg: '#2a1230', text: '#fff1e6', accent: '#ffb26b' },
  { label: 'Marée', bg: '#062b3a', text: '#e8fffb', accent: '#5eead4' },
  { label: 'Forêt', bg: '#0a2a20', text: '#f2ffe2', accent: '#b8e07a' },
];

/** Couleurs de la carte, transmises au CSS. */
export function cardVars(d: CardDesign): CSSProperties {
  const c = { ...CARD_PRESETS[0], ...d.colors };
  return { ['--idc-c-bg' as any]: c.bg, ['--idc-c-text' as any]: c.text, ['--idc-c-accent' as any]: c.accent };
}

/** Taille de la carte en em, puis largeur de l'image en pixels. */
const SIZES: Record<string, [number, number, number]> = { horizontal: [35, 21, 1800], vertical: [22.5, 40, 1080], square: [25, 25, 1080], collection: [22.5, 34.4, 1080] };
export const cardShape = (d: CardDesign) => (d.kind === 'collection' ? 'collection' : d.format);

// ------------------------------------------------------------------ Liens

const CODE = '(?:p-)?[a-z0-9]{12,40}';
const LINK_RE = new RegExp(`https?://([^\\s/]+)/c/(${CODE})(?![\\w-])`, 'g');
const ownHost = (h: string) => h === 'chat.velox-panel.org' || h === new URL(publicBase(S().config?.public_url)).host;

/** Codes de cartes Zouplin présents dans un texte (3 au maximum). */
export function cardCodes(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(LINK_RE)) if (ownHost(m[1])) out.add(m[2]);
  return [...out].slice(0, 3);
}
export const isCardUrl = (u: string) => cardCodes(u).length > 0;
export const cardPageCode = () => new RegExp(`^/c/(${CODE})/?$`).exec(location.pathname)?.[1] ?? null;

/** Carte ouverte avant de se connecter ou de s'inscrire : elle est proposée une fois dans l'application. */
const PENDING = 'velox.pendingCard';
export const rememberCard = (code: string) => localStorage.setItem(PENDING, JSON.stringify({ code, at: Date.now() }));
export function takePendingCard(): string | null {
  const raw = localStorage.getItem(PENDING);
  localStorage.removeItem(PENDING);
  try {
    const p = JSON.parse(raw ?? 'null');
    return p && Date.now() - p.at < 24 * 3600_000 && new RegExp(`^${CODE}$`).test(p.code) ? p.code : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ Image

const dataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(b); });
async function inline(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(String(r.status));
  return dataUrl(await r.blob());
}

let fonts: Promise<string> | null = null;
/** Styles de l'application, polices comprises. Le CSS personnalisé n'est ajouté que si la personne l'a choisi. */
async function styles(withCustom: boolean): Promise<string> {
  let css = '';
  const faces: Promise<string>[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    if ((sheet.ownerNode as HTMLElement | null)?.id === 'velox-custom-css' && !withCustom) continue;
    let rules: CSSRule[];
    try { rules = Array.from(sheet.cssRules); } catch { continue; }
    for (const r of rules) {
      if (r instanceof CSSFontFaceRule) {
        // Seulement les lettres latines : les autres jeux alourdiraient l'image pour rien.
        const range = r.style.getPropertyValue('unicode-range');
        const src = /url\("?([^")]+)"?\)/.exec(r.style.getPropertyValue('src'))?.[1];
        if (fonts || !src || (range && !/U\+0+-|U\+0-/i.test(range))) continue;
        faces.push(inline(new URL(src, sheet.href ?? location.href).href)
          .then((d) => `@font-face{font-family:${r.style.getPropertyValue('font-family')};font-weight:${r.style.getPropertyValue('font-weight') || 400};font-style:normal;src:url(${d})}`).catch(() => ''));
      } else css += r.cssText + '\n';
    }
  }
  fonts ??= Promise.all(faces).then((x) => x.join('\n'));
  return (await fonts) + css + '\n*,*::before,*::after{animation:none!important;transition:none!important}';
}

/** Dessine la carte affichée dans `el` ; `side` : plus grand côté voulu, en pixels ; `swap` : images remplacées, par rang. */
async function drawCard(el: HTMLElement, design: CardDesign, withCustomCss: boolean, side?: number, swap: Record<number, string> = {}): Promise<HTMLCanvasElement> {
  const [ew, eh, full] = SIZES[cardShape(design)];
  const width = side ? Math.round((side * ew) / Math.max(ew, eh)) : full;
  const [w, h] = [ew * 16, eh * 16];
  const height = Math.round((width * h) / w);
  const copy = el.cloneNode(true) as HTMLElement;
  copy.style.fontSize = '16px';
  copy.style.margin = '0';
  await Promise.all(Array.from(copy.querySelectorAll('img')).map(async (img, i) => {
    try { img.src = swap[i] ?? (await inline(img.src)); } catch { img.remove(); }
  }));
  const box = document.createElement('div');
  box.style.cssText = 'font-family:var(--font);line-height:1.35';
  box.append(copy);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('style', 'font-size:16px');
  const style = document.createElementNS(ns, 'style');
  style.textContent = await styles(withCustomCss);
  const fo = document.createElementNS(ns, 'foreignObject');
  fo.setAttribute('width', String(w));
  fo.setAttribute('height', String(h));
  fo.append(box);
  svg.append(style, fo);
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await img.decode();
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [width, height];
  const g = canvas.getContext('2d')!;
  // Premier passage : le navigateur charge les polices de l'image. Le second les affiche.
  g.drawImage(img, 0, 0);
  await new Promise((r) => setTimeout(r, 120));
  g.clearRect(0, 0, width, height);
  g.drawImage(img, 0, 0);
  return canvas;
}

/** Image PNG, fixe, de la carte affichée dans `el`. */
export async function cardImage(el: HTMLElement, design: CardDesign, withCustomCss: boolean, side?: number): Promise<Blob> {
  const canvas = await drawCard(el, design, withCustomCss, side);
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("Cet appareil n'a pas pu créer l'image"))), 'image/png'));
}

/** GIF de la carte : la photo et la bannière animées tournent en boucle. */
export async function cardGif(el: HTMLElement, design: CardDesign, withCustomCss: boolean, side = 900, progress?: (p: number) => void) {
  const { buildGif } = await import('./cardGif');
  return buildGif((swap) => drawCard(el, design, withCustomCss, side, swap), Array.from(el.querySelectorAll('img')).map((i) => i.src), side, progress);
}

/** Couleurs du CSS personnalisé (ou du thème), pour habiller la carte partout, même chez les autres. */
export function cssColors(): { bg: string; text: string; accent: string } {
  const css = getComputedStyle(document.body);
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const pick = (names: string[], fallback: string) => {
    const v = names.map((n) => css.getPropertyValue(n).trim()).find((x) => x && CSS.supports('color', x)) ?? fallback;
    // Une couleur à moitié transparente est posée sur le fond sombre de la carte.
    for (const f of [CARD_PRESETS[0].bg, v]) { g.fillStyle = f; g.fillRect(0, 0, 1, 1); }
    return '#' + Array.from(g.getImageData(0, 0, 1, 1).data.slice(0, 3)).map((x) => x.toString(16).padStart(2, '0')).join('');
  };
  return { bg: pick(['--vx-idcard-bg', '--bg'], CARD_PRESETS[0].bg), text: pick(['--vx-idcard-text', '--text'], CARD_PRESETS[0].text), accent: pick(['--vx-idcard-accent', '--accent'], CARD_PRESETS[0].accent) };
}

/** Enregistre l'image sur le serveur : Discord et les autres messageries l'affichent avec le lien. */
export async function uploadPreview(el: HTMLElement, design: CardDesign, withCustomCss: boolean, id: number, key: string, gif: boolean) {
  const form = new FormData();
  let blob: Blob | null = null;
  if (gif) {
    const r = await cardGif(el, design, withCustomCss, 640);
    // Rien d'animé, ou trop lourd pour un aperçu : l'image fixe est plus belle.
    if (r.animated && r.blob.size < 3_000_000) blob = r.blob;
  }
  blob ??= await cardImage(el, design, withCustomCss, 1000);
  form.append('file', new File([blob], blob.type === 'image/gif' ? 'carte.gif' : 'carte.png', { type: blob.type }));
  await api(`/me/cards/${id}/image?key=${key}`, { method: 'PUT', form });
}

const fileName = (c: CardData, blob: Blob) => `velox-${c.username.replace(/[^\w-]/g, '_')}.${blob.type === 'image/gif' ? 'gif' : 'png'}`;

export async function saveCard(blob: Blob, c: CardData) {
  const url = URL.createObjectURL(blob);
  await downloadFile(url, fileName(c, blob), blob.type);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function copyCard(make: () => Promise<Blob>) {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('Copie impossible sur cet appareil : enregistrez plutôt l’image');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': make() })]);
  toast('Image copiée');
}

/** Les autres applications du téléphone peuvent-elles recevoir la carte ? */
export const canShareOut = () => !!(window as any).VeloxAndroid?.shareImage || typeof navigator.share === 'function';

export async function shareCard(blob: Blob, c: CardData, url: string) {
  const text = `Ajoute-moi sur Zouplin : ${url}`;
  const android = (window as any).VeloxAndroid;
  if (android?.shareImage) {
    if (!android.shareImage(fileName(c, blob), (await dataUrl(blob)).split(',')[1], text)) throw new Error('Partage impossible');
    return;
  }
  const file = new File([blob], fileName(c, blob), { type: blob.type });
  try {
    await navigator.share(navigator.canShare?.({ files: [file] }) ? { files: [file], text } : { text });
  } catch (e: any) {
    if (e?.name !== 'AbortError') throw e;
  }
}

// ------------------------------------------------------------------ Lecture d'un QR code

/** Code de carte lu dans une image ou une vidéo ; `other` : QR code qui n'est pas une carte Zouplin. */
export async function readQr(src: CanvasImageSource, w: number, h: number, max: number): Promise<{ code?: string; other?: boolean }> {
  const text = await readQrText(src, w, h, max);
  if (!text) return {};
  const code = cardCodes(text)[0];
  return code ? { code } : { other: true };
}

/** Texte brut d'un QR code, ou null. */
export async function readQrText(src: CanvasImageSource, w: number, h: number, max: number): Promise<string | null> {
  const { default: jsQR } = await import('jsqr');
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0, c.width, c.height);
  const r = jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'dontInvert' });
  return r?.data || null;
}

export const cardMedia = (u?: string | null) => (u ? mediaUrl(u) : '');
