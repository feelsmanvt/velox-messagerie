// Salons de notes : espace de documentation collaborative, façon Obsidian.
//  - Explorateur (gauche) : recherche (titre, contenu, tags), filtres dossier / auteur / tag, tri,
//    notes groupées par dossier (= catégorie), nuage de tags, nouvelle note, import .md.
//  - Note (centre) : titre, description, tags, éditeur Markdown avec barre d'outils, aperçu ou
//    côte à côte, sauvegarde automatique, gestion des modifications simultanées.
//  - Panneau (droite) : commentaires, liens (sortants et rétroliens), historique, informations.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Ic, type IconName } from './Icon';
import { Avatar, fmtDate, fmtTime } from './ui';
import { api, uploadFile } from '../lib/api';
import { displayName, getUser, hasPerm, navigate, PERMS, refreshServer, S, toast, useStore } from '../lib/store';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { noteLinks, notePlain, renderNote, toggleTask } from '../lib/noteMarkdown';
import { renderMarkdown } from '../lib/markdown';

type Rights = { edit: boolean; comment: boolean; delete: boolean; manage: boolean };
type Note = {
  id: number; server_id: number; name: string; category_id: number | null; content: string; description: string; tags: string[];
  author_id: number | null; updated_by: number | null; version: number; created_at: string; updated_at: string; comments: number;
  backlinks: { id: number; name: string }[]; rights: Rights;
};
type Meta = {
  id: number; name: string; category_id: number | null; position: number; tags: string[]; description: string; author_id: number | null;
  updated_by: number | null; created_at: string; updated_at: string; words: number; links: string[]; snippet: string | null;
};
type Revision = { id: number; version: number; title: string; author_id: number | null; created_at: string; updated_at: string; size: number; content?: string };
type Comment = { id: number; author_id: number | null; parent_id: number | null; content: string; created_at: string; edited_at: string | null };
type Mode = 'edit' | 'split' | 'preview';
type Tab = 'comments' | 'links' | 'history' | 'info';
type Save = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

/** Zone des notes étroite : les volets s'ouvrent par-dessus la note (voir styles.css). */
const narrow = () => (document.querySelector('.notes-wrap')?.clientWidth ?? window.innerWidth) < 860;
const MODE_KEY = 'velox.notes.mode';

/** Liste des notes du serveur (filtrée ou non). */
async function fetchList(serverId: number, f: { q?: string; tag?: string; category?: string; author?: string; sort?: string } = {}) {
  const qs = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => v && qs.set(k, v));
  return api<Meta[]>(`/servers/${serverId}/notes${qs.toString() ? '?' + qs : ''}`);
}

