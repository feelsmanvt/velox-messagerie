// Dépenses partagées d'une conversation privée. Zouplin fait seulement le calcul.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { decryptPayload, encryptPayload } from '../lib/crypto';
import { uiConfirm } from '../lib/dialog';
import { balances, type Expense, readMoney, settle, type Settled, split, toCents } from '../lib/expenses';
import { loc } from '../lib/i18n';
import { channelInfo } from '../lib/send';
import { closeModal, displayName, getUser, openModal, S, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, Modal, Spinner } from './ui';

type Row = { id: number; author_id: number | null; v: Expense | Settled };
export const euros = (c: number) => (c / 100).toLocaleString(loc(), { style: 'currency', currency: 'EUR' });
const name = (id: number) => displayName(getUser(id));

async function add(channelId: number, money: Expense | Settled) {
  const content = await encryptPayload({ text: '', money }, channelInfo(channelId).recipients, channelId);
  await api(`/channels/${channelId}/expenses`, { body: { content } });
}

export function ExpensesView({ channelId, onClose }: { channelId: number; onClose: () => void }) {
  const me = useStore((s) => s.me)!;
  const pc = useStore((s) => s.privateChannels.find((c) => c.id === channelId));
  const [rows, setRows] = useState<Row[] | null>(null);
  const [lost, setLost] = useState(0);
  const load = async () => {
    try {
      const list = await api<any[]>(`/channels/${channelId}/expenses`);
      const read = await Promise.all(list.map(async (e): Promise<Row | null> => {
        const p = await decryptPayload(e.content, { author: e.author_id, channel: channelId }).catch(() => null);
        const v = p && readMoney(p.money, e.author_id);
        return v ? { id: e.id, author_id: e.author_id, v } : null;
      }));
      setLost(read.filter((r) => !r).length);
      setRows(read.filter((r) => !!r) as Row[]);
    } catch (e: any) { toast(e.message, 'error'); setRows([]); }
  };
  useEffect(() => {
    void load();
    const on = (e: Event) => { if ((e as CustomEvent).detail === channelId) void load(); };
    window.addEventListener('velox:expenses', on);
    return () => window.removeEventListener('velox:expenses', on);
  }, [channelId]);
  const { total, mine, plan, people } = useMemo(() => {
    const list = (rows ?? []).map((r) => r.v);
    const b = balances(list);
    const who = new Set(list.flatMap((x) => (x.t === 'expense' ? [x.payer, ...Object.keys(x.parts).map(Number)] : [])));
    return { total: list.reduce((n, x) => n + (x.t === 'expense' ? x.cents : 0), 0), mine: b.get(me.id) ?? 0, plan: settle(b), people: who.size };
  }, [rows, me.id]);
  const title = pc?.kind === 'group' ? pc.name || 'Groupe' : name(pc?.members.find((m: any) => m.id !== me.id)?.id ?? 0);
  const remove = async (r: Row) => {
    if (!(await uiConfirm(r.v.t === 'paid' ? 'Annuler ce remboursement ?' : `Supprimer « ${r.v.label} » ?`, { danger: true, ok: 'Supprimer' }))) return;
    await api(`/channels/${channelId}/expenses/${r.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
  };
  const paid = async (p: { from: number; to: number; cents: number }) => {
    if (!(await uiConfirm(`${name(p.from)} vous a donné ${euros(p.cents)} ?`, { ok: "C'est réglé" }))) return;
    await add(channelId, { t: 'paid', ...p }).catch((e) => toast(e.message, 'error'));
  };
  const parts = (e: Expense) => {
    const ids = Object.keys(e.parts).map(Number);
    if (ids.length === 1) return `pour ${ids[0] === me.id ? 'vous' : name(ids[0])}`;
    return ids.length === 2 ? `pour ${ids.map((i) => (i === me.id ? 'vous' : name(i))).join(' et ')}` : `pour ${ids.length} personnes`;
  };
  return (
    <div className="messages expenses">
      <div className="row"><button className="icon-btn" title="Revenir à la conversation" aria-label="Revenir à la conversation" onClick={onClose}><Ic n="back" /></button><h2>Dépenses</h2><small className="muted" translate="no">{title}</small></div>
      {!rows ? <Spinner /> : <>
        <div className="vx-two money-top">
          <div><b>{euros(total)}</b><small>{people > 1 ? `dépensés à ${people}` : 'dépensés'}</small></div>
          <div><b>{mine ? `${mine > 0 ? '+' : '−'} ${euros(Math.abs(mine))}` : euros(0)}</b><small>{mine > 0 ? 'on vous doit' : mine < 0 ? 'vous devez' : 'vous êtes quitte'}</small></div>
        </div>
        <div className="row money-head"><h4>Dépenses</h4><button className="primary" onClick={() => openModal('expenseNew', { channelId })}><Ic n="plus" /> Ajouter</button></div>
        {!rows.length && <p className="hint">Aucune dépense. Ajoutez ce que chaque personne a payé, Zouplin calcule qui doit combien.</p>}
        {rows.map((r) => (
          <div key={r.id} className="vx-line">
            <Ic n={r.v.t === 'paid' ? 'check' : 'coins'} />
            {r.v.t === 'paid'
              ? <span><b>Remboursement</b><small>{`${name(r.v.from)} a donné ${euros(r.v.cents)} à ${name(r.v.to)}`}</small></span>
              : <span><b translate="no">{r.v.label}</b><small>{r.v.payer === me.id ? 'Payé par vous' : `Payé par ${name(r.v.payer)}`} · {parts(r.v)}</small></span>}
            <b className="money">{euros(r.v.cents)}</b>
            {r.author_id === me.id && <button className="icon-btn" title="Supprimer" aria-label="Supprimer" onClick={() => void remove(r)}><Ic n="trash" /></button>}
          </div>
        ))}
        {lost > 0 && <p className="hint"><Ic n="lock" /> {lost > 1 ? `${lost} dépenses ajoutées avant votre arrivée ne sont pas lisibles : les totaux sont incomplets.` : 'Une dépense ajoutée avant votre arrivée n\'est pas lisible : les totaux sont incomplets.'}</p>}
        {plan.length > 0 && <h4>Pour être quittes</h4>}
        {plan.map((p) => (
          <div key={`${p.from}-${p.to}`} className="vx-line">
            <Avatar user={getUser(p.from)} size={30} />
            <span><b>{p.to === me.id ? `${name(p.from)} vous donne ${euros(p.cents)}` : p.from === me.id ? `Vous donnez ${euros(p.cents)} à ${name(p.to)}` : `${name(p.from)} donne ${euros(p.cents)} à ${name(p.to)}`}</b></span>
            {p.to === me.id ? <button onClick={() => void paid(p)}><Ic n="check" /> C'est réglé</button> : <span className="vx-tag">En attente</span>}
          </div>
        ))}
        <small className="hint">Zouplin fait seulement le calcul. Aucun argent ne passe par l'application.</small>
      </>}
    </div>
  );
}

export function ExpenseNew({ channelId }: { channelId: number }) {
  const me = S().me!;
  const members: any[] = S().privateChannels.find((c) => c.id === channelId)?.members ?? [];
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [payer, setPayer] = useState(me.id);
  const [on, setOn] = useState<number[]>(members.map((m) => m.id));
  const [equal, setEqual] = useState(true);
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const total = toCents(amount);
  const who = members.map((m) => m.id).filter((id) => on.includes(id));
  const shares: Record<string, number> = equal ? (total && who.length ? split(total, who) : {}) : Object.fromEntries(who.map((id) => [String(id), toCents(custom[id] ?? '') ?? 0]).filter(([, c]) => c));
  const sum = Object.values(shares).reduce((a, b) => a + b, 0);
  const left = (total ?? 0) - sum;
  const save = async () => {
    setBusy(true);
    try {
      await add(channelId, { t: 'expense', label: label.trim(), cents: total!, payer, parts: Object.fromEntries(Object.entries(shares).filter(([, c]) => c > 0)) });
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title="Nouvelle dépense" footer={<><button onClick={closeModal}>Annuler</button><button className="primary" disabled={busy || !label.trim() || !total || !sum || left !== 0} onClick={() => void save()}>Ajouter</button></>}>
      <div className="vx-two">
        <label>Pour quoi ?<input autoFocus maxLength={80} placeholder="Essence" value={label} onChange={(e) => setLabel(e.target.value)} /></label>
        <label>Montant en euros<input inputMode="decimal" placeholder="62,00" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      </div>
      <label>Payé par<select value={payer} onChange={(e) => setPayer(Number(e.target.value))}>{members.map((m) => <option key={m.id} value={m.id}>{m.id === me.id ? `${displayName(m)} (vous)` : displayName(m)}</option>)}</select></label>
      <div className="vx-tabs">
        <button className={equal ? 'active' : ''} onClick={() => setEqual(true)}>Parts égales</button>
        <button className={equal ? '' : 'active'} onClick={() => setEqual(false)}>Montants au choix</button>
      </div>
      <small className="muted">Partagé entre</small>
      <div className="vx-two share-who">
        {members.map((m) => equal ? (
          <button key={m.id} className={`vx-line ${on.includes(m.id) ? 'on' : ''}`} role="checkbox" aria-checked={on.includes(m.id)} onClick={() => setOn(on.includes(m.id) ? on.filter((x) => x !== m.id) : [...on, m.id])}>
            <Avatar user={m} size={28} /><span><b translate="no">{displayName(m)}</b><small>{shares[m.id] ? euros(shares[m.id]) : '—'}</small></span>{on.includes(m.id) && <Ic n="check" />}
          </button>
        ) : (
          <label key={m.id} className="vx-line"><Avatar user={m} size={28} /><span><b translate="no">{displayName(m)}</b></span><input inputMode="decimal" placeholder="0,00" aria-label={`Part de ${displayName(m)}`} value={custom[m.id] ?? ''} onChange={(e) => { setCustom({ ...custom, [m.id]: e.target.value }); if (!on.includes(m.id)) setOn([...on, m.id]); }} /></label>
        ))}
      </div>
      {!equal && !!total && left !== 0 && <small className="hint">{left > 0 ? `Il reste ${euros(left)} à répartir` : `${euros(-left)} de trop`}</small>}
    </Modal>
  );
}
