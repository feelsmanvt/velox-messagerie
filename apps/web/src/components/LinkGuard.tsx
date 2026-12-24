import { api } from '../lib/api';
import { openExternal, isWebUrl } from '../lib/external';
import { openModal } from '../lib/store';

/** Analyse un lien avant ouverture et affiche un avertissement s'il est suspect. */
export async function checkLink(url: string) {
  if (!isWebUrl(url)) return;
  let verdict: any = { risk: 'suspicious', reasons: ['Analyse indisponible'], url, host: '' };
  try {
    verdict = await api(`/links/check?url=${encodeURIComponent(url)}`);
  } catch {
    /* on avertit par défaut */
  }
  if (verdict.risk === 'safe') {
    openExternal(url);
    return;
  }
  openModal('linkWarning', { verdict, url });
}
