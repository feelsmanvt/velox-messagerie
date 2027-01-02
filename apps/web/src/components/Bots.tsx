// Bots intégrés : configuration (onglet « Bots » des paramètres du serveur), carte de giveaway,
import { MinecraftCard } from './Minecraft';
import { DisputeCard } from './Tournaments';
import { RepliesSettings } from './Automations';
import { uiConfirm } from '../lib/dialog';
// carte d'ouverture de ticket, classement des niveaux et création de giveaway.
import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { currentLang, loc } from '../lib/i18n';
import { cacheUsers, closeModal, displayName, getUser, hasPerm, navigate, openModal, PERMS, S, toast, useStore } from '../lib/store';
import { DailyCard } from './Daily';
import { Ic } from './Icon';
import { EmojiPicker } from './Pickers';
import { renderMarkdown } from '../lib/markdown';
import { Avatar, Empty, Modal, Toggle, StatusEmoji } from './ui';
import { ServerApps } from './Features';
import { GithubSettings } from './Github';
import { BirthdayCard, BirthdaysSettings } from './Social';
import { AppealCard, AppealsSettings, QuarantineSettings } from './Moderation';
import { CountersCard, CountingCard, HonorCard, HonorSettings, RaidCard, RaidSettings, RaidStopCard } from './BotCards';

type BotState = { enabled: boolean; config: any };

// ------------------------------------------------------------------ Onglet de configuration

