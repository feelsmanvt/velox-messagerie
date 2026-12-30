// Traduction de l'interface. Le français est la langue source : les textes d'interface affichés
// (nœuds texte, placeholder, title, aria-label) sont remplacés par leur traduction à la volée.
// Les contenus des utilisateurs (messages, pseudos, champs de saisie) ne sont jamais traduits.

export const LANGUAGES: { code: string; label: string; hint: string }[] = [
  { code: 'fr', label: 'Français', hint: "Langue d'origine" },
  { code: 'en', label: 'English', hint: 'Anglais' },
  { code: 'es', label: 'Español', hint: 'Espagnol' },
  { code: 'ja', label: '日本語', hint: 'Japonais' },
  { code: 'de', label: 'Deutsch', hint: 'Allemand · nouveau' },
  { code: 'pt', label: 'Português', hint: 'Portugais · nouveau' },
];

const loaders: Record<string, () => Promise<{ default: Record<string, string> }>> = {
  en: () => import('../i18n/en.json'),
  ja: () => import('../i18n/ja.json'),
  es: () => import('../i18n/es.json'),
  de: () => import('../i18n/de.json'),
  pt: () => import('../i18n/pt.json'),
};

let lang = 'fr';
let dict: Record<string, string> | null = null;
let observer: MutationObserver | null = null;
const ATTRS = ['placeholder', 'title', 'aria-label'];
// Valeur d'origine (française) de chaque nœud traduit, pour revenir en arrière ou retraduire.
const original = new WeakMap<Node, string>();
const originalAttr = new WeakMap<Element, Record<string, string>>();

/** Zones jamais traduites : messages, saisie, contenus des membres. */
const SKIP = '.msg-content, .translation-text, .vp-phrase, .sched-text, .inbox-text, .msg-author, .member-name, .chan-name, textarea, input, [contenteditable], code, pre, .no-i18n, .ctx-head-name, .mm-head, .server-head span';

export function currentLang() {
  return lang;
}

/** Traduction d'une chaîne pour le code (toasts, confirm…). */
export function t(fr: string): string {
  return (dict && dict[fr]) || fr;
}

function translated(src: string) {
  const key = src.trim();
  const tr = dict?.[key];
  return tr ? src.replace(key, tr) : src;
}

function translateText(node: Text) {
  const parent = node.parentElement;
  if (!parent || parent.closest(SKIP)) return;
  const cur = node.nodeValue ?? '';
  const known = original.get(node);
  // Déjà traduit par nous : rien à faire. Sinon React a écrit un nouveau texte : on le traduit.
  if (known !== undefined && cur === translated(known)) return;
  const key = cur.trim();
  const tr = key && dict?.[key];
  if (!tr) return;
  original.set(node, cur);
  node.nodeValue = cur.replace(key, tr);
}

function translateAttrs(el: Element) {
  if (el.closest(SKIP.replace('textarea, input, ', ''))) return;
  for (const a of ATTRS) {
    const cur = el.getAttribute(a);
    if (!cur) continue;
    const saved = originalAttr.get(el) ?? {};
    if (saved[a] !== undefined && cur === translated(saved[a])) continue;
    const tr = dict?.[cur.trim()];
    if (tr) {
      saved[a] = cur;
      originalAttr.set(el, saved);
      el.setAttribute(a, tr);
    }
  }
}

function walk(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return translateText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  translateAttrs(el);
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n: Node | null = w.nextNode();
  while (n) {
    if (n.nodeType === Node.TEXT_NODE) translateText(n as Text);
    else translateAttrs(n as Element);
    n = w.nextNode();
  }
}

/** Remet tous les textes traduits en français. */
function restore(root: Node) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n: Node | null = w.nextNode();
  while (n) {
    if (n.nodeType === Node.TEXT_NODE) {
      const o = original.get(n);
      if (o !== undefined && n.nodeValue === translated(o)) n.nodeValue = o;
    } else {
      const saved = originalAttr.get(n as Element);
      if (saved) for (const [a, v] of Object.entries(saved)) if ((n as Element).getAttribute(a) === translated(v)) (n as Element).setAttribute(a, v);
    }
    n = w.nextNode();
  }
}

export async function setLanguage(code: string) {
  const next = loaders[code] ? code : 'fr';
  if (next === lang && (next === 'fr' || dict)) return;
  observer?.disconnect();
  observer = null;
  restore(document.body);
  lang = next;
  document.documentElement.lang = next;
  if (next === 'fr') {
    dict = null;
    return;
  }
  dict = (await loaders[next]()).default;
  walk(document.body);
  observer = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') translateText(m.target as Text);
      else if (m.type === 'attributes') translateAttrs(m.target as Element);
      else m.addedNodes.forEach(walk);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
