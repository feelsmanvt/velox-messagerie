// Traduction de l'interface. Le français est la langue source : les textes d'interface affichés
// (nœuds texte, placeholder, title, aria-label) sont remplacés par leur traduction à la volée.
// Les contenus des utilisateurs (messages, pseudos, champs de saisie) ne sont jamais traduits :
// `translate="no"` ou la classe `no-i18n` protège un élément et tout ce qu'il contient.
//
// Clés des dictionnaires : le texte français exact, ou un motif avec des valeurs variables.
//   {0} : n'importe quel texte (nom, date…), jamais traduit.   {#0} : un nombre.
//   Singulier et pluriel sont deux clés (« {#0} membre », « {#0} membres »).
// React coupe « Vu par {n} personnes » en plusieurs nœuds : les nœuds texte voisins sont recollés
// avant la recherche. Un texte composé avec « · » est cherché entier, puis morceau par morceau.

import { API_BASE } from './api';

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
const ATTRS = ['placeholder', 'title', 'aria-label', 'data-placeholder'];
const LOCALES: Record<string, string> = { fr: 'fr-FR', en: 'en-GB', es: 'es-ES', ja: 'ja-JP', de: 'de-DE', pt: 'pt-BR' };
// Valeur d'origine (française) de chaque nœud, et ce que nous y avons écrit : permet de revenir en
// arrière et de savoir si React a changé le texte depuis.
type Written = { src: string; out: string };
const original = new WeakMap<Node, Written>();
const originalAttr = new WeakMap<Element, Record<string, Written>>();

/** Zones jamais traduites : messages, saisie, contenus des membres. */
const SKIP_ATTR = '.msg-content, .translation-text, .vp-phrase, .sched-text, .inbox-text, .msg-author, .member-name, .chan-name, [contenteditable], code, pre, .no-i18n, [translate="no"], .ctx-head-name, .mm-head, .server-head span';
const SKIP = 'textarea, input, ' + SKIP_ATTR;

export function currentLang() {
  return lang;
}

/** Langue des dates et des nombres (« fr-FR », « en-GB »…). */
export function loc() {
  return LOCALES[lang] ?? 'fr-FR';
}

/** Traduction d'une chaîne pour le code (toasts, confirm…). */
export function t(fr: string): string {
  return translate(fr) ?? fr;
}

/** Mot repris au milieu d'une phrase : sans majuscule, sauf en allemand où les noms la gardent. */
export const tl = (fr: string) => (lang === 'de' ? t(fr) : t(fr).toLowerCase());

/** Traduction d'un motif : f('{0} et {1}', a, b). Pour les textes trop courts pour être reconnus à l'écran. */
export function f(key: string, ...args: (string | number)[]): string {
  return fill(dict?.[key] ?? key, args.map(String));
}

