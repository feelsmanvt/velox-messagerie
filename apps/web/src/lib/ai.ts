// Traduction et transcription : services libres installés sur le serveur Zouplin (aucun service extérieur).
// Une seule demande à la fois par compte côté serveur : les demandes passent ici l'une après l'autre.
import { api } from './api';
import { uiConfirm } from './dialog';
import { settings, updateSettings } from './settings';
import { loc } from './i18n';

export const LANGS: [string, string][] = [
  ['fr', 'Français'], ['en', 'Anglais'], ['es', 'Espagnol'], ['de', 'Allemand'], ['it', 'Italien'], ['pt', 'Portugais'], ['ar', 'Arabe'], ['ja', 'Japonais'],
];

/** Nom d'une langue en français (« anglais »), à partir de son code. */
export function langName(code?: string | null): string {
  if (!code) return 'langue inconnue';
  try {
    return new Intl.DisplayNames([loc()], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

let last: Promise<unknown> = Promise.resolve();
function queued<T>(job: () => Promise<T>): Promise<T> {
  const run = last.then(job, job);
  last = run.catch(() => {});
  return run;
}

function cached<T>(max: number) {
  const map = new Map<string, Promise<T>>();
  return (key: string, make: () => Promise<T>) => {
    const hit = map.get(key);
    if (hit) return hit;
    const p = make();
    map.set(key, p);
    if (map.size > max) map.delete(map.keys().next().value as string);
    p.catch(() => map.delete(key)); // un échec peut être retenté
    return p;
  };
}

export type Translation = { text: string; detected: string | null };
const translations = cached<Translation>(500);
export const translateText = (text: string, target: string) =>
  translations(target + '\n' + text, () => queued(() => api<Translation>('/ai/translate', { body: { text, target } })));

export type Transcript = { text: string; segments: { start: number; end: number; text: string }[] };
const transcripts = cached<Transcript>(100);
export const transcribeAudio = (url: string, mime = '') =>
  transcripts(url, () => queued(async () => {
    const blob = await (await fetch(url)).blob();
    const form = new FormData();
    form.append('file', blob, 'vocal.' + (mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm'));
    const r = await api<Transcript>('/ai/transcribe', { form });
    return { text: r.text ?? '', segments: r.segments ?? [] };
  }));

/** Dictée : le son est transcrit puis oublié par le serveur. */
export const dictated = (blob: Blob) => queued(async () => {
  const form = new FormData();
  form.append('file', blob, 'dictee.' + (blob.type.includes('mp4') ? 'm4a' : 'webm'));
  return ((await api<Transcript>('/ai/transcribe', { form })).text ?? '').trim();
});

/** Conversation chiffrée : le serveur doit voir le contenu un instant. Demandé une seule fois. */
export async function allowPrivate(): Promise<boolean> {
  if (settings().aiPrivateOk) return true;
  const ok = await uiConfirm(
    'Cette conversation est chiffrée. Pour traduire ou transcrire un message, votre appareil envoie son contenu au serveur Zouplin le temps du traitement. Zouplin ne l\'enregistre pas. Continuer ?',
    { danger: false },
  );
  if (ok) void updateSettings({ aiPrivateOk: true });
  return ok;
}
