// Réglages, « Mes fichiers » : retrouver et supprimer ses plus gros fichiers envoyés.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { decryptPayload, type EncAttachment } from '../lib/crypto';
import { uiConfirm } from '../lib/dialog';
import { loc } from '../lib/i18n';
import { isConcealed } from '../lib/masked';
import { closeModal, displayName, S, toast } from '../lib/store';
import { openMessage } from './Features';
import { Ic } from './Icon';
import { Empty, fmtBytes, Spinner } from './ui';

type Kind = 'video' | 'image' | 'audio' | 'other';
type Item = { message_id: number; channel_id: number; index: number; size: number; kind: Kind; name: string; created_at: string; channel: any };
const KINDS: [Kind, string][] = [['video', 'Vidéos'], ['image', 'Photos'], ['audio', 'Sons'], ['other', 'Autres']];
const ICON = { video: 'video', image: 'image', audio: 'music', other: 'file' } as const;
const kindOf = (mime = ''): Kind => (/^(video|image|audio)\//.exec(mime)?.[1] as Kind) ?? 'other';

function where(i: Item): string {
  const pc = S().privateChannels.find((c) => c.id === (i.channel?.parent ?? i.channel_id));
  if (!pc) return i.channel?.name || 'Conversation';
  if (pc.kind === 'self') return 'Mon espace';
  const others = pc.members.filter((m: any) => m.id !== S().me?.id);
  return pc.name || others.map(displayName).join(', ') || 'Conversation';
}

export function MyFiles() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [totals, setTotals] = useState<Record<string, number>>({});
  const [sort, setSort] = useState<'size' | 'old'>('size');
  const [kind, setKind] = useState<Kind | ''>('');
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const key = (i: Item) => `${i.message_id}:${i.index}`;
  const load = async () => {
    try {
      const r = await api(`/me/files?sort=${sort}`);
      const list: Item[] = await Promise.all(r.files.filter((f: any) => !isConcealed(f.channel?.parent ?? f.channel_id)).map(async (f: any) => {
        let s: EncAttachment | undefined;
        if (f.content) s = (await decryptPayload(f.content, { author: S().me?.id, channel: f.channel_id }).catch(() => null))?.attachments?.[f.index];
        const mime = s?.mime ?? f.file.mime;
        return { ...f, name: s?.name ?? f.file.name ?? 'Fichier', kind: kindOf(mime) };
      }));
      setItems(list);
      setTotals(r.totals);
    } catch (e: any) { toast(e.message, 'error'); setItems([]); }
  };
  useEffect(() => { setItems(null); setSel([]); void load(); }, [sort]);
  const total = Object.values(totals).reduce((a, b) => a + b, 0);
  const bar = ([['video', 'vidéos'], ['image', 'photos'], ['private', 'messages privés'], ['audio', 'sons'], ['other', 'autres']] as const).filter(([k]) => totals[k]);
  const shown = (items ?? []).filter((i) => !kind || i.kind === kind);
  const chosen = (items ?? []).filter((i) => sel.includes(key(i)));
  const size = chosen.reduce((n, i) => n + i.size, 0);
  const remove = async () => {
    if (!(await uiConfirm(chosen.length > 1 ? `Supprimer ${chosen.length} fichiers ? C'est définitif pour tout le monde.` : "Supprimer ce fichier ? C'est définitif pour tout le monde.", { danger: true, ok: 'Supprimer' }))) return;
    setBusy(true);
    try {
      const r = await api('/me/files/delete', { body: { files: chosen.map(({ message_id, index }) => ({ message_id, index })) } });
      toast(`${fmtBytes(r.freed)} libérés`);
      setSel([]);
      await load();
    } catch (e: any) { toast(e.message, 'error'); }
    setBusy(false);
  };
  return (
    <section className="my-files">
      <h3>Mes fichiers envoyés</h3>
      <div className="files-total">
        <div className="row"><b>{`${fmtBytes(total)} envoyés`}</b><small className="muted">{bar.map(([k, l]) => <span key={k}><span>{l}</span> {fmtBytes(totals[k])}</span>)}</small></div>
        <div className="files-bar" aria-hidden="true">{bar.map(([k]) => <i key={k} style={{ flexGrow: totals[k] }} />)}</div>
      </div>
      <div className="row">
        <div className="vx-tabs"><button className={sort === 'size' ? 'active' : ''} onClick={() => setSort('size')}>Plus gros</button><button className={sort === 'old' ? 'active' : ''} onClick={() => setSort('old')}>Plus anciens</button></div>
        <select aria-label="Type de fichier" value={kind} onChange={(e) => setKind(e.target.value as Kind | '')}><option value="">Tous les types</option>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      {!items ? <Spinner /> : !shown.length && <Empty icon={<Ic n="folderOpen" />} title="Aucun fichier" />}
      {shown.map((i) => {
        const k = key(i), on = sel.includes(k);
        return (
          <div key={k} className={`vx-line ${on ? 'on' : ''}`}>
            <label className="vx-line-main"><input type="checkbox" checked={on} onChange={() => setSel(on ? sel.filter((x) => x !== k) : sel.length >= 100 ? sel : [...sel, k])} /><Ic n={ICON[i.kind]} />
              <span><b translate="no">{i.name}</b><small><span translate="no">{where(i)}</span> · {new Date(i.created_at).toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' })}</small></span></label>
            <b className="money">{fmtBytes(i.size)}</b>
            <button onClick={() => { closeModal(); openMessage(i.channel_id, i.channel?.server_id, i.message_id); }}>Voir</button>
          </div>
        );
      })}
      {chosen.length > 0 && <div className="row files-foot"><span>{chosen.length > 1 ? `${chosen.length} fichiers choisis, ${fmtBytes(size)}` : `1 fichier choisi, ${fmtBytes(size)}`}</span><button className="danger" disabled={busy} onClick={() => void remove()}><Ic n="trash" /> Supprimer</button></div>}
      <small className="hint">Le message reste, avec la mention « Fichier supprimé ». C'est définitif pour tout le monde.</small>
    </section>
  );
}
