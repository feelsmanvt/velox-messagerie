// Salon de projet : tableau Kanban (colonnes, tâches à déplacer) et fiche d'une tâche.
// Sur téléphone, une colonne à la fois, choisie par des onglets ; la fiche permet de changer de colonne.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ic } from './Icon';
import { Avatar, ContextMenu, Empty, fmtDate, type MenuItem, Modal, Spinner } from './ui';
import { api } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { cacheUsers, displayName, goToMessage, loadMembers, toast, useStore } from '../lib/store';
import { loc } from '../lib/i18n';

type Column = { id: number; name: string; position: number; done: boolean };
type Subtask = { id: number; title: string; done: boolean };
type Task = {
  id: number; column_id: number; position: number; title: string; description: string; priority: number; due_date: string | null;
  author_id: number | null; author: any; assignees: any[]; subtasks: Subtask[]; created_at: string;
  source_message_id?: number | null; source_channel_id?: number | null;
};
type Board = { columns: Column[]; tasks: Task[]; rights: { create: boolean; edit: boolean; manage: boolean } };

const PRIORITIES = ['Basse', 'Normale', 'Haute'];

// Tâche à ouvrir en arrivant sur le salon (clic sur une notification).
let pendingTask: number | null = null;
export function openTask(id: number) {
  pendingTask = id;
  window.dispatchEvent(new CustomEvent('velox:task'));
}

