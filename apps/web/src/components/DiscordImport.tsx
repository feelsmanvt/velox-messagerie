// Import d'un serveur Discord : rôles, catégories, salons, permissions par salon, emojis, stickers,
// soundboard, icône et bannière.
// Deux entrées : « Créer un serveur » (nouveau serveur copié de Discord) et Paramètres du serveur → Bots
// (ou la commande /importdiscord) pour recopier dans un serveur existant.
// Au choix : un lien de modèle Discord (rien à prouver, structure seulement), ou le serveur entier.
// Étapes du serveur entier : ID du serveur Discord → ajout du bot si absent → preuve de propriété au choix (connexion
// Discord, qui ajoute aussi le bot en un clic, ou rôle portant un code) → aperçu → import → rapport.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { openExternal } from '../lib/external';
import { closeModal, navigate, refreshServer, refreshServerList, S, setS, useStore } from '../lib/store';
import { Ic } from './Icon';
import { copy, Modal, Toggle } from './ui';

type Counts = { roles: number; categories: number; channels: number; forums: number; overwrites: number; emojis?: number; stickers?: number; sounds?: number; icon?: boolean; banner?: boolean };
type PlanChannel = { name: string; kind: string; forum: boolean; converted: string | null; private: boolean };
type Plan = {
  roles: { name: string; color: string | null; admin: boolean }[];
  tree: { category: string | null; channels: PlanChannel[] }[];
  counts: Counts;
  notes: string[];
};
type Check = { bot_present: boolean; bot_admin?: boolean; invite_url: string; code: string; verified?: boolean; guild?: { id: string; name: string }; plan?: Plan };
type Report = { counts: Counts; notes: string[] };

const STEPS = ['Lecture du serveur Discord', 'Téléchargement des emojis, stickers, sons, icône et bannière', 'Rôles et permissions', 'Catégories et salons', 'Permissions des salons', 'Bot de fils automatiques'];

function channelIcon(c: PlanChannel) {
  if (c.forum) return 'thread';
  if (c.kind === 'voice') return 'volume';
  if (c.kind === 'announcement') return 'megaphone';
  return 'hash';
}

function CountList({ c }: { c: Counts }) {
  return (
    <ul className="dimport-counts">
      <li><Ic n="shield" /> {c.roles} rôle(s)</li>
      <li><Ic n="folder" /> {c.categories} catégorie(s)</li>
      <li><Ic n="hash" /> {c.channels} salon(s)</li>
      <li><Ic n="thread" /> {c.forums} forum(s) avec fils automatiques</li>
      <li><Ic n="lock" /> {c.overwrites} permission(s) de salon</li>
      <li><Ic n="smile" /> {c.emojis ?? 0} emoji(s) et {c.stickers ?? 0} sticker(s)</li>
      <li><Ic n="music" /> {c.sounds ?? 0} son(s) de soundboard</li>
      {(c.icon || c.banner) && <li><Ic n="image" /> {c.icon && c.banner ? 'Icône et bannière' : c.icon ? 'Icône' : 'Bannière'} du serveur</li>}
    </ul>
  );
}

