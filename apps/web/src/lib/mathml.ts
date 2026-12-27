// Formules : un sous-ensemble courant de LaTeX traduit en MathML, affiché par le navigateur.
// Aucune bibliothèque. Toute la sortie est construite ici, et chaque texte est échappé.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const LETTERS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ', emptyset: '∅', varnothing: '∅', Re: 'ℜ', Im: 'ℑ', degree: '°',
};
const OPS: Record<string, string> = {
  cdot: '⋅', times: '×', div: '÷', pm: '±', mp: '∓', ast: '∗', circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝', ll: '≪', gg: '≫',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', implies: '⟹', iff: '⟺', mapsto: '↦',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩', setminus: '∖', forall: '∀', exists: '∃', neg: '¬', land: '∧', wedge: '∧', lor: '∨', vee: '∨',
  ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', perp: '⊥', parallel: '∥', angle: '∠', mid: '∣', prime: '′', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
};
const BIG: Record<string, string> = { sum: '∑', prod: '∏', bigcup: '⋃', bigcap: '⋂' };
const FUNCS = new Set(['sin', 'cos', 'tan', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'cot', 'log', 'ln', 'exp', 'det', 'dim', 'ker', 'arg', 'deg', 'gcd']);
const LIMITS = new Set(['lim', 'max', 'min', 'sup', 'inf']);
const ACCENTS: Record<string, string> = { hat: '^', widehat: '^', bar: '¯', overline: '¯', vec: '→', tilde: '~', dot: '˙', ddot: '¨' };
const SETS: Record<string, string> = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼' };
const DELIMS: Record<string, string> = { '\\{': '{', '\\}': '}', '\\|': '‖', '\\langle': '⟨', '\\rangle': '⟩', '\\lfloor': '⌊', '\\rfloor': '⌋', '\\lceil': '⌈', '\\rceil': '⌉', '\\lvert': '|', '\\rvert': '|', '.': '' };
const SPACES: Record<string, string> = { '\\,': '.17em', '\\:': '.22em', '\\;': '.28em', '\\ ': '.33em', '\\quad': '1em', '\\qquad': '2em' };
const ENVS: Record<string, [string, string]> = { matrix: ['', ''], pmatrix: ['(', ')'], bmatrix: ['[', ']'], vmatrix: ['|', '|'], cases: ['{', ''], aligned: ['', ''] };

class Bad extends Error {}
type Node = { html: string; limits?: boolean };