export default function NotesView({ serverId, channelId }: { serverId: number; channelId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const me = useStore((s) => s.me);
  const [note, setNote] = useState<Note | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [save, setSave] = useState<Save>('saved');
  const [conflict, setConflict] = useState<Note | null>(null);
  const [remoteChanged, setRemoteChanged] = useState(false);
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode) || (narrow() ? 'preview' : 'split'));
  const [explorer, setExplorer] = useState(false);
  const [side, setSide] = useState<Tab | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  // Volets ouverts d'office seulement s'il reste de la place pour la note (liste des membres
  // ouverte, petite fenêtre…) ; sinon ils s'ouvrent par-dessus, à la demande.
  const sized = useRef(false);
  useLayoutEffect(() => {
    const w = wrap.current?.clientWidth ?? 0;
    if (!w || sized.current) return;
    sized.current = true;
    setExplorer(w >= 1000);
    setSide(w >= 1300 ? 'comments' : null);
  });
  const [all, setAll] = useState<Meta[]>([]);
  const [viewRev, setViewRev] = useState<Revision | null>(null);
  const [tagFilter, setTagFilter] = useState('');
  const base = useRef(0);
  const saved = useRef('');
  const draftRef = useRef('');
  draftRef.current = draft;
  const editor = useRef<HTMLTextAreaElement>(null);
  const canCreate = hasPerm(serverId, PERMS.CREATE_NOTES) || hasPerm(serverId, PERMS.MANAGE_NOTES) || hasPerm(serverId, PERMS.MANAGE_CHANNELS);

  const load = useCallback(async (keepDraft = false) => {
    try {
      const n = await api<Note>(`/channels/${channelId}/note`);
      setNote(n);
      base.current = n.version;
      saved.current = n.content;
      if (!keepDraft) {
        setDraft(n.content);
        setSave('saved');
      }
      setRemoteChanged(false);
      setError(null);
      if (!n.rights.edit && mode === 'edit') setMode('preview');
    } catch (e: any) {
      setError(e.message ?? 'Note inaccessible');
    }
  }, [channelId]); // eslint-disable-line react-hooks/exhaustive-deps

  const knownTags = useMemo(() => [...new Set(all.flatMap((m) => m.tags))], [all]);
  const reloadList = useCallback(() => void fetchList(serverId).then(setAll).catch(() => {}), [serverId]);

  useEffect(() => {
    void load();
    reloadList();
  }, [load, reloadList]);

  // ---------------------------------------------------------------- Sauvegarde
  const flush = useCallback(async () => {
    const content = draftRef.current;
    if (content === saved.current) return;
    setSave('saving');
    try {
      const r = await api<any>(`/channels/${channelId}/note`, { method: 'PUT', body: { content, base_version: base.current } });
      if (r.conflict) {
        setConflict(r.note);
        setSave('conflict');
        return;
      }
      base.current = r.version;
      saved.current = content;
      setNote((n) => (n ? { ...n, version: r.version, content, updated_by: S().me?.id ?? n.updated_by, updated_at: new Date().toISOString() } : n));
      setSave(draftRef.current === content ? 'saved' : 'dirty');
    } catch (e: any) {
      setSave('error');
      toast(e.message ?? "Échec de l'enregistrement", 'error');
    }
  }, [channelId]);

  useEffect(() => {
    if (!note || draft === saved.current || save === 'conflict') return;
    setSave((s) => (s === 'saving' ? s : 'dirty'));
    const t = window.setTimeout(() => void flush(), 1200);
    return () => clearTimeout(t);
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps

  // Changement de note ou fermeture : ce qui n'est pas enregistré part tout de suite.
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (draftRef.current !== saved.current) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', before);
    return () => {
      window.removeEventListener('beforeunload', before);
      void flush();
    };
  }, [flush]);

  // ---------------------------------------------------------------- Temps réel
  useEffect(() => {
    let listTimer = 0;
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d.server_id !== serverId) return;
      clearTimeout(listTimer);
      listTimer = window.setTimeout(reloadList, 600);
      if (d.channel_id !== channelId || d.type !== 'NOTE_UPDATE') return;
      if (d.updated_by === S().me?.id && !d.meta) return;
      if (d.meta || draftRef.current === saved.current) void load(draftRef.current !== saved.current);
      else setRemoteChanged(true);
    };
    window.addEventListener('velox:note', on);
    return () => {
      window.removeEventListener('velox:note', on);
      clearTimeout(listTimer);
    };
  }, [serverId, channelId, load, reloadList]);

  // ---------------------------------------------------------------- Actions
  const setModeSaved = (m: Mode) => {
    setMode(m);
    localStorage.setItem(MODE_KEY, m);
  };
  const patchMeta = async (body: Record<string, unknown>) => {
    try {
      const n = await api<Note>(`/channels/${channelId}/note`, { method: 'PATCH', body });
      setNote((old) => (old ? { ...n, content: old.content, version: old.version } : n));
      reloadList();
      if ('name' in body || 'category_id' in body || 'position' in body) void refreshServer(serverId);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const openByName = async (name: string) => {
    const target = all.find((m) => m.name.toLowerCase() === name.toLowerCase());
    if (target) return navigate({ view: 'server', serverId, channelId: target.id });
    if (!canCreate) return toast(`La note « ${name} » n'existe pas`, 'error');
    if (!(await uiConfirm(`La note « ${name} » n'existe pas encore. La créer ?`))) return;
    await createNote(name, note?.category_id ?? null);
  };
  const createNote = async (name: string, category: number | null, content = '') => {
    try {
      const r = await api<{ id: number }>(`/servers/${serverId}/notes`, { body: { name, category_id: category, content } });
      await refreshServer(serverId);
      reloadList();
      navigate({ view: 'server', serverId, channelId: r.id });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const newNote = async () => {
    const name = await uiPrompt('Titre de la nouvelle note', '');
    if (name?.trim()) await createNote(name.trim(), note?.category_id ?? null);
  };
  const exportMd = () => {
    if (!note) return;
    const head = `---\ntitre: ${note.name}\ntags: [${note.tags.join(', ')}]\n${note.description ? `description: ${note.description}\n` : ''}---\n\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([head + draft], { type: 'text/markdown' }));
    a.download = `${note.name.replace(/[\\/:*?"<>|]+/g, '-')}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  const onPreviewClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    const link = el.closest('a.note-link') as HTMLElement | null;
    if (link) {
      e.preventDefault();
      return void openByName(link.dataset.note ?? '');
    }
    const tag = el.closest('a.note-tag') as HTMLElement | null;
    if (tag) {
      e.preventDefault();
      setTagFilter(tag.dataset.tag ?? '');
      setExplorer(true);
      return;
    }
    const box = el.closest('input[data-task]') as HTMLInputElement | null;
    if (box) {
      if (!note?.rights.edit) {
        e.preventDefault();
        return toast("Vous ne pouvez pas modifier cette note", 'error');
      }
      setDraft((d) => toggleTask(d, Number(box.dataset.task)));
    }
  };

  if (error) return <div className="notes-wrap" ref={wrap}><div className="center-msg"><Ic n="lock" /> {error}</div></div>;
  if (!note || !sp) return <div className="notes-wrap" ref={wrap}><div className="center-msg">Chargement de la note…</div></div>;

  const html = renderNote(viewRev?.content ?? draft);
  const showEditor = note.rights.edit && !viewRev && mode !== 'preview';
  const showPreview = !showEditor || mode !== 'edit';
  const catName = (id: number | null) => (id ? sp.categories.find((c: any) => c.id === id)?.name ?? 'Dossier' : 'Sans dossier');

  return (
    <div className="notes-wrap" ref={wrap}>
    <div className={`notes ${explorer ? 'with-explorer' : ''} ${side ? 'with-side' : ''}`}>
      {explorer && (
        <Explorer
          serverId={serverId}
          current={channelId}
          all={all}
          tag={tagFilter}
          setTag={setTagFilter}
          canCreate={canCreate}
          onNew={() => void newNote()}
          onImport={(name, content) => void createNote(name, note.category_id, content)}
          onClose={() => setExplorer(false)}
          catName={catName}
        />
      )}
      <section className="note-main">
        <header className="note-head">
          <button className={`icon-btn ${explorer ? 'on' : ''}`} title="Explorateur des notes" onClick={() => setExplorer(!explorer)}><Ic n="panelLeft" /></button>
          <span className="note-path"><Ic n="folder" /> {catName(note.category_id)}</span>
          <span className="note-save" data-state={save} role="status">
            {save === 'saved' && <><Ic n="check" /> Enregistré</>}
            {save === 'dirty' && <><Ic n="edit" /> Modifications en cours</>}
            {save === 'saving' && <><span className="spin"><Ic n="loader" /></span> Enregistrement…</>}
            {save === 'error' && <><Ic n="alert" /> Non enregistré</>}
            {save === 'conflict' && <><Ic n="alert" /> Conflit</>}
          </span>
          {note.rights.edit && !viewRev && (
            <div className="note-modes" role="tablist" aria-label="Affichage">
              {([['edit', 'edit', 'Éditer'], ['split', 'columns', 'Côte à côte'], ['preview', 'eye', 'Aperçu']] as [Mode, IconName, string][]).map(([m, i, l]) => (
                <button key={m} className={mode === m ? 'active' : ''} title={l} aria-label={l} onClick={() => setModeSaved(m)}><Ic n={i} /></button>
              ))}
            </div>
          )}
          <button className="icon-btn" title="Exporter en Markdown" onClick={exportMd}><Ic n="download" /></button>
          <button className={`icon-btn ${side ? 'on' : ''}`} title="Commentaires, liens, historique" onClick={() => setSide(side ? null : 'comments')}><Ic n="panelRight" /></button>
        </header>

        {conflict && (
          <div className="note-banner">
            <Ic n="alert" />
            <span><b>{displayName(getUser(conflict.updated_by ?? 0))} a modifié la note pendant que vous écriviez.</b> Rien n'a été écrasé.</span>
            <button onClick={() => { setDraft(conflict.content); saved.current = conflict.content; base.current = conflict.version; setNote({ ...conflict }); setConflict(null); setRemoteChanged(false); setSave('saved'); }}>Prendre sa version</button>
            <button className="primary" onClick={() => { base.current = conflict.version; saved.current = conflict.content; setConflict(null); setRemoteChanged(false); setSave('dirty'); void flush(); }}>Garder la mienne</button>
          </div>
        )}
        {remoteChanged && !conflict && (
          <div className="note-banner">
            <Ic n="info" />
            <span>Quelqu'un vient de modifier cette note.</span>
            <button onClick={() => void load()}>Charger sa version</button>
          </div>
        )}
        {viewRev && (
          <div className="note-banner">
            <Ic n="history" />
            <span>Version {viewRev.version} du {fmtDate(viewRev.updated_at)}, par {displayName(getUser(viewRev.author_id ?? 0))}</span>
            {note.rights.edit && (
              <button className="primary" onClick={async () => {
                if (!(await uiConfirm(`Restaurer la version ${viewRev.version} ? La version actuelle reste dans l'historique.`))) return;
                await flush();
                try {
                  const n = await api<Note>(`/channels/${channelId}/note/revisions/${viewRev.id}/restore`, { method: 'POST' });
                  setNote(n); setDraft(n.content); saved.current = n.content; base.current = n.version; setViewRev(null); setSave('saved');
                  toast('Version restaurée');
                } catch (e: any) { toast(e.message, 'error'); }
              }}><Ic n="retry" /> Restaurer</button>
            )}
            <button onClick={() => setViewRev(null)}><Ic n="x" /> Fermer</button>
          </div>
        )}

        <div className="note-scroll">
          <NoteTitle note={note} onSave={patchMeta} />
          <div className="note-meta-line">
            <span><Avatar user={getUser(note.author_id ?? 0)} size={18} /> {note.author_id ? displayName(getUser(note.author_id)) : 'Auteur inconnu'}</span>
            <span title={fmtDate(note.created_at)}>Créée {fmtTime(note.created_at)}</span>
            <span title={fmtDate(note.updated_at)}>Modifiée {fmtTime(note.updated_at)}{note.updated_by && note.updated_by !== note.author_id ? ` par ${displayName(getUser(note.updated_by))}` : ''}</span>
          </div>
          <TagEditor tags={note.tags} canEdit={note.rights.edit} known={knownTags} onChange={(tags) => void patchMeta({ tags })} onPick={(t) => { setTagFilter(t); setExplorer(true); }} />
          <Description note={note} onSave={(description) => void patchMeta({ description })} />

          <div className={`note-body ${showEditor && showPreview ? 'split' : ''}`}>
            {showEditor && (
              <Editor
                value={draft}
                onChange={setDraft}
                editorRef={editor}
                names={all.map((m) => m.name)}
                onSaveNow={() => void flush()}
              />
            )}
            {showPreview && (
              <article className="note-preview md" onClick={onPreviewClick}>
                {html ? <div dangerouslySetInnerHTML={{ __html: html }} /> : <p className="hint">{note.rights.edit ? 'Note vide : passez en mode Éditer pour écrire.' : 'Cette note est vide.'}</p>}
              </article>
            )}
          </div>
        </div>
      </section>

      {side && (
        <SidePanel
          tab={side}
          setTab={setSide}
          note={note}
          draft={draft}
          all={all}
          serverId={serverId}
          catName={catName}
          openByName={(n) => void openByName(n)}
          onViewRevision={setViewRev}
          onMeta={patchMeta}
          meId={me?.id ?? 0}
        />
      )}
    </div>
    </div>
  );
}

// ------------------------------------------------------------------ Titre, description, tags

function NoteTitle({ note, onSave }: { note: Note; onSave: (b: Record<string, unknown>) => Promise<void> }) {
  const [v, setV] = useState(note.name);
  useEffect(() => setV(note.name), [note.name]);
  if (!note.rights.edit) return <h1 translate="no" className="note-title">{note.name}</h1>;
  const commit = () => {
    const t = v.trim();
    if (!t) return setV(note.name);
    if (t !== note.name) void onSave({ name: t });
  };
  return (
    <input
      className="note-title"
      value={v}
      maxLength={100}
      aria-label="Titre de la note"
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
    />
  );
}

function Description({ note, onSave }: { note: Note; onSave: (d: string) => void }) {
  const [v, setV] = useState(note.description);
  useEffect(() => setV(note.description), [note.description]);
  if (!note.rights.edit) return note.description ? <p translate="no" className="note-desc">{note.description}</p> : null;
  return (
    <input
      className="note-desc"
      placeholder="Ajouter une description (facultatif)"
      value={v}
      maxLength={300}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== note.description && onSave(v.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
    />
  );
}

function TagEditor({ tags, canEdit, known, onChange, onPick }: { tags: string[]; canEdit: boolean; known: string[]; onChange: (t: string[]) => void; onPick: (t: string) => void }) {
  const [v, setV] = useState('');
  const add = () => {
    const t = v.trim().replace(/^#/, '').toLowerCase();
    setV('');
    if (t && !tags.includes(t)) onChange([...tags, t]);
  };
  return (
    <div className="note-tags">
      <Ic n="tag" />
      {tags.map((t) => (
        <span key={t} className="note-chip">
          <button className="note-chip-name" onClick={() => onPick(t)} title={`Notes avec #${t}`}>#{t}</button>
          {canEdit && <button className="note-chip-x" aria-label={`Retirer #${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}><Ic n="x" /></button>}
        </span>
      ))}
      {canEdit && (
        <>
          <input
            className="note-tag-input"
            placeholder={tags.length ? 'Ajouter' : 'Ajouter un tag'}
            value={v}
            list="note-known-tags"
            maxLength={32}
            onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
          />
          <datalist id="note-known-tags">{known.filter((k) => !tags.includes(k)).map((k) => <option key={k} value={k} />)}</datalist>
        </>
      )}
      {!tags.length && !canEdit && <span className="hint">Aucun tag</span>}
    </div>
  );
}

// ------------------------------------------------------------------ Éditeur

const TOOLS: { icon: IconName; label: string; run: (ed: EditorOps) => void }[] = [
  { icon: 'h1', label: 'Titre (Ctrl+1)', run: (e) => e.prefix('# ') },
  { icon: 'h2', label: 'Sous-titre (Ctrl+2)', run: (e) => e.prefix('## ') },
  { icon: 'bold', label: 'Gras (Ctrl+B)', run: (e) => e.wrap('**', '**', 'texte en gras') },
  { icon: 'italic', label: 'Italique (Ctrl+I)', run: (e) => e.wrap('*', '*', 'texte en italique') },
  { icon: 'strike', label: 'Barré', run: (e) => e.wrap('~~', '~~', 'texte barré') },
  { icon: 'list', label: 'Liste à puces', run: (e) => e.prefix('- ') },
  { icon: 'listOrdered', label: 'Liste numérotée', run: (e) => e.prefix('1. ') },
  { icon: 'todo', label: 'Case à cocher', run: (e) => e.prefix('- [ ] ') },
  { icon: 'quote', label: 'Citation', run: (e) => e.prefix('> ') },
  { icon: 'code', label: 'Code en ligne', run: (e) => e.wrap('`', '`', 'code') },
  { icon: 'codeBlock', label: 'Bloc de code', run: (e) => e.wrap('```js\n', '\n```', 'console.log("Zouplin")', true) },
  { icon: 'link', label: 'Lien externe', run: (e) => e.wrap('[', '](https://)', 'texte du lien') },
  { icon: 'link2', label: 'Lien vers une note ([[ ]])', run: (e) => e.wrap('[[', ']]', 'Titre de la note') },
  { icon: 'table', label: 'Tableau', run: (e) => e.insert('\n| Colonne 1 | Colonne 2 |\n| --- | --- |\n| Valeur | Valeur |\n') },
];

type EditorOps = { wrap: (a: string, b: string, ph: string, block?: boolean) => void; prefix: (p: string) => void; insert: (t: string) => void };

function Editor({ value, onChange, editorRef, names, onSaveNow }: {
  value: string; onChange: (v: string) => void; editorRef: React.RefObject<HTMLTextAreaElement | null>; names: string[]; onSaveNow: () => void;
}) {
  const [linkQuery, setLinkQuery] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = (next: string, selStart: number, selEnd = selStart) => {
    onChange(next);
    requestAnimationFrame(() => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(selStart, selEnd);
    });
  };
  const ops: EditorOps = {
    wrap: (a, b, ph, block) => {
      const el = editorRef.current!;
      const { selectionStart: s, selectionEnd: e } = el;
      const sel = value.slice(s, e) || ph;
      const pre = block && s > 0 && value[s - 1] !== '\n' ? '\n' : '';
      apply(value.slice(0, s) + pre + a + sel + b + value.slice(e), s + pre.length + a.length, s + pre.length + a.length + sel.length);
    },
    prefix: (p) => {
      const el = editorRef.current!;
      const { selectionStart: s, selectionEnd: e } = el;
      const start = value.lastIndexOf('\n', s - 1) + 1;
      const lines = value.slice(start, e).split('\n');
      const all = lines.every((l) => l.startsWith(p));
      const body = lines.map((l) => (all ? l.slice(p.length) : p + l)).join('\n');
      apply(value.slice(0, start) + body + value.slice(start + lines.join('\n').length), start, start + body.length);
    },
    insert: (t) => {
      const el = editorRef.current!;
      const s = el.selectionStart;
      apply(value.slice(0, s) + t + value.slice(el.selectionEnd), s + t.length);
    },
  };

  const upload = async (files: FileList | File[]) => {
    setUploading(true);
    try {
      for (const f of Array.from(files)) {
        const r = await uploadFile(f, f.name);
        ops.insert(f.type.startsWith('image/') ? `![${f.name}](${r.url})\n` : `[${f.name}](${r.url})\n`);
      }
    } catch (e: any) {
      toast(e.message ?? "Échec de l'envoi", 'error');
    } finally {
      setUploading(false);
    }
  };

  // Suggestion de notes après « [[ ».
  const onInput = (v: string, caret: number) => {
    onChange(v);
    const before = v.slice(0, caret);
    const open = before.lastIndexOf('[[');
    const q = open >= 0 ? before.slice(open + 2) : null;
    setLinkQuery(q !== null && !q.includes(']]') && !q.includes('\n') && q.length <= 60 ? q : null);
  };
  const pickLink = (name: string) => {
    const el = editorRef.current!;
    const caret = el.selectionStart;
    const open = value.lastIndexOf('[[', caret - 1);
    if (open < 0) return;
    const closing = value.slice(caret, caret + 2) === ']]' ? 2 : 0;
    const next = value.slice(0, open) + `[[${name}]]` + value.slice(caret + closing);
    setLinkQuery(null);
    apply(next, open + name.length + 4);
  };
  const suggestions = linkQuery === null ? [] : names.filter((n) => n.toLowerCase().includes(linkQuery.toLowerCase())).slice(0, 8);

  return (
    <div className="note-editor">
      <div className="note-toolbar" role="toolbar" aria-label="Mise en forme">
        {TOOLS.map((t) => (
          <button key={t.label} type="button" title={t.label} aria-label={t.label} onMouseDown={(e) => e.preventDefault()} onClick={() => t.run(ops)}><Ic n={t.icon} /></button>
        ))}
        <button type="button" title="Image ou pièce jointe" aria-label="Image ou pièce jointe" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <span className="spin"><Ic n="loader" /></span> : <Ic n="clip" />}
        </button>
        <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) void upload(e.target.files); e.target.value = ''; }} />
      </div>
      <textarea
        ref={editorRef}
        className="note-textarea"
        value={value}
        spellCheck
        placeholder={'# Titre\n\nÉcrivez en Markdown. [[Autre note]] pour un lien interne, #tag pour un tag, - [ ] pour une tâche.'}
        onChange={(e) => onInput(e.target.value, e.target.selectionStart)}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (files.length) {
            e.preventDefault();
            void upload(files);
          }
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length) {
            e.preventDefault();
            void upload(e.dataTransfer.files);
          }
        }}
        onKeyDown={(e) => {
          const mod = e.ctrlKey || e.metaKey;
          if (suggestions.length && (e.key === 'Enter' || e.key === 'Tab')) {
            e.preventDefault();
            return pickLink(suggestions[0]);
          }
          if (e.key === 'Escape') setLinkQuery(null);
          if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); ops.wrap('**', '**', 'texte en gras'); }
          else if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); ops.wrap('*', '*', 'texte en italique'); }
          else if (mod && e.key === '1') { e.preventDefault(); ops.prefix('# '); }
          else if (mod && e.key === '2') { e.preventDefault(); ops.prefix('## '); }
          else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); onSaveNow(); }
          else if (e.key === 'Tab' && !mod) { e.preventDefault(); ops.insert('  '); }
          else if (e.key === 'Enter' && !mod && !e.shiftKey) {
            // Liste : la ligne suivante reprend la puce (ou la case), une puce vide termine la liste.
            const el = e.currentTarget;
            const s = el.selectionStart;
            const line = value.slice(value.lastIndexOf('\n', s - 1) + 1, s);
            const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)[.)] )/);
            if (!m) return;
            e.preventDefault();
            if (line.trim() === m[2].trim()) {
              const start = s - line.length;
              return apply(value.slice(0, start) + value.slice(s), start);
            }
            const bullet = m[3] ? `${Number(m[3]) + 1}. ` : m[2].replace(/\[[xX]\]/, '[ ]');
            ops.insert('\n' + m[1] + bullet);
          }
        }}
      />
      {suggestions.length > 0 && (
        <div className="note-suggest" role="listbox" aria-label="Notes">
          {suggestions.map((n) => (
            <button key={n} role="option" onMouseDown={(e) => e.preventDefault()} onClick={() => pickLink(n)}><Ic n="fileText" /> {n}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Explorateur

function Explorer({ serverId, current, all, tag, setTag, canCreate, onNew, onImport, onClose, catName }: {
  serverId: number; current: number; all: Meta[]; tag: string; setTag: (t: string) => void; canCreate: boolean;
  onNew: () => void; onImport: (name: string, content: string) => void; onClose: () => void; catName: (id: number | null) => string;
}) {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [author, setAuthor] = useState('');
  const [sort, setSort] = useState('updated');
  const [found, setFound] = useState<Meta[] | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const filtered = !!(q.trim() || tag || category || author || sort !== 'updated');

  useEffect(() => {
    if (!filtered) return setFound(null);
    const t = window.setTimeout(() => {
      void fetchList(serverId, { q: q.trim(), tag, category, author, sort }).then(setFound).catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [serverId, q, tag, category, author, sort, filtered, all]);

  const tagCounts = useMemo(() => {
    const m = new Map<string, number>();
    all.forEach((n) => n.tags.forEach((t) => m.set(t, (m.get(t) ?? 0) + 1)));
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [all]);
  const authors = useMemo(() => [...new Set(all.map((n) => n.author_id).filter((x): x is number => !!x))], [all]);
  const cats = useMemo(() => [...new Set(all.map((n) => n.category_id))], [all]);

  const list = found ?? [...all].sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name));
  // Groupes par dossier, sauf pour des résultats triés (l'ordre demandé prime).
  const groups: [number | null, Meta[]][] = filtered
    ? [[-1, list]]
    : cats.map((c) => [c, list.filter((n) => n.category_id === c)] as [number | null, Meta[]]).sort((a, b) => catName(a[0]).localeCompare(catName(b[0])));
  const open = (id: number) => {
    navigate({ view: 'server', serverId, channelId: id });
    if (narrow()) onClose();
  };

  return (
    <aside className="note-explorer" aria-label="Explorateur des notes">
      <div className="note-exp-head">
        <b><Ic n="fileText" /> Notes</b>
        {canCreate && <button className="icon-btn" title="Importer un fichier Markdown" onClick={() => importRef.current?.click()}><Ic n="upload" /></button>}
        {canCreate && <button className="icon-btn" title="Nouvelle note" onClick={onNew}><Ic n="plus" /></button>}
        <button className="icon-btn note-exp-close" title="Fermer" onClick={onClose}><Ic n="x" /></button>
        <input ref={importRef} type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > 200_000) return toast('Fichier trop gros (200 Ko au maximum)', 'error');
          const text = (await f.text()).replace(/^---\n[\s\S]*?\n---\n+/, '');
          onImport(f.name.replace(/\.(md|markdown|txt)$/i, '').slice(0, 100) || 'Note importée', text);
        }} />
      </div>
      <label className="note-search">
        <Ic n="search" />
        <input placeholder="Titre, contenu ou tag" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher dans les notes" />
        {q && <button className="icon-btn" aria-label="Effacer" onClick={() => setQ('')}><Ic n="x" /></button>}
      </label>
      <div className="note-filters">
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Dossier">
          <option value="">Tous les dossiers</option>
          {cats.filter((c) => c).map((c) => <option key={c!} value={c!}>{catName(c)}</option>)}
        </select>
        <select value={author} onChange={(e) => setAuthor(e.target.value)} aria-label="Auteur">
          <option value="">Tous les auteurs</option>
          {authors.map((a) => <option translate="no" key={a} value={a}>{displayName(getUser(a))}</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Tri">
          <option value="updated">Dernière modification</option>
          <option value="created">Date de création</option>
        </select>
      </div>
      {tagCounts.length > 0 && (
        <div className="note-cloud" aria-label="Tags">
          {tagCounts.slice(0, 30).map(([t, n]) => (
            <button key={t} className={tag === t ? 'active' : ''} onClick={() => setTag(tag === t ? '' : t)}>#{t} <small>{n}</small></button>
          ))}
        </div>
      )}
      <div className="note-exp-list">
        {groups.map(([c, items]) => (
          <div key={String(c)} className="note-group">
            {c !== -1 && <div className="note-group-head"><Ic n="folder" /> {catName(c)}</div>}
            {filtered && <div className="note-group-head"><Ic n="filter" /> {items.length} résultat{items.length > 1 ? 's' : ''}</div>}
            {items.map((n) => (
              <button key={n.id} className={`note-item ${n.id === current ? 'active' : ''}`} onClick={() => open(n.id)}>
                <span className="note-item-name"><Ic n="fileText" /> {n.name}</span>
                {n.snippet && <span className="note-item-snip">{notePlain(n.snippet, 120)}</span>}
                <span className="note-item-meta">
                  {n.tags.slice(0, 3).map((t) => <span key={t} className="note-mini-tag">#{t}</span>)}
                  <small>{fmtTime(n.updated_at)}</small>
                </span>
              </button>
            ))}
          </div>
        ))}
        {!list.length && <p className="hint pad">{filtered ? 'Aucune note ne correspond.' : 'Aucune note pour le moment.'}</p>}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ Panneau secondaire

function SidePanel(p: {
  tab: Tab; setTab: (t: Tab | null) => void; note: Note; draft: string; all: Meta[]; serverId: number; meId: number;
  catName: (id: number | null) => string; openByName: (n: string) => void; onViewRevision: (r: Revision | null) => void;
  onMeta: (b: Record<string, unknown>) => Promise<void>;
}) {
  const tabs: [Tab, IconName, string][] = [['comments', 'comment', 'Commentaires'], ['links', 'link2', 'Liens'], ['history', 'history', 'Historique'], ['info', 'info', 'Infos']];
  return (
    <aside className="note-side">
      <div className="note-side-tabs" role="tablist">
        {tabs.map(([t, i, l]) => (
          <button key={t} role="tab" aria-selected={p.tab === t} className={p.tab === t ? 'active' : ''} title={l} onClick={() => p.setTab(t)}>
            <Ic n={i} /> <span>{l}</span>{t === 'comments' && p.note.comments > 0 && <small>{p.note.comments}</small>}
          </button>
        ))}
        <button className="icon-btn" title="Fermer le panneau" onClick={() => p.setTab(null)}><Ic n="x" /></button>
      </div>
      <div className="note-side-body">
        {p.tab === 'comments' && <Comments note={p.note} meId={p.meId} />}
        {p.tab === 'links' && <Links {...p} />}
        {p.tab === 'history' && <History note={p.note} onView={p.onViewRevision} />}
        {p.tab === 'info' && <Info {...p} />}
      </div>
    </aside>
  );
}

function Links({ note, draft, all, openByName }: { note: Note; draft: string; all: Meta[]; openByName: (n: string) => void }) {
  const out = noteLinks(draft);
  const byName = new Map(all.map((m) => [m.name.toLowerCase(), m]));
  return (
    <div className="note-links">
      <h4>Liens de cette note</h4>
      {out.length ? out.map((n) => {
        const m = byName.get(n.toLowerCase());
        return (
          <button key={n} className={`note-link-row ${m ? '' : 'missing'}`} onClick={() => openByName(m?.name ?? n)} title={m ? 'Ouvrir' : "Cette note n'existe pas encore"}>
            <Ic n={m ? 'fileText' : 'plus'} /> {m?.name ?? n}
          </button>
        );
      }) : <p className="hint">Aucun lien. Écrivez [[Titre d'une note]] pour en ajouter.</p>}
      <h4>Notes qui mentionnent celle-ci</h4>
      {note.backlinks.length ? note.backlinks.map((b) => (
        <button key={b.id} className="note-link-row" onClick={() => openByName(b.name)}><Ic n="link2" /> {b.name}</button>
      )) : <p className="hint">Aucune autre note ne renvoie ici.</p>}
    </div>
  );
}

function History({ note, onView }: { note: Note; onView: (r: Revision | null) => void }) {
  const [list, setList] = useState<Revision[] | null>(null);
  useEffect(() => {
    void api<Revision[]>(`/channels/${note.id}/note/revisions`).then(setList).catch(() => setList([]));
  }, [note.id, note.version]);
  if (!list) return <p className="hint">Chargement…</p>;
  return (
    <div className="note-history">
      <p className="hint">Une version par session d'écriture. Cliquez pour la consulter, puis la restaurer si besoin.</p>
      {list.map((r, i) => (
        <button key={r.id} className="note-rev" onClick={async () => {
          if (i === 0) return onView(null);
          try { onView(await api<Revision>(`/channels/${note.id}/note/revisions/${r.id}`)); } catch (e: any) { toast(e.message, 'error'); }
        }}>
          <Avatar user={getUser(r.author_id ?? 0)} size={22} />
          <span>
            <b>Version {r.version}{i === 0 ? ' (actuelle)' : ''}</b>
            <small>{displayName(getUser(r.author_id ?? 0))} · {fmtDate(r.updated_at)} · {r.size} caractères</small>
          </span>
        </button>
      ))}
    </div>
  );
}

function Info({ note, draft, all, serverId, catName, onMeta }: { note: Note; draft: string; all: Meta[]; serverId: number; catName: (id: number | null) => string; onMeta: (b: Record<string, unknown>) => Promise<void> }) {
  const sp = useStore((s) => s.servers[serverId]);
  const words = draft.trim() ? draft.trim().split(/\s+/).length : 0;
  const canMove = note.rights.manage || hasPerm(serverId, PERMS.MANAGE_CHANNELS);
  const siblings = (sp?.channels ?? []).filter((c: any) => (c.category_id ?? null) === note.category_id).sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0));
  const idx = siblings.findIndex((c: any) => c.id === note.id);
  const move = (dir: -1 | 1) => {
    const other = siblings[idx + dir];
    if (other) void onMeta({ position: (other.position ?? 0) + dir });
  };
  return (
    <div className="note-info">
      <dl>
        <dt>Titre</dt><dd translate="no">{note.name}</dd>
        <dt>Auteur</dt><dd>{note.author_id ? displayName(getUser(note.author_id)) : '—'}</dd>
        <dt>Créée le</dt><dd>{fmtDate(note.created_at)}</dd>
        <dt>Modifiée le</dt><dd>{fmtDate(note.updated_at)}{note.updated_by ? ` par ${displayName(getUser(note.updated_by))}` : ''}</dd>
        <dt>Version</dt><dd>{note.version}</dd>
        <dt>Mots</dt><dd>{words}</dd>
        <dt>Tags</dt><dd>{note.tags.length ? note.tags.map((t) => '#' + t).join(' ') : '—'}</dd>
        <dt>Description</dt><dd>{note.description || '—'}</dd>
        <dt>Dossier</dt>
        <dd>
          {canMove ? (
            <select value={note.category_id ?? 0} onChange={(e) => void onMeta({ category_id: Number(e.target.value) })} aria-label="Dossier">
              <option value={0}>Sans dossier</option>
              {sp?.categories.map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          ) : catName(note.category_id)}
        </dd>
      </dl>
      {canMove && (
        <div className="row">
          <button disabled={idx <= 0} onClick={() => move(-1)}><Ic n="down" style={{ transform: 'rotate(180deg)' }} /> Monter</button>
          <button disabled={idx < 0 || idx >= siblings.length - 1} onClick={() => move(1)}><Ic n="down" /> Descendre</button>
        </div>
      )}
      <p className="hint">{all.length} note{all.length > 1 ? 's' : ''} sur ce serveur.</p>
      {note.rights.delete && (
        <button className="danger" onClick={async () => {
          if (!(await uiConfirm(`Supprimer la note « ${note.name} », son historique et ses commentaires ? Cette action est définitive.`))) return;
          try {
            await api(`/channels/${note.id}/note`, { method: 'DELETE' });
            await refreshServer(serverId);
            navigate({ view: 'server', serverId });
          } catch (e: any) { toast(e.message, 'error'); }
        }}><Ic n="trash" /> Supprimer la note</button>
      )}
    </div>
  );
}

function Comments({ note, meId }: { note: Note; meId: number }) {
  const [list, setList] = useState<Comment[] | null>(null);
  const [text, setText] = useState('');
  const [reply, setReply] = useState<Comment | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const load = useCallback(() => void api<Comment[]>(`/channels/${note.id}/note/comments`).then(setList).catch(() => setList([])), [note.id]);
  useEffect(() => {
    load();
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d.channel_id === note.id && d.type === 'NOTE_COMMENT') load();
    };
    window.addEventListener('velox:note', on);
    return () => window.removeEventListener('velox:note', on);
  }, [load, note.id]);

  const send = async () => {
    const content = text.trim();
    if (!content) return;
    try {
      await api(`/channels/${note.id}/note/comments`, { body: { content, parent_id: reply?.id ?? null } });
      setText('');
      setReply(null);
      load();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  if (!list) return <p className="hint">Chargement…</p>;
  const roots = list.filter((c) => !c.parent_id || !list.some((x) => x.id === c.parent_id));
  const children = (id: number) => list.filter((c) => c.parent_id === id);

  const item = (c: Comment, depth: number): React.ReactNode => (
    <div key={c.id} className="note-comment" style={{ marginLeft: Math.min(depth, 3) * 16 }}>
      <div className="note-comment-head">
        <Avatar user={getUser(c.author_id ?? 0)} size={22} />
        <b translate="no">{displayName(getUser(c.author_id ?? 0))}</b>
        <small title={fmtDate(c.created_at)}>{fmtTime(c.created_at)}{c.edited_at ? ' (modifié)' : ''}</small>
      </div>
      {editing === c.id ? (
        <div className="note-comment-edit">
          <textarea value={editText} maxLength={4000} onChange={(e) => setEditText(e.target.value)} />
          <div className="row">
            <button className="primary small" onClick={async () => {
              try { await api(`/note-comments/${c.id}`, { method: 'PATCH', body: { content: editText } }); setEditing(null); load(); } catch (e: any) { toast(e.message, 'error'); }
            }}>Enregistrer</button>
            <button className="small" onClick={() => setEditing(null)}>Annuler</button>
          </div>
        </div>
      ) : (
        <div className="note-comment-body md" dangerouslySetInnerHTML={{ __html: renderMarkdown(c.content) }} />
      )}
      <div className="note-comment-actions">
        {note.rights.comment && <button className="small" onClick={() => setReply(c)}><Ic n="reply" /> Répondre</button>}
        {c.author_id === meId && note.rights.comment && <button className="small" onClick={() => { setEditing(c.id); setEditText(c.content); }}><Ic n="edit" /> Modifier</button>}
        {(c.author_id === meId || note.rights.manage) && (
          <button className="small" onClick={async () => {
            if (!(await uiConfirm('Supprimer ce commentaire et ses réponses ?'))) return;
            try { await api(`/note-comments/${c.id}`, { method: 'DELETE' }); load(); } catch (e: any) { toast(e.message, 'error'); }
          }}><Ic n="trash" /> Supprimer</button>
        )}
      </div>
      {children(c.id).map((x) => item(x, depth + 1))}
    </div>
  );

  return (
    <div className="note-comments">
      {roots.length ? roots.map((c) => item(c, 0)) : <p className="hint">Aucun commentaire. Les commentaires restent à part : ils ne modifient jamais la note.</p>}
      {note.rights.comment ? (
        <div className="note-comment-new">
          {reply && <div className="note-replying"><Ic n="reply" /> Réponse à {displayName(getUser(reply.author_id ?? 0))}<button className="icon-btn" aria-label="Annuler la réponse" onClick={() => setReply(null)}><Ic n="x" /></button></div>}
          <textarea placeholder="Écrire un commentaire" value={text} maxLength={4000} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
          <button className="primary" disabled={!text.trim()} onClick={() => void send()}><Ic n="send" /> Commenter</button>
        </div>
      ) : <p className="hint">Vous pouvez lire cette note mais pas la commenter.</p>}
    </div>
  );
}
