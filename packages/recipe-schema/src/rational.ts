export interface Rational {
  readonly n: bigint;
  readonly d: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export function rat(n: bigint | number, d: bigint | number = 1n): Rational {
  let nn = BigInt(n);
  let dd = BigInt(d);
  if (dd === 0n) throw new RangeError("zero denominator");
  if (dd < 0n) [nn, dd] = [-nn, -dd];
  const g = gcd(nn, dd) || 1n;
  return { n: nn / g, d: dd / g };
}

export const ZERO = rat(0);
export const ONE = rat(1);

export const add = (a: Rational, b: Rational) => rat(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a: Rational, b: Rational) => rat(a.n * b.d - b.n * a.d, a.d * b.d);
export const mul = (a: Rational, b: Rational) => rat(a.n * b.n, a.d * b.d);
export const div = (a: Rational, b: Rational) => rat(a.n * b.d, a.d * b.n);
export const neg = (a: Rational) => rat(-a.n, a.d);
export const cmp = (a: Rational, b: Rational) => {
  const x = a.n * b.d - b.n * a.d;
  return x < 0n ? -1 : x > 0n ? 1 : 0;
};
export const eq = (a: Rational, b: Rational) => cmp(a, b) === 0;

/** Canonical text: "3", "3/2". */
export function formatRational(r: Rational): string {
  return r.d === 1n ? `${r.n}` : `${r.n}/${r.d}`;
}

/** Strict canonical parse: "3" or "3/2" (reduced, denominator > 1). */
export function parseRational(s: string): Rational {
  const m = /^(0|[1-9]\d*)(?:\/([1-9]\d*))?$/.exec(s);
  if (!m) throw new SyntaxError(`not a canonical number: ${JSON.stringify(s)}`);
  const r = rat(BigInt(m[1]!), BigInt(m[2] ?? "1"));
  if (formatRational(r) !== s) throw new SyntaxError(`not reduced: ${JSON.stringify(s)} (want ${formatRational(r)})`);
  return r;
}

const VULGAR: Record<string, [number, number]> = {
  "½": [1, 2],
  "⅓": [1, 3],
  "⅔": [2, 3],
  "¼": [1, 4],
  "¾": [3, 4],
  "⅕": [1, 5],
  "⅖": [2, 5],
  "⅗": [3, 5],
  "⅘": [4, 5],
  "⅙": [1, 6],
  "⅚": [5, 6],
  "⅛": [1, 8],
  "⅜": [3, 8],
  "⅝": [5, 8],
  "⅞": [7, 8],
};

/** Lenient parse of human numerals: "1 1/2", "1½", "½", "0.5", "1⁄2". Decimals are read exactly. */
export function parseLooseNumber(input: string): Rational {
  const s = input.trim().replace(/\u2044/g, "/");
  let m = /^(\d+)?\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])$/u.exec(s);
  if (m) {
    const [num, den] = VULGAR[m[2]!]!;
    return add(rat(BigInt(m[1] ?? "0")), rat(num, den));
  }
  m = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(s);
  if (m) return add(rat(BigInt(m[1] ?? "0")), rat(BigInt(m[2]!), BigInt(m[3]!)));
  m = /^(\d*)\.(\d+)$/.exec(s);
  if (m) return rat(BigInt((m[1] || "0") + m[2]!), 10n ** BigInt(m[2]!.length));
  if (/^\d+$/.test(s)) return rat(BigInt(s));
  throw new SyntaxError(`not a number: ${JSON.stringify(input)}`);
}

const NICE: Record<string, string> = Object.fromEntries(
  Object.entries(VULGAR).map(([glyph, [n, d]]) => [`${n}/${d}`, glyph]),
);

/** Display form: 9/4 -> "2¼", -5 -> "−5" (a true minus sign). User-facing text only shows denominators 2, 3, 4, and 8; anything else is rounded and marked "about". */
export function displayRational(r: Rational): string {
  if (r.n < 0n) {
    const s = displayRational(neg(r));
    return s.startsWith("about ") ? `about −${s.slice(6)}` : `−${s}`;
  }
  if (!isKitchen(r)) return `about ${displayRational(roundKitchen(r))}`;
  const whole = r.n / r.d;
  const rest = rat(r.n - whole * r.d, r.d);
  if (rest.n === 0n) return `${whole}`;
  const frac = NICE[formatRational(rest)]!;
  return whole === 0n ? frac : `${whole}${frac}`;
}

export function toNumber(r: Rational): number {
  return Number(r.n) / Number(r.d);
}

/** Whole numbers and halves, thirds, quarters, and eighths: the only fractions shown to a cook (operator, 2026-10-31). */
export const isKitchen = (r: Rational) => [1n, 2n, 3n, 4n, 8n].includes(r.d);

/** Nearest eighth or third, for showing approximate amounts; never rounds a positive amount to 0 (⅛ at least). */
export function roundKitchen(r: Rational): Rational {
  if (isKitchen(r)) return r;
  if (r.n < 0n) return neg(roundKitchen(neg(r)));
  const near = (steps: bigint) => rat((2n * r.n * steps + r.d) / (2n * r.d), steps);
  const [e, t] = [near(8n), near(3n)];
  const dist = (x: Rational) => {
    const d = sub(x, r);
    return d.n < 0n ? rat(-d.n, d.d) : d;
  };
  const best = cmp(dist(t), dist(e)) < 0 ? t : e;
  return best.n === 0n && r.n > 0n ? rat(1, 8) : best;
}

/** A scale factor for a cook: "×2", "×½", or, when it isn't a kitchen fraction, "down about 15%" / "up about 20%" (nearest 5%). */
export function displayScale(r: Rational): string {
  if (isKitchen(r)) return `×${displayRational(r)}`;
  const pct = Math.round(((toNumber(r) - 1) * 100) / 5) * 5;
  return pct === 0 ? "×1 (about)" : `${pct < 0 ? "down" : "up"} about ${Math.abs(pct)}%`;
}

export function ceil(r: Rational): Rational {
  const q = r.n / r.d;
  return rat(r.n > q * r.d ? q + 1n : q);
}
