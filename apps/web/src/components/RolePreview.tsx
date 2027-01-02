// « Voir comme un membre » : bandeau en haut du salon et panneau « Ce que ce rôle peut faire ».
import { roleView, startPreview, stopPreview, usePreview } from '../lib/preview';
import { PERMS, useStore } from '../lib/store';
import { Ic } from './Icon';

export const roleLabel = (r: any) => (r?.is_default ? 'Tous les membres' : r?.name ?? '');

export function PreviewBar({ serverId }: { serverId: number }) {
  const roleId = usePreview(serverId);
  const roles = useStore((s) => s.servers[serverId]?.roles);
  if (!roleId || !roles) return null;
  const sorted = [...roles].sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default) || b.position - a.position);
  return (
    <div className="preview-bar" role="status">
      <Ic n="eye" />
      <span className="grow"><small>Aperçu avec le rôle</small><b>{roleLabel(roles.find((r) => r.id === roleId))}</b></span>
      <select aria-label="Changer de rôle" value={roleId} onChange={(e) => startPreview(serverId, Number(e.target.value))}>
        {sorted.map((r) => <option key={r.id} value={r.id}>{roleLabel(r)}</option>)}
      </select>
      <button onClick={stopPreview}>Quitter</button>
    </div>
  );
}

const Can = ({ ok, children }: { ok: boolean; children: React.ReactNode }) => <div className={`can-line ${ok ? '' : 'no'}`} role="img" aria-label={`${[children].flat().join('')} : ${ok ? 'oui' : 'non'}`}><Ic n={ok ? 'check' : 'x'} /><span>{children}</span></div>;

export function PreviewPanel({ serverId, channelId }: { serverId: number; channelId: number }) {
  const roleId = usePreview(serverId);
  const sp = useStore((s) => s.servers[serverId]);
  if (!roleId || !sp) return null;
  const v = roleView(sp, roleId);
  const ch: any = sp.channels.find((c) => c.id === channelId);
  const p = v.channels.get(channelId) ?? 0;
  const has = (f: number, from = p) => (from & f) === f;
  const rooms = sp.channels.filter((c: any) => c.kind !== 'counter');
  const seen = rooms.filter((c) => v.channels.get(c.id)).length;
  return (
    <div className="preview-panel">
      {ch && (
        <section>
          <small>Dans {ch.name}</small>
          <Can ok={has(PERMS.VIEW_CHANNELS)}>Lire les messages</Can>
          {ch.kind === 'voice' || ch.kind === 'stage' ? (
            <><Can ok={has(PERMS.CONNECT)}>Se connecter</Can><Can ok={has(PERMS.SPEAK)}>Parler</Can><Can ok={has(PERMS.VIDEO)}>Caméra et écran</Can></>
          ) : ch.kind === 'note' ? (
            <><Can ok={has(PERMS.EDIT_NOTES)}>Modifier la note</Can><Can ok={has(PERMS.COMMENT_NOTES)}>Commenter</Can></>
          ) : ch.kind === 'minecraft' ? null : ch.kind === 'project' ? (
            <><Can ok={has(PERMS.CREATE_TASKS)}>Créer des tâches</Can><Can ok={has(PERMS.EDIT_TASKS)}>Modifier les tâches</Can></>
          ) : (
            <>
              <Can ok={has(PERMS.ADD_REACTIONS)}>Ajouter une réaction</Can>
              <Can ok={has(PERMS.SEND_MESSAGES) && (ch.kind !== 'announcement' || has(PERMS.MANAGE_MESSAGES))}>Envoyer un message</Can>
              <Can ok={has(PERMS.MENTION_EVERYONE)}>Mentionner tout le monde</Can>
            </>
          )}
        </section>
      )}
      <section>
        <small>Dans le serveur</small>
        <Can ok={seen > 0}>Voit {seen} salon{seen > 1 ? 's' : ''} sur {rooms.length}</Can>
        <Can ok={has(PERMS.CREATE_INVITES, v.perms)}>Créer une invitation</Can>
        <Can ok={has(PERMS.MANAGE_CHANNELS, v.perms)}>Gérer les salons</Can>
      </section>
      <p className="hint">Vous gardez vos droits. Pendant cet aperçu, vous ne pouvez ni écrire ni modifier le serveur.</p>
    </div>
  );
}
