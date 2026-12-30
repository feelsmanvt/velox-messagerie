// Listes à cocher partagées. Conversation chiffrée : le titre et les lignes viennent de l'enveloppe du
// message (`secret`), et chaque ligne ajoutée ensuite a sa propre enveloppe.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { decryptPayload, encryptPayload, type SecretList } from '../lib/crypto';
import { channelInfo } from '../lib/send';
import { closeModal, displayName, hasPerm, type Message, patchMessage, PERMS, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, Modal, Toggle } from './ui';

type Item = { id: number; pos: number | null; label: string; added_by: number | null; checked_at: string | null; by: any };

/** Texte des lignes ajoutées après coup dans une conversation chiffrée. */
function useAdded(m: Message, items: Item[]): Record<number, string> {
  const [texts, setTexts] = useState<Record<number, string>>({});
  const key = items.filter((i) => i.pos == null).map((i) => i.id).join();
  useEffect(() => {
    if (!m.encrypted || !key) return;
    let alive = true;
    void Promise.all(items.filter((i) => i.pos == null).map(async (i) => {
      const t = await decryptPayload(i.label, { author: i.added_by, channel: m.channel_id }).then((p) => p.text).catch(() => 'Ligne illisible sur cet appareil');
      return [i.id, t] as const;
    })).then((l) => alive && setTexts(Object.fromEntries(l)));
    return () => { alive = false; };
  }, [key, m.encrypted, m.channel_id]);
  return texts;
}

export function Checklist({ m, secret, serverId }: { m: Message; secret?: SecretList; serverId?: number | null }) {
  const c = m.checklist;
  const me = useStore((s) => s.me);
  const items: Item[] = c.items ?? [];
  const added = useAdded(m, items);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const staff = !!me && (c.author_id === me.id || (!!serverId && hasPerm(serverId, PERMS.MANAGE_MESSAGES, m.channel_id)));
  const canAdd = (c.open_add || staff) && items.length < 100;
  const done = items.filter((i) => i.checked_at).length;
  const label = (i: Item) => (!m.encrypted ? i.label : i.pos != null ? secret?.items[i.pos] ?? '…' : added[i.id] ?? '…');
  const run = async (path: string, opts: any) => {
    setBusy(true);
    try {
      const r = await api<{ items: Item[] }>(`/checklists/${c.id}/items${path}`, opts);
      patchMessage(m.channel_id, m.id, (x) => ({ checklist: { ...x.checklist, items: r.items } }));
      return true;
    } catch (e: any) {
      toast(e.message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const t = text.trim();
    if (!t || busy) return;
    const body = m.encrypted ? { encrypted_content: await encryptPayload({ text: t }, channelInfo(m.channel_id).recipients, m.channel_id) } : { label: t };
    if (await run('', { body })) { setText(''); input.current?.focus(); }
  };
  return (
    <div className="checklist">
      <div className="cl-head"><Ic n="checklist" /><b translate="no">{m.encrypted ? secret?.title ?? '…' : c.title}</b><small>{done} sur {items.length}</small></div>
      <div className="cl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}><i style={{ width: `${items.length ? (done / items.length) * 100 : 0}%` }} /></div>
      {items.map((i) => {
        const on = !!i.checked_at;
        const locked = on && i.by?.id !== me?.id && !staff;
        return (
          <div key={i.id} className={`cl-row ${on ? 'on' : ''}`}>
            <button type="button" className="cl-tick" role="checkbox" aria-checked={on} disabled={busy || locked || m.id < 0} title={locked ? `Coché par ${displayName(i.by)}` : undefined}
              onClick={() => void run(`/${i.id}`, { method: 'PUT', body: { checked: !on } })}>
              <span className="cl-box">{on && <Ic n="check" />}</span>
              <span className="cl-label">{label(i)}</span>
              {on && i.by && <small><Avatar user={i.by} size={18} noFrame /> {displayName(i.by)}</small>}
            </button>
            {staff && <button type="button" className="icon-btn cl-del" title="Retirer cette ligne" aria-label={`Retirer « ${label(i)} »`} disabled={busy} onClick={() => void run(`/${i.id}`, { method: 'DELETE' })}><Ic n="x" /></button>}
          </div>
        );
      })}
      {canAdd && m.id > 0 && (adding ? (
        <div className="cl-new">
          <input ref={input} autoFocus value={text} maxLength={200} placeholder="Nouvelle ligne" aria-label="Nouvelle ligne" onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } else if (e.key === 'Escape') { e.stopPropagation(); setAdding(false); } }} />
          <button type="button" className="primary" disabled={!text.trim() || busy} onClick={() => void add()}>Ajouter</button>
          <button type="button" className="icon-btn" aria-label="Fermer" onClick={() => setAdding(false)}><Ic n="x" /></button>
        </div>
      ) : <button type="button" className="cl-add" onClick={() => setAdding(true)}><Ic n="plus" /> Ajouter une ligne</button>)}
    </div>
  );
}

export function ChecklistModal({ channelId }: { channelId: number }) {
  const [title, setTitle] = useState('');
  const [items, setItems] = useState(['', '', '']);
  const [openAdd, setOpenAdd] = useState(true);
  const [busy, setBusy] = useState(false);
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const filled = items.map((x) => x.trim()).filter(Boolean);
  const addLine = (at = items.length) => {
    if (items.length >= 50) return;
    setItems([...items.slice(0, at), '', ...items.slice(at)]);
    requestAnimationFrame(() => refs.current[at]?.focus());
  };
  const create = async () => {
    setBusy(true);
    try {
      const info = channelInfo(channelId);
      const body: Record<string, unknown> = { open_add: openAdd };
      if (info.e2ee) {
        const list: SecretList = { title: title.trim(), items: filled };
        body.encrypted_content = await encryptPayload({ text: `Liste : ${list.title}`, list }, info.recipients, channelId);
        body.item_count = filled.length;
      } else Object.assign(body, { title, items: filled });
      await api(`/channels/${channelId}/checklists`, { body });
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title="Créer une liste" footer={<><button onClick={() => closeModal()}>Annuler</button><button className="primary" disabled={busy || !title.trim() || !filled.length} onClick={() => void create()}>Envoyer la liste</button></>}>
      <label>Titre<input autoFocus value={title} maxLength={120} placeholder="Sortie de samedi" onChange={(e) => setTitle(e.target.value)} /></label>
      <div className="field">
        <span className="field-label">Lignes</span>
        {items.map((x, i) => (
          <div key={i} className="row">
            <input ref={(el) => { refs.current[i] = el; }} className="grow" aria-label={`Ligne ${i + 1}`} placeholder={`Ligne ${i + 1}`} value={x} maxLength={200}
              onChange={(e) => setItems(items.map((y, j) => (j === i ? e.target.value : y)))}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (i + 1 < items.length) refs.current[i + 1]?.focus(); else addLine(); } }} />
            {items.length > 1 && <button className="icon-btn" aria-label={`Retirer la ligne ${i + 1}`} onClick={() => setItems(items.filter((_, j) => j !== i))}><Ic n="x" /></button>}
          </div>
        ))}
        {items.length < 50 && <button className="poll-add" onClick={() => addLine()}><Ic n="plus" /> Ajouter une ligne</button>}
      </div>
      <Toggle checked={openAdd} onChange={setOpenAdd} label="Les autres peuvent ajouter des lignes" hint="Tout le monde peut cocher. Seuls vous et les modérateurs pouvez retirer une ligne." />
    </Modal>
  );
}
