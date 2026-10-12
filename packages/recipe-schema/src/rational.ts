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
  "½": [1, 2], "⅓": [1, 3], "⅔": [2, 3], "¼": [1, 4], "¾": [3, 4], "⅕": [1, 5], "⅖": [2, 5], "⅗": [3, 5],
  "⅘": [4, 5], "⅙": [1, 6], "⅚": [5, 6], "⅛": [1, 8], "⅜": [3, 8], "⅝": [5, 8], "⅞": [7, 8],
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

/** Display form: 9/4 -> "2¼"; falls back to "2 7/16". */
export function displayRational(r: Rational): string {
  const whole = r.n / r.d;
  const rest = rat(r.n - whole * r.d, r.d);
  if (rest.n === 0n) return `${whole}`;
  const frac = NICE[formatRational(rest)];
  if (frac) return whole === 0n ? frac : `${whole}${frac}`;
  return whole === 0n ? formatRational(rest) : `${whole} ${formatRational(rest)}`;
}

export function toNumber(r: Rational): number {
  return Number(r.n) / Number(r.d);
}

/** Nearest eighth (sixteenth below ⅛), for showing approximate amounts. */
export function roundKitchen(r: Rational): Rational {
  const steps = cmp(r, rat(1, 8)) < 0 ? 16n : 8n;
  const n = (2n * r.n * steps + r.d) / (2n * r.d);
  return n === 0n ? r : rat(n, steps);
}

export function ceil(r: Rational): Rational {
  const q = r.n / r.d;
  return rat(r.n > q * r.d ? q + 1n : q);
}