const dayDiff = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  const now = new Date();
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400_000);
};
const dueLabel = (iso: string) => {
  const n = dayDiff(iso);
  if (n === 0) return "Aujourd'hui";
  if (n === 1) return 'Demain';
  if (n === -1) return 'Hier';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(loc(), { day: 'numeric', month: 'short', ...(y !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};
const fail = (e: any) => toast(e?.message ?? 'Action impossible', 'error');

export function ProjectView({ serverId, channelId }: { serverId: number; channelId: number }) {
  const channel = useStore((s) => s.servers[serverId]?.channels.find((c) => c.id === channelId));
  const me = useStore((s) => s.me);
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState(0);
  const [view, setViewState] = useState(() => localStorage.getItem('velox.project.view') ?? 'board');
  const setView = (v: string) => { localStorage.setItem('velox.project.view', v); setViewState(v); };
  const [tab, setTab] = useState(0);
  const [openId, setOpenId] = useState<number | 'new' | null>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<{ col: number; before: number | null } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; col: Column } | null>(null);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const b = await api<Board>(`/channels/${channelId}/project`);
      if (n !== seq.current) return; // une lecture plus récente est partie entre-temps
      cacheUsers(b.tasks.flatMap((t) => [...t.assignees, ...(t.author ? [t.author] : [])]));
      setBoard(b);
      setError(null);
    } catch (e: any) {
      if (n === seq.current) setError(e.message ?? 'Projet inaccessible');
    }
  }, [channelId]);

  useEffect(() => {
    void load();
    let timer = 0;
    const on = (e: Event) => {
      if ((e as CustomEvent).detail.channel_id !== channelId) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 120);
    };
    // Retour sur la fenêtre : rattrape ce qui a changé pendant une coupure.
    const focus = () => void load();
    window.addEventListener('velox:project', on);
    window.addEventListener('focus', focus);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('velox:project', on);
      window.removeEventListener('focus', focus);
    };
  }, [load, channelId]);

  // Notification : ouvre la tâche dès que le tableau est là.
  useEffect(() => {
    const go = () => {
      if (pendingTask == null || !board) return;
      const id = pendingTask;
      pendingTask = null;
      if (board.tasks.some((t) => t.id === id)) setOpenId(id);
      else toast("Cette tâche n'existe plus");
    };
    go();
    window.addEventListener('velox:task', go);
    return () => window.removeEventListener('velox:task', go);
  }, [board]);

  const people = useMemo(() => {
    const m = new Map<number, any>();
    board?.tasks.forEach((t) => t.assignees.forEach((a) => m.set(a.id, a)));
    return [...m.values()].sort((a, b) => displayName(a).localeCompare(displayName(b)));
  }, [board]);

  if (error) return <div className="project"><Empty icon={<Ic n="alert" />} title={error} /></div>;
  if (!board) return <div className="project"><Spinner /></div>;

  const { columns, tasks, rights } = board;
  const canEdit = (t: Task) => rights.edit || t.author_id === me?.id || t.assignees.some((a) => a.id === me?.id);
  const shown = tasks.filter((t) => !filter || t.assignees.some((a) => a.id === filter));
  const doneCols = new Set(columns.filter((c) => c.done).map((c) => c.id));
  const done = tasks.filter((t) => doneCols.has(t.column_id)).length;
  const current = Math.min(tab, columns.length - 1);

  const move = async (id: number, col: number, before: number | null) => {
    if (before === id) return;
    const task = tasks.find((t) => t.id === id);
    if (!task) return;
    const rest = tasks.filter((t) => t.id !== id);
    const at = before ? rest.findIndex((t) => t.id === before) : -1;
    rest.splice(at < 0 ? rest.length : at, 0, { ...task, column_id: col });
    seq.current++; // une lecture déjà partie ne doit pas remettre la tâche à son ancienne place
    setBoard({ ...board, tasks: rest });
    await api(`/project-tasks/${id}/move`, { body: { column_id: col, before } }).catch(fail);
    void load();
  };
  const drop = (col: number) => {
    if (drag != null) void move(drag, col, over?.col === col ? over.before : null);
    setDrag(null);
    setOver(null);
  };
  const quickAdd = async (col: number, title: string) => {
    if (!title.trim()) return setAdding(null);
    await api(`/channels/${channelId}/project/tasks`, { body: { title, column_id: col } }).then(load, fail);
  };
  const column = (id: number, body: any) => api(`/project-columns/${id}`, { method: 'PATCH', body }).then(load, fail);
  const addColumn = async () => {
    const name = await uiPrompt('Nom de la nouvelle colonne');
    if (name?.trim()) await api(`/channels/${channelId}/project/columns`, { body: { name } }).then(load, fail);
  };
  const colMenu = (c: Column): MenuItem[] => {
    const i = columns.findIndex((x) => x.id === c.id);
    return [
      { label: 'Renommer', onClick: async () => { const name = await uiPrompt('Nom de la colonne', c.name); if (name?.trim()) await column(c.id, { name }); } },
      { label: c.done ? 'Ne plus compter comme terminé' : 'Compter comme terminé', onClick: () => void column(c.id, { done: !c.done }) },
      { label: 'Déplacer à gauche', hidden: i === 0, onClick: () => void column(c.id, { index: i - 1 }) },
      { label: 'Déplacer à droite', hidden: i === columns.length - 1, onClick: () => void column(c.id, { index: i + 1 }) },
      'sep',
      { label: 'Supprimer la colonne', danger: true, onClick: async () => { if (await uiConfirm(`Supprimer la colonne « ${c.name} » ?`)) await api(`/project-columns/${c.id}`, { method: 'DELETE' }).then(load, fail); } },
    ];
  };
  const opened = typeof openId === 'number' ? tasks.find((t) => t.id === openId) : undefined;

  return (
    <div className="project">
      <header className="project-head">
        <Ic n="kanban" />
        <h1 className="no-i18n">{channel?.name}</h1>
        <span className="project-sum">{tasks.length ? `${done} tâche${done > 1 ? 's' : ''} terminée${done > 1 ? 's' : ''} sur ${tasks.length}` : 'Aucune tâche pour le moment'}</span>
        {(people.length > 0 || filter > 0) && (
          <select aria-label="Filtrer par responsable" value={filter} onChange={(e) => setFilter(Number(e.target.value))}>
            <option value={0}>Tous les responsables</option>
            {people.map((p) => <option translate="no" key={p.id} value={p.id}>{displayName(p)}</option>)}
          </select>
        )}
        {rights.manage && <button className="project-col-add icon-btn" title="Ajouter une colonne" aria-label="Ajouter une colonne" onClick={() => void addColumn()}><Ic n="columns" /></button>}
        {rights.create && <button className="primary project-new" onClick={() => setOpenId('new')}><Ic n="plus" /> Nouvelle tâche</button>}
      </header>
      <div className="vx-tabs project-views" role="tablist" aria-label="Affichage du projet">
        {[['board', 'Colonnes'], ['list', 'Liste'], ['calendar', 'Calendrier']].map(([k, l]) => <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'active' : ''} onClick={() => setView(k)}>{l}</button>)}
      </div>
      {view === 'calendar' && <ProjectCalendar tasks={shown} doneCols={doneCols} canEdit={canEdit} onOpen={setOpenId}
        onDate={(t, due_date) => { seq.current++; setBoard({ ...board, tasks: tasks.map((x) => (x.id === t.id ? { ...x, due_date } : x)) }); void api(`/project-tasks/${t.id}`, { method: 'PATCH', body: { due_date } }).catch(fail).finally(() => void load()); }} />}
      {view === 'list' && <div className="project-list">{[...shown].sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999')).map((t) => (
        <button key={t.id} className="project-line" onClick={() => setOpenId(t.id)}><b className="no-i18n">{t.title}</b><small className="no-i18n">{columns.find((c) => c.id === t.column_id)?.name}</small><small>{t.due_date ? dueLabel(t.due_date) : 'Sans date'}</small><span className="project-faces">{t.assignees.slice(0, 3).map((a) => <Avatar key={a.id} user={a} size={22} noFrame />)}</span></button>
      ))}{!shown.length && <p className="hint">Aucune tâche</p>}</div>}
      {view === 'board' && <><div className="project-tabs" role="group" aria-label="Colonnes">
        {columns.map((c, i) => (
          <button key={c.id} className={i === current ? 'on' : ''} aria-pressed={i === current} onClick={() => setTab(i)}>
            <span className="no-i18n">{c.name}</span> {shown.filter((t) => t.column_id === c.id).length}
          </button>
        ))}
      </div>
      <div className="project-board">
        {columns.map((c, i) => {
          const list = shown.filter((t) => t.column_id === c.id);
          return (
            <section key={c.id} className={`project-col ${i === current ? 'current' : ''} ${drag != null && over?.col === c.id ? 'over' : ''}`}
              onDragOver={(e) => { if (drag == null) return; e.preventDefault(); if (over?.col !== c.id || over.before !== null) setOver({ col: c.id, before: null }); }}
              onDrop={(e) => { e.preventDefault(); drop(c.id); }}>
              <div className="project-col-head">
                <h2 className="no-i18n">{c.name}</h2>
                {c.done && <Ic n="check" />}
                <span>{list.length}</span>
                {rights.manage && <button className="icon-btn" aria-label={`Options de la colonne ${c.name}`} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, col: c }); }}><Ic n="more" /></button>}
              </div>
              {list.map((t) => (
                <TaskCard key={t.id} task={t} done={c.done} dragging={drag === t.id} target={drag != null && drag !== t.id && over?.before === t.id} draggable={canEdit(t)}
                  onOpen={() => setOpenId(t.id)}
                  onDragStart={() => setDrag(t.id)}
                  onDragEnd={() => { setDrag(null); setOver(null); }}
                  onDragOver={() => { if (over?.before !== t.id) setOver({ col: c.id, before: t.id }); }} />
              ))}
              {rights.create && (adding === c.id
                ? <QuickAdd onAdd={(title) => quickAdd(c.id, title)} onClose={() => setAdding(null)} />
                : <button className="project-add" onClick={() => setAdding(c.id)}><Ic n="plus" /> Ajouter</button>)}
              {!rights.create && !list.length && <p className="hint">Aucune tâche</p>}
            </section>
          );
        })}
      </div>
      </>}
      {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} items={colMenu(menu.col)} onClose={() => setMenu(null)} />, document.body)}
      {(openId === 'new' || opened) && createPortal(
        <TaskSheet key={openId} serverId={serverId} channelId={channelId} columns={columns} task={opened}
          canEdit={!opened || canEdit(opened)} canDelete={!!opened && (rights.manage || opened.author_id === me?.id)}
          startColumn={columns[current]?.id} reload={load} onMove={(col) => opened && void move(opened.id, col, null)} onClose={() => setOpenId(null)} />,
        document.body,
      )}
    </div>
  );
}