const fill = (s: string, args: string[]) => s.replace(/\{#?(\d+)\}/g, (_, i) => args[Number(i)] ?? '');

// ------------------------------------------------------------------ Motifs

type Pattern = { key: string; re: RegExp; order: number[]; weight: number };
let byHead = new Map<string, Pattern[]>(); // motif qui commence par du texte : rangé par ses 3 premières lettres
let byTail = new Map<string, Pattern[]>(); // motif qui finit par du texte : par ses 3 dernières
let others: Pattern[] = [];
let plurals = new Map<string, string>(); // « {#0} membre » vers « {#0} membres »
const EXPLICIT_PLURAL_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['{#0} compte a', '{#0} comptes ont'],
  ['{#0} a', '{#0} ont'],
  ["{#0} personne l'a signalé", "{#0} personnes l'ont signalé"],
  ['{#0} personne sort', '{#0} personnes sortent'],
  ['{#0} personne a voté', '{#0} personnes ont voté'],
];
const cache = new Map<string, string | null>();
const HOLE = /\{#?\d+\}/g;
const NUMBER = '[+\\-\u2212]?\\d[\\d\\s.,:/]*';
// Une valeur n'est retraduite que si c'est une quantité ou une date relative écrite par l'interface.
const RELATIVE = /^(\{#|il y a |dans \{#|depuis \{#|aujourd'hui|hier|demain|à l'instant)/i;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

function compile() {
  byHead = new Map();
  byTail = new Map();
  others = [];
  plurals = new Map();
  cache.clear();
  const seen = new Map<string, string>();
  for (const key of Object.keys(dict ?? {})) {
    if (!/\{#?\d/.test(key)) continue;
    const parts = key.split(HOLE);
    const weight = parts.join('').replace(/[^\p{L}]/gu, '').length;
    // « {0} et {1} » reconnaîtrait n'importe quelle phrase : réservé à f().
    if (weight < 3 && !key.includes('{#')) continue;
    const order: number[] = [];
    let re = '';
    let at = 0;
    for (const m of key.matchAll(HOLE)) {
      re += escape(key.slice(at, m.index)) + (m[0][1] === '#' ? `(${NUMBER}?)` : '(.+?)');
      order.push(Number(/\d+/.exec(m[0])![0]));
      at = m.index + m[0].length;
    }
    const p: Pattern = { key, re: new RegExp(`^${re}${escape(key.slice(at))}$`, 'su'), order, weight };
    const first = parts[0];
    const last = parts[parts.length - 1];
    const put = (map: Map<string, Pattern[]>, k: string) => (map.get(k) ?? map.set(k, []).get(k)!).push(p);
    if (first.length >= 3) put(byHead, first.slice(0, 3));
    else if (last.length >= 3) put(byTail, last.slice(-3));
    else others.push(p);
    if (key.includes('{#')) {
      const stem = key.replace(/(\p{L}{2,})[sx](?!\p{L})/gu, '$1');
      const twin = seen.get(stem);
      if (twin) plurals.set(twin.length < key.length ? twin : key, twin.length < key.length ? key : twin);
      else seen.set(stem, key);
    }
  }
  for (const [singular, plural] of EXPLICIT_PLURAL_PAIRS) {
    if (dict?.[singular] && dict[plural]) plurals.set(singular, plural);
  }
  // À texte égal, la ponctuation en plus (« … de {0} : {1} ») est plus précise.
  const literal = (k: string) => k.replace(HOLE, '').length;
  const sort = (l: Pattern[]) => l.sort((a, b) => b.weight - a.weight || literal(b.key) - literal(a.key));
  byHead.forEach(sort);
  byTail.forEach(sort);
  sort(others);
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function byPattern(key: string, relativeOnly = false, dotsOnly = false): string | null {
  for (const list of [byHead.get(key.slice(0, 3)), byTail.get(key.slice(-3)), others]) {
    for (const p of list ?? []) {
      if (relativeOnly && !RELATIVE.test(p.key) || dotsOnly && !p.key.includes('·')) continue;
      const m = p.re.exec(key);
      if (!m) continue;
      const args: string[] = [];
      p.order.forEach((n, i) => { args[n] = value(m[i + 1]); });
      // Le français dit « 0 membre » ; les autres langues, « 0 members ».
      const use = m[1] === '0' && p.key.startsWith('{#') ? plurals.get(p.key) ?? p.key : p.key;
      return fill(dict![use], args);
    }
  }
  return null;
}

/** Valeur prise dans un motif : un nom reste tel quel, « 3 jours » ou « il y a 2 h » est traduit. */
const value = (s: string) => (/^(\d|il y a |dans \d|depuis \d|aujourd'hui|hier|demain|à l'instant)/i.test(s) ? dict![s] ?? byPattern(s, true) ?? s : s);

/** Traduction d'un texte affiché, ou null s'il n'est pas dans le dictionnaire. */
function translate(src: string): string | null {
  if (!dict) return null;
  const key = norm(src);
  if (key.length < 2 && !dict[key]) return null;
  let out = cache.get(key);
  if (out === undefined) {
    out = dict[key] ?? (key.length > 1200 ? null : (key.includes('·') ? byPattern(key, false, true) ?? bySegments(key) : null) ?? byPattern(key));
    if (cache.size > 6000) cache.clear();
    cache.set(key, out);
  }
  if (out === null) return null;
  return /^\s*/.exec(src)![0] + out + /\s*$/.exec(src)![0];
}

function bySegments(key: string): string | null {
  if (!key.includes('·')) return null;
  let found = false;
  const out = key.split(/(\s*·\s*)/).map((s, i) => {
    if (i % 2 || !s) return s;
    // Un mot seul avec une majuscule peut être un nom (salon « Musique ») : on n'y touche pas.
    const tr = (/^\p{Ll}|\s/u.test(s) ? dict![s] : undefined) ?? byPattern(s);
    if (tr) found = true;
    return tr ?? s;
  });
  return found ? out.join('') : null;
}

// ------------------------------------------------------------------ Page

const sourceOf = (n: Text) => {
  const w = original.get(n);
  return w && w.out === n.nodeValue ? w.src : n.nodeValue ?? '';
};

function write(n: Text, src: string, out: string) {
  original.set(n, { src, out });
  if (n.nodeValue !== out) n.nodeValue = out;
}

/** Traduit le groupe de nœuds texte voisins auquel `node` appartient. */
function translateText(node: Text) {
  const parent = node.parentElement;
  if (!parent) return;
  let first = node;
  while (first.previousSibling?.nodeType === Node.TEXT_NODE) first = first.previousSibling as Text;
  const group: Text[] = [];
  for (let n: Node | null = first; n?.nodeType === Node.TEXT_NODE; n = n.nextSibling) group.push(n as Text);
  const src = group.map(sourceOf);
  const known = group.some((n) => original.has(n));
  const out = translate(src.join(''));
  if (out !== null || known || group.length > 1) {
    if (parent.closest(SKIP)) return;
    if (out !== null) group.forEach((n, i) => write(n, src[i], i ? '' : out));
    // Phrase inconnue : chaque morceau garde sa propre traduction, sinon son texte d'origine.
    // Un mot seul avec une majuscule y est sans doute un nom : on le laisse.
    else group.forEach((n, i) => { const tr = group.length < 2 || /^\s*\p{Ll}|\S\s+\S/u.test(src[i]) ? translate(src[i]) : null; if (tr !== null || original.has(n)) write(n, src[i], tr ?? src[i]); });
  }
}

function translateAttrs(el: Element) {
  for (const a of ATTRS) {
    const cur = el.getAttribute(a);
    if (!cur) continue;
    const saved = originalAttr.get(el) ?? {};
    const src = saved[a] && saved[a].out === cur ? saved[a].src : cur;
    const out = translate(src);
    if (out === null || out === cur || el.closest(SKIP_ATTR)) continue;
    saved[a] = { src, out };
    originalAttr.set(el, saved);
    el.setAttribute(a, out);
  }
}

function each(root: Node, text: (n: Text) => void, element: (e: Element) => void) {
  if (root.nodeType === Node.TEXT_NODE) return text(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  element(root as Element);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) text(n as Text);
    else element(n as Element);
  }
}

// Un groupe est traité une fois, à partir de son premier nœud.
const walk = (root: Node) => each(root, (n) => { if (n === root || n.previousSibling?.nodeType !== Node.TEXT_NODE) translateText(n); }, translateAttrs);

/** Remet tous les textes traduits en français. */
function restore(root: Node) {
  each(root, (n) => {
    const w = original.get(n);
    if (w && w.out === n.nodeValue) n.nodeValue = w.src;
    original.delete(n);
  }, (el) => {
    const saved = originalAttr.get(el);
    if (saved) for (const [a, w] of Object.entries(saved)) if (el.getAttribute(a) === w.out) el.setAttribute(a, w.src);
    originalAttr.delete(el);
  });
}

function changed(list: MutationRecord[]) {
  // Nos propres écritures sont retirées de la file plus bas : tout ce qui arrive ici vient de React.
  for (const m of list) {
    if (m.type === 'characterData') original.delete(m.target);
    else if (m.type === 'attributes') { const s = originalAttr.get(m.target as Element); if (s) delete s[m.attributeName!]; }
  }
  for (const m of list) {
    if (m.type === 'characterData') translateText(m.target as Text);
    else if (m.type === 'attributes') translateAttrs(m.target as Element);
    else {
      m.addedNodes.forEach(walk);
      // Un morceau de phrase retiré ou ajouté change le groupe qui l'entourait.
      for (const n of [m.previousSibling, m.nextSibling]) if (n?.nodeType === Node.TEXT_NODE && n.parentNode) translateText(n as Text);
    }
  }
  observer?.takeRecords();
}

const listeners = new Set<() => void>();
/** Prévient quand la langue affichée change (les dates et les textes composés sont à refaire). */
export function onLanguage(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// ------------------------------------------------------------------ Corrections des membres

const FIX = 'velox.tr.';
/** Phrases corrigées et acceptées par l'équipe Zouplin, gardées pour le prochain démarrage. */
function savedFixes(code: string): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(FIX + code) ?? '{}'); } catch { return {}; }
}
/** Seulement des phrases connues : une correction ne peut pas en ajouter. */
function applyFixes(file: Record<string, string>, fixes: Record<string, string>) {
  for (const [k, v] of Object.entries(fixes)) if (k in file && typeof v === 'string') file[k] = v;
}
async function refreshFixes(code: string) {
  const r = await fetch(`${API_BASE}/api/translations/live/${code}`).catch(() => null);
  if (!r?.ok) return;
  const next = JSON.stringify(await r.json().catch(() => ({})));
  if (next === JSON.stringify(savedFixes(code))) return;
  try { localStorage.setItem(FIX + code, next); } catch { /* stockage plein */ }
  // Une phrase retirée doit retrouver sa version d'origine : le dictionnaire est relu en entier.
  if (lang === code) { const file = await loadDict(code); if (lang === code) { restore(document.body); dict = file; compile(); walk(document.body); observer?.takeRecords(); listeners.forEach((fn) => fn()); } }
}

/** Dictionnaire d'une langue, corrections comprises. Sans prototype : un message « constructor » ne doit rien trouver. */
export async function loadDict(code: string): Promise<Record<string, string>> {
  const file = Object.assign(Object.create(null), (await loaders[code]()).default);
  applyFixes(file, savedFixes(code));
  return file;
}

/** Phrases du dictionnaire visibles à l'écran, hors de la fenêtre ouverte. */
export function shownPhrases(d: Record<string, string>): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    const k = norm(s);
    if (k in d) return void out.add(k);
    for (const list of [byHead.get(k.slice(0, 3)), byTail.get(k.slice(-3)), others]) for (const p of list ?? []) if (p.re.test(k)) return void out.add(p.key);
  };
  each(document.body, (n) => { const p = n.parentElement; if (p && !p.closest('.modal, script, style, ' + SKIP) && p.getClientRects().length) add(sourceOf(n)); },
    (e) => { if (!e.closest('.modal') && e.getClientRects().length) for (const a of ATTRS) { const v = originalAttr.get(e)?.[a]?.src ?? e.getAttribute(a); if (v) add(v); } });
  return [...out];
}

let wanted = 'fr';
export async function setLanguage(code: string) {
  const next = loaders[code] ? code : 'fr';
  if (next === wanted) return;
  wanted = next;
  const file = next === 'fr' ? null : await loadDict(next);
  if (wanted !== next) return;
  observer?.disconnect();
  observer = null;
  restore(document.body);
  lang = next;
  document.documentElement.lang = next;
  dict = file;
  compile();
  if (dict) {
    walk(document.body);
    observer = new MutationObserver(changed);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  listeners.forEach((fn) => fn());
  if (dict) void refreshFixes(next);
}