export function DiscordImportModal({ serverId, guildId }: { serverId?: number; guildId?: string }) {
  const sp = useStore((s) => (serverId ? s.servers[serverId] : null));
  const me = useStore((s) => s.me);
  const isOwner = !!sp && sp.server.owner_id === me?.id;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [gid, setGid] = useState(guildId ?? '');
  const [chk, setChk] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [name, setName] = useState('');
  const [isPublic, setPublic] = useState(false);
  const [replace, setReplace] = useState(false);
  const [step, setStep] = useState(-1);
  const [report, setReport] = useState<Report | null>(null);
  const [oauth, setOauth] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // Autorisation reçue : reste à recopier le code affiché dans le navigateur.
  const [pending, setPending] = useState(false);
  const [codeIn, setCodeIn] = useState('');
  const [link, setLink] = useState('');
  const [way, setWay] = useState<'guild' | 'template'>('guild');
  const template = way === 'template';
  const source = template ? { template: link.trim() } : { guild_id: gid.trim() };
  const pick = (w: typeof way) => { setWay(w); setChk(null); setErr(''); setName(''); setWaiting(false); setPending(false); };

  useEffect(() => {
    api<{ enabled: boolean; oauth: boolean }>('/discord-import')
      .then((r) => { setEnabled(r.enabled); setOauth(!!r.oauth); if (!r.enabled) setWay('template'); })
      .catch(() => setEnabled(false));
  }, []);
  // Après « Se connecter avec Discord » : on regarde toutes les 3 s (5 minutes au plus) si l'autorisation est arrivée.
  useEffect(() => {
    if (!waiting || chk?.verified) return;
    let n = 0;
    // L'attente n'interroge que Zouplin ; Discord n'est relu qu'une fois l'autorisation reçue.
    const t = window.setInterval(async () => {
      if (++n > 100) { setWaiting(false); return; }
      try {
        const r = await api<{ verified: boolean; pending: boolean }>(`/discord-import/oauth/status?guild_id=${encodeURIComponent(gid.trim())}`);
        if (r.pending) setPending(true);
        if (r.verified) { setWaiting(false); void verify(); }
      } catch {
        /* réessai au prochain tour */
      }
    }, 3000);
    return () => window.clearInterval(t);
  }, [waiting, chk?.verified]);
  useEffect(() => {
    if (guildId && enabled) void verify();
  }, [enabled]);

  const verify = async (silent = false) => {
    const id = gid.trim();
    if (!template && !/^\d{15,21}$/.test(id)) return setErr("Collez l'ID du serveur Discord (17 à 20 chiffres)");
    if (!silent) { setBusy(true); setErr(''); }
    try {
      const r = await api<Check>('/discord-import/check', { body: source });
      setChk(r);
      if (r.guild && !name) setName(r.guild.name);
      if (r.verified) setWaiting(false);
    } catch (e: any) {
      if (!silent) setErr(e.message);
    } finally {
      if (!silent) setBusy(false);
    }
  };

  // Connexion Discord : ajoute le bot s'il manque et prouve la propriété en une autorisation.
  const connectDiscord = async () => {
    setErr('');
    try {
      const r = await api<{ url: string }>(`/discord-import/oauth?guild_id=${encodeURIComponent(gid.trim())}`);
      openExternal(r.url);
      setPending(false);
      setWaiting(true);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const confirmCode = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('/discord-import/oauth/confirm', { body: { guild_id: gid.trim(), code: codeIn } });
      setPending(false);
      setWaiting(false);
      setCodeIn('');
      await verify();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const oauthButton = (label: string) => (
    <button className="primary" onClick={() => void connectDiscord()} disabled={busy}>
      {waiting ? <Ic n="loader" className="spin-ic" /> : <Ic n="key" />} {label}
    </button>
  );
  const waitingHint = pending ? (
    <form className="row" onSubmit={(e) => { e.preventDefault(); void confirmCode(); }}>
      <input className="mono" placeholder="Code affiché après l'autorisation Discord" value={codeIn} maxLength={12} autoComplete="off" autoFocus onChange={(e) => setCodeIn(e.target.value)} />
      <button className="primary" disabled={busy || codeIn.trim().length < 8}><Ic n="check" /> Valider</button>
    </form>
  ) : waiting && <small className="hint"><Ic n="loader" className="spin-ic" /> En attente de l'autorisation sur Discord… La page se met à jour toute seule.</small>;

  const run = async () => {
    if (replace && !(await uiConfirm('Tous les salons, catégories et rôles actuels du serveur seront supprimés, avec leurs messages. Continuer ?'))) return;
    setBusy(true);
    setErr('');
    setStep(0);
    // Progression affichée pendant que le serveur Zouplin recopie tout en une seule transaction.
    const timer = window.setInterval(() => setStep((s) => Math.min(s + 1, STEPS.length - 1)), 450);
    try {
      if (serverId) {
        const r = await api<{ report: Report }>(`/servers/${serverId}/discord-import`, { body: { ...source, replace } });
        await refreshServer(serverId);
        setReport(r.report);
      } else {
        const r = await api<{ server: any; report: Report }>('/discord-import/create', { body: { ...source, name, is_public: isPublic } });
        setS({ servers: { ...S().servers, [r.server.server.id]: r.server } });
        await refreshServerList();
        navigate({ view: 'server', serverId: r.server.server.id });
        setReport(r.report);
      }
      setStep(STEPS.length);
    } catch (e: any) {
      setErr(e.message);
      setStep(-1);
    } finally {
      window.clearInterval(timer);
      setBusy(false);
    }
  };

  const title = serverId ? 'Importer depuis Discord' : 'Créer un serveur depuis Discord';

  if (report) {
    return (
      <Modal title="Import terminé">
        <p className="dimport-ok"><Ic n="check" /> Structure recopiée depuis <b>{chk?.guild?.name ?? 'Discord'}</b>.</p>
        <CountList c={report.counts} />
        {report.notes.length > 0 && (
          <>
            <div className="bot-sub">Non copié ou adapté</div>
            <ul className="dimport-notes">{report.notes.map((n, i) => <li key={i}><Ic n="info" /> {n}</li>)}</ul>
          </>
        )}
        {!template && <p className="hint">Vous pouvez maintenant retirer le bot Zouplin de Discord si vous le souhaitez, ainsi que le rôle « {chk?.code} » si vous l'avez créé pour la vérification.</p>}
        <button className="primary full" onClick={closeModal}>Terminer</button>
      </Modal>
    );
  }

  return (
    <Modal title={title} wide>
      <div className="vx-tabs" role="tablist">
        {enabled !== false && <button role="tab" aria-selected={!template} className={template ? '' : 'active'} disabled={busy} onClick={() => pick('guild')}>Mon serveur Discord</button>}
        <button role="tab" aria-selected={template} className={template ? 'active' : ''} disabled={busy} onClick={() => pick('template')}>Lien de modèle</button>
      </div>
      {template ? <p className="hint">Collez le lien d'un modèle de serveur Discord : Zouplin recopie ses rôles, ses catégories et ses salons avec leurs permissions. Pas de bot à ajouter. Un modèle ne contient ni emojis, ni sons, ni images.</p> : <p className="hint">Zouplin recopie la structure de votre serveur Discord : rôles dans l'ordre (couleurs, permissions), catégories, salons et leurs permissions. Les forums deviennent des salons avec le bot de fils automatiques ; les emojis, stickers, sons de la soundboard, l'icône et la bannière sont copiés aussi. Les messages et les membres ne sont pas copiés.</p>}
      {err && <div className="form-error">{err}</div>}

      {template ? <>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void verify(); }}>
          <input placeholder="https://discord.new/…" aria-label="Lien de modèle" value={link} maxLength={120} disabled={busy || step >= 0} onChange={(e) => { setLink(e.target.value); setChk(null); }} />
          <button disabled={busy || step >= 0 || !link.trim()}>{busy && !chk ? <Ic n="loader" className="spin-ic" /> : <Ic n="search" />} Vérifier</button>
        </form>
        <small className="hint">Sur Discord : Paramètres du serveur → Modèle de serveur → Générer un modèle, puis copiez le lien.</small>
      </> : <>
      <div className="bot-sub">1. Serveur Discord</div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void verify(); }}>
        <input placeholder="ID du serveur Discord" value={gid} inputMode="numeric" disabled={busy || step >= 0} onChange={(e) => { setGid(e.target.value.replace(/\D/g, '')); setChk(null); }} />
        <button disabled={busy || step >= 0 || !gid}>{busy && !chk ? <Ic n="loader" className="spin-ic" /> : <Ic n="search" />} Vérifier</button>
      </form>
      <small className="hint">Sur Discord : Paramètres → Avancés → Mode développeur, puis clic droit sur le serveur → Copier l'identifiant du serveur.</small>
      </>}

      {chk && !chk.bot_present && (
        <div className="dimport-box">
          <div className="bot-sub">2. Ajouter le bot Zouplin</div>
          <p>Le bot Zouplin n'est pas sur ce serveur Discord. Ajoutez-le (il faut la permission « Gérer le serveur » sur Discord) : il demande la permission Administrateur, la seule que Discord accepte pour voir aussi les salons masqués. Zouplin ne s'en sert que pour lire : il ne crée, ne modifie et ne supprime rien sur votre serveur Discord. Vous pouvez retirer le bot une fois l'import terminé.</p>
          {oauth && <p className="hint">Le plus simple : « Se connecter avec Discord » ajoute le bot et prouve en même temps que le serveur est à vous.</p>}
          <div className="row">
            {oauth && oauthButton('Se connecter avec Discord')}
            <button className={oauth ? '' : 'primary'} onClick={() => openExternal(chk.invite_url)}><Ic n="bot" /> {oauth ? 'Ajouter seulement le bot' : 'Ajouter le bot sur Discord'}</button>
            <button onClick={() => void verify()} disabled={busy}><Ic n="retry" /> C'est fait, vérifier</button>
          </div>
          {waitingHint}
        </div>
      )}

      {chk?.bot_present && chk.bot_admin === false && (
        <div className="dimport-box">
          <div className="bot-sub"><Ic n="eyeOff" /> Les salons masqués ne seront pas importés</div>
          <p>Le bot a été ajouté avec l'ancienne permission « Voir les salons » : Discord lui cache les salons réservés à certains rôles. Ajoutez-le à nouveau pour lui donner la permission Administrateur (lecture seule côté Zouplin : il ne modifie rien), puis vérifiez.</p>
          <div className="row">
            <button className="primary" onClick={() => openExternal(chk.invite_url)}><Ic n="bot" /> Mettre à jour les permissions du bot</button>
            <button onClick={() => void verify()} disabled={busy}><Ic n="retry" /> C'est fait, vérifier</button>
          </div>
        </div>
      )}

      {chk?.bot_present && !chk.verified && (
        <div className="dimport-box">
          <div className="bot-sub">3. Prouver que le serveur est à vous</div>
          <p>Le bot est bien sur <b translate="no">{chk.guild?.name}</b>. {oauth ? 'Connectez-vous avec Discord, puis recopiez ici le code affiché :' : 'Prouvez que ce serveur Discord est à vous :'}</p>
          {oauth && (
            <>
              <div className="dimport-method">Il faut être propriétaire du serveur Discord ou y avoir la permission « Administrateur ».</div>
              <div className="row">{oauthButton('Se connecter avec Discord')}</div>
              {waitingHint}
            </>
          )}
          {!oauth && <>
          <p>Sur Discord, créez un rôle nommé exactement :</p>
          <div className="row">
            <input readOnly className="mono" value={chk.code} onFocus={(e) => e.target.select()} />
            <button onClick={() => void copy(chk.code)}><Ic n="copy" /> Copier</button>
          </div>
          <small className="hint">Paramètres du serveur → Rôles → Créer un rôle. Ce code est propre à votre compte Zouplin : personne d'autre ne peut copier votre serveur. Le rôle est ignoré à l'import et peut être supprimé ensuite.</small>
          <button onClick={() => void verify()} disabled={busy}><Ic n="retry" /> C'est fait, vérifier</button>
          </>}
        </div>
      )}

      {chk?.verified && chk.plan && (
        <div className="dimport-box">
          <div className="bot-sub">Aperçu : {chk.guild?.name}</div>
          <CountList c={chk.plan.counts} />
          <details className="dimport-tree">
            <summary>Voir les rôles et salons</summary>
            <div className="dimport-cols">
              <ul>
                {chk.plan.roles.map((r, i) => (
                  <li key={i}><span className="role-dot" style={{ background: r.color || 'var(--muted)' }} /> {r.name}{r.admin && <small className="muted"> (administrateur)</small>}</li>
                ))}
              </ul>
              <ul>
                {chk.plan.tree.filter((g) => g.category !== null || g.channels.length > 0).map((g, i) => (
                  <li key={i}>
                    {g.category !== null && <b className="dimport-cat"><Ic n="down" /> {g.category}</b>}
                    <ul>
                      {g.channels.map((c, j) => (
                        <li key={j}><Ic n={channelIcon(c)} /> {c.name}{c.private && <Ic n="lock" />}{c.converted && <small className="muted"> ({c.converted})</small>}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          </details>
          {chk.plan.notes.length > 0 && <ul className="dimport-notes">{chk.plan.notes.map((n, i) => <li key={i}><Ic n="info" /> {n}</li>)}</ul>}

          {serverId ? (
            isOwner && <Toggle checked={replace} onChange={setReplace} label="Remplacer la structure actuelle" hint="Supprime d'abord les salons (et leurs messages), catégories et rôles du serveur Zouplin. Sinon, tout est ajouté à la suite." />
          ) : (
            <>
              <label>Nom du serveur Zouplin<input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} /></label>
              <Toggle checked={isPublic} onChange={setPublic} label="Serveur public" hint="Apparaît dans « Découvrir »." />
            </>
          )}

          {step >= 0 && (
            <ol className="dimport-steps">
              {STEPS.map((s, i) => (
                <li key={s} className={i < step ? 'done' : i === step ? 'now' : ''}>
                  <Ic n={i < step ? 'check' : i === step ? 'loader' : 'more'} /> {s}
                </li>
              ))}
            </ol>
          )}
          <button className="primary full" disabled={busy || (!serverId && !name.trim())} onClick={() => void run()}>
            <Ic n="download" /> {serverId ? 'Importer dans ce serveur' : 'Créer le serveur'}
          </button>
        </div>
      )}
    </Modal>
  );
}
