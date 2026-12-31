// Fonctions de la feuille de route (idees-velox.md) : rappels, recherche globale, statistiques,
// dossier de modération, notes, boutique, galerie de thèmes, portail des bots, calendrier.
import { f } from '../lib/i18n';
import { reasonAction, reasonsOf, type Reason } from './ModTools';
import { readableText } from '../lib/send';
import { isConcealed } from '../lib/masked';
import { openChannel } from '../lib/open';
import { useEffect, useMemo, useState } from 'react';
import { api, mediaUrl, uploadFile } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { renderMarkdown } from '../lib/markdown';
import { loadSettings, saveSettings } from '../lib/settings';
import { closeModal, displayName, findChannel, navigate, openModal, refreshServerList, S, setS, toast, useStore, hasPerm, PERMS } from '../lib/store';
import { Ic } from './Icon';
import { cropImage } from '../lib/crop';
import { ProfileEffect } from './ProfileEffects';
import { Avatar, copy, Empty, fmtDate, fmtTime, Modal, Spinner, Toggle } from './ui';
import { loc } from '../lib/i18n';

/** Ouvre un message (salon, discussion ou conversation privée). */
export const openMessage = (channelId: number, serverId?: number | null, messageId?: number) => void openChannel(channelId, serverId, messageId);

