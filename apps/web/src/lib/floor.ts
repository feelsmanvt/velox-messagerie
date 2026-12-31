// Organisation d'un appel : salle d'attente, tour de parole, petits groupes, voix prioritaire et
// passage de l'appel sur un autre appareil. Le serveur décide ; ici : réception, envoi et sons.
import { create } from 'zustand';
import { gatewaySend } from './gateway';
import { f } from './i18n';
import { playNotify } from './sounds';
import { displayName, getUser, S, toast } from './store';

export type Turn = { host: number; secs: number; cut: boolean; current: number | null; until: number; queue: number[] };
export type Groups = { host: number; sets: number[][]; until: number };
export type Handoff = { channel_id: number; muted: boolean; video: boolean; users: number[] };
type Floor = {
  /** Salon dont on attend l'entrée. */
  waiting: { channel_id: number; since: number; someone: boolean } | null;
  /** Personnes qui attendent, pour celles qui peuvent les accepter. */
  waiters: { user_id: number; since: number }[];
  turn: Turn | null;
  groups: Groups | null;
  priority: { users: number[]; level: number } | null;
  handoff: Handoff | null;
  /** Panneau ouvert à la place de la grille. */
  panel: 'turn' | 'groups' | null;
  menu: boolean;
  skew: number;
};
const EMPTY = { waiting: null, waiters: [], turn: null, groups: null, priority: null, panel: null, menu: false };
export const useFloor = create<Floor>(() => ({ ...EMPTY, handoff: null, skew: 0 }));
export const resetFloor = () => useFloor.setState({ ...EMPTY });

const me = () => S().me?.id ?? 0;
export const floorSend = (op: 'VOICE_TURN' | 'VOICE_GROUPS', a: string, d: Record<string, unknown> = {}) => gatewaySend(op, { a, ...d });
export const admit = (user_id: number, ok: boolean) => gatewaySend('VOICE_ADMIT', { user_id, ok });

let endTimer = 0;
/** Sans coupure du micro, un signal prévient à la fin du temps. */
function warnEnd(t: Turn | null, skew: number) {
  clearTimeout(endTimer);
  if (!t || t.cut || t.current !== me()) return;
  const ms = t.until - Date.now() - skew;
  if (ms > 0) endTimer = window.setTimeout(() => { playNotify(); toast('Votre temps de parole est terminé'); }, ms);
}

/** `here` : l'événement concerne l'appel en cours. */
export function onFloor(t: string, d: any, here: boolean, call: { rejoin: () => void; leave: () => void; mute: () => void }) {
  if (t === 'VOICE_HANDOFF') return useFloor.setState({ handoff: { channel_id: d.channel_id, muted: !!d.muted, video: !!d.video, users: Array.isArray(d.users) ? d.users : [] } });
  if (!here) return;
  const st = useFloor.getState();
  const skew = typeof d.now === 'number' ? d.now - Date.now() : st.skew;
  switch (t) {
    case 'VOICE_WAITING': return useFloor.setState({ waiting: { channel_id: d.channel_id, since: d.since, someone: d.someone }, skew });
    case 'VOICE_ADMITTED': return call.rejoin();
    case 'VOICE_REFUSED': call.leave(); return toast("Votre entrée dans l'appel n'a pas été acceptée", 'error');
    case 'VOICE_WAITERS':
      if (d.users.length > st.waiters.length) playNotify();
      return useFloor.setState({ waiters: d.users, skew });
    case 'VOICE_PRIORITY': return useFloor.setState({ priority: d.users.length ? { users: d.users, level: d.level } : null });
    case 'VOICE_TURN': {
      const turn = d.turn as Turn | null;
      if (turn?.current === me() && st.turn?.current !== me()) { playNotify(); toast('À vous de parler'); }
      warnEnd(turn, skew);
      return useFloor.setState({ turn, skew, ...(turn && !st.turn ? { panel: 'turn' as const } : !turn && st.panel === 'turn' ? { panel: null } : {}) });
    }
    case 'VOICE_TURN_CUT': call.mute(); return toast('Votre temps est terminé : votre micro est coupé');
    case 'VOICE_GROUPS': {
      const groups = d.groups as Groups | null;
      const of = (g: Groups | null) => g?.sets.findIndex((s) => s.includes(me())) ?? -1;
      if (groups && of(groups) !== of(st.groups)) toast(f('Vous êtes dans le groupe {0}', of(groups) + 1));
      if (!groups && st.groups) toast('Tout le monde est de retour');
      return useFloor.setState({ groups, skew, ...(groups && !st.groups ? { panel: 'groups' as const } : !groups && st.panel === 'groups' ? { panel: null } : {}) });
    }
    case 'VOICE_GROUPS_SAY':
      if (d.from === me()) return toast('Message envoyé à tous les groupes');
      playNotify();
      return toast(`${displayName(getUser(d.from))} : ${d.text}`, 'ok', { top: true, ms: 9000 });
  }
}

/** Personnes que l'on entend : celles de son petit groupe, ou tout le monde. */
export function sameGroup(g: Groups | null, uid: number): boolean {
  if (!g) return true;
  return !!g.sets.find((s) => s.includes(me()))?.includes(uid);
}

/** Volume d'une voix quand une voix prioritaire parle (1 : inchangé). */
export function duck(p: Floor['priority'], speaking: Record<number, boolean>, uid: number): number {
  if (!p || p.users.includes(uid)) return 1;
  return p.users.some((u) => u !== me() && speaking[u]) ? p.level / 100 : 1;
}
