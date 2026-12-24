// Soundboard : lecture des sons joués dans le salon vocal où l'on se trouve.
import { mediaUrl } from './api';
import { S } from './store';
import { useVoice } from './voice';

const playing = new Set<HTMLAudioElement>();

export function playSound(d: { channel_id: number; user_id: number; sound: { url: string; volume?: number; name?: string } }) {
  const v = useVoice.getState();
  if (v.channelId !== d.channel_id || v.deafened) return;
  if ((S().me?.settings as any)?.soundboardMuted) return;
  // Pas plus de 3 sons en même temps.
  if (playing.size >= 3) return;
  const a = new Audio(mediaUrl(d.sound.url));
  a.volume = Math.max(0, Math.min(1, (d.sound.volume ?? 1) * 0.8));
  playing.add(a);
  const done = () => playing.delete(a);
  a.onended = done;
  a.onerror = done;
  setTimeout(() => { a.pause(); done(); }, 10_000);
  void a.play().catch(done);
}
