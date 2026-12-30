// Rendu Markdown sûr : tout le texte est échappé AVANT la mise en forme ; seules des balises
// produites par ce module peuvent apparaître dans le HTML final.

import { FORMULA, loneDollar, toMathML } from './mathml';
import { highlight } from './noteMarkdown';
import { API_BASE, mediaUrl } from './api';
import { displayName, getUser, S } from './store';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function emojiUrl(id: number): string | null {
  for (const sp of Object.values(S().servers)) {
    const e = sp.emojis?.find((x: any) => x.id === id);
    if (e) return mediaUrl(e.url);
  }
  // Emoji d'un serveur dont on n'est pas membre : le serveur redirige vers l'image.
  return `${API_BASE}/api/emojis/${id}/image`;
}

function findChannelAny(id: number): any {
  for (const sp of Object.values(S().servers)) {
    const c = sp.channels?.find((x: any) => x.id === id);
    if (c) return { ...c, server_id: sp.server.id };
  }
  return null;
}

function inline(s: string): string {
  // `s` est déjà échappé.
  const codes: string[] = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(`<code>${c}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s
    .replace(/\|\|(.+?)\|\|/g, '<span class="spoiler" tabindex="0">$1</span>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<u>$1</u>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_(?!\s)(.+?)_(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>');
  // emojis personnalisés <:nom:id>
  s = s.replace(/&lt;:([A-Za-z0-9_]{2,32}):(\d+)&gt;/g, (_, name, id) => {
    const url = emojiUrl(Number(id));
    if (!url) return `:${name}:`;
    // Mise de côté comme le code : sinon l'adresse https de l'image serait transformée en lien plus bas.
    codes.push(`<img class="emoji" src="${esc(url)}" alt=":${name}:" title=":${name}:">`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  // mentions de rôle <@&id>
  s = s.replace(/&lt;@&amp;(\d{1,18})&gt;/g, (_, id) => {
    const n = Number(id);
    for (const p of Object.values(S().servers)) {
      const r = p.roles?.find((x: any) => x.id === n);
      if (!r) continue;
      const me = (p.me?.roles ?? []).includes(n) ? ' me' : '';
      // Couleur insérée dans un attribut style : uniquement #rrggbb (sinon injection de CSS).
      const color = typeof r.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.color) ? ` style="color:${esc(r.color)};background:color-mix(in srgb, ${esc(r.color)} 16%, transparent)"` : '';
      return `<span class="mention role${me}" data-role="${n}"${color}>@${esc(r.name)}</span>`;
    }
    return '<span class="mention role">@rôle-inconnu</span>';
  });
  // mentions <@id>
  s = s.replace(/&lt;@(\d{1,18})&gt;/g, (_, id) => {
    const n = Number(id);
    const u = getUser(n);
    const me = S().me?.id === n ? ' me' : '';
    return `<span class="mention${me}" data-user="${n}">@${esc(u ? displayName(u) : 'utilisateur-' + n)}</span>`;
  });
  // salons <#id> : cliquables
  s = s.replace(/&lt;#(\d{1,18})&gt;/g, (_, id) => {
    const ch = findChannelAny(Number(id));
    return `<span class="mention chan-link" data-channel="${id}">#${esc(ch?.name ?? 'salon-inconnu')}</span>`;
  });
  s = s.replace(/(^|\s)@(everyone|here)\b/g, '$1<span class="mention everyone">@$2</span>');
  s = s.replace(/(^|[\s(])@([A-Za-z0-9_.]{2,32})/g, (all, pre, name) => {
    const u = Object.values(S().users).find((x) => x.username.toLowerCase() === name.toLowerCase());
    if (!u) return all;
    const me = S().me?.id === u.id ? ' me' : '';
    return `${pre}<span class="mention${me}" data-user="${u.id}">@${esc(displayName(u))}</span>`;
  });
  // liens (protégés par l'analyse anti-phishing au clic)
  s = s.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g, (url) => {
    const raw = url.replace(/&amp;/g, '&');
    return `<a href="#" data-link="${esc(raw)}" rel="noopener noreferrer">${url}</a>`;
  });
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

const LANGS: Record<string, string> = {
  js: 'JavaScript', javascript: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TypeScript', py: 'Python', python: 'Python', rs: 'Rust', rust: 'Rust',
  sh: 'Shell', bash: 'Bash', shell: 'Shell', ps1: 'PowerShell', powershell: 'PowerShell', html: 'HTML', css: 'CSS', json: 'JSON', sql: 'SQL', java: 'Java', kt: 'Kotlin', kotlin: 'Kotlin',
  c: 'C', cpp: 'C++', cs: 'C#', csharp: 'C#', go: 'Go', php: 'PHP', rb: 'Ruby', ruby: 'Ruby', yaml: 'YAML', yml: 'YAML', toml: 'TOML', lua: 'Lua', md: 'Markdown', xml: 'XML', swift: 'Swift', dart: 'Dart',
};
const COPY_ICON = '<svg class="ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

