// Générateur du centre d'aide Zouplin : produit des pages statiques dans public/aide/
// à partir de content.mjs. Lancé avant chaque build (npm run aide / npm run build).
// Les pages sont servies telles quelles par le serveur (comme /docs/css.html), sans connexion.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, ARTICLES, ANNONCES, DOCS, POPULAR } from './content.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public', 'aide');
const lucideDir = join(here, '..', 'node_modules', 'lucide-react', 'dist', 'esm', 'icons');

// ------------------------------------------------------------------ Icônes Lucide (SVG en ligne)
const iconCache = new Map();
async function icon(name, cls = 'ico') {
  if (!iconCache.has(name)) {
    let src = await readFile(join(lucideDir, name + '.mjs'), 'utf8');
    const alias = /export \{ default \} from '\.\/([a-z0-9-]+)\.mjs'/.exec(src); // icône renommée
    if (alias) src = await readFile(join(lucideDir, alias[1] + '.mjs'), 'utf8');
    const body = [...src.matchAll(/\[\s*"(\w+)",\s*\{([^}]*)\}\s*\]/g)]
      .map(([, tag, attrs]) => {
        const a = [...attrs.matchAll(/(\w+):\s*"([^"]*)"/g)].filter(([, k]) => k !== 'key').map(([, k, v]) => `${k}="${v}"`).join(' ');
        return `<${tag} ${a}/>`;
      })
      .join('');
    if (!body) throw new Error('Icône Lucide introuvable : ' + name);
    iconCache.set(name, body);
  }
  return `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconCache.get(name)}</svg>`;
}
// Remplace les marqueurs {{i:nom}} du contenu par l'icône correspondante.
async function withIcons(html) {
  const names = [...new Set([...html.matchAll(/\{\{i:([a-z0-9-]+)\}\}/g)].map((m) => m[1]))];
  for (const n of names) html = html.replaceAll(`{{i:${n}}}`, await icon(n, 'ico inline'));
  return html;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\{\{i:[a-z0-9-]+\}\}/g, '').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
const catOf = (a) => CATEGORIES.find((c) => c.id === a.cat);
const artUrl = (a) => `/aide/a/${a.slug}.html`;
const catUrl = (c) => `/aide/c/${c.id}.html`;

// ------------------------------------------------------------------ Gabarit commun
async function page({ title, description, body, search = true }) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/aide/assets/aide.css">
</head>
<body>
<header class="top">
  <div class="wrap top-in">
    <a class="brand" href="/aide/"><img class="logo" src="/favicon.svg" width="30" height="30" alt=""><span>Zouplin <b>Centre d'aide</b></span></a>
    ${search ? await searchBox('small') : ''}
    <nav class="top-nav">
      <a class="m-only" href="/aide/recherche.html" aria-label="Rechercher">${await icon('search')}</a>
      <a href="/aide/annonces.html">${await icon('megaphone')}<span>Annonces</span></a>
      <a href="/docs/css.html">${await icon('book-open')}<span>Documentation</span></a>
      <a class="btn" href="/">${await icon('message-square')}<span>Ouvrir Zouplin</span></a>
    </nav>
  </div>
</header>
<main>
${body}
</main>
<footer class="foot">
  <div class="wrap foot-in">
    <span>Zouplin — messagerie libre, rapide et confidentielle.</span>
    <nav><a href="/aide/">Accueil de l'aide</a><a href="/aide/annonces.html">Notes de version</a><a href="/docs/css.html">Guide CSS</a><a href="/uptime/">État des services</a><a href="/legal/confidentialite.html">Confidentialité</a><a href="/legal/conditions.html">Conditions</a><a href="/legal/mentions.html">Mentions légales</a><a href="/">Ouvrir Zouplin</a></nav>
  </div>
