import type { ReactNode } from 'react';
import { API_BASE } from '../lib/api';
import { openExternal } from '../lib/external';

type Page = 'confidentialite' | 'conditions' | 'regles' | 'mentions';
const PAGES: [Page, string][] = [['confidentialite', 'Confidentialité'], ['conditions', 'Conditions'], ['regles', 'Règles'], ['mentions', 'Mentions légales']];
/** Les textes sont toujours lus sur le site : l'application PC ou Android affiche ainsi la version en vigueur. */
export const legalUrl = (p: Page) => `${API_BASE || location.origin}/legal/${p}.html`;

export function LegalLink({ page, children }: { page: Page; children: ReactNode }) {
  return <a href={legalUrl(page)} target="_blank" rel="noopener noreferrer" onClick={(e) => { e.preventDefault(); openExternal(legalUrl(page)); }}>{children}</a>;
}

export function LegalLinks() {
  return <nav className="legal-links" aria-label="Textes légaux">{PAGES.map(([p, label]) => <LegalLink key={p} page={p}>{label}</LegalLink>)}</nav>;
}
