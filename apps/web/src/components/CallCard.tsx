// Carte « … a commencé un appel » dans une conversation privée : tant que l'appel continue,
// un appui sur la carte ou sur « Rejoindre l'appel » rejoint l'appel en cours.
import { Ic } from './Icon';
import { joinVoice, useVoice } from '../lib/voice';
import { displayName, getUser, S, toast, useStore } from '../lib/store';
import { fmtTime } from './ui';

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${String(m).padStart(2, '0')}`;
  if (m) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${s} s`;
}

/** Appel en cours dans ce salon, sans nous dedans (ou avec un « fantôme » de nous, après avoir quitté l'appli). */
export function useJoinableCall(channelId: number) {
  const parts = useStore((s) => s.voiceStates[channelId]) ?? [];
  const inHere = useVoice((v) => v.channelId === channelId);
  const meId = S().me?.id;
  const others = parts.filter((p) => p.user_id !== meId);
  return { active: others.length > 0 && !inHere, others, inHere };
}

async function join(channelId: number) {
  try {
    await joinVoice(channelId);
  } catch (e: any) {
    toast(e?.message ?? "Impossible de rejoindre l'appel", 'error');
  }
}

export function parseCall(content: string): { by: number; start: number; end: number | null } | null {
  const m = /^\[\[call:(\d+):(\d+)(?::(\d+))?\]\]$/.exec(content.trim());
  return m ? { by: Number(m[1]), start: Number(m[2]), end: m[3] ? Number(m[3]) : null } : null;
}

export function CallCard({ channelId, content, createdAt }: { channelId: number; content: string; createdAt: string }) {
  const c = parseCall(content)!;
  const { active, inHere } = useJoinableCall(channelId);
  const u = getUser(c.by);
  const name = u ? displayName(u) : 'Quelqu\'un';
  // La carte n'est « en cours » que pour l'appel le plus récent de la conversation.
  const latest = useStore((s) => {
    const list = s.messages[channelId] ?? [];
    for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === 'system' && parseCall(list[i].content ?? '')) return list[i].content === content;
    return true;
  });
  const live = !c.end && latest && (active || inHere);
  return (
    <div className={`callmsg-card ${live ? 'live' : ''}`} role={live && !inHere ? 'button' : undefined} tabIndex={live && !inHere ? 0 : undefined}
      onClick={() => live && !inHere && void join(channelId)}
      onKeyDown={(e) => e.key === 'Enter' && live && !inHere && void join(channelId)}>
      <span className="callmsg-card-icon"><Ic n={live ? 'phone' : c.end ? 'hangup' : 'phone'} /></span>
      <div className="callmsg-card-text">
        <b>{name} a commencé un appel</b>
        <small>
          {fmtTime(createdAt)}
          {c.end ? ` · Appel terminé · ${duration(c.end - c.start)}` : live ? (inHere ? ' · Vous êtes dans l\'appel' : ' · En cours') : ''}
        </small>
      </div>
      {live && !inHere && <button className="primary" onClick={(e) => { e.stopPropagation(); void join(channelId); }}><Ic n="phone" /> Rejoindre l'appel</button>}
    </div>
  );
}
