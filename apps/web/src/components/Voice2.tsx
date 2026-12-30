// Vocal : soundboard, scène (orateurs / auditeurs, main levée) et « appuyer pour parler ».
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { settings, updateSettings } from '../lib/settings';
import { displayName, EMPTY_ARR, getUser, hasPerm, PERMS, S, toast, useStore } from '../lib/store';
import { pttPress, stageHand, stageSpeaker, useVoice } from '../lib/voice';
import { Ic } from './Icon';
import { Avatar, Empty, Spinner } from './ui';

export function useSounds(serverId: number | null) {
  const [d, setD] = useState<{ sounds: any[]; slots: number } | null>(null);
  useEffect(() => {
    if (!serverId) return;
    const load = () => api(`/servers/${serverId}/sounds`).then(setD).catch(() => setD({ sounds: [], slots: 0 }));
    void load();
    const h = (e: Event) => { if ((e as CustomEvent).detail === serverId) void load(); };
    window.addEventListener('velox:sounds', h);
    return () => window.removeEventListener('velox:sounds', h);
  }, [serverId]);
  return d;
}

function serverOfChannel(channelId: number): number | null {
  for (const sp of Object.values(S().servers)) if (sp.channels.some((c) => c.id === channelId)) return sp.server.id;
  return null;
}

/** Panneau de la soundboard pendant un appel de serveur. */
export function SoundboardPanel({ channelId, onClose }: { channelId: number; onClose: () => void }) {
  const serverId = serverOfChannel(channelId);
  const d = useSounds(serverId);
  const [muted, setMuted] = useState(!!(settings() as any).soundboardMuted);
  if (!serverId) return null;
  const play = async (s: any) => {
    try {
      await api(`/servers/${serverId}/sounds/${s.id}/play`, { method: 'POST' });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="soundboard">
      <div className="row-between"><b><Ic n="music" /> Soundboard</b><button className="icon-btn" onClick={onClose}><Ic n="x" /></button></div>
      {!d && <Spinner />}
      {d && !d.sounds.length && <Empty icon={<Ic n="music" />} title="Aucun son">L'équipe du serveur peut en ajouter dans Paramètres → Emojis & sons.</Empty>}
      <div className="sound-grid">
        {d?.sounds.map((s) => <button key={s.id} className="sound-btn" onClick={() => void play(s)}>{s.emoji || '🔊'} <span translate="no">{s.name}</span></button>)}
      </div>
      <label className="call-row">
        <Ic n="mute" /><span><b>Couper les sons des autres</b></span>
        <input type="checkbox" className="switch" checked={muted} onChange={(e) => { setMuted(e.target.checked); void updateSettings({ soundboardMuted: e.target.checked } as any); }} />
      </label>
    </div>
  );
}

/** Scène : orateurs en haut, auditeurs en bas ; l'équipe invite à parler, les auditeurs lèvent la main. */
export function StagePanel({ channelId }: { channelId: number }) {
  const participants = useStore((s) => s.voiceStates[channelId] ?? EMPTY_ARR) as any[];
  const me = useStore((s) => s.me);
  const serverId = serverOfChannel(channelId);
  const isMod = !!serverId && (hasPerm(serverId, PERMS.MANAGE_CHANNELS) || hasPerm(serverId, PERMS.MANAGE_EVENTS));
  const speakers = participants.filter((p) => p.state?.speaker);
  const listeners = participants.filter((p) => !p.state?.speaker);
  const mine = participants.find((p) => p.user_id === me?.id)?.state ?? {};
  const speaking = useVoice((v) => v.speaking);
  const row = (p: any) => {
    const u = getUser(p.user_id);
    return (
      <div key={p.user_id} className={`stage-person ${speaking[p.user_id] ? 'speaking' : ''}`}>
        <Avatar user={u} size={44} />
        <small>{displayName(u)}{p.state?.hand && ' ✋'}</small>
        {isMod && p.user_id !== me?.id && (
          p.state?.speaker
            ? <button className="mini" onClick={() => stageSpeaker(p.user_id, false)} title="Renvoyer dans le public">Public</button>
            : <button className="mini primary" onClick={() => stageSpeaker(p.user_id, true)} title="Inviter à parler">Inviter</button>
        )}
      </div>
    );
  };
  return (
    <div className="stage-panel">
      <h4><Ic n="stage" /> Sur scène ({speakers.length})</h4>
      <div className="stage-row">{speakers.map(row)}{!speakers.length && <small className="hint">Personne ne parle pour l'instant.</small>}</div>
      <h4>Public ({listeners.length}) {listeners.some((p) => p.state?.hand) && <small>· ✋ {listeners.filter((p) => p.state?.hand).length} main(s) levée(s)</small>}</h4>
      <div className="stage-row">{listeners.map(row)}</div>
      <div className="row center">
        {mine.speaker
          ? <button onClick={() => stageSpeaker(me!.id, false)}><Ic n="users" /> Retourner dans le public</button>
          : <button className={mine.hand ? 'primary' : ''} onClick={() => stageHand(!mine.hand)}><Ic n="hand" /> {mine.hand ? 'Baisser la main' : 'Lever la main'}</button>}
        {isMod && !mine.speaker && <button onClick={() => stageSpeaker(me!.id, true)}><Ic n="mic" /> Monter sur scène</button>}
      </div>
    </div>
  );
}

/** Bouton « maintenir pour parler » quand le mode est actif. */
export function PttButton() {
  const on = useStore((s) => !!(s.me?.settings as any)?.pushToTalk);
  const muted = useVoice((v) => v.muted);
  if (!on) return null;
  return (
    <button
      className={`ptt-btn ${muted ? '' : 'on'}`}
      onPointerDown={(e) => { e.preventDefault(); pttPress(true); }}
      onPointerUp={() => pttPress(false)}
      onPointerLeave={() => pttPress(false)}
      onContextMenu={(e) => e.preventDefault()}
      title={`Maintenir pour parler (touche ${(settings() as any).pttKey || 'Space'})`}
    >
      <Ic n="mic" /> Maintenir pour parler
    </button>
  );
}

/** Paramètres → Voix & vidéo : réglage de l'appui pour parler. */
export function PttSettings() {
  const s = useStore((st) => st.me?.settings as any) ?? {};
  const [listening, setListening] = useState(false);
  useEffect(() => {
    if (!listening) return;
    const k = (e: KeyboardEvent) => {
      e.preventDefault();
      void updateSettings({ pttKey: e.code } as any);
      setListening(false);
    };
    window.addEventListener('keydown', k, { once: true });
    return () => window.removeEventListener('keydown', k);
  }, [listening]);
  return (
    <div className="call-card">
      <label className="call-row">
        <Ic n="keyboard" /><span><b>Appuyer pour parler</b><small>Le micro ne s'ouvre que pendant que vous maintenez la touche (ou le bouton à l'écran).</small></span>
        <input type="checkbox" className="switch" checked={!!s.pushToTalk} onChange={(e) => void updateSettings({ pushToTalk: e.target.checked } as any)} />
      </label>
      {s.pushToTalk && (
        <div className="row">
          <span>Touche : <kbd>{s.pttKey || 'Space'}</kbd></span>
          <button onClick={() => setListening(true)}>{listening ? 'Appuyez sur une touche…' : 'Changer'}</button>
        </div>
      )}
    </div>
  );
}
