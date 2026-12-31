// Dépenses partagées : les montants sont chiffrés dans la conversation, le calcul se fait sur l'appareil.
// Tout est en centimes entiers : aucune erreur d'arrondi.

export type Expense = { t: 'expense'; label: string; cents: number; payer: number; parts: Record<string, number> };
export type Settled = { t: 'paid'; from: number; to: number; cents: number };
export const MAX_CENTS = 100_000_00;

const cents = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= MAX_CENTS;

/** Contenu écrit par un autre appareil : tout ce qui n'est pas exact est refusé. */
export function readMoney(v: any, author: number | null): Expense | Settled | null {
  if (v?.t === 'paid') return cents(v.cents) && v.from !== v.to && Number.isInteger(v.from) && v.to === author ? { t: 'paid', from: v.from, to: v.to, cents: v.cents } : null;
  if (v?.t !== 'expense' || typeof v.label !== 'string' || !cents(v.cents) || !Number.isInteger(v.payer) || !v.parts || typeof v.parts !== 'object') return null;
  const parts = Object.entries(v.parts).filter(([, c]) => c !== 0);
  if (!parts.length || parts.length > 200 || !parts.every(([id, c]) => /^\d{1,18}$/.test(id) && cents(c))) return null;
  if (parts.reduce((n, [, c]) => n + (c as number), 0) !== v.cents) return null;
  return { t: 'expense', label: v.label.slice(0, 80), cents: v.cents, payer: v.payer, parts: Object.fromEntries(parts) as Record<string, number> };
}

/** Parts égales : les centimes en trop vont aux premières personnes. */
export function split(total: number, ids: number[]): Record<string, number> {
  const base = Math.floor(total / ids.length), rest = total % ids.length;
  return Object.fromEntries(ids.map((id, i) => [String(id), base + (i < rest ? 1 : 0)]));
}

/** « 62 », « 62,5 » ou « 62.50 € » en centimes. */
export function toCents(s: string): number | null {
  const m = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(s.replace(/[\s\u202f€]/g, ''));
  if (!m) return null;
  const n = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return n > 0 && n <= MAX_CENTS ? n : null;
}

/** Solde de chaque personne : positif, on lui doit de l'argent. */
export function balances(list: (Expense | Settled)[]): Map<number, number> {
  const b = new Map<number, number>();
  const add = (id: number, n: number) => b.set(id, (b.get(id) ?? 0) + n);
  for (const x of list) {
    if (x.t === 'paid') { add(x.from, x.cents); add(x.to, -x.cents); }
    else { add(x.payer, x.cents); for (const [id, c] of Object.entries(x.parts)) add(Number(id), -c); }
  }
  return b;
}

/** Peu de remboursements : la plus grosse dette va d'abord à la personne à qui l'on doit le plus. */
export function settle(b: Map<number, number>): { from: number; to: number; cents: number }[] {
  const out: { from: number; to: number; cents: number }[] = [];
  const owe = [...b].filter(([, n]) => n < 0).map(([id, n]) => ({ id, n: -n }));
  const due = [...b].filter(([, n]) => n > 0).map(([id, n]) => ({ id, n }));
  const top = (l: { id: number; n: number }[]) => l.sort((x, y) => y.n - x.n || x.id - y.id)[0];
  while (owe.length && due.length) {
    const o = top(owe), d = top(due), c = Math.min(o.n, d.n);
    out.push({ from: o.id, to: d.id, cents: c });
    o.n -= c; d.n -= c;
    if (!o.n) owe.splice(owe.indexOf(o), 1);
    if (!d.n) due.splice(due.indexOf(d), 1);
  }
  return out;
}
