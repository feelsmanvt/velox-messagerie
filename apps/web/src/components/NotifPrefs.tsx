import { useState } from 'react';
import { channelKey, defaultLevel, getPref, LEVEL_LABEL, serverKey, setPref, type NotifLevel, type NotifPref } from '../lib/notifPrefs';
import { useSettings } from '../lib/settings';
import { toast } from '../lib/store';
import { Ic } from './Icon';
import { Modal, Toggle } from './ui';
import { tl } from '../lib/i18n';

const LEVELS: NotifLevel[] = ['all', 'mentions', 'none'];
const HINT: Record<NotifLevel, string> = {
  all: 'Une notification à chaque nouveau message.',
  mentions: 'Seulement quand on vous mentionne (@vous, @everyone ou un de vos rôles).',
  none: 'Jamais de notification. Les non-lus et les mentions restent visibles dans la liste.',
};

/** Fenêtre « Notifications » d'un serveur, d'un salon ou d'une conversation privée. */
export function NotifPrefsModal({ kind, id, serverId, name }: { kind: 'server' | 'channel' | 'dm'; id: number; serverId?: number | null; name: string }) {
  useSettings();
  const key = kind === 'server' ? serverKey(id) : channelKey(id);
  const own = getPref(key);
  // Ce qui s'applique sans réglage propre : le serveur pour un salon, sinon le défaut.
  const parent: NotifPref = kind === 'channel' && serverId ? getPref(serverKey(serverId)) : {};
  const inherited: NotifLevel = parent.level ?? defaultLevel(kind === 'dm' ? null : (serverId ?? id));
  const inheritedSound = parent.sound ?? true;
  const [saving, setSaving] = useState(false);
  const save = async (p: NotifPref | null) => {
    setSaving(true);
    await setPref(key, p).catch((e) => toast(e.message, 'error'));
    setSaving(false);
  };
  const level = own.level;
  const sound = own.sound ?? inheritedSound;
  const effective = level ?? inherited;
  const inheritLabel = kind === 'channel' ? `Comme le serveur (${tl(LEVEL_LABEL[inherited])})` : `Par défaut (${tl(LEVEL_LABEL[inherited])})`;

  return (
    <Modal title={<><Ic n="bell" /> Notifications · {name}</>}>
      <div className="notif-prefs">
        <label className="radio">
          <input type="radio" name="notif-level" disabled={saving} checked={!level} onChange={() => void save({ ...own, level: undefined })} />
          {inheritLabel}
        </label>
        {LEVELS.map((l) => (
          <label key={l} className="radio">
            <input type="radio" name="notif-level" disabled={saving} checked={level === l} onChange={() => void save({ ...own, level: l })} />
            {LEVEL_LABEL[l]}
          </label>
        ))}
        <p className="hint">{HINT[effective]}</p>
        <Toggle
          checked={effective !== 'none' && sound}
          onChange={(v) => void save({ ...own, sound: v })}
          label="Avec son"
          hint={effective === 'none' ? 'Aucune notification : aucun son.' : 'Désactivé : la notification arrive en silence.'}
        />
        {kind === 'server' && <p className="hint">Chaque salon peut avoir son propre réglage (clic droit sur le salon → Notifications).</p>}
        {(own.level !== undefined || own.sound !== undefined) && (
          <button className="notif-reset" disabled={saving} onClick={() => void save(null)}>Revenir au réglage par défaut</button>
        )}
      </div>
    </Modal>
  );
}
