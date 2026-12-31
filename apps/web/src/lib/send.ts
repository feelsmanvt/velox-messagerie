// Préparation et envoi des messages (chiffrés ou non selon la conversation).

import { api, uploadFile } from './api';
import { decryptPayload, EncAttachment, encryptFile, encryptPayload, openCapsule, PlainPayload, sealCapsule } from './crypto';
import { bindSender, enqueue } from './offline';
import { findChannel, loadMessages, Message, S, setS, upsertMessage } from './store';

export type OutFile = { blob: Blob; name: string; mime: string; width?: number; height?: number; duration?: number; source?: string; spoiler?: boolean; /** Photo à vue unique (conversations chiffrées). */ viewOnce?: boolean; /** Deux images à comparer (avant / après). */ compare?: boolean };

/** Indique si le salon (ou le salon parent d'un fil) est chiffré de bout en bout. */
export function channelInfo(channelId: number): { e2ee: boolean; recipients: number[]; serverId: number | null } {
  const st = S();
  const pc = st.privateChannels.find((c) => c.id === channelId);
  if (pc) return { e2ee: !!pc.e2ee, recipients: pc.members.map((m: any) => m.id), serverId: null };
  const ch = findChannel(channelId);
  if (ch) return { e2ee: false, recipients: [], serverId: ch.server_id ?? null };
  // fil de discussion : informations portées par le salon chargé
  const t = st.threadInfo[channelId];
  if (t?.parent && st.privateChannels.find((c) => c.id === t.parent)) {
    const parent = st.privateChannels.find((c) => c.id === t.parent);
    return { e2ee: true, recipients: parent.members.map((m: any) => m.id), serverId: null };
  }
  return { e2ee: !!t?.e2ee, recipients: [], serverId: t?.server_id ?? null };
}

export async function prepareAttachments(files: OutFile[], e2ee: boolean) {
  const serverSide: any[] = [];
  const secret: EncAttachment[] = [];
  for (const f of files) {
    if (e2ee) {
      const enc = await encryptFile(f.blob);
      const up = await uploadFile(enc.blob, 'chiffre.bin');
      serverSide.push({ url: up.url, size: up.size, encrypted: true });
      secret.push({ url: up.url, name: f.name, mime: f.mime, size: f.blob.size, key: enc.key, iv: enc.iv, width: f.width, height: f.height, duration: f.duration, ...(f.source ? { source: f.source } : {}), ...(f.spoiler ? { spoiler: true } : {}), ...(f.compare ? { compare: true } : {}) });
    } else {
      const up = await uploadFile(f.blob, f.name);
      serverSide.push({ url: up.url, name: f.name, mime: up.mime, size: up.size, width: f.width, height: f.height, duration: f.duration, ...(f.spoiler ? { spoiler: true } : {}), ...(f.compare ? { compare: true } : {}) });
    }
  }
  return { serverSide, secret };
}

/** Construit le corps (`content`, `encrypted`, `attachments`, `mentions`) pour l'API. */
export async function buildBody(channelId: number, text: string, files: OutFile[] = [], mentions: number[] = []) {
  const info = channelInfo(channelId);
  const { serverSide, secret } = await prepareAttachments(files, info.e2ee);
  if (!info.e2ee) return { content: text, encrypted: false, attachments: serverSide, mentions: [] as number[] };
  const payload: PlainPayload = { text, attachments: secret, mentions };
  const content = await encryptPayload(payload, info.recipients, channelId);
  return { content, encrypted: true, attachments: serverSide, mentions, payload };
}

const MENTION_RE = /<@(\d{1,18})>/g;
export function extractMentions(text: string): number[] {
  return Array.from(text.matchAll(MENTION_RE), (m) => Number(m[1]));
}

