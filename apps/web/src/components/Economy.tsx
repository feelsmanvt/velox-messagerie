// Bot Économie : réglages et boutique (côté équipe), pièces, achats et jeux (côté membres).
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { displayName, toast, useStore } from '../lib/store';
import { Ic } from './Icon';
import { Avatar, fmtTime, Modal, Spinner, Toggle } from './ui';
import { loc } from '../lib/i18n';

const fail = (e: any) => toast(e.message, 'error');
const n = (x: number) => x.toLocaleString(loc());

export function EconomyTab({ serverId }: { serverId: number }) {
  const [bot, setBot] = useState<any>(null);
  const [d, setD] = useState<any>(null);
  const [item, setItem] = useState({ role_id: 0, price: 500, days: 0, note: '' });
  const roles = (useStore((s) => s.servers[serverId]?.roles) ?? []).filter((r: any) => !r.is_default) as any[];
  const loadShop = useCallback(() => void api(`/servers/${serverId}/economy`).then(setD, () => setD(null)), [serverId]);
  useEffect(() => void api(`/servers/${serverId}/bots`).then((b) => { setBot(b.economy ?? { enabled: false, config: {} }); if (b.economy?.enabled) loadShop(); }, fail), [serverId, loadShop]);
  if (!bot) return <Spinner />;
  const c = { name: 'Pièces', daily: 50, earn: true, earn_amount: 20, games: false, max_bet: 0, max_loss: 0, ...bot.config };
  const save = async (next: any) => { const old = bot; setBot(next); await api(`/servers/${serverId}/bots/economy`, { method: 'PUT', body: next }).then(() => { if (next.enabled) loadShop(); }, (e: any) => { setBot(old); fail(e); }); };
  const set = (p: any) => void save({ ...bot, config: { ...c, ...p } });
  const num = (k: string, l: string, zero = '') => <label>{l}<input type="number" min={0} key={c[k]} defaultValue={c[k] || (zero ? '' : 0)} placeholder={zero} onBlur={(e) => Number(e.target.value) !== c[k] && set({ [k]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></label>;
  const add = () => void api(`/servers/${serverId}/economy/items`, { body: { ...item, days: item.days || null } }).then(() => { setItem({ role_id: 0, price: 500, days: 0, note: '' }); loadShop(); }, fail);
  return (
    <div className="col">
      <h3>Économie</h3>
      <Toggle checked={bot.enabled} onChange={(enabled) => void save({ ...bot, enabled, config: c })} label="Activer le bot Économie" hint="Une monnaie fictive, seulement dans ce serveur." />
      {bot.enabled && <>
        <div className="vx-two"><label>Nom de la monnaie<input maxLength={24} key={c.name} defaultValue={c.name} onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && set({ name: e.target.value })} /></label>{num('daily', 'Récompense par jour')}</div>
        <Toggle checked={c.earn} onChange={(earn) => set({ earn })} label="Gagner avec les quiz et les jeux" hint="Parties finies à plusieurs dans un vocal, 5 par jour au maximum." />
        {c.earn && num('earn_amount', 'Gain par partie')}
        <Toggle checked={c.games} onChange={(games) => set({ games })} label="Jeux de hasard" hint="Pile ou face et roue, avec une mise." />
        {c.games && <div className="vx-two">{num('max_bet', 'Mise maximum', 'Sans limite')}{num('max_loss', 'Perte maximum par jour', 'Sans limite')}</div>}
        <b>Boutique de rôles</b>
        {d?.items.map((i: any) => <div key={i.id} className="vx-line"><Ic n="shield" /><span><b className="no-i18n">{i.name}</b><small>{i.days ? `${i.days} jours` : 'Sans limite de durée'}{i.note && ` · ${i.note}`}</small></span><b>{n(i.price)}</b><button className="icon-btn danger" aria-label={`Retirer ${i.name}`} onClick={async () => { if (await uiConfirm(`Retirer « ${i.name} » de la boutique ? Les membres qui l'ont le gardent.`)) void api(`/servers/${serverId}/economy/items/${i.id}`, { method: 'DELETE' }).then(loadShop, fail); }}><Ic n="trash" /></button></div>)}
        <div className="auto-test"><div className="vx-two"><label>Rôle<select value={item.role_id} onChange={(e) => setItem({ ...item, role_id: Number(e.target.value) })}><option value={0}>Choisir un rôle</option>{roles.map((r) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}</select></label><label>Prix<input type="number" min={1} value={item.price} onChange={(e) => setItem({ ...item, price: Math.floor(Number(e.target.value)) })} /></label></div>
          <div className="vx-two"><label>Durée<select value={item.days} onChange={(e) => setItem({ ...item, days: Number(e.target.value) })}>{[[0, 'Sans limite'], [1, '1 jour'], [7, '7 jours'], [30, '30 jours'], [90, '90 jours'], [365, '1 an']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label><label>Description<input maxLength={120} value={item.note} onChange={(e) => setItem({ ...item, note: e.target.value })} /></label></div>
          <button className="primary" disabled={!item.role_id || item.price < 1} onClick={add}><Ic n="plus" /> Mettre en vente</button></div>
        <small className="hint">Les pièces ne s'achètent pas et ne valent pas d'argent. Un rôle avec des droits d'équipe ne peut pas être vendu.</small>
      </>}
    </div>
  );
}

export function EconomyShop({ serverId }: { serverId: number }) {
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [bet, setBet] = useState(10);
  const [last, setLast] = useState<any>(null);
  const load = useCallback(() => void api(`/servers/${serverId}/economy`).then(setD, fail), [serverId]);
  useEffect(load, [load]);
  if (!d) return <Modal title="Boutique et jeux"><Spinner /></Modal>;
  const c = d.config;
  const go = async (path: string, body: any, then: (r: any) => void) => { setBusy(true); await api(`/servers/${serverId}/economy/${path}`, { body }).then((r) => { then(r); load(); }, fail); setBusy(false); };
  const play = (game: string, side = '') => void go('play', { game, bet, side }, (r) => setLast({ ...r, game }));
  const max = Math.min(d.balance, c.max_bet || Infinity);
  return (
    <Modal title="Boutique et jeux du serveur" wide>
      <div className="inv-tiles eco-top"><div><b>{n(d.balance)}</b><small>vos {c.name}</small></div><div><b>{d.claimed ? 'Reçue' : n(c.daily)}</b><small>{d.claimed ? 'revenez demain' : "à récupérer aujourd'hui"}</small></div><div><b>{d.rank}{d.rank === 1 ? 'er' : 'e'}</b><small>sur {n(d.members)} membres</small></div></div>
      <div className="row"><b className="grow">Boutique</b>{!d.claimed && c.daily > 0 && <button className="primary" disabled={busy} onClick={() => void go('daily', {}, (r) => toast(`${n(r.won)} ${c.name} reçues`))}><Ic n="gift" /> Récupérer {n(c.daily)}</button>}</div>
      {!d.items.length && <p className="hint">La boutique est vide pour le moment.</p>}
      {d.items.map((i: any) => <div key={i.id} className="vx-line"><Ic n="shield" /><span><b className="no-i18n" style={{ color: i.color || undefined }}>{i.name}</b><small>{i.note && `${i.note} · `}{i.days ? `Pendant ${i.days} jours` : 'Sans limite de durée'}</small></span><b>{n(i.price)}</b>
        <button className={i.owned || d.balance < i.price ? 'small' : 'small primary'} disabled={busy || i.owned || d.balance < i.price} onClick={async () => { if (await uiConfirm(`Acheter le rôle « ${i.name} » pour ${n(i.price)} ${c.name} ?`, { ok: 'Acheter' })) void go(`items/${i.id}/buy`, {}, () => toast('Rôle obtenu')); }}>{i.owned ? 'Obtenu' : 'Acheter'}</button></div>)}
      {c.games && <><b>Jeux de hasard</b>
        <label>Mise{c.max_bet > 0 && ` (${n(c.max_bet)} au maximum)`}<input type="number" min={1} max={c.max_bet || undefined} value={bet} onChange={(e) => setBet(Math.max(0, Math.floor(Number(e.target.value))))} /></label>
        <div className="vx-two"><div className="vx-line"><Ic n="coins" /><span><b>Pile ou face</b><small>Le double, ou rien</small></span><button className="small" disabled={busy || bet < 1 || bet > max} onClick={() => play('flip', 'pile')}>Pile</button><button className="small" disabled={busy || bet < 1 || bet > max} onClick={() => play('flip', 'face')}>Face</button></div>
          <div className="vx-line"><Ic n="loader" /><span><b>Roue</b><small>{d.wheel_at ? `Prochain tour : ${fmtTime(d.wheel_at)}` : 'De 0 à 3 fois la mise, une fois par heure'}</small></span><button className="small" disabled={busy || !!d.wheel_at || bet < 1 || bet > max} onClick={() => play('wheel')}>Tourner</button></div></div>
        {last && <p className="eco-result" role="status">{last.game === 'flip' ? `C'est ${last.result}. ` : `La roue s'arrête sur ${String(d.wheel[last.result]).replace('.', ',')} fois la mise. `}{last.delta > 0 ? `Vous gagnez ${n(last.delta)}.` : last.delta < 0 ? `Vous perdez ${n(-last.delta)}.` : 'Vous récupérez votre mise.'}</p>}
        {c.max_loss > 0 && <small className="hint">Pertes aujourd'hui : {n(d.lost)} sur {n(c.max_loss)} au maximum.</small>}</>}
      {d.top.length > 0 && <><b>Classement</b>{d.top.map((x: any, i: number) => <div key={x.user.id} className="vx-line"><span className="eco-rank">{i + 1}</span><Avatar user={x.user} size={26} /><span><b translate="no">{displayName(x.user)}</b></span><b>{n(x.balance)}</b></div>)}</>}
      <small className="hint">Monnaie fictive, propre à ce serveur. Elle ne s'achète pas et ne vaut pas d'argent.</small>
    </Modal>
  );
}
