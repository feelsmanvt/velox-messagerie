import { loc } from './i18n';
// Calculs du tableur : =SOMME(B2:B5), =MOYENNE(…), =MIN(…), =MAX(…), + - * / et parenthèses.
// Un petit analyseur dédié : le contenu des cases n'est jamais exécuté comme du code.
export type Cells = Record<string, { v: string; b?: boolean }>;
export const COLS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
export const MAX_ROWS = 500;

const FUNCS: Record<string, (n: number[]) => number> = {
  SOMME: (n) => n.reduce((a, b) => a + b, 0),
  MOYENNE: (n) => { if (!n.length) throw new Err('#DIV/0'); return n.reduce((a, b) => a + b, 0) / n.length; },
  MIN: (n) => (n.length ? n.reduce((a, b) => Math.min(a, b)) : 0),
  MAX: (n) => (n.length ? n.reduce((a, b) => Math.max(a, b)) : 0),
};
FUNCS.SUM = FUNCS.SOMME;
FUNCS.AVERAGE = FUNCS.MOYENNE;

class Err extends Error {}

/** « 1 234,5 » ou « 12.5 » : un nombre. Tout autre texte : null. */
export function toNumber(v: string): number | null {
  const t = v.trim().replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}

export function show(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString(loc(), { maximumFractionDigits: 6 }) : '#DIV/0';
}

export type Computed = { text: string; num: number | null; error?: boolean };

/** Calcule à la demande et garde le résultat : une grande feuille n'est lue qu'une fois. */
export function calculator(cells: Cells) {
  const memo = new Map<string, Computed>();
  const busy = new Set<string>();
  const get = (id: string): Computed => {
    const known = memo.get(id);
    if (known) return known;
    const raw = cells[id]?.v ?? '';
    let out: Computed;
    if (!raw.startsWith('=')) {
      const num = toNumber(raw);
      out = { text: num == null ? raw : raw.trim(), num };
    } else if (busy.has(id)) return { text: '#BOUCLE', num: null, error: true };
    else {
      busy.add(id);
      try {
        const num = evaluate(raw.slice(1), get);
        out = { text: show(num), num: Number.isFinite(num) ? num : null, error: !Number.isFinite(num) };
      } catch (e) {
        out = { text: e instanceof Err ? e.message : '#ERREUR', num: null, error: true };
      }
      busy.delete(id);
    }
    memo.set(id, out);
    return out;
  };
  return get;
}

function evaluate(src: string, get: (id: string) => Computed): number {
  const toks = src.toUpperCase().match(/[A-Z]+\d+|[A-Z]+|\d+(?:[.,]\d+)?|[-+*/();:]|\S/g) ?? [];
  let i = 0;
  let depth = 0;
  const ref = (t?: string) => {
    const m = /^([A-Z])([1-9]\d{0,2})$/.exec(t ?? '');
    if (!m || +m[2] > MAX_ROWS) throw new Err('#REF');
    return { col: m[1].charCodeAt(0), row: +m[2] };
  };
  const value = (id: string, strict: boolean): number | null => {
    const c = get(id);
    if (c.error) throw new Err(c.text === '#BOUCLE' ? '#BOUCLE' : '#ERREUR');
    if (c.num == null && strict && c.text.trim()) throw new Err('#VALEUR');
    return c.num;
  };
  const args = (): number[] => {
    const out: number[] = [];
    if (toks[i++] !== '(') throw new Err('#ERREUR');
    while (toks[i] !== ')') {
      if (toks[i + 1] === ':') {
        const a = ref(toks[i]), b = ref(toks[i + 2]);
        i += 3;
        for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c++)
          for (let r = Math.min(a.row, b.row); r <= Math.max(a.row, b.row); r++) { const v = value(String.fromCharCode(c) + r, false); if (v != null) out.push(v); }
      } else out.push(sum());
      if (toks[i] === ';') i++;
      else if (toks[i] !== ')') throw new Err('#ERREUR');
    }
    i++;
    return out;
  };
  const atom = (): number => {
    if (++depth > 200) throw new Err('#ERREUR');
    const t = toks[i++];
    let v: number;
    if (t === '-') v = -atom();
    else if (t === '+') v = atom();
    else if (t === '(') { v = sum(); if (toks[i++] !== ')') throw new Err('#ERREUR'); }
    else if (t && /^\d/.test(t)) v = Number(t.replace(',', '.'));
    else if (t && Object.hasOwn(FUNCS, t)) v = FUNCS[t](args());
    else if (t && /^[A-Z]+\d+$/.test(t)) { ref(t); v = value(t, true) ?? 0; }
    else throw new Err(t && /^[A-Z]+$/.test(t) ? '#NOM' : '#ERREUR');
    depth--;
    return v;
  };
  const product = (): number => {
    let v = atom();
    while (toks[i] === '*' || toks[i] === '/') { const op = toks[i++]; const w = atom(); if (op === '/' && w === 0) throw new Err('#DIV/0'); v = op === '*' ? v * w : v / w; }
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (toks[i] === '+' || toks[i] === '-') v = toks[i++] === '+' ? v + product() : v - product();
    return v;
  };
  const v = sum();
  if (i < toks.length) throw new Err('#ERREUR');
  return v;
}

/** Fichier CSV (point-virgule, lisible par Excel en français). Un texte qui commence comme une formule
 *  est neutralisé : il ne s'exécute pas chez la personne qui ouvre le fichier. */
export function toCsv(cells: Cells): string {
  const get = calculator(cells);
  let w = 0, h = 0;
  for (const id in cells) if (cells[id].v) { w = Math.max(w, id.charCodeAt(0) - 64); h = Math.max(h, +id.slice(1)); }
  const rows: string[] = [];
  for (let r = 1; r <= h; r++) rows.push(COLS.slice(0, w).map((c) => {
    const v = get(c + r);
    const t = v.num == null && /^[=+\-@\t]/.test(v.text) ? "'" + v.text : v.text;
    return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  }).join(';'));
  return '\ufeff' + rows.join('\r\n');
}
