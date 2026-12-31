// Traduction à la demande : le message d'origine reste affiché, la traduction n'est visible que par soi.
import { useEffect, useState } from 'react';
import { allowPrivate, langName, LANGS, translateText, type Translation } from '../lib/ai';
import { mentionsToText } from '../lib/markdown';
import { updateSettings, useSettings } from '../lib/settings';
import { channelInfo } from '../lib/send';
import { toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Modal, Toggle } from './ui';

export function TranslateModal({ channelId, name }: { channelId: number; name: string }) {
  const s = useSettings();
  const auto = s.autoTranslateChannels ?? [];
  const flip = async (on: boolean) => {
    if (on && channelInfo(channelId).e2ee && !(await allowPrivate())) return;
    void updateSettings({ autoTranslateChannels: on ? [...auto.filter((c) => c !== channelId), channelId].slice(-200) : auto.filter((c) => c !== channelId) });
  };
  return (
    <Modal title={`Traduction · ${name}`}>
      <label>Traduire en
        <select value={s.autoTranslateLang} onChange={(e) => void updateSettings({ autoTranslateLang: e.target.value })}>
          {LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </label>
      <Toggle checked={auto.includes(channelId)} onChange={(v) => void flip(v)} label="Traduire ce salon automatiquement" hint="Visible par vous seul. Le message d'origine ne change jamais." />
      <small className="hint">Pour un seul message : ouvrez son menu, puis « Traduire ». Tout est traduit sur le serveur Zouplin, sans service extérieur.</small>
    </Modal>
  );
}

/** Traduction d'un message : `flip` l'affiche ou la masque ; automatique si le salon est réglé ainsi. */
export function useTranslation(channelId: number, text: string, encrypted: boolean, mine: boolean, visible: boolean) {
  const s = useSettings();
  const enabled = !!useStore((x) => x.config?.features?.translate);
  const auto = enabled && !mine && (s.autoTranslateChannels ?? []).includes(channelId);
  const target = s.autoTranslateLang;
  // Texte lisible, sans jetons internes ; rien à traduire sans lettres.
  const src = text.startsWith('[[') ? '' : mentionsToText(text).slice(0, 5000);
  const ok = enabled && /\p{L}{2}/u.test(src.replace(/https?:\/\/\S+/g, ''));
  const [shown, setShown] = useState<boolean | null>(null); // null : selon le réglage du salon
  const [busy, setBusy] = useState(false);
  const [tr, setTr] = useState<(Translation & { for: string }) | null>(null);
  const key = target + '\n' + src;
  const want = ok && (shown ?? (auto && visible));
  useEffect(() => {
    if (!want || tr?.for === key) return;
    let alive = true;
    setBusy(true);
    translateText(src, target)
      .then((r) => alive && setTr({ ...r, for: key }))
      .catch((e) => { if (alive && shown) { toast(e.message, 'error'); setShown(null); } })
      .finally(() => alive && setBusy(false));
    return () => { alive = false; };
  }, [want, key]);
  const same = tr?.detected === target;
  // Déjà dans la bonne langue : rien à afficher en automatique.
  const open = (shown ?? auto) && tr?.for === key && (shown === true || !same);
  const flip = async () => {
    if (open) return setShown(false);
    if (encrypted && !(await allowPrivate())) return;
    setShown(true);
  };
  return { can: ok, open: !!open, busy: busy && shown === true, tr, flip };
}

export function TranslationBox({ t }: { t: ReturnType<typeof useTranslation> }) {
  if (t.busy) return <div className="translation" role="status">Traduction en cours…</div>;
  if (!t.open || !t.tr) return null;
  return (
    <div className="translation">
      <small>Traduit de : {langName(t.tr.detected)}</small>
      <div translate="no" className="translation-text">{t.tr.text}</div>
      <button className="translation-hide" onClick={() => void t.flip()}><Ic n="translate" /> Masquer la traduction</button>
    </div>
  );
}
