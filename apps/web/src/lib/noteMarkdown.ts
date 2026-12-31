// Rendu Markdown des salons de notes (document complet, pas un message) : titres 1 à 6, gras,
// italique, barré, listes à puces et numérotées (imbriquées), cases à cocher, citations, blocs de
// code colorés, tableaux, liens externes, images, ligne de séparation, liens internes
// `[[Nom de la note]]` / `[[Nom|texte]]` et tags `#tag`.
// Sûreté : tout le texte est échappé AVANT la mise en forme ; seules les balises produites ici
// apparaissent dans le HTML. Les liens passent par l'analyse anti-phishing (data-link).

import { mediaUrl } from './api';
import { extImg } from './extimg';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Adresse sûre pour un lien ou une image : http(s), ou fichier envoyé sur Zouplin (/media/…). */
function safeUrl(raw: string): string | null {
  const u = unesc(raw.trim());
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('/media/') || u.startsWith('/api/')) return mediaUrl(u);
  return null;
}

// ------------------------------------------------------------------ Coloration du code

const KEYWORDS = new Set(
  ('abstract as async await break case catch class const continue crate def default defer del do elif else enum export extends false fn for from func ' +
    'function go if impl import in interface is lambda let loop match mod module mut new nil none null of package pass pub raise return self static ' +
    'struct super switch this throw trait true try type typeof use var void where while with yield select insert update delete into values create table ' +
    'alter drop and or not join left right inner on group by order having limit begin end then when echo local int float bool string char long double').split(' '),
);

/** Coloration légère et générique (mots-clés, chaînes, commentaires, nombres), sur du code déjà échappé. */
export function highlight(code: string, lang: string): string {
  const hashComment = /^(py|python|sh|bash|shell|ps1|powershell|rb|ruby|yaml|yml|toml|r|pl|perl)$/i.test(lang);
  const dashComment = /^(sql|lua|hs|haskell)$/i.test(lang);
  const re = new RegExp(
    [
      '(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*' + (hashComment ? '|#[^\\n]*' : '') + (dashComment ? '|--[^\\n]*' : '') + ')', // commentaires
      '(&quot;(?:[^&\\n]|&(?!quot;))*?&quot;|&#39;(?:[^&\\n]|&(?!#39;))*?&#39;|`[^`]*`)', // chaînes
      '(&(?:#\\d+|[a-z]+);)', // caractère échappé : laissé tel quel
      '\\b(\\d+(?:\\.\\d+)?)\\b', // nombres
      '\\b([A-Za-z_][A-Za-z0-9_]*)\\b', // mots
    ].join('|'),
    'g',
  );
  return code.replace(re, (m, com, str, ent, num, word, at: number) => {
    if (ent) return m;
    if (com) return `<span class="tk-com">${com}</span>`;
    if (str) return `<span class="tk-str">${str}</span>`;
    if (num) return `<span class="tk-num">${num}</span>`;
    if (word && KEYWORDS.has(word.toLowerCase())) return `<span class="tk-kw">${word}</span>`;
    if (word && code[at + m.length] === '(') return `<span class="tk-fn">${word}</span>`;
    return m;
  });
}

// ------------------------------------------------------------------ En ligne

function inline(s: string): string {
  // `s` est déjà échappé. Code, liens et images sont mis de côté pour ne pas être reformatés.
  const keep: string[] = [];
  const hold = (html: string) => {
    keep.push(html);
    return `\u0000${keep.length - 1}\u0000`;
  };
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
  // Image : ![texte](adresse)
  s = s.replace(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g, (all, alt, url) => {
    const u = safeUrl(url);
    if (!u) return all;
    const i = extImg(u);
    return hold(`<img class="note-img" src="${esc(i.src)}"${i['data-ext'] ? ` data-ext="${esc(i['data-ext'])}"` : ''} alt="${alt}" loading="lazy">`);
  });
  // Lien : [texte](adresse)
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (all, text, url) => {
    const u = safeUrl(url);
    return u ? hold(`<a href="#" data-link="${esc(u)}" rel="noopener noreferrer">${text}</a>`) : all;
  });
  // Lien interne : [[Nom]] ou [[Nom|texte]]
  s = s.replace(/\[\[([^\]\n|]{1,100})(?:\|([^\]\n]{1,100}))?\]\]/g, (_, name, label) =>
    hold(`<a href="#" class="note-link" data-note="${name.trim()}">${(label ?? name).trim()}</a>`),
  );
  // Adresses nues
  s = s.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g, (url) => hold(`<a href="#" data-link="${esc(unesc(url))}" rel="noopener noreferrer">${url}</a>`));
  s = s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_(?!\s)(.+?)_(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/==(.+?)==/g, '<mark>$1</mark>');
  // Tags : #idée, #projet/2026 (pas les ancres de titre ni les couleurs #fff au milieu d'un mot)
  s = s.replace(/(^|[\s(])#([\p{L}\p{N}_\-/]{1,32})/gu, (all, pre, tag) => (/^\d+$/.test(tag) ? all : `${pre}<a href="#" class="note-tag" data-tag="${tag.toLowerCase()}">#${tag}</a>`));
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]);
}

// ------------------------------------------------------------------ Blocs

type ListFrame = { kind: 'ul' | 'ol'; indent: number };

/**
 * Markdown → HTML. Les cases à cocher portent `data-task="n"` (n-ième case du document), pour que
 * l'aperçu puisse cocher directement dans le texte.
 */