// ------------------------------------------------------------------ Rappels

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);
function tomorrowAt(h: number) {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(h, 0, 0, 0);
  return d;
}
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function ReminderModal({ message }: { message: any }) {
  const [custom, setCustom] = useState(localInput(inMinutes(60)));
  const [note, setNote] = useState('');
  const save = async (at: Date) => {
    try {
      await api('/me/reminders', { body: { message_id: message.id, channel_id: message.channel_id, remind_at: at.toISOString(), note } });
      toast(`Rappel le ${at.toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' })}`);
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const quick: [string, Date][] = [
    ['Dans 20 minutes', inMinutes(20)],
    ['Dans 1 heure', inMinutes(60)],
    ['Dans 3 heures', inMinutes(180)],
    ['Demain à 9 h', tomorrowAt(9)],
    ['Dans une semaine', inMinutes(7 * 24 * 60)],
  ];
  return (
    <Modal title="Me le rappeler">
      <input placeholder="Note (facultative)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      <div className="quick-list">
        {quick.map(([l, d]) => <button key={l} onClick={() => void save(d)}><Ic n="alarm" /> {l}</button>)}
      </div>
      <label>Autre moment<input type="datetime-local" value={custom} min={localInput(new Date())} onChange={(e) => setCustom(e.target.value)} /></label>
      <button className="primary full" onClick={() => void save(new Date(custom))}>Programmer le rappel</button>
      <small className="hint">Vous recevrez une notification. 10 rappels en attente au maximum, illimité avec Zouplin+.</small>
    </Modal>
  );
}

/** Relance : un rappel qui disparaît tout seul si l'autre personne répond avant. */
export function NudgeModal({ message }: { message: any }) {
  const [when, setWhen] = useState<'day' | 'three' | 'date'>('day');
  const [custom, setCustom] = useState(localInput(inMinutes(48 * 60)));
  const [text, setText] = useState('');
  useEffect(() => void readableText(message).then(setText), []);
  const pc = S().privateChannels.find((c) => c.id === message.channel_id);
  const other = pc?.kind === 'dm' ? pc.members.find((m: any) => m.id !== S().me?.id) : null;
  const save = async () => {
    const at = when === 'day' ? tomorrowAt(9) : when === 'three' ? inMinutes(3 * 24 * 60) : new Date(custom);
    try {
      await api('/me/reminders', { body: { message_id: message.id, channel_id: message.channel_id, remind_at: at.toISOString(), unless_reply: true } });
      toast(`Relance prévue le ${at.toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' })}`);
      closeModal();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={other ? `Me relancer si ${displayName(other)} ne répond pas` : 'Me relancer si personne ne répond'} footer={<><button onClick={closeModal}>Annuler</button><button className="primary" onClick={() => void save()}>Me relancer</button></>}>
      <div className="vx-note"><div><small>Votre message</small><b translate="no">{text.slice(0, 200) || '…'}</b></div></div>
      {([['day', 'Demain à 9 h'], ['three', 'Dans 3 jours'], ['date', 'Choisir une date']] as const).map(([k, l]) => (
        <label key={k} className={`vx-line radio ${when === k ? 'on' : ''}`}><input type="radio" name="nudge" checked={when === k} onChange={() => setWhen(k)} /><span><b>{l}</b></span></label>
      ))}
      {when === 'date' && <input type="datetime-local" aria-label="Date et heure" value={custom} min={localInput(new Date())} onChange={(e) => setCustom(e.target.value)} />}
      <small className="hint">{other ? `Si ${displayName(other)} répond avant, la relance disparaît toute seule. Personne n'en est prévenu.` : "Si quelqu'un répond avant, la relance disparaît toute seule. Personne n'en est prévenu."}</small>
    </Modal>
  );
}

export function RemindersModal() {
  const [list, setList] = useState<any[] | null>(null);
  const load = () => api('/me/reminders').then((l: any[]) => setList(l.filter((r) => !isConcealed(r.channel_id)))).catch(() => setList([]));
  useEffect(() => void load(), []);
  return (
    <Modal title="Mes rappels">
      {!list && <Spinner />}
      {list && !list.length && <Empty icon={<Ic n="alarm" />} title="Aucun rappel">Clic droit sur un message → « Me le rappeler ».</Empty>}
      {list?.map((r) => (
        <div key={r.id} className="friend-row">
          <div className="row-info" onClick={() => r.channel_id && openMessage(r.channel_id, r.server_id, r.message_id)} style={{ cursor: r.channel_id ? 'pointer' : undefined }}>
            <b>{new Date(r.remind_at).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' })}</b>
            <small>{r.note || r.preview || (r.unless_reply ? 'Relance si personne ne répond' : 'Message')}</small>
          </div>
          <button className="icon-btn danger" title="Supprimer" onClick={async () => { await api(`/me/reminders/${r.id}`, { method: 'DELETE' }); void load(); }}><Ic n="trash" /></button>
        </div>
      ))}
    </Modal>
  );
}

// ------------------------------------------------------------------ Recherche globale

export function GlobalSearch({ serverId }: { serverId?: number }) {
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<number | null>(serverId ?? null);
  const [res, setRes] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const sp = useStore((s) => (serverId ? s.servers[serverId] : null));
  useEffect(() => {
    if (q.trim().length < 2) return setRes(null);
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        setRes(await api(`/search?q=${encodeURIComponent(q)}${scope ? `&server_id=${scope}` : ''}`));
      } catch (e: any) {
        toast(e.message, 'error');
      } finally {
        setBusy(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [q, scope]);
  const where = (c: any) => (c ? (c.server_name ? `${c.server_name} › #${c.parent_name ? c.parent_name + ' › ' : ''}${c.name}` : 'Conversation privée') : '');
  return (
    <Modal title="Rechercher partout" wide>
      <input autoFocus placeholder="Rechercher… (de:pseudo dans:salon avant:2026-12-01 après:… a:fichier|image|lien|video)" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="row">
        {sp && <button className={scope ? 'primary' : ''} onClick={() => setScope(scope ? null : serverId!)}>{scope ? `Dans ${sp.server.name}` : 'Partout'}</button>}
        <small className="hint">Les messages chiffrés de bout en bout (conversations privées) ne peuvent pas être recherchés par le serveur.</small>
      </div>
      {busy && <Spinner />}
      {res && !res.messages.length && <Empty icon={<Ic n="search" />} title="Aucun résultat" />}
      <div className="search-results">
        {res?.messages.map((m: any) => (
          <div key={m.id} className="search-hit" onClick={() => openMessage(m.channel_id, res.channels[m.channel_id]?.server_id, m.id)}>
            <Avatar user={m.author} size={32} />
            <div className="grow">
              <div><b translate="no">{displayName(m.author)}</b> <small>{where(res.channels[m.channel_id])} · {fmtTime(m.created_at)}</small></div>
              <div className="msg-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content || (m.attachments?.length ? '📎 Pièce jointe' : '')) }} />
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Statistiques du serveur

function Bars({ values, labels, color = 'var(--accent)', height = 90 }: { values: number[]; labels?: string[]; color?: string; height?: number }) {
  const max = Math.max(1, ...values);
  return (
    <div className="bars" style={{ height }}>
      {values.map((v, i) => (
        <div key={i} className="bar" title={`${labels?.[i] ?? ''} : ${v}`}>
          <span style={{ height: `${(v / max) * 100}%`, background: color }} />
        </div>
      ))}
    </div>
  );
}

export function StatsTab({ serverId }: { serverId: number }) {
  const [d, setD] = useState<any | null>(null);
  useEffect(() => void api(`/servers/${serverId}/stats`).then(setD).catch((e) => toast(e.message, 'error')), [serverId]);
  if (!d) return <Spinner />;
  const s = d.summary;
  const day = (x: string) => new Date(x).toLocaleDateString(loc(), { day: 'numeric', month: 'short' });
  const tiles: [string, number | string][] = [
    ['Membres', d.members], ['En ligne', d.online], ['Messages (30 j)', s.messages_30d], ['Actifs (7 j)', s.active_7d],
    ['Actifs (30 j)', s.active_30d], ['Arrivées (30 j)', s.joins_30d], ['Départs (30 j)', s.leaves_30d], ['Salons', s.channels],
  ];
  return (
    <div className="stats stats-page">
      <div className="stat-tiles">{tiles.map(([l, v]) => <div key={l} className="stat-tile"><b>{v}</b><small>{l}</small></div>)}</div>
      <h4>Messages par jour</h4>
      <Bars values={d.days.map((x: any) => x.messages)} labels={d.days.map((x: any) => day(x.day))} />
      <div className="bars-axis"><small>{day(d.days[0].day)}</small><small>{day(d.days[d.days.length - 1].day)}</small></div>
      <h4>Arrivées et départs</h4>
      <Bars values={d.days.map((x: any) => x.joins)} labels={d.days.map((x: any) => day(x.day))} color="var(--ok, #3ba55d)" height={50} />
      <Bars values={d.days.map((x: any) => x.leaves)} labels={d.days.map((x: any) => day(x.day))} color="var(--danger, #ed4245)" height={50} />
      <h4>Salons les plus actifs (30 j)</h4>
      {d.top_channels.map((c: any) => <div key={c.id} className="row-between"><span translate="no">#{c.name}</span><b>{c.messages}</b></div>)}
      {!d.top_channels.length && <small className="hint">Aucun message ces 30 derniers jours.</small>}
      <h4><Ic n="stats" /> Statistiques avancées</h4>
      {!d.advanced && <p className="hint">Heures d'activité, provenance des membres et rétention : disponibles si le propriétaire a Zouplin+ ou si le serveur est au niveau 3 de boost.</p>}
      {d.advanced && (
        <>
          <h5>Heures les plus actives (heure de Paris)</h5>
          <Bars values={d.advanced.hours} labels={d.advanced.hours.map((_: any, i: number) => `${i} h`)} />
          <div className="bars-axis"><small>0 h</small><small>12 h</small><small>23 h</small></div>
          <h5>D'où viennent les membres (90 j)</h5>
          {d.advanced.sources.map((x: any) => (
            <div key={x.source} className="row-between"><span>{x.source === 'découvrir' ? 'Page Découvrir' : x.source === 'autre' ? 'Autre (ajout direct, import…)' : `Invitation ${x.source}`}</span><span><b>{x.joins}</b> <small>({x.stayed} encore là)</small></span></div>
          ))}
          {!d.advanced.sources.length && <small className="hint">Pas encore de données.</small>}
          <h5>Rétention des nouveaux membres (8 semaines)</h5>
          {d.advanced.retention.map((x: any) => (
            <div key={x.week} className="row-between"><span>Semaine du {day(x.week)}</span><span><b>{x.joins}</b> arrivés · {x.stayed} restés · {x.spoke} ont écrit</span></div>
          ))}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Dossier de modération

const CASE_LABEL: Record<string, [string, string]> = {
  warn: ['Avertissement', 'alert'], note: ['Note interne', 'note'], timeout: ['Exclusion temporaire', 'timer'], kick: ['Expulsion', 'userMinus'],
  ban: ['Bannissement', 'ban'], automod: ['AutoMod', 'shield'], unban: ['Débannissement', 'unlock'], quarantine: ['Quarantaine', 'lock'],
};

export function ModCases({ serverId, userId }: { serverId: number; userId: number }) {
  const [d, setD] = useState<any | null>(null);
  const [text, setText] = useState('');
  const [ready, setReady] = useState<Reason[]>([]);
  const [pick, setPick] = useState<Reason | null>(null);
  useEffect(() => void reasonsOf(serverId).then(setReady), [serverId]);
  const load = () => api(`/servers/${serverId}/members/${userId}/cases`).then(setD).catch(() => setD({ cases: [], counts: {} }));
  useEffect(() => void load(), [serverId, userId]);
  const add = async (kind: 'warn' | 'note') => {
    try {
      await api(`/servers/${serverId}/members/${userId}/cases`, { body: { kind, reason: text } });
      setText('');
      toast(kind === 'warn' ? 'Avertissement envoyé' : 'Note ajoutée');
      void load();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  // Sanction proposée par la raison choisie : même route et mêmes contrôles que d'habitude.
  const need = pick && { warn: null, timeout: PERMS.KICK_MEMBERS, kick: PERMS.KICK_MEMBERS, ban: PERMS.BAN_MEMBERS }[pick.action];
  const apply = async () => {
    if (!pick || !(await uiConfirm(f('{0} : confirmer ?', reasonAction(pick)), { danger: true }))) return;
    try {
      await api(`/servers/${serverId}/moderate`, { body: { action: pick.action, user_id: userId, seconds: pick.seconds, reason: text } });
      toast('Sanction appliquée');
      setText('');
      setPick(null);
      void load();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  if (!d) return <Spinner />;
  return (
    <div className="mod-cases">
      <div className="row">
        {Object.entries(d.counts).map(([k, n]) => <span key={k} className="chip">{CASE_LABEL[k]?.[0] ?? k} : {String(n)}</span>)}
        {!Object.keys(d.counts).length && <small className="hint">Aucune sanction ni note.</small>}
      </div>
      {ready.length > 0 && <div className="vx-chips">{ready.map((r) => <button key={r.label} translate="no" className={pick?.label === r.label ? 'on' : ''} onClick={() => { setPick(r); setText(r.text); }}>{r.label}</button>)}</div>}
      <textarea rows={2} placeholder="Raison de l'avertissement ou note interne" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <button disabled={!text.trim()} onClick={() => void add('warn')}><Ic n="alert" /> Avertir</button>
        <button disabled={!text.trim()} onClick={() => void add('note')}><Ic n="note" /> Note interne</button>
        {pick && need && hasPerm(serverId, need) && <button className="danger" disabled={!text.trim()} onClick={() => void apply()}><Ic n="gavel" /> {reasonAction(pick)}</button>}
      </div>
      {d.cases.map((c: any) => (
        <div key={c.id} className="case-row">
          <Ic n={(CASE_LABEL[c.kind]?.[1] ?? 'gavel') as any} />
          <div className="grow">
            <b>{CASE_LABEL[c.kind]?.[0] ?? c.kind}</b> <small>{fmtTime(c.created_at)} · {c.moderator ? displayName(c.moderator) : 'Système'}</small>
            {c.reason && <div translate="no">{c.reason}</div>}
          </div>
          {hasPerm(serverId, PERMS.BAN_MEMBERS) && (
            <button className="icon-btn danger" title="Supprimer du dossier" onClick={async () => { if (await uiConfirm('Retirer cette entrée du dossier ?')) { await api(`/servers/${serverId}/cases/${c.id}`, { method: 'DELETE' }); void load(); } }}><Ic n="trash" /></button>
          )}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Notes personnelles sur un utilisateur

export function UserNote({ userId }: { userId: number }) {
  const [note, setNote] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  useEffect(() => void api(`/me/notes/${userId}`).then((r) => { setNote(r.note); setSaved(r.note); }).catch(() => setNote('')), [userId]);
  if (note === null) return null;
  const save = async () => {
    if (note === saved) return;
    try {
      await api(`/me/notes/${userId}`, { method: 'PUT', body: { note } });
      setSaved(note);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="profile-section">
      <h4>Note <small className="hint">(visible par vous seul)</small></h4>
      <textarea className="user-note" rows={2} placeholder="Cliquez pour ajouter une note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} onBlur={() => void save()} />
    </div>
  );
}

// ------------------------------------------------------------------ Boutique

const KIND_LABEL: Record<string, string> = { frame: 'Cadres de profil', effect: 'Effets de profil', sticker_pack: "Packs d'autocollants", flame_shield: 'Boucliers de flamme' };

/** Aperçu d'un cadre ou d'un effet : carte de profil miniature, animée seulement quand elle est visible à l'écran. */
function ShopPreview({ kind, code }: { kind: 'frame' | 'effect'; code: string }) {
  const me = useStore((s) => s.me)!;
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setLive(e.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, [el]);
  return (
    <div ref={setEl} className={`shop-card-preview ${live ? 'live' : ''}`} style={{ ['--acc' as any]: me.accent_color || 'var(--accent)' }}>
      {kind === 'effect' && <ProfileEffect code={code} color={me.accent_color} />}
      <span className="scp-avatar"><Avatar user={kind === 'frame' ? { ...me, frame: code } : me} size={kind === 'frame' ? 60 : 46} /></span>
    </div>
  );
}

function Card({ kind, code, name, desc, children, owned }: { kind: 'frame' | 'effect'; code: string; name: string; desc?: string; children: any; owned: boolean }) {
  return (
    <div className={`shop-item ${owned ? 'owned' : ''}`}>
      <ShopPreview kind={kind} code={code} />
      <b translate="no">{name}</b>
      {desc && <small>{desc}</small>}
      {children}
    </div>
  );
}

export function ShopModal() {
  const me = useStore((s) => s.me)!;
  const [d, setD] = useState<any | null>(null);
  const [rewards, setRewards] = useState<any | null>(null);
  const [shields, setShields] = useState<any | null>(null);
  useEffect(() => {
    void api('/shop').then(setD).catch((e) => toast(e.message, 'error'));
    void api('/rewards').then(setRewards).catch(() => {});
    void api('/me/flame-shields').then(setShields).catch(() => {});
  }, []);
  if (!d) return <Modal title="Boutique"><Spinner /></Modal>;
  const groups: Record<string, any[]> = {};
  for (const it of d.items) (groups[it.kind] ??= []).push(it);
  const plus = !!(me.plus || me.is_owner);
  const level = me.level ?? 1;
  // Catalogue complet : cadres et effets Zouplin+ et ceux gagnés par niveau (hors objets de boutique).
  const catalog = (list: any[] | undefined, isPlus: boolean) =>
    (list ?? []).filter((r) => r.code !== 'none' && !r.shop && !!r.plus === isPlus).sort((a, b) => a.level - b.level);
  return (
    <Modal title="Boutique Zouplin" wide>
      <p className="hint">
        {d.payment_available ? '' : "Le paiement n'est pas encore ouvert : pour l'instant, les objets sont offerts par l'équipe Zouplin (événements, concours, remerciements). "}
        Les objets obtenus se choisissent dans Paramètres → Mon profil.
      </p>
      {shields && (
        <div className="shop-shields">
          <Ic n="shieldCheck" /> Boucliers de flamme : <b>{shields.extra}</b> en réserve
          {shields.plus && <> · bouclier Zouplin+ du mois : <b>{shields.monthly ? 'disponible' : 'déjà utilisé'}</b></>}
        </div>
      )}
      {Object.entries(groups).map(([kind, items]) => (
        <section key={kind}>
          <h4>{KIND_LABEL[kind] ?? kind}</h4>
          <div className="shop-grid">
            {items.map((it) => {
              const foot = (
                <>
                  {it.season && <small className="chip">{it.season}</small>}
                  <div className="row-between">
                    <span className="price">{Number(it.price).toFixed(2).replace('.', ',')} €</span>
                    {it.owned ? <span className="ok-text"><Ic n="check" /> {it.quantity > 1 ? `× ${it.quantity}` : 'Obtenu'}</span> : <small className="hint">Bientôt</small>}
                  </div>
                </>
              );
              if (kind === 'frame' || kind === 'effect')
                return <Card key={it.id} kind={kind} code={it.id} name={it.name} desc={it.description} owned={!!it.owned}>{foot}</Card>;
              return (
                <div key={it.id} className={`shop-item ${it.owned ? 'owned' : ''}`}>
                  <div className={`shop-preview shop-${kind}`}>
                    {kind === 'sticker_pack' && <Ic n="sticker" size={36} />}
                    {kind === 'flame_shield' && <Ic n="shieldCheck" size={36} />}
                  </div>
                  <b>{it.name}</b>
                  <small>{it.description}</small>
                  {foot}
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {rewards && (
        <>
          {(['frame', 'effect'] as const).map((kind) => {
            const list = kind === 'frame' ? rewards.frames : rewards.effects;
            return (
              <section key={'plus-' + kind}>
                <h4>{kind === 'frame' ? 'Cadres Zouplin+' : 'Effets Zouplin+'}</h4>
                <div className="shop-grid">
                  {catalog(list, true).map((r) => (
                    <Card key={r.code} kind={kind} code={r.code} name={r.name} owned={plus}>
                      <div className="row-between">
                        <span className="chip" title="Inclus avec Zouplin+"><Ic n="gem" /> Zouplin+</span>
                        {plus && <span className="ok-text"><Ic n="check" /> Obtenu</span>}
                      </div>
                    </Card>
                  ))}
                </div>
              </section>
            );
          })}
          {(['frame', 'effect'] as const).map((kind) => {
            const list = kind === 'frame' ? rewards.frames : rewards.effects;
            return (
              <section key={'lvl-' + kind}>
                <h4>{kind === 'frame' ? 'Cadres à débloquer en montant de niveau' : 'Effets à débloquer en montant de niveau'}</h4>
                <div className="shop-grid">
                  {catalog(list, false).map((r) => (
                    <Card key={r.code} kind={kind} code={r.code} name={r.name} owned={level >= r.level}>
                      <div className="row-between">
                        <span className="chip"><Ic n="trophy" /> Niveau {r.level}</span>
                        {level >= r.level ? <span className="ok-text"><Ic n="check" /> Obtenu</span> : <small className="hint">Gratuit</small>}
                      </div>
                    </Card>
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}
    </Modal>
  );
}

/** Administration : offrir un objet de la boutique, emplacements supplémentaires d'un serveur. */
export function AdminGifts() {
  const [d, setD] = useState<any | null>(null);
  const [f, setF] = useState({ user: '', item: '', quantity: 1, note: '' });
  const [slots, setSlots] = useState({ server: '', n: 0 });
  const load = () => api('/admin/items').then(setD).catch((e) => toast(e.message, 'error'));
  useEffect(() => void load(), []);
  if (!d) return <Spinner />;
  const grant = async () => {
    const [kind, item] = f.item.split(':');
    try {
      const r = await api('/admin/items', { body: { user: f.user, kind, item, quantity: Number(f.quantity) || 1, note: f.note } });
      toast(`${r.item} offert à ${r.username}`);
      setF({ ...f, user: '', note: '' });
      void load();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div>
      <h3><Ic n="gift" /> Offrir un objet de la boutique</h3>
      <div className="row wrap">
        <input placeholder="Pseudo ou ID" value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} />
        <select value={f.item} onChange={(e) => setF({ ...f, item: e.target.value })}>
          <option value="">Objet…</option>
          {d.catalog.map((c: any) => <option key={c.kind + c.id} value={`${c.kind}:${c.id}`}>{KIND_LABEL[c.kind] ?? c.kind} — {c.name}</option>)}
        </select>
        <input type="number" min={1} max={100} style={{ width: 80 }} value={f.quantity} onChange={(e) => setF({ ...f, quantity: Number(e.target.value) })} title="Quantité (boucliers)" />
        <input placeholder="Mot (facultatif)" value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <button className="primary" disabled={!f.user.trim() || !f.item} onClick={() => void grant()}>Offrir</button>
      </div>
      <h4>Derniers objets offerts</h4>
      {d.items.map((x: any) => (
        <div key={x.id} className="friend-row">
          <div className="row-info"><b translate="no">{x.username}</b><small>{x.name ?? x.item} {x.quantity > 1 ? `× ${x.quantity}` : ''} · {fmtDate(x.created_at)}</small></div>
          <button className="icon-btn danger" title="Retirer" onClick={async () => { if (await uiConfirm('Retirer cet objet ?')) { await api(`/admin/items/${x.id}`, { method: 'DELETE' }); void load(); } }}><Ic n="trash" /></button>
        </div>
      ))}
      <h3><Ic n="package" /> Emplacements supplémentaires (créateurs)</h3>
      <p className="hint">Ajoute des emplacements d'emojis et d'autocollants à un serveur (un emplacement de son tous les 4).</p>
      <div className="row">
        <input placeholder="ID du serveur" value={slots.server} onChange={(e) => setSlots({ ...slots, server: e.target.value })} />
        <input type="number" min={0} max={1000} value={slots.n} onChange={(e) => setSlots({ ...slots, n: Number(e.target.value) })} />
        <button disabled={!/^\d+$/.test(slots.server)} onClick={async () => {
          try {
            const r = await api(`/admin/servers/${slots.server}/slots`, { method: 'PUT', body: { extra_slots: slots.n } });
            toast(`${r.extra_slots} emplacement(s) supplémentaire(s)`);
          } catch (e: any) {
            toast(e.message, 'error');
          }
        }}>Enregistrer</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Galerie de thèmes

export function ThemeGallery() {
  const [sort, setSort] = useState<'popular' | 'recent' | 'mine'>('popular');
  const [q, setQ] = useState('');
  const [list, setList] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [active, setActive] = useState<number | null>(loadSettings().galleryThemeId ?? null);
  const load = () => api(`/themes?sort=${sort}${q.trim() ? '&q=' + encodeURIComponent(q.trim()) : ''}`).then(setList).catch(() => setList([]));
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [sort, q]);
  const install = async (t: any) => {
    try {
      const r = await api(`/themes/${t.id}/install`, { method: 'POST' });
      saveSettings({ galleryCss: r.css, galleryThemeId: r.id, galleryThemeName: r.name });
      setActive(r.id);
      toast(`Thème « ${r.name} » appliqué`);
      void load();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const remove = () => {
    saveSettings({ galleryCss: '', galleryThemeId: null, galleryThemeName: '' });
    setActive(null);
    toast('Thème retiré');
  };
  if (edit) return <ThemeEditor theme={edit} onDone={() => { setEdit(null); void load(); }} />;
  return (
    <div className="theme-gallery">
      <p className="hint">Des thèmes CSS créés par la communauté. Ils sont vérifiés à la publication (pas de scripts ni de ressources externes) et s'appliquent sans le Mode Développeur.</p>
      <div className="row wrap">
        {(['popular', 'recent', 'mine'] as const).map((k) => <button key={k} className={sort === k ? 'primary' : ''} onClick={() => setSort(k)}>{{ popular: 'Populaires', recent: 'Récents', mine: 'Mes thèmes' }[k]}</button>)}
        <input className="grow" style={{ minWidth: 150 }} placeholder="Rechercher un thème" value={q} onChange={(e) => setQ(e.target.value)} />
        <button onClick={() => setEdit({})}><Ic n="plus" /> Publier un thème</button>
      </div>
      {active && <div className="row-between notice"><span>Thème actif : <b>{loadSettings().galleryThemeName}</b></span><button onClick={remove}>Retirer</button></div>}
      {list && !list.length && <Empty icon={<Ic n="palette" />} title="Aucun thème" />}
      <div className="shop-grid theme-gallery-grid">
        {list?.map((t) => (
          <div key={t.id} className={`shop-item theme-item ${active === t.id ? 'owned' : ''}`}>
            <div className={`theme-swatch ${t.wallpaper ? 'has-wp' : ''}`}>
              {t.wallpaper && (/\.(mp4|webm|m4v|mov|ogv)([?#]|$)/i.test(t.wallpaper)
                ? <video className="theme-wp" src={mediaUrl(t.wallpaper) + "#t=0.5"} muted playsInline preload="metadata" />
                : <img className="theme-wp" src={mediaUrl(t.wallpaper)} alt="" loading="lazy" />)}
              <div className="theme-colors">{(t.colors ?? []).slice(0, 5).map((c: string, i: number) => <span key={i} style={{ background: c }} />)}</div>
            </div>
            <b translate="no">{t.name}</b>
            <small translate="no">{t.description}</small>
            <small className="theme-meta" title={`par ${t.author ? displayName(t.author) : '?'}`}>
              par {t.author ? displayName(t.author) : '?'} · {t.installs} installation{t.installs > 1 ? 's' : ''}{t.hidden ? ' · masqué' : ''}
            </small>
            <div className="theme-actions">
              <button className="primary" onClick={() => void install(t)}>{active === t.id ? 'Réappliquer' : 'Appliquer'}</button>
              {t.author?.id === S().me?.id && <button className="icon-btn" title="Modifier" onClick={async () => setEdit(await api(`/themes/${t.id}`))}><Ic n="edit" /></button>}
              {(t.author?.id === S().me?.id || S().me?.is_owner) && (
                <button className="icon-btn danger" title="Supprimer" onClick={async () => { if (await uiConfirm(`Supprimer le thème « ${t.name} » ?`)) { await api(`/themes/${t.id}`, { method: 'DELETE' }); void load(); } }}><Ic n="trash" /></button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Ligne de fond d'écran placée en tête du CSS (même format que Mode Développeur → Fond d'écran). */
const WP_LINE = /^:root \{ --wallpaper: url\("[^"]*"\); \}\n?/m;

function ThemeEditor({ theme, onDone }: { theme: any; onDone: () => void }) {
  const [d, setD] = useState({ name: theme.name ?? '', description: theme.description ?? '', css: theme.css ?? loadSettings().customCss ?? '', colors: (theme.colors ?? []).join(', ') });
  const [wpBusy, setWpBusy] = useState(false);
  const addWallpaper = async (f?: File) => {
    if (!f) return;
    if (!/^(image|video)\//.test(f.type)) return toast('Choisissez une image, un GIF ou une vidéo.', 'error');
    setWpBusy(true);
    try {
      const r = await uploadFile(f, f.name);
      const url = new URL(mediaUrl(r.url), location.href).href.replace(/["\\\n]/g, '');
      setD((x) => ({ ...x, css: `:root { --wallpaper: url("${url}"); }\n` + x.css.replace(WP_LINE, '') }));
      toast('Fond ajouté au thème');
    } catch (e: any) {
      toast(e?.message ?? 'Envoi impossible', 'error');
    } finally {
      setWpBusy(false);
    }
  };
  const save = async () => {
    const body = { name: d.name, description: d.description, css: d.css, colors: d.colors.split(',').map((c) => c.trim()).filter(Boolean).slice(0, 5) };
    try {
      if (theme.id) await api(`/themes/${theme.id}`, { method: 'PATCH', body });
      else await api('/themes', { body });
      toast('Thème publié');
      onDone();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div>
      <label>Nom<input value={d.name} maxLength={40} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
      <label>Description<input value={d.description} maxLength={200} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      <label>Couleurs d'aperçu (séparées par des virgules ; vide = lues dans le CSS)<input value={d.colors} placeholder="Lues dans --accent, --bg, --bg2, --text" onChange={(e) => setD({ ...d, colors: e.target.value })} /></label>
      <label>CSS<textarea className="mono" rows={12} value={d.css} onChange={(e) => setD({ ...d, css: e.target.value })} /></label>
      <div className="row wrap">
        <label className="button">
          <Ic n="image" /> {wpBusy ? 'Envoi…' : /--wallpaper:/.test(d.css) ? 'Changer le fond' : 'Ajouter un fond (image, GIF ou vidéo)'}
          <input type="file" accept="image/*,video/mp4,video/webm" hidden disabled={wpBusy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void addWallpaper(f); }} />
        </label>
        {/--wallpaper:/.test(d.css) && <button onClick={() => setD({ ...d, css: d.css.replace(WP_LINE, '') })}><Ic n="x" /> Retirer le fond</button>}
      </div>
      <small className="hint">Le fond est envoyé sur Zouplin et partagé avec le thème. Interdits : @import, @font-face, javascript:, fichiers hébergés ailleurs. Autorisés : fichiers envoyés sur Zouplin et images intégrées (data:image).</small>
      <div className="row">
        <button className="primary" disabled={!d.name.trim() || !d.css.trim()} onClick={() => void save()}>{theme.id ? 'Enregistrer' : 'Publier'}</button>
        <button onClick={onDone}>Annuler</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Portail des développeurs (bots)

export function DevPortal() {
  const [bots, setBots] = useState<any[] | null>(null);
  const [name, setName] = useState('');
  const [token, setToken] = useState<{ id: number; token: string } | null>(null);
  const load = () => api('/me/bots').then(setBots).catch(() => setBots([]));
  useEffect(() => void load(), []);
  const create = async () => {
    try {
      const r = await api('/me/bots', { body: { username: name } });
      setToken({ id: r.bot.id, token: r.token });
      setName('');
      void load();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <div className="dev-portal">
      <p className="hint">
        Créez vos propres bots : ils utilisent l'API Zouplin avec leur jeton (<code>Authorization: Bot …</code>), reçoivent les événements par la passerelle
        et peuvent déclarer des commandes /slash, des boutons et des menus. Documentation : <a href="/docs/bots.html" target="_blank" rel="noreferrer">/docs/bots.html</a>.
      </p>
      <div className="row">
        <input className="grow" placeholder="Nom du bot (pseudo)" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={name.trim().length < 2} onClick={() => void create()}><Ic n="plus" /> Créer un bot</button>
      </div>
      {token && (
        <div className="notice">
          <b>Jeton du bot</b> — copiez-le maintenant, il ne sera plus affiché :
          <div className="row"><code className="grow token">{token.token}</code><button onClick={() => copy(token.token)}><Ic n="copy" /></button></div>
          <button onClick={() => setToken(null)}>J'ai copié le jeton</button>
        </div>
      )}
      {bots && !bots.length && <Empty icon={<Ic n="bot" />} title="Aucun bot" />}
      {bots?.map((b) => <BotCard key={b.id} bot={b} onChange={load} onToken={(t) => setToken({ id: b.id, token: t })} />)}
    </div>
  );
}

const BOT_EVENTS = ['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_DELETE', 'REACTION_ADD', 'REACTION_REMOVE', 'MEMBER_JOIN', 'MEMBER_LEAVE', 'THREAD_CREATE'];

function BotCard({ bot, onChange, onToken }: { bot: any; onChange: () => void; onToken: (t: string) => void }) {
  const [d, setD] = useState({ description: bot.description ?? '', interactions_url: bot.interactions_url ?? '', public: !!bot.public, event_types: (bot.event_types ?? []) as string[] });
  const [stats, setStats] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  /** Bac à sable : un serveur privé de test avec le bot déjà installé. */
  const sandbox = async () => {
    setBusy(true);
    try {
      const name = `Bac à sable · ${bot.username}`.slice(0, 100);
      const existing = S().serverList.find((x: any) => x.name === name && x.owner_id === S().me?.id);
      let sid = existing?.id;
      if (!sid) {
        const sp = await api('/servers', { body: { name, is_public: false } });
        setS({ servers: { ...S().servers, [sp.server.id]: sp } });
        sid = sp.server.id;
      }
      await api(`/servers/${sid}/apps`, { body: { bot_id: bot.id } }).catch((e: any) => { if (!/déjà/i.test(e.message)) throw e; });
      await refreshServerList();
      closeModal();
      navigate({ view: 'server', serverId: sid });
      toast(existing ? 'Bac à sable ouvert' : 'Bac à sable créé : essayez vos commandes ici');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    try {
      await api(`/me/bots/${bot.id}`, { method: 'PATCH', body: d });
      toast('Bot enregistré');
      onChange();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const avatar = async (picked?: File) => {
    const f = picked && (await cropImage(picked, 'avatar'));
    if (!f) return;
    try {
      const up = await uploadFile(f, f.name);
      await api(`/me/bots/${bot.id}`, { method: 'PATCH', body: { avatar_url: up.url } });
      onChange();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <section className="bot-card">
      <div className="row">
        <label className="avatar-pick" title="Changer l'image"><Avatar user={bot} size={44} /><input type="file" accept="image/*" hidden onChange={(e) => void avatar(e.target.files?.[0])} /></label>
        <div className="grow"><b translate="no">{bot.username}</b> <span className={`bot-tag ${bot.verified ? 'verified' : ''}`}>{bot.verified && <Ic n="check" />}BOT</span><br /><small>ID {bot.id} · {bot.servers} serveur(s) · {bot.commands.length} commande(s)</small></div>
        <button onClick={() => copy(String(bot.id))} title="Copier l'ID"><Ic n="copy" /></button>
      </div>
      <label>Description<textarea rows={2} maxLength={400} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      <label>Adresse des interactions (facultative, https)<input placeholder="https://mon-bot.example/interactions" value={d.interactions_url} onChange={(e) => setD({ ...d, interactions_url: e.target.value })} /></label>
      {bot.interactions_secret && d.interactions_url && (
        <div className="row"><small className="grow">Secret de signature (vérifie <code>X-Velox-Signature</code>) : gardez-le privé.</small><button onClick={() => copy(bot.interactions_secret)}><Ic n="copy" /> Copier le secret</button></div>
      )}
      <Toggle checked={d.public} onChange={(v) => setD({ ...d, public: v })} label="Bot public" hint="N'importe quel administrateur de serveur peut l'ajouter avec son ID." />
      {d.interactions_url && (
        <details>
          <summary>Événements envoyés à cette adresse ({d.event_types.length})</summary>
          <small className="hint">Pour un bot sans connexion permanente : Zouplin envoie ces événements en POST signé, comme les interactions.</small>
          <div className="row wrap">
            {BOT_EVENTS.map((t) => (
              <label key={t} className="row" style={{ gap: 4 }}>
                <input type="checkbox" checked={d.event_types.includes(t)} onChange={(e) => setD({ ...d, event_types: e.target.checked ? [...d.event_types, t] : d.event_types.filter((x) => x !== t) })} />
                <code>{t}</code>
              </label>
            ))}
          </div>
        </details>
      )}
      {bot.commands.length > 0 && <small>Commandes : {bot.commands.map((c: any) => (c.type === 'slash' || !c.type ? '/' : '☰ ') + c.name).join(', ')}</small>}
      {stats && (
        <div>
          <div className="bot-stats">
            <div><b>{stats.servers}</b><small>serveur(s)</small></div>
            <div><b>{stats.members}</b><small>membres touchés</small></div>
            <div><b>{stats.totals.commands}</b><small>commandes (30 j)</small></div>
            <div><b>{stats.totals.clicks}</b><small>clics (30 j)</small></div>
            <div><b>{stats.totals.modals}</b><small>formulaires (30 j)</small></div>
            <div><b>{stats.totals.reactions}</b><small>réactions (30 j)</small></div>
            <div><b>{stats.totals.undelivered}</b><small>non reçues (hors ligne)</small></div>
            {d.event_types.length > 0 && <div><b>{stats.totals.events_sent} / {stats.totals.events_failed}</b><small>événements envoyés / échoués</small></div>}
          </div>
          {stats.days.length > 0 && (() => {
            const max = Math.max(1, ...stats.days.map((x: any) => x.commands + x.clicks + x.modals + x.reactions));
            return <div className="bot-spark" title="Utilisation par jour (30 jours)">{stats.days.map((x: any) => <i key={x.day} title={`${x.day} : ${x.commands} commande(s), ${x.clicks} clic(s)`} style={{ height: `${((x.commands + x.clicks + x.modals + x.reactions) / max) * 100}%` }} />)}</div>;
          })()}
        </div>
      )}
      <div className="row wrap">
        <button className="primary" onClick={() => void save()}>Enregistrer</button>
        <button disabled={busy} onClick={() => void sandbox()} title="Crée un serveur privé de test avec ce bot"><Ic n="flask" /> Tester mon bot</button>
        <button onClick={() => (stats ? setStats(null) : void api(`/me/bots/${bot.id}/stats`).then(setStats).catch((e) => toast(e.message, 'error')))}><Ic n="chart" /> {stats ? 'Masquer les stats' : 'Statistiques'}</button>
        <button onClick={async () => { if (await uiConfirm('Générer un nouveau jeton ? L\'ancien cessera de fonctionner.')) { const r = await api(`/me/bots/${bot.id}/token`, { method: 'POST' }); onToken(r.token); } }}><Ic n="key" /> Nouveau jeton</button>
        <button className="danger" onClick={async () => { if (await uiConfirm(`Supprimer le bot ${bot.username} ? Il quittera tous ses serveurs.`)) { await api(`/me/bots/${bot.id}`, { method: 'DELETE' }); onChange(); } }}><Ic n="trash" /> Supprimer</button>
      </div>
    </section>
  );
}

/** Paramètres du serveur → Bots : applications de développeurs installées. */
export function ServerApps({ serverId }: { serverId: number }) {
  const [list, setList] = useState<any[] | null>(null);
  const [id, setId] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const load = () => api(`/servers/${serverId}/apps`).then(setList).catch(() => setList([]));
  useEffect(() => void load(), [serverId]);
  useEffect(() => {
    setPreview(null);
    if (!/^\d+$/.test(id)) return;
    const t = setTimeout(() => void api(`/bots/${id}`).then(setPreview).catch(() => setPreview(false)), 300);
    return () => clearTimeout(t);
  }, [id]);
  return (
    <section className="bot-card">
      <h3><Ic n="puzzle" /> Applications (bots de développeurs)</h3>
      <div className="row">
        <input className="grow" placeholder="ID du bot à ajouter" value={id} onChange={(e) => setId(e.target.value.trim())} />
        <button className="primary" disabled={!preview} onClick={async () => {
          try {
            await api(`/servers/${serverId}/apps`, { body: { bot_id: Number(id) } });
            toast('Bot ajouté');
            setId('');
            void load();
          } catch (e: any) {
            toast(e.message, 'error');
          }
        }}>Ajouter</button>
      </div>
      {preview && <div className="row"><Avatar user={preview} size={28} /><b translate="no">{preview.username}</b><small translate="no">{preview.description}</small></div>}
      {preview === false && <small className="error-text">Bot introuvable ou privé.</small>}
      {list?.map((b) => (
        <div key={b.id} className="friend-row">
          <Avatar user={b} size={32} />
          <div className="row-info"><b>{b.username} <span className="bot-tag">BOT</span></b><small>{b.commands.map((c: any) => '/' + c.name).join(' ') || 'Aucune commande'}</small></div>
          <button className="icon-btn danger" title="Retirer" onClick={async () => { if (await uiConfirm(`Retirer ${b.username} du serveur ?`)) { await api(`/servers/${serverId}/apps/${b.id}`, { method: 'DELETE' }); void load(); } }}><Ic n="trash" /></button>
        </div>
      ))}
    </section>
  );
}

// ------------------------------------------------------------------ Calendrier des événements

function icsDate(d: Date) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
const icsText = (s: string) => (s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

export function downloadIcs(serverName: string, events: any[]) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Zouplin//Calendrier//FR', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${icsText(serverName)}`];
  for (const e of events) {
    const start = new Date(e.starts_at);
    const end = e.ends_at ? new Date(e.ends_at) : new Date(start.getTime() + 3600_000);
    lines.push('BEGIN:VEVENT', `UID:velox-event-${e.id}@velox-panel.org`, `DTSTAMP:${icsDate(new Date())}`, `DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`,
      `SUMMARY:${icsText(e.title)}`, `DESCRIPTION:${icsText(e.description ?? '')}`, `LOCATION:${icsText(e.location ?? '')}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${serverName.replace(/[^\w\- ]+/g, '').trim() || 'velox'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function MonthCalendar({ events, onPick }: { events: any[]; onPick?: (e: any) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d; });
  const cells = useMemo(() => {
    const first = new Date(month);
    const offset = (first.getDay() + 6) % 7; // lundi en premier
    const start = new Date(first);
    start.setDate(1 - offset);
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [month]);
  const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const byDay = useMemo(() => {
    const m: Record<string, any[]> = {};
    for (const e of events) (m[key(new Date(e.starts_at))] ??= []).push(e);
    return m;
  }, [events]);
  const today = key(new Date());
  const shift = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  return (
    <div className="month-cal">
      <div className="row-between">
        <button className="icon-btn" onClick={() => shift(-1)}>‹</button>
        <b>{month.toLocaleDateString(loc(), { month: 'long', year: 'numeric' })}</b>
        <button className="icon-btn" onClick={() => shift(1)}>›</button>
      </div>
      <div className="cal-grid">
        {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => <small key={i} className="cal-head">{d}</small>)}
        {cells.map((d) => {
          const evs = byDay[key(d)] ?? [];
          return (
            <div key={d.toISOString()} className={`cal-cell ${d.getMonth() !== month.getMonth() ? 'other' : ''} ${key(d) === today ? 'today' : ''}`}>
              <small>{d.getDate()}</small>
              {evs.slice(0, 2).map((e) => <span translate="no" key={e.id} className="cal-event" title={e.title} onClick={() => onPick?.(e)}>{e.title}</span>)}
              {evs.length > 2 && <small className="hint">+{evs.length - 2}</small>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Profil par serveur (Zouplin+)

export function ServerProfileModal({ serverId }: { serverId: number }) {
  const sp = useStore((s) => s.servers[serverId]);
  const me = useStore((s) => s.me);
  const [d, setD] = useState({ avatar_url: sp?.me?.avatar_url ?? '', banner_url: sp?.me?.banner_url ?? '', bio: sp?.me?.bio ?? '' });
  const plus = !!(me as any)?.plus || !!me?.is_owner;
  const pick = async (k: 'avatar_url' | 'banner_url', picked?: File) => {
    const f = picked && (await cropImage(picked, k === 'avatar_url' ? 'avatar' : 'banner'));
    if (!f) return;
    try {
      const up = await uploadFile(f, f.name);
      setD((x) => ({ ...x, [k]: up.url }));
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const save = async (body = d) => {
    try {
      await api(`/servers/${serverId}/me/profile`, { method: 'PATCH', body });
      toast('Profil du serveur enregistré');
      closeModal();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  if (!sp) return null;
  return (
    <Modal title={`Mon profil sur ${sp.server.name}`}>
      {!plus && <p className="notice"><Ic n="gem" /> Un avatar, une bannière et une bio différents par serveur : avantage Zouplin+.</p>}
      <div className="row">
        {d.avatar_url ? <img className="avatar-preview" src={mediaUrl(d.avatar_url)} alt="" /> : <Avatar user={me} size={64} />}
        <label className="button">Avatar du serveur<input type="file" accept="image/*" hidden disabled={!plus} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void pick('avatar_url', f); }} /></label>
        {d.avatar_url && <button onClick={() => setD({ ...d, avatar_url: '' })}>Retirer</button>}
      </div>
      <div className="row">
        {d.banner_url && <img className="banner-preview" src={mediaUrl(d.banner_url)} alt="" />}
        <label className="button">Bannière du serveur<input type="file" accept="image/*" hidden disabled={!plus} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void pick('banner_url', f); }} /></label>
        {d.banner_url && <button onClick={() => setD({ ...d, banner_url: '' })}>Retirer</button>}
      </div>
      <label>Bio sur ce serveur<textarea rows={3} maxLength={190} disabled={!plus} value={d.bio} onChange={(e) => setD({ ...d, bio: e.target.value })} /></label>
      <div className="row">
        <button className="primary" disabled={!plus} onClick={() => void save()}>Enregistrer</button>
        <button onClick={() => void save({ avatar_url: '', banner_url: '', bio: '' })}>Revenir au profil principal</button>
      </div>
    </Modal>
  );
}