const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Mois en cours, semaine commençant le lundi. Glisser une tâche change sa date. */
function ProjectCalendar({ tasks, doneCols, canEdit, onOpen, onDate }: { tasks: Task[]; doneCols: Set<number>; canEdit: (t: Task) => boolean; onOpen: (id: number) => void; onDate: (t: Task, day: string) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [drag, setDrag] = useState<Task | null>(null);
  const [over, setOver] = useState('');
  const first = new Date(month.getFullYear(), month.getMonth(), 1 - ((month.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const weeks = days[35].getMonth() === month.getMonth() ? 42 : 35;
  const free = tasks.filter((t) => !t.due_date).length;
  const go = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const today = isoOf(new Date());
  return (
    <div className="project-cal">
      <div className="row"><button className="icon-btn" aria-label="Mois précédent" onClick={() => go(-1)}><Ic n="back" /></button><b className="cal-title">{month.toLocaleDateString(loc(), { month: 'long', year: 'numeric' })}</b><button className="icon-btn" aria-label="Mois suivant" onClick={() => go(1)}><Ic n="right" /></button><button className="small" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>Aujourd'hui</button></div>
      <div className="cal-grid">
        {['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((d) => <span key={d} className="cal-head">{d}</span>)}
        {days.slice(0, weeks).map((d) => {
          const iso = isoOf(d);
          return (
            <div key={iso} className={`cal-day${d.getMonth() !== month.getMonth() ? ' out' : ''}${iso === today ? ' today' : ''}${over === iso ? ' over' : ''}`} onDragOver={(e) => { if (drag) { e.preventDefault(); if (over !== iso) setOver(iso); } }}
              onDrop={(e) => { e.preventDefault(); if (drag && drag.due_date !== iso) onDate(drag, iso); setDrag(null); setOver(''); }}>
              <span className="cal-num">{d.getDate()}</span>
              {tasks.filter((t) => t.due_date === iso).map((t) => (
                <div key={t.id} role="button" tabIndex={0} className={`cal-task${doneCols.has(t.column_id) ? ' done' : ''}`} title={t.title} draggable={canEdit(t)} onClick={() => onOpen(t.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(t.id); } }}
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.title); setDrag(t); }} onDragEnd={() => { setDrag(null); setOver(''); }}>{t.assignees[0] && <Avatar user={t.assignees[0]} size={18} noFrame />}<span className="no-i18n">{t.title}</span></div>
              ))}
            </div>
          );
        })}
      </div>
      <small className="hint">Faites glisser une tâche pour changer sa date.{free > 0 && ` ${free > 1 ? `Les ${free} tâches` : 'La tâche'} sans date reste${free > 1 ? 'nt' : ''} dans la vue Liste.`}</small>
    </div>
  );
}

function QuickAdd({ onAdd, onClose }: { onAdd: (title: string) => Promise<void> | void; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const busy = useRef(false);
  const add = async () => {
    if (busy.current) return;
    busy.current = true;
    const t = title;
    setTitle('');
    await onAdd(t);
    busy.current = false;
  };
  return (
    <input className="project-quick" autoFocus value={title} maxLength={200} placeholder="Titre, puis Entrée" aria-label="Titre de la nouvelle tâche"
      onChange={(e) => setTitle(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') void add(); if (e.key === 'Escape') onClose(); }}
      onBlur={() => { if (title.trim()) void add(); onClose(); }} />
  );
}

function TaskCard({ task: t, done, dragging, target, draggable, onOpen, onDragStart, onDragEnd, onDragOver }: {
  task: Task; done: boolean; dragging: boolean; target: boolean; draggable: boolean;
  onOpen: () => void; onDragStart: () => void; onDragEnd: () => void; onDragOver: () => void;
}) {
  const n = t.due_date ? dayDiff(t.due_date) : 99;
  const ok = t.subtasks.filter((s) => s.done).length;
  return (
    // Pas un <button> : Firefox refuse de les faire glisser.
    <div role="button" tabIndex={0} className={`project-card ${dragging ? 'dragging' : ''} ${target ? 'target' : ''}`} draggable={draggable} onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.title); onDragStart(); }}
      onDragEnd={onDragEnd}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); onDragOver(); }}>
      <span className="project-card-top">
        <b className="no-i18n">{t.title}</b>
        {t.priority !== 1 && <span className={`project-prio p${t.priority}`}>{PRIORITIES[t.priority]}</span>}
      </span>
      {(t.due_date || t.subtasks.length > 0 || t.assignees.length > 0) && (
        <span className="project-card-meta">
          {t.due_date && <span className={done ? '' : n < 0 ? 'late' : n <= 1 ? 'soon' : ''}><Ic n="calendar" /> {!done && n < 0 && 'En retard, '}{dueLabel(t.due_date)}</span>}
          {t.subtasks.length > 0 && <span title="Sous-tâches terminées"><Ic n="todo" /> {ok}/{t.subtasks.length}</span>}
          <span className="project-faces">
            {t.assignees.slice(0, 4).map((a) => <span key={a.id} title={displayName(a)}><Avatar user={a} size={24} noFrame /></span>)}
            {t.assignees.length > 4 && <small>+{t.assignees.length - 4}</small>}
          </span>
        </span>
      )}
    </div>
  );
}