export async function sendMessage(
  channelId: number,
  opts: { text: string; files?: OutFile[]; replyTo?: Message | null; kind?: string; expiresIn?: number | null; stickerId?: number; /** Message qui attendait le réseau : déjà affiché. */ nonce?: string },
) {
  // Ancienne date affichée : retour aux messages récents pour voir le sien partir.
  if (S().past[channelId]) await loadMessages(channelId).catch(() => {});
  const me = S().me!;
  const nonce = opts.nonce ?? crypto.randomUUID();
  const mentions = extractMentions(opts.text);
  const optimistic: Message = {
    id: -Date.now(),
    channel_id: channelId,
    author_id: me.id,
    author: me,
    content: opts.text,
    encrypted: false,
    kind: opts.kind ?? 'default',
    attachments: [],
    mentions,
    pinned: false,
    created_at: new Date().toISOString(),
    reactions: [],
    nonce,
    pending: true,
    reply_to: opts.replyTo ? { id: opts.replyTo.id, author: opts.replyTo.author, content: opts.replyTo.content, encrypted: opts.replyTo.encrypted } : null,
  };
  if (!opts.files?.length && !opts.nonce) upsertMessage(optimistic);
  try {
    const body = await buildBody(channelId, opts.text, opts.files ?? [], mentions);
    const res = await api<Message>(`/channels/${channelId}/messages`, {
      body: {
        content: body.content,
        encrypted: body.encrypted,
        attachments: body.attachments,
        mentions: body.mentions,
        reply_to_id: opts.replyTo?.id,
        kind: opts.kind ?? 'default',
        expires_in: opts.expiresIn ?? undefined,
        sticker_id: opts.stickerId,
        nonce,
      },
    });
    upsertMessage({ ...res, nonce });
    // met à jour l'état lu
    setS({ privateChannels: S().privateChannels.map((c) => (c.id === channelId ? { ...c, last_message_id: res.id, last_read_id: res.id, unread_count: 0 } : c)) });
    return res;
  } catch (e: any) {
    if (opts.nonce && (e?.status === 0 || e?.status === 429 || e?.status >= 500)) throw e; // reste en attente
    // Sans réseau : le message texte attend sur l'appareil et partira tout seul.
    if (e?.status === 0 && !opts.nonce && !opts.files?.length && !opts.stickerId && (opts.kind ?? 'default') === 'default' && opts.text.trim()
      && (await enqueue(optimistic, channelInfo(channelId).e2ee, opts.expiresIn))) {
      upsertMessage({ ...optimistic, pending: false, queued: true });
      return;
    }
    upsertMessage({ ...optimistic, pending: false, failed: e?.message ?? 'Échec de l\'envoi' });
    throw e;
  }
}

/** Photo à vue unique : chiffrée ici, envoyée hors de /media, et ouverte une seule fois par personne. */
export async function sendViewOnce(channelId: number, f: OutFile, replyTo?: Message | null) {
  const info = channelInfo(channelId);
  if (!info.e2ee) throw new Error('La vue unique est réservée aux conversations privées');
  const enc = await encryptFile(f.blob);
  const form = new FormData();
  form.append('file', enc.blob, 'chiffre.bin');
  const up = await api<{ id: string }>(`/channels/${channelId}/view-once`, { form });
  // `text` : aperçu des notifications et des applications pas encore à jour.
  const payload: PlainPayload = { text: 'Photo à vue unique', view_once: { key: enc.key, iv: enc.iv, mime: f.mime, width: f.width, height: f.height } };
  const content = await encryptPayload(payload, info.recipients, channelId);
  if (S().past[channelId]) await loadMessages(channelId).catch(() => {});
  const res = await api<Message>(`/channels/${channelId}/messages`, { body: { content, encrypted: true, kind: 'view_once', view_once: up.id, reply_to_id: replyTo?.id, nonce: crypto.randomUUID() } });
  upsertMessage(res);
}

/** Capsule temporelle : le contenu ne sera visible qu'à la date choisie, y compris pour son auteur. */
export async function sendCapsule(channelId: number, text: string, files: OutFile[], at: Date, notify: boolean) {
  const info = channelInfo(channelId);
  const { serverSide, secret } = await prepareAttachments(files, info.e2ee);
  let content = text, key: string | undefined;
  if (info.e2ee) {
    const c = await sealCapsule({ text, attachments: secret });
    key = c.key;
    // `text` : aperçu des notifications et des applications pas encore à jour.
    content = await encryptPayload({ text: 'Capsule temporelle', capsule: c.sealed }, info.recipients, channelId);
  }
  if (S().past[channelId]) await loadMessages(channelId).catch(() => {});
  const res = await api<Message>(`/channels/${channelId}/messages`, { body: { content, encrypted: info.e2ee, attachments: serverSide, kind: 'capsule', capsule: { open_at: at.toISOString(), notify, key }, nonce: crypto.randomUUID() } });
  upsertMessage(res);
}

/** Contenu déchiffré d'un message ; celui d'une capsule n'existe qu'après son ouverture. */
export async function readPayload(m: Message): Promise<PlainPayload> {
  const p = await decryptPayload(m.content, { author: m.author_id, channel: m.channel_id });
  if (m.kind !== 'capsule') return p;
  return m.capsule?.key && p.capsule ? openCapsule(p.capsule, m.capsule.key) : { text: '', attachments: [] };
}

/** Texte lisible d'un message (déchiffré si nécessaire). */
export async function readableText(m: Message): Promise<string> {
  const strip = (t: string) => t.replace(/^\[\[fwd:\d+:\d+\]\]\n?/, '');
  if (!m.encrypted) return strip(m.content);
  try {
    return strip((await readPayload(m)).text);
  } catch {
    return '';
  }
}

bindSender((channel, o) => sendMessage(channel, o));