</footer>
<script src="/aide/assets/search-index.js"></script>
<script src="/aide/assets/aide.js"></script>
</body>
</html>
`;
}

async function searchBox(size) {
  return `<form class="search ${size}" role="search" action="/aide/recherche.html" autocomplete="off">
    ${await icon('search')}
    <input type="search" name="q" placeholder="Rechercher dans l'aide (ex. : rôles, 2FA, partage d'écran)" aria-label="Rechercher dans l'aide">
    <div class="results" hidden></div>
  </form>`;
}

async function crumbs(items) {
  const chev = await icon('chevron-right', 'ico sep');
  return `<nav class="crumbs">${items.map(([l, h]) => (h ? `<a href="${h}">${esc(l)}</a>` : `<span>${esc(l)}</span>`)).join(chev)}</nav>`;
}

async function articleList(list) {
  const chev = await icon('chevron-right', 'ico go');
  return `<ul class="list">${list.map((a) => `<li><a href="${artUrl(a)}"><span><b>${esc(a.title)}</b><small>${esc(a.summary)}</small></span>${chev}</a></li>`).join('')}</ul>`;
}

// ------------------------------------------------------------------ Pages
async function homePage() {
  const cats = [];
  for (const c of CATEGORIES) {
    const n = ARTICLES.filter((a) => a.cat === c.id).length;
    cats.push(`<a class="card cat" href="${catUrl(c)}">${await icon(c.icon, 'ico big')}<b>${esc(c.title)}</b><small>${esc(c.desc)}</small><span class="count">${n} article${n > 1 ? 's' : ''}</span></a>`);
  }
  const popular = POPULAR.map((s) => ARTICLES.find((a) => a.slug === s)).filter(Boolean);
  const news = [];
  for (const n of ANNONCES.slice(0, 3)) {
    news.push(`<a class="news" href="/aide/annonces.html#${n.id}"><time>${esc(n.date)}</time><b>${esc(n.title)}</b><small>${esc(n.summary)}</small></a>`);
  }
  const docs = [];
  for (const d of DOCS) docs.push(`<a class="card doc" href="${d.href}">${await icon(d.icon, 'ico big')}<b>${esc(d.title)}</b><small>${esc(d.desc)}</small></a>`);
  return page({
    title: "Centre d'aide Zouplin",
    description: "Tutoriels, documentation et annonces de Zouplin : serveurs, rôles, bots, appels, flammes, sécurité, thèmes et applications.",
    search: false,
    body: `<section class="hero">
  <div class="wrap">
    <h1>Comment pouvons-nous vous aider ?</h1>
    <p>Tutoriels pas à pas, documentation et nouveautés de Zouplin.</p>
    ${await searchBox('big')}
  </div>
</section>
<div class="wrap">
  <h2 class="sec">Parcourir par thème</h2>
  <div class="grid cats">${cats.join('')}</div>
  <div class="cols">
    <section><h2 class="sec">Articles populaires</h2>${await articleList(popular)}</section>
    <section><h2 class="sec">Dernières annonces</h2><div class="news-list">${news.join('')}</div>
      <a class="more" href="/aide/annonces.html">Toutes les notes de version ${await icon('arrow-right')}</a></section>
  </div>
  <h2 class="sec">Documentation</h2>
  <div class="grid docs">${docs.join('')}</div>
  <section class="contact card">
    ${await icon('life-buoy', 'ico big')}
    <div><b>Vous ne trouvez pas votre réponse ?</b><small>Posez votre question dans le salon d'entraide du serveur officiel Zouplin : l'équipe et la communauté vous répondent.</small></div>
    <a class="btn" href="/">Ouvrir Zouplin</a>
  </section>
</div>`,
  });
}

async function categoryPage(c) {
  const list = ARTICLES.filter((a) => a.cat === c.id);
  return page({
    title: `${c.title} — Centre d'aide Zouplin`,
    description: c.desc,
    body: `<div class="wrap narrow">
  ${await crumbs([["Centre d'aide", '/aide/'], [c.title]])}
  <header class="cat-head">${await icon(c.icon, 'ico big')}<div><h1>${esc(c.title)}</h1><p class="lead">${esc(c.desc)}</p></div></header>
  ${await articleList(list)}
</div>`,
  });
}

async function articlePage(a) {
  const c = catOf(a);
  const siblings = ARTICLES.filter((x) => x.cat === a.cat);
  const related = (a.related ?? []).map((s) => ARTICLES.find((x) => x.slug === s)).filter(Boolean);
  const side = siblings.map((x) => `<a href="${artUrl(x)}"${x === a ? ' class="active" aria-current="page"' : ''}>${esc(x.title)}</a>`).join('');
  const idx = siblings.indexOf(a);
  const prev = siblings[idx - 1];
  const next = siblings[idx + 1];
  return page({
    title: `${a.title} — Centre d'aide Zouplin`,
    description: a.summary,
    body: `<div class="wrap">
  ${await crumbs([["Centre d'aide", '/aide/'], [c.title, catUrl(c)], [a.title]])}
  <div class="article-layout">
    <aside class="side"><b>${await icon(c.icon)} ${esc(c.title)}</b>${side}</aside>
    <article class="article">
      <h1>${esc(a.title)}</h1>
      <p class="lead">${esc(a.summary)}</p>
      ${await withIcons(a.body)}
      ${related.length ? `<h2>Articles liés</h2>${await articleList(related)}` : ''}
      <nav class="pager">
        ${prev ? `<a href="${artUrl(prev)}">${await icon('arrow-left')}<span><small>Précédent</small>${esc(prev.title)}</span></a>` : '<span></span>'}
        ${next ? `<a class="next" href="${artUrl(next)}"><span><small>Suivant</small>${esc(next.title)}</span>${await icon('arrow-right')}</a>` : '<span></span>'}
      </nav>
    </article>
  </div>
</div>`,
  });
}