export function BotsTab({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const [bots, setBots] = useState<Record<string, BotState> | null>(null);
  useEffect(() => {
    api<Record<string, BotState>>(`/servers/${serverId}/bots`).then(setBots).catch((e) => toast(e.message, 'error'));
  }, [serverId]);
  if (!bots || !sp) return <Empty icon={<Ic n="bot" />} title="Chargement…" />;
  const save = async (bot: string, next: BotState) => {
    setBots({ ...bots, [bot]: next });
    try {
      await api(`/servers/${serverId}/bots/${bot}`, { method: 'PUT', body: next });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const textChannels = (sp.channels ?? []).filter((c: any) => c.kind !== 'voice' && !c.ticket_owner);
  const roles = (sp.roles ?? []).filter((r: any) => !r.is_default);
  const xp = bots.xp;
  const tk = bots.tickets;
  const tkRoles: number[] = (tk.config.staff_roles ?? []).filter((id: number) => roles.some((r: any) => r.id === id));
  const gw = bots.giveaway;
  const at = bots.autothread ?? { enabled: false, config: {} };
  const rr = bots.roles ?? { enabled: false, config: {} };
  const bt = bots.boost ?? { enabled: false, config: {} };
  const gr = bots.grades ?? { enabled: false, config: {} };
  const ar = bots.autorole ?? { enabled: false, config: {} };
  // Échelle des grades : toujours rangée selon l'ordre des rôles du serveur (du plus bas au plus haut).
  const byPos = (ids: number[]) => ids.filter((id) => roles.some((r: any) => r.id === id))
    .sort((a, b) => (roles.find((r: any) => r.id === a)?.position ?? 0) - (roles.find((r: any) => r.id === b)?.position ?? 0));
  const ladder: number[] = byPos(gr.config.ladder ?? []);
  const roleOf = (id: number) => roles.find((r: any) => r.id === id);
  const boostChannels = textChannels.filter((c: any) => c.kind === 'text' || c.kind === 'announcement');
  const atChannels: number[] = at.config.channels ?? [];
  const threadable = textChannels.filter((c: any) => c.kind === 'text' || c.kind === 'announcement');
  const rewards: { level: number; role_id: number }[] = xp.config.rewards ?? [];
  return (
    <div className="bots-tab">
      <p className="muted">Des bots prêts à l'emploi, gérés par Zouplin : activez ceux dont votre serveur a besoin.</p>

      {hasPerm(serverId, PERMS.ADMINISTRATOR) && (
        <section className="bot-card">
          <header><Ic n="download" /><div><b>Import depuis Discord</b><small>Le bot Zouplin recopie un serveur Discord : rôles, catégories, salons, permissions, emojis, stickers, sons, icône et bannière ; les forums reçoivent les fils automatiques. Commande : /importdiscord ID</small></div>
            <button onClick={() => openModal('discordImport', { serverId })}>Importer</button></header>
        </section>
      )}

      <section className="bot-card">
        <header><Ic n="trophy" /><div><b>Niveaux</b><small>Les membres gagnent de l'XP en discutant et montent de niveau. Commandes : /rank, /top</small></div>
          <Toggle checked={xp.enabled} onChange={(v) => void save('xp', { ...xp, enabled: v })} label="" /></header>
        {xp.enabled && (
          <div className="bot-body">
            <Toggle checked={xp.config.announce !== false} onChange={(v) => void save('xp', { ...xp, config: { ...xp.config, announce: v } })} label="Annoncer les passages de niveau" />
            <label>Salon des annonces
              <select value={xp.config.channel_id ?? ''} onChange={(e) => void save('xp', { ...xp, config: { ...xp.config, channel_id: e.target.value ? Number(e.target.value) : undefined } })}>
                <option value="">Le salon où le membre a écrit</option>
                {textChannels.map((c: any) => <option translate="no" key={c.id} value={c.id}>#{c.name}</option>)}
              </select>
            </label>
            <label>Délai entre deux gains d'XP
              <select value={xp.config.cooldown ?? 60} onChange={(e) => void save('xp', { ...xp, config: { ...xp.config, cooldown: Number(e.target.value) } })}>
                <option value={0}>Aucun</option><option value={30}>30 secondes</option><option value={60}>1 minute</option><option value={300}>5 minutes</option>
              </select>
            </label>
            <div className="bot-sub">Rôles de récompense</div>
            {rewards.map((r, i) => (
              <div className="row" key={i}>
                <span>Niveau</span>
                <input type="number" min={1} max={500} value={r.level} style={{ width: 80 }}
                  onChange={(e) => void save('xp', { ...xp, config: { ...xp.config, rewards: rewards.map((x, j) => (j === i ? { ...x, level: Number(e.target.value) } : x)) } })} />
                <select value={r.role_id} onChange={(e) => void save('xp', { ...xp, config: { ...xp.config, rewards: rewards.map((x, j) => (j === i ? { ...x, role_id: Number(e.target.value) } : x)) } })}>
                  {roles.map((ro: any) => <option translate="no" key={ro.id} value={ro.id}>{ro.name}</option>)}
                </select>
                <button className="icon-btn" onClick={() => void save('xp', { ...xp, config: { ...xp.config, rewards: rewards.filter((_, j) => j !== i) } })}><Ic n="x" /></button>
              </div>
            ))}
            {roles.length > 0 && <button onClick={() => void save('xp', { ...xp, config: { ...xp.config, rewards: [...rewards, { level: 5, role_id: roles[0].id }] } })}><Ic n="plus" /> Ajouter une récompense</button>}
            <button onClick={() => openModal('levels', { serverId })}><Ic n="trophy" /> Voir le classement</button>
          </div>
        )}
      </section>

      <section className="bot-card">
        <header><Ic n="ticket" /><div><b>Tickets</b><small>Un membre ouvre un salon privé, visible seulement par lui, le créateur du serveur et les rôles choisis ci-dessous. Commande : /ticket</small></div>
          <Toggle checked={tk.enabled} onChange={(v) => void save('tickets', { ...tk, enabled: v })} label="" /></header>
        {tk.enabled && (
          <div className="bot-body">
            <div className="bot-sub">Rôles qui voient les tickets</div>
            <div className="role-chips">
              {tkRoles.map((rid) => {
                const ro = roles.find((x: any) => x.id === rid);
                return (
                  <span key={rid} className="role-chip">
                    <span className="role-dot" style={{ background: ro?.color || 'var(--muted)' }} />
                    {ro ? <span translate="no">{ro.name}</span> : 'Rôle supprimé'}
                    <button className="icon-btn" title="Retirer" onClick={() => void save('tickets', { ...tk, config: { ...tk.config, staff_roles: tkRoles.filter((x) => x !== rid) } })}><Ic n="x" /></button>
                  </span>
                );
              })}
              {roles.some((ro: any) => !tkRoles.includes(ro.id)) && tkRoles.length < 10 && (
                <select value="" onChange={(e) => e.target.value && void save('tickets', { ...tk, config: { ...tk.config, staff_roles: [...tkRoles, Number(e.target.value)] } })}>
                  <option value="">Ajouter un rôle…</option>
                  {roles.filter((ro: any) => !tkRoles.includes(ro.id)).map((ro: any) => <option translate="no" key={ro.id} value={ro.id}>{ro.name}</option>)}
                </select>
              )}
            </div>
            <small className="muted"><Ic n="lock" /> Seuls l'auteur du ticket, le créateur du serveur et les membres de ces rôles peuvent voir un ticket, y répondre, le fermer et lire son transcript.{tkRoles.length === 0 ? ' Aucun rôle choisi : seul le créateur du serveur voit les tickets.' : ''}</small>
            <label>Catégorie des tickets
              <select value={tk.config.category_id ?? ''} onChange={(e) => void save('tickets', { ...tk, config: { ...tk.config, category_id: e.target.value ? Number(e.target.value) : undefined } })}>
                <option value="">Sans catégorie</option>
                {(sp.categories ?? []).map((c: any) => <option translate="no" key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label>Salon des transcripts
              <select value={tk.config.transcript_channel_id ?? ''} onChange={(e) => void save('tickets', { ...tk, config: { ...tk.config, transcript_channel_id: e.target.value ? Number(e.target.value) : undefined } })}>
                <option value="">Aucun (pas de transcript publié)</option>
                {textChannels.map((c: any) => <option translate="no" key={c.id} value={c.id}>#{c.name}</option>)}
              </select>
            </label>
            <small className="muted">À la fermeture d'un ticket, toute la conversation est enregistrée et publiée dans ce salon. Seuls l'auteur du ticket, le créateur du serveur et les rôles choisis peuvent l'ouvrir.</small>
            <small className="muted">Un bouton « Ouvrir un ticket » apparaît dans le menu du serveur.</small>
          </div>
        )}
      </section>

      <section className="bot-card">
        <header><Ic n="gift" /><div><b>Giveaway</b><small>Concours avec lot, nombre de gagnants et durée. Tirage au sort automatique. Commande : /giveaway</small></div>
          <Toggle checked={gw.enabled} onChange={(v) => void save('giveaway', { ...gw, enabled: v })} label="" /></header>
        {gw.enabled && (
          <div className="bot-body">
            <button className="primary" onClick={() => openModal('giveaway', { serverId })}><Ic n="gift" /> Lancer un giveaway</button>
          </div>
        )}
      </section>

      <section className="bot-card">
        <header><Ic n="thread" /><div><b>Fils automatiques</b><small>Chaque message des salons choisis ouvre son propre fil de discussion, nommé d'après le début du message.</small></div>
          <Toggle checked={at.enabled} onChange={(v) => void save('autothread', { ...at, enabled: v })} label="" /></header>
        {at.enabled && (
          <div className="bot-body">
            <ChannelPicker channels={threadable} categories={sp.categories ?? []} selected={atChannels}
              onAdd={(id) => void save('autothread', { ...at, config: { ...at.config, channels: [...atChannels, id] } })} />
            <div className="bot-sub">Salons avec fils automatiques ({atChannels.filter((id) => threadable.some((c: any) => c.id === id)).length})</div>
            <div className="chan-picked">
              {atChannels.map((id) => {
                const c: any = threadable.find((x: any) => x.id === id);
                if (!c) return null;
                const cat = (sp.categories ?? []).find((k: any) => k.id === c.category_id);
                return (
                  <div key={id} className="chan-picked-row">
                    <span className="chan-picked-name" translate="no">{c.emoji ? <><StatusEmoji value={c.emoji} /> </> : '# '}{c.name}</span>
                    {cat && <small translate="no" className="muted">{cat.name}</small>}
                    <button className="icon-btn" title="Ne plus créer de fils dans ce salon"
                      onClick={() => void save('autothread', { ...at, config: { ...at.config, channels: atChannels.filter((x) => x !== id) } })}><Ic n="x" /></button>
                  </div>
                );
              })}
            </div>
            {!atChannels.length && <small className="muted">Aucun salon pour l'instant : ajoutez-en un avec la recherche ci-dessus.</small>}
          </div>
        )}
      </section>

      <section className="bot-card">
        <header><Ic n="smile" /><div><b>Rôles par réaction</b><small>Publiez un menu : les membres réagissent avec un emoji pour obtenir le rôle associé, et retirent la réaction pour le perdre.</small></div>
          <Toggle checked={rr.enabled} onChange={(v) => void save('roles', { ...rr, enabled: v })} label="" /></header>
        {rr.enabled && (
          <div className="bot-body">
            <button className="primary" onClick={() => openModal('roleMenu', { serverId })}><Ic n="plus" /> Créer un menu de rôles</button>
            <small className="muted">{(rr.config.menus ?? []).length} menu(s) publié(s). Les rôles avec des permissions de modération ne peuvent pas être distribués.</small>
          </div>
        )}
      </section>

      <section className="bot-card">
        <header><Ic n="medal" /><div><b>Grades</b><small>Une échelle de rôles (par exemple Modérateur test → Modérateur → Administrateur). Commandes : /rankup @pseudo [durée] et /derank @pseudo [durée], réservées à la permission Gérer les rôles.</small></div>
          <Toggle checked={gr.enabled} onChange={(v) => void save('grades', { ...gr, enabled: v })} label="" /></header>
        {gr.enabled && (
          <div className="bot-body">
            <div className="bot-sub">Échelle des grades (du plus bas au plus haut)</div>
            {ladder.length > 0 && (
              <div className="grade-ladder">
                {ladder.map((rid, i) => {
                  const ro = roleOf(rid);
                  return (
                    <span key={rid} className="grade-step">
                      {i > 0 && <Ic n="right" />}
                      <span className="role-chip">
                        <span className="role-dot" style={{ background: ro?.color || 'var(--muted)' }} />
                        <span translate="no">{ro?.icon ? `${ro.icon} ` : ''}{ro?.name}</span>
                        <button className="icon-btn" title="Retirer de l'échelle" onClick={() => void save('grades', { ...gr, config: { ...gr.config, ladder: ladder.filter((x) => x !== rid) } })}><Ic n="x" /></button>
                      </span>
                    </span>
                  );
                })}
              </div>
            )}
            {roles.some((ro: any) => !ladder.includes(ro.id)) && ladder.length < 15 && (
              <select value="" onChange={(e) => e.target.value && void save('grades', { ...gr, config: { ...gr.config, ladder: byPos([...ladder, Number(e.target.value)]) } })}>
                <option value="">Ajouter un grade…</option>
                {roles.filter((ro: any) => !ladder.includes(ro.id)).sort((a: any, b: any) => b.position - a.position).map((ro: any) => <option translate="no" key={ro.id} value={ro.id}>{ro.name}</option>)}
              </select>
            )}
            {ladder.length < 2 && <small className="muted">Choisissez au moins deux grades.</small>}
            <small className="muted">Les grades suivent l'ordre des rôles du serveur (onglet Rôles). <b>/rankup @pseudo</b> fait monter d'un grade, <b>/derank @pseudo</b> fait descendre d'un grade. Ajoutez une durée pour un grade temporaire : <b>1j</b> ou <b>1d</b>, <b>12h</b>, <b>30m</b>, <b>1sem</b> ou <b>1w</b> ; à la fin, le membre retrouve son grade d'avant. Une raison peut suivre : <b>/rankup @Léa 7j période d'essai</b>.</small>
          </div>
        )}
      </section>

      <section className="bot-card">
        <header><Ic n="userPlus" /><div><b>Rôle d'arrivée</b><small>Chaque nouveau membre reçoit automatiquement ce rôle. Si le serveur a un règlement, le rôle est donné une fois le règlement accepté.</small></div>
          <Toggle checked={ar.enabled} onChange={(v) => void save('autorole', { ...ar, enabled: v })} label="" /></header>
        {ar.enabled && (
          <div className="bot-body">
            <label>Rôle donné à l'arrivée
              <select value={ar.config.role_id ?? ''} onChange={(e) => void save('autorole', { ...ar, config: { ...ar.config, role_id: e.target.value ? Number(e.target.value) : undefined } })}>
                <option value="">Choisir un rôle…</option>
                {roles.slice().sort((a: any, b: any) => b.position - a.position).map((ro: any) => <option translate="no" key={ro.id} value={ro.id}>{ro.name}</option>)}
              </select>
            </label>
            {ar.config.role_id && (
              <button onClick={async () => {
                if (!(await uiConfirm(`Donner le rôle « ${roleOf(ar.config.role_id)?.name ?? ''} » à tous les membres actuels qui ne l'ont pas ?`))) return;
                try {
                  const r: any = await api(`/servers/${serverId}/autorole/apply`, { body: {} });
                  toast(`${r.added} membre(s) ont reçu le rôle`);
                } catch (e: any) {
                  toast(e.message, 'error');
                }
              }}><Ic n="users" /> Donner aussi aux membres actuels</button>
            )}
            <small className="muted">Le rôle doit être placé sous le vôtre et ne donner aucune permission de modération. Avec un règlement (Paramètres du serveur → Vue d'ensemble), seuls les membres qui l'ont accepté reçoivent le rôle, y compris avec « Donner aussi aux membres actuels ».</small>
          </div>
        )}
      </section>

      <section className="bot-card">
        <header><Ic n="rocket" /><div><b>Remerciements de boost</b><small>Quand un membre place un boost sur le serveur, un message de remerciement est publié dans le salon choisi.</small></div>
          <Toggle checked={bt.enabled} onChange={(v) => void save('boost', { ...bt, enabled: v })} label="" /></header>
        {bt.enabled && (
          <div className="bot-body">
            <label>Salon des remerciements
              <select value={bt.config.channel_id ?? ''} onChange={(e) => void save('boost', { ...bt, config: { ...bt.config, channel_id: e.target.value ? Number(e.target.value) : undefined } })}>
                <option value="">Choisir un salon…</option>
                {boostChannels.map((c: any) => <option translate="no" key={c.id} value={c.id}>#{c.name}</option>)}
              </select>
            </label>
            {!bt.config.channel_id && <small className="muted">Choisissez un salon pour activer les remerciements.</small>}
            <BoostMessage value={bt.config.message ?? ''} onSave={(message) => void save('boost', { ...bt, config: { ...bt.config, message: message || undefined } })} />
            <small className="muted">Variables : {'{user}'} (mention du membre), {'{server}'} (nom du serveur), {'{boosts}'} (nombre de boosts). Un seul remerciement par membre toutes les 10 minutes.</small>
          </div>
        )}
      </section>

      <AutoModCard state={bots.automod ?? { enabled: false, config: {} }} channels={boostChannels} roles={roles} onSave={(next) => void save('automod', next)} />
      <RaidSettings serverId={serverId} state={bots.raid ?? { enabled: false, config: {} }} channels={boostChannels} roles={roles} onSave={(next) => save('raid', next)} />
      <QuarantineSettings serverId={serverId} state={bots.quarantine ?? { enabled: false, config: {} }} channels={boostChannels} onSave={(next) => save('quarantine', next)} />
      <BirthdaysSettings state={bots.birthdays ?? { enabled: false, config: {} }} channels={boostChannels} onSave={(next) => save('birthdays', next)} />
      <RepliesSettings state={bots.replies ?? { enabled: false, config: {} }} channels={boostChannels} onSave={(next) => save('replies', next)} />
      <AppealsSettings state={bots.appeals ?? { enabled: false, config: {} }} channels={boostChannels} onSave={(next) => save('appeals', next)} />
      <HonorSettings state={bots.honor ?? { enabled: false, config: {} }} channels={boostChannels} roles={roles} onSave={(next) => save('honor', next)} />
      <CountersCard serverId={serverId} state={bots.counters ?? { enabled: false, config: {} }} onSave={(next) => save('counters', next)} />
      <CountingCard serverId={serverId} state={bots.counting ?? { enabled: false, config: {} }} channels={boostChannels} onSave={(next) => save('counting', next)} />
      <GithubSettings serverId={serverId} state={bots.github ?? { enabled: false, config: {} }} onSave={(next) => void save('github', next)} />
      <MinecraftCard serverId={serverId} />
      <ServerApps serverId={serverId} />
    </div>
  );
}

/// Choix d'un salon : barre de recherche et liste des salons pas encore choisis (avec leur catégorie).
function ChannelPicker({ channels, categories, selected, onAdd }: { channels: any[]; categories: any[]; selected: number[]; onAdd: (id: number) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const norm = (x: string) => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const catName = (c: any) => categories.find((k: any) => k.id === c.category_id)?.name ?? '';
  const list = channels
    .filter((c: any) => !selected.includes(c.id))
    .filter((c: any) => !q.trim() || norm(c.name).includes(norm(q.trim())) || norm(catName(c)).includes(norm(q.trim())));
  return (
    <div className="chan-picker">
      <div className="chan-picker-search">
        <Ic n="search" />
        <input placeholder="Ajouter un salon : tapez pour rechercher…" value={q} onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && list[0]) { onAdd(list[0].id); setQ(''); } if (e.key === 'Escape') setOpen(false); }} />
      </div>
      {open && (
        <div className="chan-picker-list">
          {list.length === 0 ? <small className="muted">{channels.length === selected.length ? 'Tous les salons sont déjà choisis.' : 'Aucun salon ne correspond.'}</small> : list.slice(0, 50).map((c: any) => (
            <button key={c.id} onMouseDown={(e) => e.preventDefault()} onClick={() => { onAdd(c.id); setQ(''); }}>
              <span>{c.emoji ? <><StatusEmoji value={c.emoji} /> </> : '# '}{c.name}</span>
              {catName(c) && <small className="muted">{catName(c)}</small>}
              <Ic n="plus" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const BOOST_THANKS_DEFAULT = "🚀 Merci {user} d'avoir boosté **{server}** ! Le serveur compte maintenant **{boosts} boosts**.";

/// Message du bot de remerciement : enregistré quand on quitte le champ (pas à chaque touche).
function BoostMessage({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <label>Message
      <textarea rows={3} maxLength={500} placeholder={BOOST_THANKS_DEFAULT} value={text}
        onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== value && onSave(text.trim())} />
    </label>
  );
}

// ------------------------------------------------------------------ Création d'un giveaway

export function GiveawayModal({ serverId, channelId }: { serverId: number; channelId?: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const chans = (sp?.channels ?? []).filter((c: any) => (c.kind === 'text' || c.kind === 'announcement') && !c.ticket_owner);
  const [prize, setPrize] = useState('');
  const [winners, setWinners] = useState(1);
  const [amount, setAmount] = useState(1);
  const [unit, setUnit] = useState(86400);
  const [channel, setChannel] = useState<number>(channelId ?? chans[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      await api(`/servers/${serverId}/giveaways`, { body: { channel_id: channel, prize, winners, duration_secs: Math.round(amount * unit) } });
      closeModal();
      navigate({ view: 'server', serverId, channelId: channel });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Lancer un giveaway">
      <label>Lot à gagner<input autoFocus maxLength={200} placeholder="Ex. : un abonnement d'un mois" value={prize} onChange={(e) => setPrize(e.target.value)} /></label>
      <label>Nombre de gagnants<input type="number" min={1} max={50} value={winners} onChange={(e) => setWinners(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} /></label>
      <label>Durée
        <div className="row">
          <input type="number" min={1} max={999} value={amount} style={{ width: 90 }} onChange={(e) => setAmount(Math.max(1, Number(e.target.value) || 1))} />
          <select value={unit} onChange={(e) => setUnit(Number(e.target.value))}>
            <option value={60}>minute(s)</option><option value={3600}>heure(s)</option><option value={86400}>jour(s)</option><option value={604800}>semaine(s)</option>
          </select>
        </div>
      </label>
      <label>Salon
        <select value={channel} onChange={(e) => setChannel(Number(e.target.value))}>
          {chans.map((c: any) => <option translate="no" key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
      </label>
      <button className="primary full" disabled={busy || !prize.trim() || !channel} onClick={() => void create()}><Ic n="gift" /> Publier le giveaway</button>
    </Modal>
  );
}

// ------------------------------------------------------------------ Carte de giveaway (dans le salon)

const giveawayListeners = new Set<(d: any) => void>();
/** Appelé par la passerelle sur GIVEAWAY_UPDATE. */
export function onGiveawayUpdate(d: any) {
  giveawayListeners.forEach((f) => f(d));
}

function left(ms: number) {
  if (ms <= 0) return '0 s';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d} j ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${s % 60} s`;
  return `${s} s`;
}

export function GiveawayCard({ id }: { id: number }) {
  const [g, setG] = useState<any>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const load = () => api(`/giveaways/${id}`).then(setG).catch(() => setG(false));
  useEffect(() => {
    void load();
    const f = (d: any) => d.id === id && void load();
    giveawayListeners.add(f);
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      giveawayListeners.delete(f);
      clearInterval(t);
    };
  }, [id]);
  if (g === false) return <div className="giveaway-card ended"><Ic n="gift" /> Giveaway supprimé</div>;
  if (!g) return <div className="giveaway-card loading" />;
  const ends = new Date(g.ends_at).getTime();
  const canManage = g.host_id === S().me?.id || hasPerm(g.server_id, PERMS.MANAGE_EVENTS) || hasPerm(g.server_id, PERMS.MANAGE_SERVER);
  const act = async (path: string) => {
    setBusy(true);
    try {
      setG(await api(`/giveaways/${id}/${path}`, { body: {} }));
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const host = g.host_id ? getUser(g.host_id) : null;
  return (
    <div className={'giveaway-card' + (g.ended ? ' ended' : '')}>
      <div className="gw-head"><Ic n="gift" /><span>GIVEAWAY</span></div>
      <div className="gw-prize">{g.prize}</div>
      <div className="gw-meta">
        <span><Ic n="users" /> {g.entries} participant{g.entries > 1 ? 's' : ''}</span>
        <span><Ic n="trophy" /> {g.winners} gagnant{g.winners > 1 ? 's' : ''}</span>
        {!g.ended && <span><Ic n="clock" /> Fin dans {left(ends - now)}</span>}
        {host && <span>Organisé par {displayName(host)}</span>}
      </div>
      {g.ended ? (
        <div className="gw-winners">
          {g.winner_ids.length ? <>Gagnant{g.winner_ids.length > 1 ? 's' : ''} : {g.winner_ids.map((w: number) => {
            const u = getUser(w);
            return <span key={w} className="mention" data-user={w}>@{u ? displayName(u) : 'utilisateur'}</span>;
          })}</> : 'Aucun participant : pas de gagnant.'}
        </div>
      ) : (
        <button className={g.entered ? '' : 'primary'} disabled={busy} onClick={() => void act('enter')}>
          {g.entered ? <><Ic n="check" /> Inscrit — se retirer</> : <><Ic n="gift" /> Participer</>}
        </button>
      )}
      {canManage && (
        <div className="gw-admin">
          {!g.ended && <button className="link" disabled={busy} onClick={() => void act('end')}>Terminer maintenant</button>}
          {g.ended && g.entries > 0 && (
            <button className="gw-reroll" disabled={busy} title="Tire au sort un nouveau gagnant parmi les participants" onClick={() => void act('reroll')}>
              <Ic n="retry" /> Relancer le gagnant
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Ticket

export function TicketCard({ channelId, ownerId }: { channelId: number; ownerId: number }) {
  const owner = getUser(ownerId);
  const close = () => closeTicketChannel(channelId);
  return (
    <div className="ticket-card">
      <div className="gw-head"><Ic n="ticket" /><span>TICKET</span></div>
      <div>Ticket ouvert par <span className="mention" data-user={ownerId}>@{owner ? displayName(owner) : 'utilisateur'}</span>. Décrivez votre demande : l’équipe vous répondra ici. Seuls vous, le créateur du serveur et les rôles chargés des tickets voyez ce salon.</div>
      <button onClick={() => void close()}><Ic n="lock" /> Fermer le ticket</button>
    </div>
  );
}

export async function openTicket(serverId: number, subject = '') {
  try {
    const c = await api<any>(`/servers/${serverId}/tickets`, { body: { subject } });
    navigate({ view: 'server', serverId, channelId: c.id });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

// ------------------------------------------------------------------ Classement

export function LevelsModal({ serverId, userId }: { serverId: number; userId?: number }) {
  const [list, setList] = useState<any[] | null>(null);
  const [me, setMe] = useState<any>(null);
  const uid = userId ?? S().me?.id ?? 0;
  useEffect(() => {
    api<any[]>(`/servers/${serverId}/xp`).then((l) => {
      cacheUsers(l.map((x) => x.user));
      setList(l);
    }).catch((e) => toast(e.message, 'error'));
    api(`/servers/${serverId}/xp/${uid}`).then(setMe).catch(() => {});
  }, [serverId, uid]);
  const u = getUser(uid);
  const pct = me ? Math.round(((me.xp - me.level_xp) / Math.max(1, me.next_xp - me.level_xp)) * 100) : 0;
  return (
    <Modal title="Niveaux du serveur">
      {me && (
        <div className="rank-card">
          {u && <Avatar user={u} size={56} />}
          <div className="rank-info">
            <b>{u ? displayName(u) : ''}</b>
            <small>Rang #{me.rank} · Niveau {me.level} · {me.xp} XP</small>
            <div className="rank-bar"><span style={{ width: pct + '%' }} /></div>
            <small className="muted">{me.next_xp - me.xp} XP avant le niveau {me.level + 1}</small>
          </div>
        </div>
      )}
      {!list ? <Empty icon={<Ic n="trophy" />} title="Chargement…" /> : !list.length ? <Empty icon={<Ic n="trophy" />} title="Personne n'a encore d'XP sur ce serveur." /> : (
        <ol className="leaderboard">
          {list.map((x, i) => (
            <li key={x.user.id} className={x.user.id === uid ? 'me' : ''}>
              <span className="lb-pos">{i + 1}</span>
              <Avatar user={x.user} size={28} />
              <span translate="no" className="lb-name">{displayName(x.user)}</span>
              <span className="lb-lvl">Niv. {x.level}</span>
              <small className="muted">{x.xp} XP</small>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Messages système des bots

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const who = (id: number) => {
  const u = getUser(id);
  return `<span class="mention" data-user="${id}">@${esc(u ? displayName(u) : 'utilisateur')}</span>`;
};

/** Rendu texte des jetons de bots (passage de niveau, fin de giveaway), dans la langue du lecteur. */
export function renderBotText(content: string): string | null {
  const lang = currentLang();
  let m = /^\[\[levelup:(\d+):(\d+)\]\]$/.exec(content.trim());
  if (m) {
    const t = { fr: '{u} passe au niveau {l} !', en: '{u} reached level {l}!', ja: '{u}がレベル{l}になりました！', es: '¡{u} sube al nivel {l}!', de: '{u} hat Level {l} erreicht!', pt: '{u} chegou ao nível {l}!' }[lang] ?? '{u} passe au niveau {l} !';
    return t.replace('{u}', who(Number(m[1]))).replace('{l}', `<b>${m[2]}</b>`);
  }
  // Sanction de modération : [[mod:action:cible:auteur:secondes]] puis la raison à la ligne.
  const mod = /^\[\[mod:(\w+):(\d+):(\d+):(\d+)\]\](?:\n([\s\S]*))?$/.exec(content.trim());
  if (mod) {
    const [, action, target, actor, secs] = mod;
    const T: Record<string, Record<string, string>> = {
      ban: { fr: '{u} a été banni par {a}', en: '{u} was banned by {a}', ja: '{u}は{a}によってBANされました', es: '{u} fue baneado por {a}', de: '{u} wurde von {a} gesperrt', pt: '{u} foi banido por {a}' },
      unban: { fr: '{u} a été débanni par {a}', en: '{u} was unbanned by {a}', ja: '{u}は{a}によってBAN解除されました', es: '{u} fue desbaneado por {a}', de: '{u} wurde von {a} entsperrt', pt: '{u} foi desbanido por {a}' },
      kick: { fr: '{u} a été expulsé par {a}', en: '{u} was kicked by {a}', ja: '{u}は{a}によってキックされました', es: '{u} fue expulsado por {a}', de: '{u} wurde von {a} entfernt', pt: '{u} foi expulso por {a}' },
      timeout: { fr: '{u} a été exclu temporairement ({d}) par {a}', en: '{u} was timed out ({d}) by {a}', ja: '{u}は{a}によってタイムアウトされました（{d}）', es: '{u} fue aislado ({d}) por {a}', de: '{u} wurde von {a} vorübergehend ausgeschlossen ({d})', pt: '{u} foi suspenso temporariamente ({d}) por {a}' },
      quarantine: { fr: '{u} a été mis en quarantaine par {a}', en: '{u} was quarantined by {a}', ja: '{u}は{a}によって隔離されました', es: '{u} fue puesto en cuarentena por {a}', de: '{u} wurde von {a} unter Quarantäne gestellt', pt: '{u} foi colocado em quarentena por {a}' },
      quarantine0: { fr: '{u} a été mis en quarantaine', en: '{u} was quarantined', ja: '{u}は隔離されました', es: '{u} fue puesto en cuarentena', de: '{u} wurde unter Quarantäne gestellt', pt: '{u} foi colocado em quarentena' },
      untimeout: { fr: "L'exclusion de {u} a été levée par {a}", en: "{u}'s timeout was removed by {a}", ja: '{u}のタイムアウトは{a}によって解除されました', es: 'El aislamiento de {u} fue retirado por {a}', de: 'Der Ausschluss von {u} wurde von {a} aufgehoben', pt: 'A suspensão de {u} foi retirada por {a}' },
    };
    const t = (T[actor === '0' ? action + '0' : action] ?? T[action])?.[lang] ?? T[action]?.fr;
    if (!t) return null;
    const s = Number(secs);
    const dur = s >= 86400 ? `${Math.round(s / 86400)} j` : s >= 3600 ? `${Math.round(s / 3600)} h` : `${Math.max(1, Math.round(s / 60))} min`;
    const reason = mod[5]?.trim();
    const rl = { fr: 'Raison', en: 'Reason', ja: '理由', es: 'Motivo', de: 'Grund', pt: 'Motivo' }[lang] ?? 'Raison';
    const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return t.replace('{u}', who(Number(target))).replace('{a}', who(Number(actor))).replace('{d}', dur) + (reason ? ` — ${rl} : ${esc(reason)}` : '');
  }
  // Changement de grade : [[rank:up|down|expire:membre:auteur:ancien rôle:nouveau rôle:secondes]] puis la raison.
  const rk = /^\[\[rank:(up|down|expire):(\d+):(\d+):(\d+):(\d+):(\d+)\]\](?:\n([\s\S]*))?$/.exec(content.trim());
  if (rk) {
    const [, kind, target, actor, from, to, secs] = rk;
    const role = (id: string) => {
      if (id === '0') return `<i>${{ fr: 'aucun grade', en: 'no rank', ja: 'ランクなし', es: 'sin rango', de: 'kein Rang', pt: 'sem patente' }[lang] ?? 'aucun grade'}</i>`;
      for (const sp of Object.values(S().servers) as any[]) {
        const r = sp?.roles?.find((x: any) => String(x.id) === id);
        if (r) return `<b style="color:${esc(r.color || 'inherit')}">${esc(r.name)}</b>`;
      }
      return '<b>?</b>';
    };
    const T: Record<string, Record<string, string>> = {
      up: { fr: '{u} monte de grade : {f} → {t} (par {a})', en: '{u} was promoted: {f} → {t} (by {a})', ja: '{u}が昇格しました：{f} → {t}（{a}）', es: '{u} sube de rango: {f} → {t} (por {a})', de: '{u} wurde befördert: {f} → {t} (von {a})', pt: '{u} subiu de patente: {f} → {t} (por {a})' },
      down: { fr: '{u} descend de grade : {f} → {t} (par {a})', en: '{u} was demoted: {f} → {t} (by {a})', ja: '{u}が降格しました：{f} → {t}（{a}）', es: '{u} baja de rango: {f} → {t} (por {a})', de: '{u} wurde herabgestuft: {f} → {t} (von {a})', pt: '{u} baixou de patente: {f} → {t} (por {a})' },
      expire: { fr: 'Fin du grade temporaire de {u} : {f} → {t}', en: "{u}'s temporary rank ended: {f} → {t}", ja: '{u}の一時的なランクが終了しました：{f} → {t}', es: 'Fin del rango temporal de {u}: {f} → {t}', de: 'Befristeter Rang von {u} beendet: {f} → {t}', pt: 'Fim da patente temporária de {u}: {f} → {t}' },
    };
    const s = Number(secs);
    const unit = (n: number, k: 'd' | 'h' | 'm') => `${n} ${{ d: { fr: 'j', en: 'd', ja: '日', es: 'd', de: 'T.', pt: 'd' }, h: { fr: 'h', en: 'h', ja: '時間', es: 'h', de: 'Std.', pt: 'h' }, m: { fr: 'min', en: 'min', ja: '分', es: 'min', de: 'Min.', pt: 'min' } }[k][lang] ?? k}`;
    const dur = s >= 86400 ? unit(Math.round(s / 86400), 'd') : s >= 3600 ? unit(Math.round(s / 3600), 'h') : unit(Math.max(1, Math.round(s / 60)), 'm');
    const pendant = { fr: ' pendant {d}', en: ' for {d}', ja: '（{d}間）', es: ' durante {d}', de: ' für {d}', pt: ' por {d}' }[lang] ?? ' pendant {d}';
    const reason = rk[7]?.trim();
    const rl = { fr: 'Raison', en: 'Reason', ja: '理由', es: 'Motivo', de: 'Grund', pt: 'Motivo' }[lang] ?? 'Raison';
    const t = (T[kind][lang] ?? T[kind].fr).replace('{u}', who(Number(target))).replace('{a}', who(Number(actor))).replace('{f}', role(from)).replace('{t}', role(to));
    return '🎖️ ' + t + (s > 0 ? pendant.replace('{d}', dur) : '') + (reason ? ` — ${rl} : ${esc(reason)}` : '');
  }
  m = /^\[\[giveaway-end:(\d+):([\d,]*)\]\]$/.exec(content.trim());
  if (m) {
    const ids = m[2] ? m[2].split(',').map(Number) : [];
    if (!ids.length) return { fr: 'Giveaway terminé : aucun participant.', en: 'Giveaway ended: no entries.', ja: 'ギブアウェイ終了：参加者なし', es: 'Sorteo terminado: sin participantes.', de: 'Gewinnspiel beendet: keine Teilnehmer.', pt: 'Sorteio encerrado: sem participantes.' }[lang] ?? '';
    const t = { fr: 'Félicitations {w}, vous avez gagné le giveaway !', en: 'Congratulations {w}, you won the giveaway!', ja: 'おめでとうございます {w}、ギブアウェイに当選しました！', es: '¡Felicidades {w}, ganaste el sorteo!', de: 'Glückwunsch {w}, Sie haben das Gewinnspiel gewonnen!', pt: 'Parabéns {w}, você ganhou o sorteio!' }[lang] ?? '';
    return t.replace('{w}', ids.map(who).join(', '));
  }
  return null;
}

/** Jetons rendus par un composant React plutôt qu'en HTML. */
export function botComponent(content: string, channelId: number, msg?: any) {
  if (content.startsWith('[[rolemenu]]\n') && msg) return <RoleMenuCard msg={msg} />;
  let m = /^\[\[giveaway:(\d+)\]\]$/.exec(content.trim());
  if (m) return <GiveawayCard id={Number(m[1])} />;
  m = /^\[\[ticket:open:(\d+)\]\]$/.exec(content.trim());
  if (m) return <TicketCard channelId={channelId} ownerId={Number(m[1])} />;
  m = /^\[\[transcript:(\d+)\]\]$/.exec(content.trim());
  if (m) return <TranscriptCard id={Number(m[1])} />;
  m = /^\[\[(raid|raidstop|honor):(\d+)\]\]$/.exec(content.trim());
  if (m) return m[1] === 'raid' ? <RaidCard id={Number(m[2])} /> : m[1] === 'honor' ? <HonorCard id={Number(m[2])} /> : <RaidStopCard id={Number(m[2])} />;
  m = /^\[\[appeal:(\d+)\]\]$/.exec(content.trim());
  if (m) return <AppealCard id={Number(m[1])} />;
  m = /^\[\[birthday:(\d+)\]\]$/.exec(content.trim());
  if (m) return <BirthdayCard id={Number(m[1])} />;
  m = /^\[\[daily:(\d+)\]\]$/.exec(content.trim());
  if (m) return <DailyCard id={Number(m[1])} />;
  m = /^\[\[match:(\d+)\]\]$/.exec(content.trim());
  if (m) return <DisputeCard id={Number(m[1])} />;
  m = /^\[\[report:(\d+)\]\]$/.exec(content.trim());
  if (m) return <ReportCard reportId={Number(m[1])} channelId={channelId} />;
  return null;
}

// ------------------------------------------------------------------ Signalement (ticket et dossier)

async function closeTicketChannel(channelId: number) {
  if (!(await uiConfirm('Fermer ce ticket ? Le salon et ses messages seront supprimés.'))) return;
  try {
    await api(`/channels/${channelId}/ticket/close`, { body: {} });
  } catch (e: any) {
    toast(e.message, 'error');
  }
}

export function ReportCard({ reportId, channelId }: { reportId: number; channelId: number }) {
  const [r, setR] = useState<any>(undefined);
  useEffect(() => {
    api(`/reports/${reportId}/evidence`).then(setR).catch(() => setR(null));
  }, [reportId]);
  const p = r?.snapshot?.profile;
  return (
    <div className="ticket-card report-card">
      <div className="gw-head"><Ic n="flag" /><span>SIGNALEMENT</span></div>
      {r === undefined ? <div className="muted">Chargement…</div> : r === null ? (
        <div>Votre signalement a été transmis à la modération du serveur. Vous pouvez ajouter des précisions ici.</div>
      ) : (
        <>
          <div className="rep-line"><b>Motif :</b> {r.reason}</div>
          {r.details && <div className="rep-line"><b>Détails :</b> {r.details}</div>}
          {p && <div className="rep-line"><b>Personne signalée :</b> <span translate="no" className="mention" data-user={p.id}>@{p.display_name || p.username}</span> ({r.snapshot.messages.length} message{r.snapshot.messages.length > 1 ? 's' : ''} conservé{r.snapshot.messages.length > 1 ? 's' : ''})</div>}
          {r.reporter_id && <div className="rep-line"><b>Signalé par :</b> <span className="mention" data-user={r.reporter_id}>@{getUser(r.reporter_id) ? displayName(getUser(r.reporter_id)!) : 'utilisateur'}</span></div>}
          <button className="primary" onClick={() => openModal('reportEvidence', { report: r })}><Ic n="eye" /> Voir le dossier</button>
        </>
      )}
      <button onClick={() => void closeTicketChannel(channelId)}><Ic n="lock" /> Fermer le ticket</button>
    </div>
  );
}

/** Dossier figé au moment du signalement : profil complet et 100 derniers messages. */
export function ReportEvidenceModal({ report: r }: { report: any }) {
  const p = r.snapshot?.profile ?? {};
  const msgs: any[] = r.snapshot?.messages ?? [];
  const media = (u?: string | null) => (u ? mediaUrl(u) : '');
  return (
    <Modal title={`Dossier du signalement #${r.id}`} wide>
      <p className="hint">Instantané pris le {new Date(r.snapshot?.taken_at ?? r.created_at).toLocaleString(loc())}. Il reste identique même si la personne modifie son profil ou supprime ses messages.</p>
      <div className="rep-profile">
        {p.banner_url ? <img className="rep-banner" src={media(p.banner_url)} alt="" /> : <div className="rep-banner" style={{ background: p.accent_color || undefined }} />}
        <div className="rep-id">
          {p.avatar_url ? <img className="rep-avatar" src={media(p.avatar_url)} alt="" /> : <div className="rep-avatar rep-letter">{(p.username ?? '?').slice(0, 1).toUpperCase()}</div>}
          <div>
            <b translate="no">{p.display_name || p.username}</b> <small className="muted">@{p.username} · ID {p.id}</small>
            {p.nickname && <div><small>Surnom sur le serveur : {p.nickname}</small></div>}
            {p.custom_status && <div><small>Statut : {p.custom_status}</small></div>}
          </div>
        </div>
        {p.bio && <div translate="no" className="rep-bio">{p.bio}</div>}
        <div className="rep-facts">
          <span>Compte créé le {p.created_at ? new Date(p.created_at).toLocaleDateString(loc()) : '?'}</span>
          {p.joined_at && <span>Arrivé sur le serveur le {new Date(p.joined_at).toLocaleDateString(loc())}</span>}
          <span>Niveau {p.level ?? 0}</span>
          <span>{p.messages_sent ?? 0} messages au total</span>
          {(p.roles ?? []).length > 0 && <span>Rôles : {p.roles.join(', ')}</span>}
        </div>
      </div>
      <div className="bot-sub">Motif : {r.reason}{r.details ? ` — ${r.details}` : ''}</div>
      <div className="bot-sub">{msgs.length} dernier{msgs.length > 1 ? 's' : ''} message{msgs.length > 1 ? 's' : ''}</div>
      {!msgs.length ? <Empty icon={<Ic n="message" />} title="Aucun message." /> : (
        <div className="rep-msgs">
          {msgs.map((m) => (
            <div key={m.id} className={'rep-msg' + (r.target_type === 'message' && r.target_id === m.id ? ' reported' : '')}>
              <small className="muted">{new Date(m.created_at).toLocaleString(loc())}{m.channel_name ? ` · #${m.channel_name}` : ''}{m.edited_at ? ' · modifié' : ''}</small>
              <div>{m.encrypted ? <i className="muted">Message chiffré de bout en bout (illisible pour la modération)</i> : m.content || <i className="muted">(sans texte)</i>}</div>
              {(m.attachments ?? []).map((a: any, i: number) => <a key={i} href="#" onClick={(e) => { e.preventDefault(); openModal('image', { url: mediaUrl(a.url ?? a), name: a.name ?? '' }); }}><Ic n="clip" /> {a.name ?? 'pièce jointe'}</a>)}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Transcripts de tickets

export function TranscriptCard({ id }: { id: number }) {
  const [t, setT] = useState<any>(undefined);
  useEffect(() => {
    api(`/transcripts/${id}`).then(setT).catch(() => setT(null));
  }, [id]);
  return (
    <div className="ticket-card">
      <div className="gw-head"><Ic n="file" /><span>TRANSCRIPT</span></div>
      {t === undefined ? <div className="muted">Chargement…</div> : t === null ? (
        <div className="muted">Transcript d'un ticket fermé (réservé à la modération et à l'auteur du ticket).</div>
      ) : (
        <>
          <div><b translate="no">#{t.channel_name}</b> · {t.messages.length} message{t.messages.length > 1 ? 's' : ''}</div>
          <div className="gw-meta">
            {t.owner_id && <span>Ouvert par <span className="mention" data-user={t.owner_id}>@{getUser(t.owner_id) ? displayName(getUser(t.owner_id)!) : 'utilisateur'}</span></span>}
            {t.closed_by && <span>Fermé par <span className="mention" data-user={t.closed_by}>@{getUser(t.closed_by) ? displayName(getUser(t.closed_by)!) : 'utilisateur'}</span></span>}
          </div>
          <div className="row">
            <button className="primary" onClick={() => openModal('transcript', { transcript: t })}><Ic n="eye" /> Lire</button>
            <button onClick={() => downloadTranscript(t)}><Ic n="download" /> Télécharger (.txt)</button>
          </div>
        </>
      )}
    </div>
  );
}

function transcriptLine(m: any): string {
  const who = m.author ? (m.author.display_name || m.author.username) + ' (@' + m.author.username + ')' : 'Système';
  const body = m.encrypted ? '[message chiffré]' : (m.content ?? '').replace(/\[\[[a-z-]+:[^\]]*\]\]/g, '[carte de bot]');
  const files = (m.attachments ?? []).map((a: any) => ' [fichier : ' + (a.name ?? a.url ?? '') + ']').join('');
  return `[${new Date(m.created_at).toLocaleString(loc())}] ${who} : ${body}${files}`;
}

function downloadTranscript(t: any) {
  const head = `Transcript du ticket #${t.channel_name}
Ouvert le ${t.opened_at ? new Date(t.opened_at).toLocaleString(loc()) : '?'} · fermé le ${new Date(t.created_at).toLocaleString(loc())}

`;
  const blob = new Blob([head + t.messages.map(transcriptLine).join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `transcript-${t.channel_name}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function TranscriptModal({ transcript: t }: { transcript: any }) {
  return (
    <Modal title={`Transcript — #${t.channel_name}`} wide footer={<button onClick={() => downloadTranscript(t)}><Ic n="download" /> Télécharger (.txt)</button>}>
      <p className="hint">Ouvert le {t.opened_at ? new Date(t.opened_at).toLocaleString(loc()) : '?'} · fermé le {new Date(t.created_at).toLocaleString(loc())}</p>
      {!t.messages.length ? <Empty icon={<Ic n="message" />} title="Aucun message." /> : (
        <div className="rep-msgs">
          {t.messages.map((m: any) => (
            <div key={m.id} className="rep-msg">
              <small className="muted">{new Date(m.created_at).toLocaleString(loc())} · {m.author ? (m.author.display_name || m.author.username) : 'Système'}</small>
              <div>{transcriptLine(m).replace(/^\[[^\]]*\] [^:]* : /, '')}</div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Rôles par réaction

/** Lecture du message `[[rolemenu]]` : titre puis une ligne « emoji id_rôle » par choix. */
function parseRoleMenu(content: string): { title: string; entries: { emoji: string; role: number }[] } {
  const [, title = '', ...rest] = content.split('\n');
  const entries = rest
    .map((l) => /^(\S+) (\d+)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ emoji: m[1], role: Number(m[2]) }));
  return { title, entries };
}

function RoleMenuCard({ msg }: { msg: any }) {
  const sid = useStore((s) => findServerOfChannel(s, msg.channel_id));
  const sp = useStore((s) => (sid ? s.servers[sid] : null));
  const { title, entries } = parseRoleMenu(msg.content);
  const showEmoji = (e: string) => (e.startsWith('<:') ? <span dangerouslySetInnerHTML={{ __html: renderMarkdown(e) }} /> : e);
  const toggle = async (emoji: string, mine: boolean) => {
    try {
      await api(`/channels/${msg.channel_id}/messages/${msg.id}/reactions/${encodeURIComponent(emoji)}`, { method: mine ? 'DELETE' : 'PUT' });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="bot-card role-menu">
      <header><Ic n="smile" /><div><b>{title || 'Choisissez vos rôles'}</b><small>Réagissez pour obtenir un rôle, retirez la réaction pour le perdre.</small></div></header>
      <div className="role-menu-list">
        {entries.map((e) => {
          const role = sp?.roles?.find((r: any) => r.id === e.role);
          const r = (msg.reactions ?? []).find((x: any) => x.emoji === e.emoji);
          const mine = !!r?.me;
          return (
            <button key={e.emoji} className={`role-menu-item ${mine ? 'on' : ''}`} onClick={() => void toggle(e.emoji, mine)}>
              <span className="role-menu-emoji">{showEmoji(e.emoji)}</span>
              <span className="role-menu-name" style={role?.color ? { color: role.color } : undefined}>{role?.name ?? 'Rôle supprimé'}</span>
              <span className="role-menu-count">{r?.count ?? 0}</span>
              {mine && <Ic n="check" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function findServerOfChannel(s: any, channelId: number): number | null {
  for (const sp of Object.values(s.servers) as any[]) if (sp?.channels?.some((c: any) => c.id === channelId)) return sp.server.id;
  return null;
}

/** Création d'un menu de rôles (permission « Gérer les rôles »). */
export function RoleMenuModal({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const channels = (sp?.channels ?? []).filter((c: any) => (c.kind === 'text' || c.kind === 'announcement') && !c.ticket_owner);
  const roles = (sp?.roles ?? []).filter((r: any) => !r.is_default);
  const [channel, setChannel] = useState<number | ''>(channels.find((c: any) => /r[oô]le/i.test(c.name))?.id ?? channels[0]?.id ?? '');
  const [title, setTitle] = useState('Choisissez vos rôles');
  const [entries, setEntries] = useState<{ emoji: string; role_id: number }[]>(roles[0] ? [{ emoji: '', role_id: roles[0].id }] : []);
  const [picker, setPicker] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<{ emoji: string; role_id: number }>) => setEntries((es) => es.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const publish = async () => {
    if (!channel) return toast('Choisissez un salon', 'error');
    if (entries.some((e) => !e.emoji.trim())) return toast('Choisissez un emoji pour chaque rôle', 'error');
    setBusy(true);
    try {
      await api(`/servers/${serverId}/role-menus`, { body: { channel_id: channel, title, entries: entries.map((e) => ({ ...e, emoji: e.emoji.trim() })) } });
      toast('Menu de rôles publié');
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Menu de rôles">
      <label>Salon
        <select value={channel} onChange={(e) => setChannel(Number(e.target.value))}>
          {channels.map((c: any) => <option translate="no" key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
      </label>
      <label>Titre
        <input className="full" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="bot-sub">Emoji → rôle</div>
      {!roles.length && <p className="hint">Créez d'abord des rôles dans l'onglet « Rôles ».</p>}
      {entries.map((e, i) => (
        <div className="row role-menu-row" key={i}>
          <button className="role-menu-pick" onClick={() => setPicker(picker === i ? null : i)} title="Choisir un emoji">
            {e.emoji ? (e.emoji.startsWith('<:') ? <span dangerouslySetInnerHTML={{ __html: renderMarkdown(e.emoji) }} /> : e.emoji) : <Ic n="smile" />}
          </button>
          <select value={e.role_id} onChange={(ev) => set(i, { role_id: Number(ev.target.value) })}>
            {roles.map((r: any) => <option translate="no" key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <button className="icon-btn" onClick={() => setEntries((es) => es.filter((_, j) => j !== i))}><Ic n="x" /></button>
          {picker === i && (
            <div className="role-menu-picker">
              <EmojiPicker onPick={(em: string) => { set(i, { emoji: em }); setPicker(null); }} onClose={() => setPicker(null)} />
            </div>
          )}
        </div>
      ))}
      {roles.length > 0 && entries.length < 20 && (
        <button onClick={() => setEntries((es) => [...es, { emoji: '', role_id: roles[0].id }])}><Ic n="plus" /> Ajouter un rôle</button>
      )}
      <small className="muted">Les rôles qui donnent des permissions de modération sont refusés.</small>
      <button className="primary full" disabled={busy || !entries.length} onClick={() => void publish()}><Ic n="send" /> {busy ? 'Publication…' : 'Publier le menu'}</button>
    </Modal>
  );
}

// ------------------------------------------------------------------ AutoMod

function ListField({ label, value, onSave, placeholder }: { label: string; value: string[]; onSave: (v: string[]) => void; placeholder?: string }) {
  const [text, setText] = useState(value.join(', '));
  useEffect(() => setText(value.join(', ')), [value.join('|')]);
  return (
    <label>{label}
      <textarea rows={2} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)}
        onBlur={() => onSave(text.split(/[,\n]/).map((w) => w.trim()).filter(Boolean))} />
    </label>
  );
}

function AutoModCard({ state, channels, roles, onSave }: { state: BotState; channels: any[]; roles: any[]; onSave: (s: BotState) => void }) {
  const c = state.config ?? {};
  const set = (patch: any) => onSave({ ...state, config: { ...c, ...patch } });
  const toggleId = (key: 'exempt_roles' | 'exempt_channels', id: number) => {
    const cur: number[] = c[key] ?? [];
    set({ [key]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  };
  return (
    <section className="bot-card">
      <header><Ic n="shield" /><div><b>AutoMod</b><small>Bloque automatiquement les messages interdits avant leur publication : mots, liens, invitations, mentions en masse, MAJUSCULES.</small></div>
        <Toggle checked={state.enabled} onChange={(v) => onSave({ ...state, enabled: v })} label="" /></header>
      {state.enabled && (
        <div className="bot-body">
          <ListField label="Mots interdits (séparés par des virgules)" value={c.words ?? []} onSave={(words) => set({ words })} placeholder="insulte, spam…" />
          <small className="muted">Les variantes (accents, chiffres à la place des lettres : « 1nsult3 ») sont aussi détectées.</small>
          <Toggle checked={!!c.block_links} onChange={(v) => set({ block_links: v })} label="Bloquer les liens" />
          {c.block_links && <ListField label="Domaines autorisés" value={c.allowed_domains ?? []} onSave={(allowed_domains) => set({ allowed_domains })} placeholder="youtube.com, velox-panel.org" />}
          <Toggle checked={!!c.block_invites} onChange={(v) => set({ block_invites: v })} label="Bloquer les invitations vers d'autres serveurs" hint="Liens d'invitation Zouplin et Discord." />
          <Toggle checked={!!c.caps} onChange={(v) => set({ caps: v })} label="Bloquer les messages en MAJUSCULES" hint="Au moins 75 % de majuscules sur 12 lettres ou plus." />
          <label>Mentions maximum par message (0 = pas de limite)
            <input type="number" min={0} max={50} value={c.max_mentions ?? 0} onChange={(e) => set({ max_mentions: Number(e.target.value) })} />
          </label>
          <label>Sanction
            <select value={c.action ?? 'delete'} onChange={(e) => set({ action: e.target.value })}>
              <option value="delete">Bloquer le message seulement</option>
              <option value="warn">Bloquer et avertir (dossier de modération)</option>
              <option value="timeout">Bloquer et exclure temporairement</option>
            </select>
          </label>
          {c.action === 'timeout' && (
            <label>Durée de l'exclusion (minutes)<input type="number" min={1} max={10080} value={c.timeout_minutes ?? 10} onChange={(e) => set({ timeout_minutes: Number(e.target.value) })} /></label>
          )}
          <label>Salon du journal AutoMod
            <select value={c.log_channel ?? ''} onChange={(e) => set({ log_channel: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Aucun</option>
              {channels.map((ch: any) => <option translate="no" key={ch.id} value={ch.id}>#{ch.name}</option>)}
            </select>
          </label>
          <b>Rôles exemptés</b>
          <div className="tag-row">{roles.map((r: any) => <button translate="no" key={r.id} className={`forum-tag ${(c.exempt_roles ?? []).includes(r.id) ? 'active' : ''}`} onClick={() => toggleId('exempt_roles', r.id)}>{r.name}</button>)}</div>
          <b>Salons exemptés</b>
          <div className="tag-row">{channels.map((ch: any) => <button translate="no" key={ch.id} className={`forum-tag ${(c.exempt_channels ?? []).includes(ch.id) ? 'active' : ''}`} onClick={() => toggleId('exempt_channels', ch.id)}>#{ch.name}</button>)}</div>
          <small className="muted">Les membres qui peuvent gérer les messages et le propriétaire ne sont jamais bloqués.</small>
        </div>
      )}
    </section>
  );
}
