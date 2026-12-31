// Transfert d'un message vers une autre conversation (MP, groupe ou salon de serveur).
// Le message transféré commence par le jeton [[fwd:auteur:salon]] sur sa première ligne :
// chaque client affiche alors « Transféré · de X dans #salon ». Le salon d'origine n'est noté
// que pour un salon de serveur (0 pour un message privé, qui reste confidentiel).
// Les pièces jointes sont déchiffrées sur l'appareil puis renvoyées, chiffrées si la destination l'est.
import { mediaUrl } from './api';
import { decryptFileUrl, decryptPayload, type EncAttachment } from './crypto';
import { sendMessage, type OutFile } from './send';
import { findChannel, type Message } from './store';

const FWD_RE = /^\[\[fwd:(\d+):(\d+)\]\]\n?/;

export function parseForward(text: string): { author: number; channel: number; text: string } | null {
  const m = FWD_RE.exec(text);
  return m ? { author: Number(m[1]), channel: Number(m[2]), text: text.slice(m[0].length) } : null;
}

/** Texte sans le jeton de transfert (notifications, copie, aperçus). */
export function stripForward(text: string): string {
  return text.replace(FWD_RE, '');
}

/** Contenu prêt à renvoyer : texte (sans ancien jeton) et pièces jointes en clair. */
export async function forwardPayload(m: Message): Promise<{ text: string; files: OutFile[] }> {
  let text = m.content;
  let secret: EncAttachment[] = [];
  if (m.encrypted) {
    const p = await decryptPayload(m.content, { author: m.author_id, channel: m.channel_id });
    text = p.text ?? '';
    secret = (p.attachments ?? []) as EncAttachment[];
  }
  const files: OutFile[] = [];
  for (let i = 0; i < m.attachments.length; i++) {
    const a: any = m.attachments[i];
    if (a.deleted) continue;
    const s = a.encrypted ? secret[i] : undefined;
    const url = s ? await decryptFileUrl(mediaUrl(s.url), s.key, s.iv, s.mime) : mediaUrl(a.url);
    const blob = await (await fetch(url)).blob();
    files.push({
      blob,
      name: s?.name ?? a.name ?? 'fichier',
      mime: s?.mime ?? a.mime ?? blob.type ?? 'application/octet-stream',
      width: s?.width ?? a.width,
      height: s?.height ?? a.height,
      duration: s?.duration ?? a.duration,
      source: s?.source,
      spoiler: s ? s.spoiler : a.spoiler,
      compare: s ? s.compare : a.compare,
    });
  }
  return { text: stripForward(text), files };
}

/** Envoie le message transféré dans `target`. */
export async function forwardTo(m: Message, target: number, prepared?: { text: string; files: OutFile[] }) {
  const p = prepared ?? (await forwardPayload(m));
  const src = findChannel(m.channel_id) as any;
  const srcServerChannel = src && !src.members ? m.channel_id : 0;
  const head = `[[fwd:${m.author_id ?? 0}:${srcServerChannel}]]`;
  await sendMessage(target, {
    text: p.text ? `${head}\n${p.text}` : head,
    files: p.files,
    kind: m.kind === 'voice' ? 'voice' : 'default',
  });
}

/** Cartes, photos à vue unique et capsules restent dans leur conversation. */
export const canForward = (m: Message) => m.id > 0 && !['system', 'flame_photo', 'view_once', 'checklist', 'players', 'dates', 'tournament', 'form', 'capsule'].includes(m.kind) && !m.poll;