/** Fiche d'une tâche : enregistre au fil de l'eau ; en création (`task` absent), tout part avec « Créer la tâche ». */
function TaskSheet({ serverId, channelId, columns, task, canEdit, canDelete, startColumn, reload, onMove, onClose }: {
  serverId: number; channelId: number; columns: Column[]; task?: Task; canEdit: boolean; canDelete: boolean; startColumn: number;
  reload: () => Promise<void>; onMove: (col: number) => void; onClose: () => void;
}) {
  const [title, setTitle] = useState(task?.title ?? '');
  const [desc, setDesc] = useState(task?.description ?? '');
  const [draft, setDraft] = useState({ column_id: startColumn, priority: 1, due_date: null as string | null, assignees: [] as any[] });
  const [due, setDue] = useState(task?.due_date ?? '');
  const [sub, setSub] = useState('');
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  // Changé par quelqu'un d'autre : affiché, sauf si le champ est en cours d'écriture ici.
  const seen = useRef({ title: task?.title, desc: task?.description, due: task?.due_date });
  useEffect(() => {
    if (!task) return;
    if (title === seen.current.title) setTitle(task.title);
    if (desc === seen.current.desc) setDesc(task.description);
    if (due === (seen.current.due ?? '')) setDue(task.due_date ?? '');
    seen.current = { title: task.title, desc: task.description, due: task.due_date };
  }, [task?.title, task?.description, task?.due_date]); // eslint-disable-line react-hooks/exhaustive-deps

  const v = task ? { column_id: task.column_id, priority: task.priority, assignees: task.assignees } : draft;
  const patch = (body: any) => (task ? api(`/project-tasks/${task.id}`, { method: 'PATCH', body }).catch(fail).then(reload) : undefined);
  const saveText = () => {
    if (!task || !canEdit) return;
    const body: any = {};
    if (title.trim() && title.trim() !== task.title) body.title = title;
    if (desc.trim() !== task.description) body.description = desc;
    if (Object.keys(body).length) void patch(body);
  };
  const saveDue = (d: string) => {
    setDue(d);
    if (task) { if ((d || null) !== task.due_date) void patch({ due_date: d || null }); } else setDraft({ ...draft, due_date: d || null });
  };
  const setPeople = (list: any[]) => (task ? void patch({ assignees: list.map((a) => a.id) }) : setDraft({ ...draft, assignees: list }));
  const close = () => { saveText(); onClose(); };
  const create = async () => {
    setBusy(true);
    try {
      await api(`/channels/${channelId}/project/tasks`, { body: { title, description: desc, column_id: draft.column_id, priority: draft.priority, due_date: draft.due_date, assignees: draft.assignees.map((a) => a.id) } });
      await reload();
      onClose();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  const addSub = async () => {
    if (!task || !sub.trim()) return;
    const t = sub;
    setSub('');
    await api(`/project-tasks/${task.id}/subtasks`, { body: { title: t } }).then(reload, fail);
  };
  const ok = task?.subtasks.filter((s) => s.done).length ?? 0;
  const total = task?.subtasks.length ?? 0;

  return (
    <Modal wide title={task ? 'Tâche' : 'Nouvelle tâche'} onClose={close}
      footer={task ? undefined : <><button onClick={onClose}>Annuler</button><button className="primary" disabled={busy || !title.trim()} onClick={() => void create()}>Créer la tâche</button></>}>
      <div className="task-sheet">
        <div className="task-main">
          <input className="task-title" autoFocus={!task} aria-label="Titre de la tâche" placeholder="Titre de la tâche" value={title} maxLength={200} readOnly={!canEdit} onChange={(e) => setTitle(e.target.value)} onBlur={saveText} />
          <label>Description
            <textarea rows={5} value={desc} maxLength={4000} readOnly={!canEdit} placeholder={canEdit ? 'Ce qu’il faut faire, les liens utiles…' : 'Aucune description'} onChange={(e) => setDesc(e.target.value)} onBlur={saveText} />
          </label>
          {task && (total > 0 || canEdit) && (
            <section className="task-subs">
              <div className="task-subs-head"><h3>Sous-tâches</h3>{total > 0 && <span>{ok} sur {total}</span>}</div>
              {total > 0 && <div className="task-progress"><i style={{ width: `${(ok / total) * 100}%` }} /></div>}
              {task.subtasks.map((s) => (
                <div key={s.id} className="task-sub">
                  <label className={s.done ? 'done' : ''}>
                    <input type="checkbox" checked={s.done} disabled={!canEdit} onChange={() => void api(`/project-subtasks/${s.id}`, { method: 'PATCH', body: { done: !s.done } }).then(reload, fail)} />
                    <span className="no-i18n">{s.title}</span>
                  </label>
                  {canEdit && <button className="icon-btn" aria-label={`Supprimer la sous-tâche ${s.title}`} onClick={() => void api(`/project-subtasks/${s.id}`, { method: 'DELETE' }).then(reload, fail)}><Ic n="x" /></button>}
                </div>
              ))}
              {canEdit && (
                <div className="row">
                  <input className="grow" value={sub} maxLength={200} placeholder="Ajouter une sous-tâche" aria-label="Ajouter une sous-tâche" onChange={(e) => setSub(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void addSub()} />
                  <button className="icon-btn" aria-label="Ajouter" disabled={!sub.trim()} onClick={() => void addSub()}><Ic n="plus" /></button>
                </div>
              )}
            </section>
          )}
          {task?.source_channel_id && <button className="small task-source" onClick={() => { onClose(); goToMessage(task.source_channel_id!, task.source_message_id!); }}><Ic n="message" /> Voir le message d'origine</button>}
          {task && <p className="hint">Créée {task.author ? <>par <span className="no-i18n">{displayName(task.author)}</span> </> : ''}le {fmtDate(task.created_at)}.{task.due_date && task.assignees.length > 0 && ' Les responsables sont prévenus la veille de la date limite.'}</p>}
        </div>
        <div className="task-side">
          <label>Colonne
            <select value={v.column_id} disabled={!canEdit} onChange={(e) => { const c = Number(e.target.value); if (task) onMove(c); else setDraft({ ...draft, column_id: c }); }}>
              {columns.map((c) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <div className="field">
            <span className="field-label">Responsables</span>
            <div className="task-people">
              {v.assignees.map((a) => (
                <span key={a.id} className="task-person"><Avatar user={a} size={24} noFrame /><span className="no-i18n">{displayName(a)}</span>
                  {canEdit && <button className="icon-btn" aria-label={`Retirer ${displayName(a)}`} onClick={() => setPeople(v.assignees.filter((x) => x.id !== a.id))}><Ic n="x" /></button>}
                </span>
              ))}
              {canEdit && v.assignees.length < 10 && <button className="task-person add" aria-label="Ajouter un responsable" aria-expanded={picking} onClick={() => setPicking(!picking)}><Ic n="plus" /></button>}
              {!canEdit && !v.assignees.length && <span className="hint">Personne</span>}
            </div>
            {picking && <PeoplePicker serverId={serverId} exclude={v.assignees.map((a) => a.id)} onPick={(u) => { setPicking(false); setPeople([...v.assignees, u]); }} />}
          </div>
          <label>Date limite
            {/* Au clavier, chaque chiffre change la valeur : une tâche existante s'enregistre en quittant le champ. */}
            <input type="date" value={due} readOnly={!canEdit} disabled={!canEdit} min="2000-01-01" max="2100-12-31" onChange={(e) => (task ? setDue(e.target.value) : saveDue(e.target.value))} onBlur={() => task && saveDue(due)} />
          </label>
          <div className="field">
            <span className="field-label">Priorité</span>
            <div className="poll-pills task-prio">
              {PRIORITIES.map((l, i) => <button key={l} className={v.priority === i ? 'on' : ''} aria-pressed={v.priority === i} disabled={!canEdit} onClick={() => (task ? void patch({ priority: i }) : setDraft({ ...draft, priority: i }))}>{l}</button>)}
            </div>
          </div>
          {canDelete && task && (
            <button className="task-delete" onClick={async () => {
              if (!(await uiConfirm(`Supprimer la tâche « ${task.title} » ?`))) return;
              await api(`/project-tasks/${task.id}`, { method: 'DELETE' }).then(async () => { onClose(); await reload(); }, fail);
            }}><Ic n="trash" /> Supprimer la tâche</button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function PeoplePicker({ serverId, exclude, onPick }: { serverId: number; exclude: number[]; onPick: (u: any) => void }) {
  const members = useStore((s) => s.members[serverId]);
  const [q, setQ] = useState('');
  useEffect(() => { if (!members) void loadMembers(serverId).catch(() => {}); }, [serverId]); // eslint-disable-line react-hooks/exhaustive-deps
  const t = q.trim().toLowerCase();
  const list = (members ?? []).filter((m: any) => !m.bot && !exclude.includes(m.id) && `${m.username} ${m.display_name ?? ''} ${m.nickname ?? ''}`.toLowerCase().includes(t)).slice(0, 8);
  return (
    <div className="task-pick">
      <input autoFocus placeholder="Rechercher un membre" aria-label="Rechercher un membre" value={q} onChange={(e) => setQ(e.target.value)} />
      {list.map((m: any) => <button key={m.id} onClick={() => onPick(m)}><Avatar user={m} size={24} noFrame /> <span className="no-i18n">{displayName(m)}</span></button>)}
      {members && !list.length && <span className="hint">Aucun membre trouvé</span>}
    </div>
  );
}