async function annoncesPage() {
  const items = [];
  for (const n of ANNONCES) {
    items.push(`<article class="release" id="${n.id}">
  <header><time>${esc(n.date)}</time>${n.tag ? `<span class="tag">${esc(n.tag)}</span>` : ''}</header>
  <h2>${esc(n.title)}</h2>
  ${await withIcons(n.body)}
</article>`);
  }
  return page({
    title: "Annonces et notes de version — Centre d'aide Zouplin",
    description: 'Toutes les nouveautés, corrections et mises à jour de Zouplin (site, application PC, application Android).',
    body: `<div class="wrap narrow">
  ${await crumbs([["Centre d'aide", '/aide/'], ['Annonces']])}
  <header class="cat-head">${await icon('megaphone', 'ico big')}<div><h1>Annonces et notes de version</h1><p class="lead">Les nouveautés et correctifs de Zouplin, du plus récent au plus ancien. Le site et les applications se mettent à jour d’un clic, sans réinstaller.</p></div></header>
  <div class="releases">${items.join('')}</div>
</div>`,
  });
}

async function searchPage() {
  return page({
    title: "Recherche — Centre d'aide Zouplin",
    description: "Résultats de recherche dans le centre d'aide Zouplin.",
    search: false,
    body: `<div class="wrap narrow">
  ${await crumbs([["Centre d'aide", '/aide/'], ['Recherche']])}
  <h1>Rechercher</h1>
  ${await searchBox('big')}
  <div id="full-results" class="full-results"></div>
</div>`,
  });
}

// ------------------------------------------------------------------ Index de recherche
function searchIndex() {
  const items = ARTICLES.map((a) => ({ t: a.title, s: a.summary, u: artUrl(a), c: catOf(a).title, k: (a.keywords ?? []).join(' '), b: strip(a.body).slice(0, 4000) }));
  for (const n of ANNONCES) items.push({ t: n.title, s: n.summary, u: '/aide/annonces.html#' + n.id, c: 'Annonces', k: n.tag ?? '', b: strip(n.body).slice(0, 2000) });
  for (const d of DOCS) items.push({ t: d.title, s: d.desc, u: d.href, c: 'Documentation', k: d.keywords ?? '', b: '' });
  return 'window.AIDE_INDEX=' + JSON.stringify(items) + ';\n';
}

// ------------------------------------------------------------------ Écriture
// Vérifie que chaque image citée existe et que chaque lien interne mène à une page connue.
async function check() {
  const known = new Set(['/aide/', '/aide/annonces.html', '/aide/recherche.html', '/docs/css.html', '/docs/ia.html', '/docs/webhooks.html', '/docs/bots.html', '/download/', '/uptime/', '/legal/confidentialite.html', '/legal/conditions.html', '/legal/regles.html', '/legal/mentions.html', '/server', '/idees', '/']);
  for (const c of CATEGORIES) known.add(catUrl(c));
  for (const a of ARTICLES) known.add(artUrl(a));
  const slugs = new Set();
  for (const a of ARTICLES) {
    if (slugs.has(a.slug)) throw new Error('Slug en double : ' + a.slug);
    slugs.add(a.slug);
    if (!catOf(a)) throw new Error('Catégorie inconnue pour ' + a.slug);
    for (const [, src] of a.body.matchAll(/src="\/aide\/img\/([^"]+)"/g)) await readFile(join(out, 'img', src)).catch(() => { throw new Error(`Image manquante dans ${a.slug} : ${src}`); });
    for (const [, href] of a.body.matchAll(/href="(\/[^"#]*)/g)) if (!known.has(href)) throw new Error(`Lien inconnu dans ${a.slug} : ${href}`);
    for (const r of a.related ?? []) if (!slugs.has(r) && !ARTICLES.some((x) => x.slug === r)) throw new Error(`Article lié inconnu dans ${a.slug} : ${r}`);
  }
}

await check();
for (const d of ['a', 'c']) await rm(join(out, d), { recursive: true, force: true });
await mkdir(join(out, 'a'), { recursive: true });
await mkdir(join(out, 'c'), { recursive: true });
await mkdir(join(out, 'assets'), { recursive: true });
await writeFile(join(out, 'index.html'), await homePage());
await writeFile(join(out, 'annonces.html'), await annoncesPage());
await writeFile(join(out, 'recherche.html'), await searchPage());
for (const c of CATEGORIES) await writeFile(join(out, 'c', c.id + '.html'), await categoryPage(c));
for (const a of ARTICLES) await writeFile(join(out, 'a', a.slug + '.html'), await articlePage(a));
// Articles renommés : l'ancienne adresse, déjà publique, renvoie vers la nouvelle.
for (const [old, slug] of [['mon-lievre', 'mon-lapin']]) await writeFile(join(out, 'a', old + '.html'), `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Page déplacée</title><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=/aide/a/${slug}.html"><p><a href="/aide/a/${slug}.html">Cette page a changé d’adresse.</a></p></html>\n`);
await writeFile(join(out, 'assets', 'search-index.js'), searchIndex());
for (const f of ['aide.css', 'aide.js']) await writeFile(join(out, 'assets', f), await readFile(join(here, f)));
console.log(`Centre d'aide : ${ARTICLES.length} articles, ${CATEGORIES.length} catégories, ${ANNONCES.length} annonces → public/aide/`);