/** Bloc de code : nom du langage, bouton « Copier » (clic géré dans Shell) et couleurs si le langage est indiqué. */
function codeCard(lang: string, code: string): string {
  const name = lang ? (Object.hasOwn(LANGS, lang.toLowerCase()) ? LANGS[lang.toLowerCase()] : lang) : 'Code';
  // Très long : affiché sans couleurs, pour ne pas ralentir la conversation.
  const body = lang && code.length < 20000 ? highlight(esc(code), lang) : esc(code);
  return `<div class="code-card"><div class="code-head"><span>${esc(name)}</span><button type="button" class="code-copy">${COPY_ICON}<span>Copier</span></button></div>` +
    `<pre class="codeblock"${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${body}</code></pre></div>`;
}

export function renderMarkdown(src: string): string {
  if (!src) return '';
  const blocks: string[] = [];
  // Marqueurs internes (blocs de code mis de côté) : jamais acceptés dans le texte d'origine.
  let text = src.replace(/[\u0000\u0001\u0002]/g, '').replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    blocks.push(codeCard(lang, code.replace(/\n$/, '')));
    return `\u0001${blocks.length - 1}\u0001`;
  });
  // Formules $$…$$ (ou $…$ dans une phrase) : seules sur leur ligne, elles sont centrées en grand ; sinon elles suivent la phrase.
  const maths: string[] = [];
  text = text.replace(FORMULA, (all, long, short, at: number, whole: string) => {
    const f = long ?? (loneDollar(whole, at) ? short : '');
    if (!f?.trim()) return all;
    const alone = /(^|\n)[ \t]*$/.test(whole.slice(0, at)) && /^[ \t]*(\n|$)/.test(whole.slice(at + all.length));
    const ml = toMathML(f, alone);
    if (!ml) return all;
    if (alone) { blocks.push(`<div class="math-block">${ml}</div>`); return `\u0001${blocks.length - 1}\u0001`; }
    maths.push(ml);
    return `\u0002${maths.length - 1}\u0002`;
  });
  text = esc(text);
  const lines = text.split('\n');
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let quote: string[] = [];
  const flushQuote = () => {
    if (quote.length) {
      out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`);
      quote = [];
    }
  };
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  for (const line of lines) {
    const block = line.match(/^\u0001(\d+)\u0001$/);
    if (block) {
      flushQuote();
      closeList();
      out.push(blocks[Number(block[1])]);
      continue;
    }
    const q = line.match(/^&gt; ?(.*)$/);
    if (q) {
      closeList();
      quote.push(q[1]);
      continue;
    }
    flushQuote();
    const h = line.match(/^(#{1,3}) (.+)$/);
    if (h) {
      closeList();
      out.push(`<h${h[1].length + 2} class="md-h${h[1].length}">${inline(h[2])}</h${h[1].length + 2}>`);
      continue;
    }
    const ul = line.match(/^\s*[-*] (.+)$/);
    const ol = line.match(/^\s*\d+[.)] (.+)$/);
    if (ul || ol) {
      const kind = ul ? 'ul' : 'ol';
      if (list !== kind) {
        closeList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li>${inline((ul ?? ol)![1])}</li>`);
      continue;
    }
    closeList();
    out.push(line.trim() === '' ? '<br>' : `<span class="md-line">${inline(line)}</span><br>`);
  }
  flushQuote();
  closeList();
  let html = out.join('');
  html = html.replace(/\u0001(\d+)\u0001/g, (_, i) => blocks[Number(i)]).replace(/\u0002(\d+)\u0002/g, (_, i) => maths[Number(i)]);
  return html.replace(/(<br>)+$/, '');
}

/** Texte brut pour les aperçus de notifications. */
/** Rôle d'un des serveurs chargés, d'après son identifiant. */
export function roleById(id: number): any | null {
  for (const p of Object.values(S().servers)) {
    const r = p.roles?.find((x: any) => x.id === id);
    if (r) return r;
  }
  return null;
}

/** Mentions codées (<@id>, <@&id>) → texte lisible (@pseudo, @Rôle), pour les aperçus et notifications. */
export function mentionsToText(src: string): string {
  if (/^https:\/\/static\.klipy\.com\/\S+$/.test(src)) return 'GIF';
  return src
    .replace(/<@&(\d{1,18})>/g, (_, id) => '@' + (roleById(Number(id))?.name ?? 'rôle'))
    .replace(/<@!?(\d{1,18})>/g, (_, id) => '@' + displayName(getUser(Number(id))));
}

export function plainPreview(src: string, max = 100): string {
  return mentionsToText(src).replace(/```[\s\S]*?```/g, '[code]').replace(/\|\|.+?\|\|/g, '▒▒▒').replace(/[*_~`>#]/g, '').slice(0, max);
}

/** Texte avec emojis seuls → rendu grand format. */
export function isEmojiOnly(src: string): boolean {
  const t = src.trim();
  return t.length > 0 && t.length <= 24 && /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\s|<:\w+:\d+>|‍|️)+$/u.test(t);
}