/** Formule en MathML, ou null si elle n'est pas comprise (le texte d'origine est alors affiché). */
export function toMathML(src: string, block = false): string | null {
  const text = src.trim();
  if (!text || text.length > 1000) return null;
  const toks = text.match(/\\[a-zA-Z]+|\\[\s\S]|\d+(?:[.,]\d+)?|\s+|[\s\S]/gu) ?? [];
  let i = 0;
  let depth = 0;
  const peek = () => { while (i < toks.length && /^\s+$/.test(toks[i])) i++; return toks[i]; };
  const next = () => { const t = peek(); i++; return t; };
  const fence = (s: string) => (s ? `<mo stretchy="true" fence="true">${esc(s)}</mo>` : '');
  const delim = () => { const t = next(); if (t === undefined) throw new Bad(); return DELIMS[t] ?? (/^[()[\]|/<>]$/.test(t) ? t : (() => { throw new Bad(); })()); };
  /** Contenu brut d'un groupe { … } (texte, nom d'environnement). */
  const rawGroup = () => {
    if (next() !== '{') throw new Bad();
    let s = '';
    for (;;) { const t = toks[i++]; if (t === undefined) throw new Bad(); if (t === '}') return s; s += t.replace(/^\\(?=[^a-zA-Z])/, ''); }
  };
  const row = (stop: (t: string) => boolean): string => {
    if (++depth > 40) throw new Bad();
    let out = '';
    for (;;) {
      const t = peek();
      if (t === undefined || stop(t)) break;
      out += scripts();
    }
    depth--;
    return `<mrow>${out}</mrow>`;
  };
  const group = (): string => {
    if (peek() === '{') {
      i++;
      const r = row((t) => t === '}');
      if (next() !== '}') throw new Bad();
      return r;
    }
    // Sans accolades, seul le premier chiffre compte, comme en LaTeX : \frac13 = 1/3.
    if (/^\d./.test(toks[i] ?? '')) toks.splice(i, 1, ...toks[i]);
    return atom().html;
  };
  const scripts = (): string => {
    const base = atom();
    let sub = '', sup = '';
    for (;;) {
      const t = peek();
      if (t === '_' && !sub) { i++; sub = group(); }
      else if (t === '^' && !sup) { i++; sup = group(); }
      else if (t === "'" && !sup) { let n = 0; while (peek() === "'") { i++; n++; } sup = `<mo>${'′'.repeat(n)}</mo>`; }
      else break;
    }
    if (!sub && !sup) return base.html;
    const [u, o, uo] = base.limits && block ? ['munder', 'mover', 'munderover'] : ['msub', 'msup', 'msubsup'];
    return sub && sup ? `<${uo}>${base.html}${sub}${sup}</${uo}>` : sub ? `<${u}>${base.html}${sub}</${u}>` : `<${o}>${base.html}${sup}</${o}>`;
  };
  const atom = (): Node => {
    const t = next();
    if (t === undefined || t === '}' || t === '&' || t === '\\\\') throw new Bad();
    if (t === '{') { i--; return { html: group() }; }
    if (t === '^' || t === '_') { i--; return { html: '<mrow></mrow>' }; }
    if (/^\d/.test(t)) return { html: `<mn>${esc(t)}</mn>` };
    if (/^\p{L}$/u.test(t)) return { html: `<mi>${esc(t)}</mi>` };
    if (SPACES[t]) return { html: `<mspace width="${SPACES[t]}"></mspace>` };
    if (t[0] !== '\\') return { html: `<mo${/[()[\]|]/.test(t) ? ' stretchy="false"' : ''}>${esc(t === '-' ? '−' : t === '*' ? '∗' : t)}</mo>` };
    const c = t.slice(1);
    if (/^[{}|]$/.test(c)) return { html: `<mo stretchy="false">${esc(DELIMS[t])}</mo>` };
    if (/^[%$#&_]$/.test(c)) return { html: `<mi>${esc(c)}</mi>` };
    if (Object.hasOwn(LETTERS, c)) return { html: `<mi>${LETTERS[c]}</mi>` };
    if (Object.hasOwn(OPS, c)) return { html: `<mo>${OPS[c]}</mo>` };
    if (Object.hasOwn(BIG, c)) return { html: `<mo largeop="true" movablelimits="${!block}">${BIG[c]}</mo>`, limits: true };
    if (FUNCS.has(c)) return { html: `<mi>${c}</mi>` };
    if (LIMITS.has(c)) return { html: `<mo movablelimits="false">${c}</mo>`, limits: true };
    if (c === 'frac' || c === 'dfrac' || c === 'tfrac') { const a = group(); return { html: `<mfrac>${a}${group()}</mfrac>` }; }
    if (c === 'binom') { const a = group(); return { html: `<mrow>${fence('(')}<mfrac linethickness="0">${a}${group()}</mfrac>${fence(')')}</mrow>` }; }
    if (c === 'sqrt') {
      if (peek() === '[') { i++; const n = row((x) => x === ']'); if (next() !== ']') throw new Bad(); return { html: `<mroot>${group()}${n}</mroot>` }; }
      return { html: `<msqrt>${group()}</msqrt>` };
    }
    if (Object.hasOwn(ACCENTS, c)) return { html: `<mover accent="true">${group()}<mo stretchy="${c.startsWith('wide') || c === 'overline'}">${ACCENTS[c]}</mo></mover>` };
    if (c === 'underline') return { html: `<munder>${group()}<mo stretchy="true">_</mo></munder>` };
    if (c === 'text' || c === 'mathrm' || c === 'operatorname') return { html: `<mtext>${esc(rawGroup())}</mtext>` };
    if (c === 'mathbb') { const g = rawGroup(); return { html: `<mi>${SETS[g] ?? esc(g)}</mi>` }; }
    if (c === 'mathbf') return { html: `<mi style="font-weight:bold">${esc(rawGroup())}</mi>` };
    if (Object.hasOwn(DELIMS, t)) return { html: `<mo stretchy="false">${esc(DELIMS[t])}</mo>` };
    if (c === 'left') {
      const a = delim();
      const body = row((x) => x === '\\right');
      if (next() !== '\\right') throw new Bad();
      return { html: `<mrow>${fence(a)}${body}${fence(delim())}</mrow>` };
    }
    if (c === 'begin') {
      const name = rawGroup();
      if (!Object.hasOwn(ENVS, name)) throw new Bad();
      const rows: string[] = [];
      let cells: string[] = [];
      for (;;) {
        cells.push(`<mtd>${row((x) => x === '&' || x === '\\\\' || x === '\\end')}</mtd>`);
        const x = next();
        if (x === '&') continue;
        rows.push(`<mtr>${cells.join('')}</mtr>`);
        cells = [];
        if (x === '\\\\') { if (peek() === '\\end') i++; else continue; }
        else if (x !== '\\end') throw new Bad();
        if (rawGroup() !== name) throw new Bad();
        break;
      }
      const [a, b] = ENVS[name];
      return { html: `<mrow>${fence(a)}<mtable${name === 'cases' ? ' columnalign="left"' : ''}>${rows.join('')}</mtable>${fence(b)}</mrow>` };
    }
    throw new Bad();
  };
  try {
    const body = row(() => false);
    return `<math${block ? ' display="block"' : ''}>${body}</math>`;
  } catch (e) {
    if (e instanceof Bad) return null;
    throw e;
  }
}

/** Code en ligne (laissé tel quel), `$$…$$` ou `$…$` sans espace contre les signes : « 5 $ et 10 $ » reste du texte. */
export const FORMULA = /`[^`\n]+`|\$\$([^$]{1,1000}?)\$\$|\$([^\s$](?:[^$\n]{0,198}[^\s$])?)\$(?![\w$])/g;
/** Le premier $ n'est pas collé à un mot ni précédé d'un prix (« 10$/mois et 20$/an », « 10 $, 20$ »). */
export const loneDollar = (text: string, at: number) => !/(?:[\w$]|\d\s)$/.test(text.slice(Math.max(0, at - 2), at));

/** Formules `$$…$$` et `$…$` d'un texte, hors code, pour l'aperçu avant l'envoi. */
export function formulasIn(text: string): string[] {
  const out: string[] = [];
  text.replace(/```[\s\S]*?```/g, '').replace(FORMULA, (all, long, short, at: number, whole: string) => { const f = long ?? (loneDollar(whole, at) ? short : ''); if (f?.trim()) out.push(f); return all; });
  return out.slice(0, 5);
}
