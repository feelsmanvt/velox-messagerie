// Lecture à voix haute avec une voix installée sur l'appareil. Une voix « en ligne » du navigateur
// enverrait le texte à une autre entreprise : elle n'est jamais utilisée.
import { create } from 'zustand';
import { currentLang } from './i18n';
import { settings } from './settings';
import { toast } from './store';

const KEY = 'velox-voix';
export const RATES: [number, string][] = [[0.75, 'Lente'], [1, 'Normale'], [1.25, 'Rapide'], [1.5, 'Très rapide']];
type State = { id: number | null; paused: boolean; done: number; voice: string; rate: number };
const saved = (): { voice: string; rate: number } => { try { return { voice: '', rate: 1, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { voice: '', rate: 1 }; } };
export const useSpeech = create<State>(() => ({ id: null, paused: false, done: 0, ...saved() }));
export function setVoice(p: Partial<{ voice: string; rate: number }>) {
  useSpeech.setState(p);
  const { voice, rate } = useSpeech.getState();
  try { localStorage.setItem(KEY, JSON.stringify({ voice, rate })); } catch { /* stockage refusé */ }
}

const android = () => { const a = (window as any).VeloxAndroid; return a?.speak ? a : null; };
export const localVoices = (): SpeechSynthesisVoice[] => (window.speechSynthesis?.getVoices() ?? []).filter((v) => v.localService);
export const canSpeak = () => !!android() || 'speechSynthesis' in window;

/** Texte à dire : sans adresse, sans mise en forme ni code. */
export const spoken = (s: string) => s.replace(/```[\s\S]*?```/g, ' (code) ').replace(/https?:\/\/\S+/g, ' (lien) ').replace(/\|\|[\s\S]*?\|\|/g, ' (texte caché) ').replace(/[*_~`>#]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 4000);

export function stopSpeaking() {
  android()?.stopSpeaking?.();
  window.speechSynthesis?.cancel();
  useSpeech.setState({ id: null, paused: false, done: 0 });
}

export function speak(id: number, text: string) {
  const say = spoken(text);
  stopSpeaking();
  if (!say) return;
  const { rate, voice } = useSpeech.getState();
  const over = () => { if (useSpeech.getState().id === id) useSpeech.setState({ id: null, paused: false, done: 0 }); };
  const a = android();
  if (a) {
    (window as any).__veloxSpoken = (n: number) => { if (n === id) over(); };
    useSpeech.setState({ id });
    a.speak(say, rate, id);
    return;
  }
  const list = localVoices();
  const lang = settings().language || currentLang();
  const v = list.find((x) => x.voiceURI === voice) ?? list.find((x) => x.lang.toLowerCase().startsWith(lang)) ?? list[0];
  if (!v) return toast("Aucune voix n'est installée sur cet appareil", 'error');
  const u = new SpeechSynthesisUtterance(say);
  u.voice = v;
  u.lang = v.lang;
  u.rate = rate;
  u.onboundary = (e) => { if (useSpeech.getState().id === id) useSpeech.setState({ done: e.charIndex / say.length }); };
  u.onend = over;
  u.onerror = over;
  useSpeech.setState({ id });
  window.speechSynthesis.speak(u);
}

export function pauseSpeaking() {
  const p = !useSpeech.getState().paused;
  if (p) window.speechSynthesis.pause(); else window.speechSynthesis.resume();
  useSpeech.setState({ paused: p });
}
export const canPause = () => !android();
