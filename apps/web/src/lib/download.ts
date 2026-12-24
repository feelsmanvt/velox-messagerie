// Téléchargement d'une pièce jointe (souvent déchiffrée en blob: sur l'appareil).
//  - App Android : le WebView ne sait pas enregistrer un blob:, on passe le fichier au pont natif
//    qui l'écrit dans « Téléchargements ».
//  - App PC : le fichier s'ouvre dans le navigateur par défaut, sur son lien de téléchargement
//    (le serveur l'envoie en pièce jointe avec son nom). Un fichier chiffré, déchiffré sur
//    l'appareil (blob:), n'a pas de lien : il est enregistré directement.
//  - Navigateur : lien temporaire avec l'attribut download.
import { API_BASE, clientKind } from './api';
import { uiConfirm } from './dialog';
import { openExternal } from './external';
import { toast } from './store';

// Le nom et le type d'une pièce jointe sont choisis par l'expéditeur : on ne les croit pas.
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/apng': 'apng', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/webm': 'weba', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'application/pdf': 'pdf', 'application/zip': 'zip', 'text/plain': 'txt',
};
/** Extensions sans danger, enregistrées sans question (même liste que le serveur, SAFE_BIN_EXT). */
const SAFE_EXT = new Set(('bin pdf txt md csv tsv json xml yml yaml toml ini log srt vtt rtf epub docx xlsx pptx odt ods odp zip rar 7z gz tar bz2 xz zst '
  + 'png jpg jpeg gif webp apng avif bmp tif tiff heic heif ico psd xcf mp4 webm mov mkv avi m4v mp3 m4a ogg opus weba wav flac aac mid midi '
  + 'ttf otf woff woff2 stl obj fbx glb gltf 3mf step stp').split(' '));

const extOf = (n: string) => (/\.([^.]+)$/.exec(n)?.[1] ?? '').toLowerCase();

/** Nom sans chemin ni caractère invisible, avec l'extension réelle du fichier quand on la connaît. */
export function safeName(url: string, name: string, mime = ''): string {
  let n = (name.split(/[\\/]/).pop() ?? '')
    // Caractères de contrôle et marques de sens d'écriture (« gpj.exe » lu « exe.jpg »).
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff"<>:|?*]/g, '')
    .replace(/[.\s]+$/, '')
    .replace(/^[.\s]+/, '') || 'fichier';
  // Raccourci par le début du nom : l'extension reste visible.
  if (n.length > 100) {
    const e = extOf(n);
    n = e && e.length <= 10 ? n.slice(0, 99 - e.length) + '.' + e : n.slice(0, 100);
  }
  const stored = /^(blob|data):/.test(url) ? '' : extOf(url.split(/[?#]/)[0].split('/').pop() ?? '');
  const real = stored && stored !== 'bin' && SAFE_EXT.has(stored) ? stored : EXT_BY_MIME[mime.split(';')[0].trim().toLowerCase()] ?? '';
  const ext = extOf(n);
  if (real && ext !== real && !(real === 'jpg' && ext === 'jpeg')) n += '.' + real;
  return n;
}

/** Programme, script ou type inconnu : on demande avant d'enregistrer. */
async function allowed(name: string): Promise<boolean> {
  if (SAFE_EXT.has(extOf(name))) return true;
  return uiConfirm(`« ${name} » peut contenir un programme. Ne l'enregistrez que si vous faites confiance à la personne qui l'a envoyé.`, {
    title: 'Fichier à risque', ok: 'Enregistrer', danger: true,
  });
}

/** Adresse web de téléchargement d'un fichier du serveur (/media/…), ou null. */
export function downloadLink(url: string, name: string): string | null {
  if (url.startsWith('blob:') || url.startsWith('data:')) return null;
  let u: URL;
  try {
    u = new URL(url, API_BASE || window.location.origin);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !u.pathname.startsWith('/media/')) return null;
  if (name) u.searchParams.set('download', name);
  return u.toString();
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export async function downloadFile(url: string, rawName: string, mime = '') {
  const name = safeName(url, rawName, mime);
  if (await allowed(name)) await save(url, name, mime);
}

/** Enregistre sous un nom déjà vérifié. */
async function save(url: string, name: string, mime: string) {
  try {
    const android = (window as any).VeloxAndroid;
    if (android?.saveFile) {
      const blob = await (await fetch(url)).blob();
      if (blob.size > 80 * 1024 * 1024) throw new Error('Fichier trop volumineux pour être enregistré depuis l\'application');
      const ok = android.saveFile(name, EXT_BY_MIME[mime] ? mime : 'application/octet-stream', await toBase64(blob));
      if (!ok) throw new Error('Enregistrement impossible');
      return;
    }
    if (clientKind() === 'desktop') {
      const link = downloadLink(url, name);
      if (link) {
        openExternal(link);
        toast('Téléchargement ouvert dans votre navigateur');
        return;
      }
    }
    // L'attribut download est ignoré pour une adresse d'une autre origine (app PC, site → /media) :
    // le navigateur ouvrait l'image au lieu de l'enregistrer. On passe donc par un blob local.
    let href = url;
    let temp = '';
    if (!url.startsWith('blob:') && !url.startsWith('data:')) {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Téléchargement impossible (' + res.status + ')');
      href = temp = URL.createObjectURL(await res.blob());
    }
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (temp) setTimeout(() => URL.revokeObjectURL(temp), 60_000);
  } catch (e: any) {
    toast(e?.message ?? 'Téléchargement impossible', 'error');
  }
}

/**
 * « Enregistrer sous » : demande où enregistrer le fichier puis l'écrit.
 *  - Navigateur et app PC (WebView2, Chromium) : boîte native showSaveFilePicker.
 *  - App Android ou navigateur sans cette boîte : repli sur downloadFile.
 */
export async function saveFileAs(url: string, rawName: string, mime = '') {
  const name = safeName(url, rawName, mime);
  if (!(await allowed(name))) return;
  const picker = (window as any).showSaveFilePicker as ((o: any) => Promise<any>) | undefined;
  if ((window as any).VeloxAndroid?.saveFile || typeof picker !== 'function') return save(url, name, mime);
  let handle: any;
  try {
    handle = await picker({ suggestedName: name });
  } catch (e: any) {
    if (e?.name === 'AbortError') return; // fenêtre fermée sans choisir
    return save(url, name, mime); // boîte refusée (cadre, permissions…)
  }
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Téléchargement impossible (' + res.status + ')');
    const blob = await res.blob();
    const w = await handle.createWritable();
    await w.write(blob);
    await w.close();
    toast(`${handle.name ?? name} enregistré`);
  } catch (e: any) {
    toast(e?.message ?? 'Enregistrement impossible', 'error');
  }
}