export function renderNote(src: string): string {
  if (!src) return '';
  const blocks: string[] = [];
  let text = src.replace(/\r\n?/g, '\n').replace(/^```([a-zA-Z0-9_+#.-]*)[^\n]*\n([\s\S]*?)^```[ \t]*$/gm, (_, lang, code) => {
    const body = highlight(esc(code.replace(/\n$/, '')), lang);
    blocks.push(`<pre class="codeblock note-code"${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${body}</code></pre>`);
    return `\u0001${blocks.length - 1}\u0001`;
  });
  text = esc(text);
  const lines = text.split('\n');
  const out: string[] = [];
  const stack: ListFrame[] = [];
  let quote: string[] = [];
  let para: string[] = [];
  let task = 0;
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote>${renderNoteInner(quote)}</blockquote>`);
    quote = [];
  };
  const closeLists = (indent = -1) => {
    while (stack.length && stack[stack.length - 1].indent > indent) out.push(`</li></${stack.pop()!.kind}>`);
  };
  const flushAll = () => {
    flushPara();
    flushQuote();
    closeLists();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const block = line.match(/^\u0001(\d+)\u0001$/);
    if (block) {
      flushAll();
      out.push(blocks[Number(block[1])]);
      continue;
    }
    const q = line.match(/^&gt; ?(.*)$/);
    if (q) {
      flushPara();
      closeLists();
      quote.push(q[1]);
      continue;
    }
    flushQuote();
    if (/^\s*$/.test(line)) {
      flushPara();
      closeLists();
      continue;
    }
    const h = line.match(/^(#{1,6}) (.+?)\s*#*$/);
    if (h) {
      flushAll();
      const n = h[1].length;
      const id = 'h-' + unesc(h[2]).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
      out.push(`<h${n} class="note-h" id="${esc(id)}">${inline(h[2])}</h${n}>`);
      continue;
    }
    if (/^ {0,3}([-*_])( ?\1){2,}\s*$/.test(line)) {
      flushAll();
      out.push('<hr>');
      continue;
    }
    // Tableau : ligne d'en-tête | a | b |, puis | --- | :---: |
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flushAll();
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const aligns = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      const al = (k: number) => (aligns[k] ? ` style="text-align:${aligns[k]}"` : '');
      const head = cells(line).map((c, k) => `<th${al(k)}>${inline(c)}</th>`).join('');
      i += 2;
      const rows: string[] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(`<tr>${cells(lines[i]).map((c, k) => `<td${al(k)}>${inline(c)}</td>`).join('')}</tr>`);
        i++;
      }
      i--;
      out.push(`<div class="note-table"><table><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+[.)]) (.*)$/);
    if (li) {
      flushPara();
      const indent = li[1].replace(/\t/g, '    ').length;
      const kind: 'ul' | 'ol' = /\d/.test(li[2]) ? 'ol' : 'ul';
      closeLists(indent);
      const top = stack[stack.length - 1];
      if (!top || top.indent < indent) {
        stack.push({ kind, indent });
        const start = kind === 'ol' ? parseInt(li[2], 10) : 1;
        out.push(`<${kind}${kind === 'ol' && start !== 1 ? ` start="${start}"` : ''}><li>`);
      } else if (top.kind !== kind) {
        out.push(`</li></${stack.pop()!.kind}>`);
        stack.push({ kind, indent });
        out.push(`<${kind}><li>`);
      } else out.push('</li><li>');
      const t = li[3].match(/^\[([ xX])\] (.*)$/);
      if (t) {
        const done = t[1] !== ' ';
        out.push(`<label class="note-task ${done ? 'done' : ''}"><input type="checkbox" data-task="${task++}"${done ? ' checked' : ''}><span>${inline(t[2])}</span></label>`);
      } else out.push(inline(li[3]));
      continue;
    }
    // Suite d'un élément de liste (ligne indentée) ou paragraphe.
    if (stack.length && /^\s+\S/.test(line)) {
      out.push('<br>' + inline(line.trim()));
      continue;
    }
    closeLists();
    para.push(line);
  }
  flushAll();
  return out.join('').replace(/\u0001(\d+)\u0001/g, (_, i) => blocks[Number(i)]);
}

/** Contenu d'une citation : rendu comme un petit document (sans blocs de code mis de côté). */
function renderNoteInner(lines: string[]): string {
  return lines.map((l) => (l.trim() ? inline(l) : '')).join('<br>');
}

/** Liens internes d'un texte : noms des notes visées (casse d'origine), sans doublon (casse ignorée). */
export function noteLinks(src: string): string[] {
  const out = new Map<string, string>();
  for (const m of src.matchAll(/\[\[([^\]\n|]{1,100})(?:\|[^\]\n]*)?\]\]/g)) {
    const name = m[1].trim();
    if (!out.has(name.toLowerCase())) out.set(name.toLowerCase(), name);
  }
  return [...out.values()];
}

/** Coche ou décoche la n-ième case du document (dans l'ordre d'apparition, hors blocs de code). */
export function toggleTask(src: string, n: number): string {
  let count = 0;
  let inCode = false;
  return src
    .split('\n')
    .map((line) => {
      if (/^```/.test(line)) inCode = !inCode;
      if (inCode) return line;
      const m = line.match(/^(\s*(?:[-*+]|\d+[.)]) )\[([ xX])\]( .*)$/);
      if (!m) return line;
      if (count++ !== n) return line;
      return `${m[1]}[${m[2] === ' ' ? 'x' : ' '}]${m[3]}`;
    })
    .join('\n');
}

/** Texte brut court (aperçu dans les listes). */
export function notePlain(src: string, max = 140): string {
  const t = src.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`~|[\]()!-]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
