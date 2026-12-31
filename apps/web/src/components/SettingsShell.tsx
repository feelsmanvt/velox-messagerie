// Cadre commun des fenêtres de réglages. Sur ordinateur : liste rangée par sujet, à gauche.
// Sur téléphone : la liste occupe l'écran, une rubrique s'ouvre à la place, « Retour » y revient.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t as tr } from '../lib/i18n';
import { closeModal } from '../lib/store';
import { Ic, type IconName } from './Icon';
import { Modal, useNarrow } from './ui';

export type SettingsItem<K extends string> = {
  key?: K; icon: IconName; label: string;
  /** Mots que l'on peut taper pour trouver la rubrique. */
  words?: string;
  badge?: number; danger?: boolean;
  /** Une action (lien, déconnexion…) au lieu d'une rubrique. */
  run?: () => void;
};
export type SettingsGroup<K extends string> = [title: string, items: SettingsItem<K>[]];

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function SettingsShell<K extends string>({ title, groups, tab, setTab, direct, children }: {
  title: string; groups: SettingsGroup<K>[]; tab: K; setTab: (k: K) => void;
  /** Rubrique demandée par un bouton ailleurs : elle s'ouvre tout de suite. */
  direct?: boolean; children: ReactNode;
}) {
  const narrow = useNarrow();
  const [page, setPage] = useState(!!direct);
  const [q, setQ] = useState('');
  const pageRef = useRef(page);
  pageRef.current = page;
  const inPage = narrow && page;

  // « Retour » du téléphone : de la rubrique à la liste, puis de la liste à Zouplin.
  useEffect(() => {
    if (!narrow) return;
    let on = true;
    const push = () => history.pushState({ ...history.state, vxSettings: true }, '');
    const back = () => {
      if (history.state?.vxSettings) return;
      if (pageRef.current) { setPage(false); push(); } else { on = false; closeModal(); }
    };
    push();
    window.addEventListener('popstate', back);
    return () => {
      window.removeEventListener('popstate', back);
      if (on && history.state?.vxSettings) history.back();
    };
  }, [narrow]);

  const t = plain(q.trim());
  const list = groups
    .map(([name, items]) => [name, items.filter((i) => !t || plain(`${i.label} ${name} ${i.words ?? ''} ${tr(i.label)} ${tr(name)}`).includes(t))] as const)
    .filter(([, items]) => items.length);
  const label = groups.flatMap(([, items]) => items).find((i) => i.key === tab)?.label;

  return (
    <Modal title={inPage ? label : title} wide onBack={inPage ? () => setPage(false) : undefined}>
      <div className={`settings ${page ? 'in-page' : ''}`}>
        <nav className="settings-nav" aria-label={title}>
          <label className="settings-find"><Ic n="search" /><input type="search" placeholder="Rechercher un réglage" aria-label="Rechercher un réglage" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          {list.map(([name, items]) => (
            <div className="settings-group" role="group" aria-label={name} key={name}>
              <small>{name}</small>
              {items.map((i) => (
                <button
                  key={i.label}
                  className={`${i.key && tab === i.key ? 'active' : ''} ${i.danger ? 'danger' : ''}`.trim()}
                  aria-current={i.key && tab === i.key ? 'page' : undefined}
                  onClick={() => { if (i.run) return i.run(); setTab(i.key!); setPage(true); }}
                >
                  <Ic n={i.icon} /><span>{i.label}</span>
                  {!!i.badge && <b className="settings-badge">{i.badge}</b>}
                  {!i.run && <Ic n="right" className="settings-go" />}
                </button>
              ))}
            </div>
          ))}
          {!list.length && <p className="hint">Aucun réglage trouvé.</p>}
        </nav>
        {(!narrow || page) && <div className="settings-body" key={tab}>{children}</div>}
      </div>
    </Modal>
  );
}
