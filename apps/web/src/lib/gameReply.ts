// Répondre depuis le jeu (application PC pour Windows) : la carte d'un message privé ou d'une mention reste
// quelques secondes au-dessus du jeu ; un raccourci ouvre la réponse. Réglage de cet appareil.
import { create } from 'zustand';
import { mediaUrl } from './api';
import { t } from './i18n';
import { plainPreview } from './markdown';
import { isMasked } from './masked';
import { canOverlay } from './overlay';
import { readableText, sendMessage } from './send';
import { settings } from './settings';
import { displayName, S, toast, type Message } from './store';
import { useVoice } from './voice';

const KEY = 'velox-reponse-jeu';
export const useGameReply = create<{ on: boolean; /** Message affiché en ce moment. */ message: Message | null; writing: boolean; old: boolean }>(() => ({ on: localStorage.getItem(KEY) !== 'non', message: null, writing: false, old: false }));
export function setGameReply(on: boolean) {
  localStorage.setItem(KEY, on ? 'oui' : 'non');
  useGameReply.setState({ on });
  if (!on) hide();
}

const invoke = (cmd: string, args?: unknown): Promise<any> => (window as any).__TAURI_INTERNALS__.invoke(cmd, args);
let timer: number | undefined;
let to: Message | null = null;

function hide() {
  clearTimeout(timer);
  if (useGameReply.getState().message) void invoke('reply_hide').catch(() => {});
  useGameReply.setState({ message: null, writing: false });
}

/** Message reçu pendant une partie. Rien n'est montré si le contenu doit rester caché ou si l'écran est partagé. */
export async function showInGame(m: Message, keys: string) {
  const st = useGameReply.getState();
  const s = settings();
  if (!canOverlay() || !st.on || st.writing || document.hasFocus() || !keys) return;
  if (!s.showPreviews || s.privacyMode || isMasked(m.channel_id) || useVoice.getState().screen) return;
  const game = await invoke('detect_activity').catch(() => null);
  if (game?.type !== 'playing') return;
  const text = plainPreview(await readableText(m).catch(() => ''), 180);
  if (!text || useGameReply.getState().writing) return;
  const a = m.author as any;
  const state = {
    author: displayName(a), text, hue: ((a?.id ?? 0) * 47) % 360, avatar: a?.avatar_url ? new URL(mediaUrl(a.avatar_url), location.href).href : '',
    placeholder: t('Votre réponse'), hint: `${keys} : ${t('répondre')}`, keys: `${t('Entrée')} : ${t('envoyer')} · ${t('Échap')} : ${t('revenir au jeu')}`,
  };
  try { await invoke('reply_show', { state }); } catch { return useGameReply.setState({ old: true }); }
  to = m;
  useGameReply.setState({ message: m, old: false });
  clearTimeout(timer);
  timer = window.setTimeout(hide, 10_000);
}

/** Raccourci pressé : le clavier passe à la carte. */
export function writeInGame() {
  if (!useGameReply.getState().message || useGameReply.getState().writing) return;
  clearTimeout(timer);
  useGameReply.setState({ writing: true });
  void invoke('reply_focus').catch(hide);
}

(window as any).__veloxReply = (text: string | null) => {
  const m = to;
  to = null;
  clearTimeout(timer);
  useGameReply.setState({ message: null, writing: false });
  if (!m || typeof text !== 'string' || !text.trim() || !S().me) return;
  void sendMessage(m.channel_id, { text: text.trim(), replyTo: m }).catch((e: any) => toast(e.message, 'error'));
};
