// Salon tableur : 26 colonnes, 500 lignes, à plusieurs. Les droits du salon décident qui modifie.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { calculator, COLS, MAX_ROWS, toCsv, type Cells } from '../lib/sheet';
import { uiConfirm } from '../lib/dialog';
import { cacheUsers, closeModal, displayName, getUser, openModal, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, Empty, fmtTime, Modal, Spinner } from './ui';
import { loc } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');
const split = (id: string) => ({ c: id.charCodeAt(0) - 65, r: +id.slice(1) });
const at = (c: number, r: number) => COLS[Math.max(0, Math.min(25, c))] + Math.max(1, Math.min(MAX_ROWS, r));
const HUES = ['#2e9e5b', '#2f55c4', '#a52fa8', '#c47a1c', '#1c8f9e', '#c43d3d'];

export function SheetView({ serverId, channelId }: { serverId: number; channelId: number }) {
  const channel = useStore((s) => s.servers[serverId]?.channels.find((c) => c.id === channelId));
  const me = useStore((s) => s.me?.id);
  const [data, setData] = useState<{ cells: Cells; version: number; edit: boolean } | null>(null);
  const [error, setError] = useState('');
  const [cur, setCur] = useState('A1');
  const [end, setEnd] = useState('A1');
  const [draft, setDraft] = useState<string | null>(null);
  const [people, setPeople] = useState<Record<number, { cell: string; t: number }>>({});
  const [rows, setRows] = useState(30);
  const grid = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Envois l'un après l'autre : une écriture ancienne n'arrive jamais après une plus récente.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);

  const load = useCallback(() => api(`/channels/${channelId}/sheet`).then((d) => { setData(d); setError(''); }, (e: any) => setError(e.message)), [channelId]);
  useEffect(() => {
    void load();
    const on = (e: Event) => {
      const { type, d } = (e as CustomEvent).detail;
      if (d.channel_id !== channelId) return;
      if (type === 'SHEET_HERE') {
        if (d.user_id !== me) setPeople((p) => { const n = { ...p }; if (d.cell) n[d.user_id] = { cell: d.cell, t: Date.now() }; else delete n[d.user_id]; return n; });
        return;
      }
      setData((x) => {
        if (!x || d.version <= x.version) return x;
        if (d.version > x.version + 1 && !pending.current) { void load(); return x; } // une écriture manquée
        if (d.cells) return { ...x, cells: d.cells, version: d.version };
        if (d.user_id === me && pending.current) return { ...x, version: d.version }; // déjà affiché ici
        const cells = { ...x.cells, ...d.set };
        for (const g of d.gone ?? []) delete cells[g];
        return { ...x, cells, version: d.version };
      });
    };
    const focus = () => { if (!pending.current) void load(); };
    const old = setInterval(() => setPeople((p) => (Object.values(p).some((v) => Date.now() - v.t > 40_000) ? Object.fromEntries(Object.entries(p).filter(([, v]) => Date.now() - v.t <= 40_000)) : p)), 10_000);
    window.addEventListener('velox:sheet', on);
    window.addEventListener('focus', focus);
    return () => { window.removeEventListener('velox:sheet', on); window.removeEventListener('focus', focus); clearInterval(old); };
  }, [channelId, load, me]);

  // Dit aux autres sur quelle case je suis (au repos : un rappel toutes les 25 s).
  const edit = !!data?.edit;
  useEffect(() => {
    if (!edit) return;
    const say = () => { if (!document.hidden) void api(`/channels/${channelId}/sheet/here`, { body: { cell: cur } }).catch(() => {}); };
    const t = setTimeout(say, 350), i = setInterval(say, 25_000);
    return () => { clearTimeout(t); clearInterval(i); };
  }, [cur, edit, channelId]);
  useEffect(() => () => { if (edit) void api(`/channels/${channelId}/sheet/here`, { body: { cell: null } }).catch(() => {}); }, [edit, channelId]);

  const cells = data?.cells ?? {};
  const get = useMemo(() => calculator(cells), [cells]);
  const used = useMemo(() => Object.keys(cells).reduce((m, id) => Math.max(m, +id.slice(1)), 0), [cells]);
  const count = Math.min(MAX_ROWS, Math.max(rows, used + 5));
  useEffect(() => { grid.current?.querySelector(`[data-c="${cur}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [cur]);
  if (error) return <div className="sheet"><Empty icon={<Ic n="alert" />} title={error} /></div>;
  if (!data) return <div className="sheet"><Spinner /></div>;

  const a = split(cur), z = split(end);
  const box = { c1: Math.min(a.c, z.c), c2: Math.max(a.c, z.c), r1: Math.min(a.r, z.r), r2: Math.max(a.r, z.r) };
  const inBox = (c: number, r: number) => c >= box.c1 && c <= box.c2 && r >= box.r1 && r <= box.r2;
  const picked = () => { const l: string[] = []; for (let r = box.r1; r <= box.r2; r++) for (let c = box.c1; c <= box.c2; c++) l.push(at(c, r)); return l; };

  const put = (set: Record<string, { v: string; b?: boolean } | null>) => {
    if (!edit || !Object.keys(set).length) return;
    setData((x) => {
      if (!x) return x;
      const n = { ...x.cells };
      for (const [k, c] of Object.entries(set)) if (c && (c.v || c.b)) n[k] = c; else delete n[k];
      return { ...x, cells: n };
    });
    pending.current++;
    queue.current = queue.current.then(() => api(`/channels/${channelId}/sheet`, { body: { set } }))
      .catch((e) => { fail(e); pending.current = 1; }) // refusé : on relit la vraie feuille
      .finally(() => { if (--pending.current <= 0) { pending.current = 0; void load(); } });
  };
  const go = (id: string, extend = false) => { if (!extend) setCur(id); setEnd(id); const r = split(id).r; if (r > count - 3) setRows(Math.min(MAX_ROWS, r + 20)); };
  const commit = (dc = 0, dr = 0) => {
    if (draft != null && draft !== (cells[cur]?.v ?? '')) put({ [cur]: { v: draft, ...(cells[cur]?.b ? { b: true } : {}) } });
    setDraft(null);
    if (dc || dr) go(at(a.c + dc, a.r + dr));
    grid.current?.focus();
  };
  const key = (e: React.KeyboardEvent) => {
    if (draft != null) return;
    const move: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], Enter: [0, 1] };
    const m = move[e.key];
    if (m && e.key !== 'Enter') { e.preventDefault(); const from = e.shiftKey ? z : a; go(at(from.c + m[0], from.r + m[1]), e.shiftKey); }
    else if ((e.key === 'Enter' || e.key === 'F2') && edit) { e.preventDefault(); setDraft(cells[cur]?.v ?? ''); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && edit) { e.preventDefault(); put(Object.fromEntries(picked().filter((k) => cells[k]).map((k) => [k, null]))); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && edit) { e.preventDefault(); setDraft(e.key); }
  };
  /** Écrit la formule sur la sélection ; sur une case seule, sur les nombres juste au-dessus. */
  const func = (name: string) => {
    if (cur !== end) {
      const target = at(box.c2, Math.min(MAX_ROWS, box.r2 + 1));
      put({ [target]: { v: `=${name}(${at(box.c1, box.r1)}:${at(box.c2, box.r2)})` } });
      return go(target);
    }
    let r = a.r - 1;
    while (r >= 1 && get(at(a.c, r)).num != null) r--;
    if (r + 1 >= a.r) return setDraft(`=${name}(`);
    put({ [cur]: { v: `=${name}(${at(a.c, r + 1)}:${at(a.c, a.r - 1)})`, ...(cells[cur]?.b ? { b: true } : {}) } });
  };
  const bold = () => { const l = picked().slice(0, 2000), on = !l.every((k) => cells[k]?.b); put(Object.fromEntries(l.map((k) => [k, { v: cells[k]?.v ?? '', ...(on ? { b: true } : {}) }]))); };
  const paste = (e: React.ClipboardEvent) => {
    if (draft != null || !edit) return;
    const t = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n$/, '');
    if (!t) return;
    e.preventDefault();
    const set: Record<string, { v: string }> = {};
    t.split('\n').forEach((line, y) => line.split('\t').forEach((v, x) => { if (a.c + x < 26 && a.r + y <= MAX_ROWS) set[at(a.c + x, a.r + y)] = { v: v.slice(0, 500) }; }));
    if (Object.keys(set).length > 2000) return toast('2 000 cases au maximum à la fois', 'error');
    put(set);
  };
  const copySel = (e: React.ClipboardEvent) => {
    if (draft != null) return;
    e.preventDefault();
    const lines: string[] = [];
    for (let r = box.r1; r <= box.r2; r++) lines.push(COLS.slice(box.c1, box.c2 + 1).map((c) => get(c + r).text).join('\t'));
    e.clipboardData.setData('text/plain', lines.join('\n'));
  };
  const download = () => {
    const l = document.createElement('a');
    l.href = URL.createObjectURL(new Blob([toCsv(cells)], { type: 'text/csv;charset=utf-8' }));
    l.download = `${channel?.name ?? 'tableur'}.csv`;
    l.click();
    setTimeout(() => URL.revokeObjectURL(l.href), 5000);
  };
  const here = Object.entries(people).map(([id, p]) => ({ id: +id, cell: p.cell, color: HUES[+id % HUES.length] }));
  const nums = cur !== end ? picked().map((k) => get(k).num).filter((n): n is number => n != null) : [];
  return (
    <div className="sheet">
      <header className="chat-head"><b><Ic n="table" /> <span className="no-i18n">{channel?.name}</span></b><small>Tableur</small></header>
      <div className="sheet-bar" role="toolbar" aria-label="Outils du tableur">
        {edit && <>{([['SOMME', 'Somme'], ['MOYENNE', 'Moyenne'], ['MIN', 'Min'], ['MAX', 'Max']] as const).map(([f, l]) => <button key={f} onMouseDown={(e) => e.preventDefault()} onClick={() => func(f)}>{l}</button>)}
          <button aria-pressed={!!cells[cur]?.b} onClick={bold}><b>Gras</b></button></>}
        <span className="grow" />
        <span className="sheet-people">{here.slice(0, 6).map((p) => <span key={p.id} title={displayName(getUser(p.id))} style={{ boxShadow: `0 0 0 2px ${p.color}` }}><Avatar user={getUser(p.id)} size={24} noFrame /></span>)}</span>
        <button onClick={() => openModal('sheetHistory', { channelId, edit, name: channel?.name, done: load })}><Ic n="history" /> Historique</button>
        <button onClick={download}><Ic n="download" /> Exporter</button>
      </div>
      <div className="sheet-formula"><span>{cur}</span>
        <input ref={field} value={draft ?? cells[cur]?.v ?? ''} readOnly={!edit} maxLength={500} aria-label={`Contenu de la case ${cur}`} onChange={(e) => setDraft(e.target.value)} onFocus={() => edit && draft == null && setDraft(cells[cur]?.v ?? '')}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(0, 1); } if (e.key === 'Escape') { setDraft(null); grid.current?.focus(); } }} onBlur={() => draft != null && commit()} /></div>
      <div ref={grid} className="sheet-grid" tabIndex={0} role="grid" aria-label={`Tableur ${channel?.name ?? ''}`} aria-rowcount={MAX_ROWS} aria-colcount={26} aria-activedescendant={`c-${cur}`} onKeyDown={key} onPaste={paste} onCopy={copySel}>
        <table><thead><tr><th />{COLS.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>{Array.from({ length: count }, (_, i) => i + 1).map((r) => (
            <tr key={r}><th scope="row">{r}</th>{COLS.map((c, x) => {
              const id = c + r, v = get(id), who = here.find((p) => p.cell === id);
              return (
                <td key={c} id={`c-${id}`} data-c={id} role="gridcell" aria-selected={inBox(x, r)} className={`${id === cur ? 'cur' : ''}${v.num != null ? ' num' : ''}${v.error ? ' err' : ''}`} style={{ fontWeight: cells[id]?.b ? 700 : undefined, ...(who ? { boxShadow: `inset 0 0 0 2px ${who.color}` } : {}) }}
                  onMouseDown={(e) => { if (id === cur && draft != null) return; e.preventDefault(); if (draft != null) commit(); go(id, e.shiftKey); grid.current?.focus(); }} onMouseEnter={(e) => { if (e.buttons === 1 && draft == null) setEnd(id); }} onDoubleClick={() => edit && setDraft(cells[id]?.v ?? '')}>
                  {who && <span className="sheet-who no-i18n" style={{ background: who.color }}>{displayName(getUser(who.id))}</span>}
                  {id === cur && draft != null && document.activeElement !== field.current
                    ? <input autoFocus className="sheet-edit" value={draft} maxLength={500} aria-label={`Case ${id}`} onChange={(e) => setDraft(e.target.value)} onBlur={() => commit()}
                      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); commit(0, 1); } else if (e.key === 'Tab') { e.preventDefault(); commit(e.shiftKey ? -1 : 1, 0); } else if (e.key === 'Escape') { setDraft(null); grid.current?.focus(); } }} />
                    : <span className="no-i18n">{v.text}</span>}
                </td>
              );
            })}</tr>
          ))}</tbody></table>
        {count < MAX_ROWS && <button className="sheet-more" onClick={() => setRows(Math.min(MAX_ROWS, count + 50))}><Ic n="plus" /> 50 lignes de plus</button>}
      </div>
      <small className="hint sheet-foot">{nums.length > 1 ? `Sélection : somme ${nums.reduce((x, y) => x + y, 0).toLocaleString(loc())}, moyenne ${(nums.reduce((x, y) => x + y, 0) / nums.length).toLocaleString(loc())}, ${nums.length} nombres.` : edit ? 'Les personnes qui peuvent écrire dans le salon modifient les cases. Les autres lisent. 26 colonnes et 500 lignes au maximum.' : 'Vous pouvez lire ce tableur. Il faut pouvoir écrire dans le salon pour le modifier.'}</small>
    </div>
  );
}

export function SheetHistory({ channelId, edit, name, done }: { channelId: number; edit: boolean; name: string; done: () => void }) {
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => void api(`/channels/${channelId}/sheet/revisions`).then((l) => { cacheUsers(l.map((r: any) => r.author).filter(Boolean)); setList(l); }).catch(fail), [channelId]);
  const back = async (r: any) => {
    if (!(await uiConfirm('Revenir à cette version ? La version actuelle reste dans l’historique.', { ok: 'Revenir ici' }))) return;
    await api(`/channels/${channelId}/sheet/revisions/${r.id}/restore`, { body: {} }).then(() => { closeModal(); done(); toast('Version remise en place'); }, fail);
  };
  return (
    <Modal title={`Historique de ${name}`} footer={<button className="primary" onClick={closeModal}>Fermer</button>}>
      {!list ? <Spinner /> : !list.length ? <Empty icon={<Ic n="history" />} title="Aucune modification pour le moment" /> : (
        <div className="col">{list.map((r, i) => (
          <div key={r.id} className="vx-line">{r.author ? <Avatar user={r.author} size={30} /> : <Ic n="user" />}<span><b>{r.author ? displayName(r.author) : 'Compte supprimé'} · {r.label}</b><small>{fmtTime(r.at)}</small></span>
            {i === 0 ? <span className="badge">Version actuelle</span> : edit && <button onClick={() => void back(r)}>Revenir ici</button>}</div>
        ))}<small className="hint">Revenir en arrière crée une nouvelle version. Rien n'est perdu.</small></div>
      )}
    </Modal>
  );
}
