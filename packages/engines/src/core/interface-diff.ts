// Interface diff (domain model › Versioning › Interface diff, #331): can every parent that used `a` use `b`?
import {
  type Implementation,
  type StorageEntry,
  compareQuantities,
  measureKey,
  parseQuantity,
} from "@honestonions/recipe-schema";
import { allergens } from "./allergens.ts";
import { type Expansion, expand } from "./expand.ts";
import { type Library, conversionsOf, isA, lineage, storageOf } from "./library.ts";
import { compareCodeUnits } from "./order.ts";

/**
 * A recipe as resolved by its Lock: a library built from the Versions the Lock names, and the recipe's id in it.
 * @experimental
 */
export interface Resolved {
  readonly lib: Library;
  readonly id: string;
}

/** @experimental */
export type InterfacePart =
  | "products"
  | "output-state"
  | "scale-param"
  | "state-param"
  | "applies"
  | "choice"
  | "open-input"
  | "storage"
  | "conversions"
  | "allergens"
  | "maturity";

/** @experimental */
export interface InterfaceFinding {
  readonly part: InterfacePart;
  /** The port, param, node path, or Product the finding is about. */
  readonly at: string;
  readonly reason: string;
}

/** @experimental */
export interface InterfaceDiff {
  readonly compatibility: "compatible" | "breaking";
  /** Breaking findings only, by part then `at`: empty exactly when compatible. */
  readonly reasons: readonly InterfaceFinding[];
}

/** A decision and its default under one set of enclosing choices. */
interface Path {
  readonly path: string;
  readonly options: readonly string[];
  readonly dflt: string;
}

/** What a recipe's decisions and allergens are across its default expansion and each option chosen. */
interface Choices {
  readonly paths: ReadonlyMap<string, Path>;
  readonly defaultNodes: ReadonlyMap<string, string | undefined>;
  readonly defaultAllergens: ReadonlySet<string>;
  readonly allAllergens: ReadonlySet<string>;
}

/** Expands with no options, then with each option of each decision chosen, including decisions that only show under another. */
function explore(side: Resolved, impl: Implementation, original?: ReadonlyMap<string, Path>): Choices {
  const paths = new Map<string, Path>();
  const defaultNodes = new Map<string, string | undefined>();
  const defaultAllergens = new Set<string>();
  const allAllergens = new Set<string>();
  if (impl.maturity === "L0") return { paths, defaultNodes, defaultAllergens, allAllergens };
  const queue: Record<string, string>[] = [{}];
  for (let i = 0; i < queue.length; i++) {
    const choose = queue[i] ?? {};
    const exp: Expansion = expand(side.lib, side.id, { choose });
    const found = allergens(exp, side.lib);
    for (const a of found.keys()) allAllergens.add(a);
    if (i === 0) for (const a of found.keys()) defaultAllergens.add(a);

    // A shared batch fixes its members' decisions. Split it to explore each member at its own path.
    if (exp.batches.length) {
      const separate = { ...choose };
      for (const batch of exp.batches) separate[batch.path] = "separate";
      queue.push(separate);
    }

    // Only enclosing picks distinguish branches. Use the original defaults on both sides so
    // changing a default still compares each branch with the same option in the other recipe.
    const picks: [string, string][] = [];
    const keyFor = (path: string) => {
      const enclosing = picks.filter(([parent]) => path.startsWith(`${parent}/`));
      return enclosing.length ? JSON.stringify([path, enclosing]) : path;
    };
    for (const d of exp.decisions) {
      const key = keyFor(d.path);
      const previous = original?.get(key);
      if (previous ? d.option !== previous.dflt : d.by === "cook") picks.push([d.path, d.option]);
      if (d.by === "cook" || paths.has(key)) continue;
      paths.set(key, { path: d.path, options: d.options, dflt: d.option });
      if (d.by === "parent" || exp.batches.some((b) => d.path === b.path || d.path.startsWith(`${b.path}/`))) continue;
      for (const option of d.options) {
        if (option !== d.option) queue.push({ ...choose, [d.path]: option });
      }
    }
    // Keep the Product reached before picking at the node itself, including in non-default branches.
    for (const n of exp.nodes) {
      if (!Object.hasOwn(choose, n.path)) defaultNodes.set(keyFor(n.path), n.product);
    }
  }
  return { paths, defaultNodes, defaultAllergens, allAllergens };
}

const sameQty = (a: string, b: string): boolean => {
  if (a === b) return true;
  try {
    return compareQuantities(parseQuantity(a), parseQuantity(b)) === 0;
  } catch {
    return false;
  }
};

/** The dimension (or named unit) a quantity is in. */
const dimensionOf = (q: string): string => {
  try {
    const term = parseQuantity(q).terms[0];
    return term ? measureKey(term) : q;
  } catch {
    return q;
  }
};

/** True when `b` is shorter than `a`; an incomparable pair counts as shorter unless equal. */
const shorter = (b: string, a: string): boolean => {
  try {
    const c = compareQuantities(parseQuantity(b), parseQuantity(a));
    return c === undefined ? b !== a : c < 0;
  } catch {
    return b !== a;
  }
};

/** True when `b` is larger than `a`; an incomparable pair counts as larger unless equal. */
const larger = (b: string, a: string): boolean => {
  try {
    const c = compareQuantities(parseQuantity(b), parseQuantity(a));
    return c === undefined ? b !== a : c > 0;
  } catch {
    return b !== a;
  }
};

const unitOf = (q: string): string => {
  try {
    return parseQuantity(q).terms[0]?.unit ?? "";
  } catch {
    return q;
  }
};

const stateValues = (lib: Library, of: string | undefined): readonly string[] => {
  const [product, key] = (of ?? "").split(".");
  return (product && key && lib.products.get(product)?.state?.[key]?.values) || [];
};

const asList = (v: string | readonly string[]): readonly string[] => (typeof v === "string" ? [v] : v);

const storageFor = (side: Resolved, impl: Implementation, port: string, product: string): readonly StorageEntry[] =>
  impl.outputs[port]?.storage ?? storageOf(side.lib, product) ?? [];

/** The unordered unit pairs an output's conversion facts cover directly. */
const pairsFor = (side: Resolved, impl: Implementation, port: string, product: string): Set<string> =>
  new Set(
    [...conversionsOf(side.lib, product), ...(impl.outputs[port]?.conversions ?? [])].map((c) =>
      [unitOf(c.qty), unitOf(c.equals)].sort(compareCodeUnits).join(" = "),
    ),
  );

/**
 * Whether every parent that used `a` can use `b` and get what it asked for, comparing the two recipes as their
 * Locks resolve them: `compatible`, or `breaking` with a reason per finding.
 * @experimental
 */
export function interfaceDiff(a: Resolved, b: Resolved): InterfaceDiff {
  const ia = a.lib.implementations.get(a.id);
  const ib = b.lib.implementations.get(b.id);
  if (!ia) throw new Error(`unknown implementation ${a.id}`);
  if (!ib) throw new Error(`unknown implementation ${b.id}`);
  const found: InterfaceFinding[] = [];
  const add = (part: InterfacePart, at: string, reason: string) => found.push({ part, at, reason });

  // Products and ports.
  const portsB = new Map(ib.produces.map((p) => [p.port, p]));
  const portsA = new Map(ia.produces.map((p) => [p.port, p]));
  const served = new Set(ia.produces.flatMap((p) => lineage(a.lib, p.product)));
  for (const pa of ia.produces) {
    const pb = portsB.get(pa.port);
    if (!pb) add("products", pa.port, `port ${pa.port} was removed or renamed`);
    else if (!isA(b.lib, pb.product, pa.product))
      add("products", pa.port, `port ${pa.port} now makes ${pb.product}, which is not a kind of ${pa.product}`);
  }
  for (const pb of ib.produces)
    if (!portsA.has(pb.port) && served.has(pb.product))
      add("products", pb.port, `new port ${pb.port} makes ${pb.product}, which another port already makes`);

  // Per port: states, batch size, storage, conversions.
  for (const pa of ia.produces) {
    const pb = portsB.get(pa.port);
    if (!pb) continue;
    for (const [key, values] of Object.entries(pa.state ?? {})) {
      const now = pb.state?.[key];
      const missing = asList(values).filter((v) => !(now === undefined ? [] : asList(now)).includes(v));
      if (missing.length)
        add("output-state", `${pa.port}.${key}`, `state ${key} of ${pa.port} lost ${missing.join(", ")}`);
    }
    if (JSON.stringify(pa.qty) !== JSON.stringify(pb.qty))
      add(
        "scale-param",
        pa.port,
        `the batch size of ${pa.port} changed from ${pa.qty ?? "none"} to ${pb.qty ?? "none"}`,
      );
    const entriesB = storageFor(b, ib, pa.port, pb.product);
    for (const ea of storageFor(a, ia, pa.port, pa.product)) {
      const at = `${pa.port}/${ea.condition ?? "as made"}`;
      const eb = entriesB.find((e) => e.condition === ea.condition);
      if (!eb) add("storage", at, `storage ${ea.condition ?? "as made"} of ${pa.port} was removed`);
      else if (eb.max !== undefined && (ea.max === undefined || shorter(eb.max, ea.max)))
        add("storage", at, `storage ${ea.condition ?? "as made"} of ${pa.port} now lasts only ${eb.max}`);
    }
    const pairsB = pairsFor(b, ib, pa.port, pb.product);
    for (const pair of pairsFor(a, ia, pa.port, pa.product))
      if (!pairsB.has(pair)) add("conversions", `${pa.port}/${pair}`, `${pa.port} no longer converts ${pair}`);
  }

  // Params.
  for (const [name, pa] of Object.entries(ia.params)) {
    const pb = ib.params[name];
    if (pa.kind === "state") {
      if (pb?.kind !== "state") {
        add("state-param", name, `state param ${name} was removed or renamed`);
        continue;
      }
      if (pa.default !== pb.default)
        add("state-param", name, `default of ${name} changed from ${pa.default} to ${pb.default}`);
      const now = stateValues(b.lib, pb.of);
      const lost = stateValues(a.lib, pa.of).filter((v) => !now.includes(v));
      if (lost.length) add("state-param", name, `${name} no longer accepts ${lost.join(", ")}`);
      continue;
    }
    if (!pb || pb.kind === "state") {
      add("scale-param", name, `scale param ${name} was removed or renamed`);
      continue;
    }
    if (dimensionOf(pa.default) !== dimensionOf(pb.default))
      add("scale-param", name, `unit of ${name} changed from ${pa.default} to ${pb.default}`);
    else if (!sameQty(pa.default, pb.default))
      add("scale-param", name, `default batch size of ${name} changed from ${pa.default} to ${pb.default}`);
    if (pa.measures !== pb.measures) add("scale-param", name, `what ${name} measures changed`);
    if (pa.step !== pb.step && !(pa.step !== undefined && pb.step !== undefined && sameQty(pa.step, pb.step)))
      add("scale-param", name, `step of ${name} changed from ${pa.step ?? "none"} to ${pb.step ?? "none"}`);
  }

  // applies.
  for (const [name, rb] of Object.entries(ib.applies ?? {})) {
    const ra = ia.applies?.[name];
    if (!ra) {
      add("applies", name, `${name} is now limited to a range`);
      continue;
    }
    if (rb.min !== undefined && (ra.min === undefined || larger(rb.min, ra.min)))
      add("applies", name, `minimum of ${name} rose to ${rb.min}`);
    if (rb.max !== undefined && (ra.max === undefined || shorter(rb.max, ra.max)))
      add("applies", name, `maximum of ${name} fell to ${rb.max}`);
  }

  // Choices and optional nodes, allergens.
  const ca = explore(a, ia);
  const cb = explore(b, ib, ca.paths);
  for (const [key, pa] of ca.paths) {
    const path = pa.path;
    const pb = cb.paths.get(key);
    if (!pb) {
      add("choice", path, `${path} is no longer a choice or optional`);
      continue;
    }
    const lost = pa.options.filter((o) => !pb.options.includes(o));
    if (lost.length) add("choice", path, `${path} no longer offers ${lost.join(", ")}`);
    if (pa.dflt !== pb.dflt) add("choice", path, `default of ${path} changed from ${pa.dflt} to ${pb.dflt}`);
  }
  for (const [key, { path }] of cb.paths) {
    if (ca.paths.has(key) || !ca.defaultNodes.has(key)) continue;
    if (!cb.defaultNodes.has(key) || cb.defaultNodes.get(key) !== ca.defaultNodes.get(key))
      add("choice", path, `${path} was always there and is now optional or a choice with another default`);
  }
  for (const al of [...cb.allAllergens]) {
    if (ca.allAllergens.has(al) && (ca.defaultAllergens.has(al) || !cb.defaultAllergens.has(al))) continue;
    add(
      "allergens",
      al,
      cb.defaultAllergens.has(al) ? `${al} is now in the default resolution` : `${al} is now in an option`,
    );
  }

  // Open inputs.
  const opens = (impl: Implementation) =>
    new Map(impl.nodes.flatMap((n) => (n.kind === "input" && n.open ? [[n.id, n] as const] : [])));
  const openB = opens(ib);
  const openA = opens(ia);
  for (const [id, na] of openA) {
    const nb = openB.get(id);
    if (!nb) add("open-input", id, `open input ${id} was removed or renamed`);
    else if (!isA(b.lib, na.product, nb.product))
      add("open-input", id, `open input ${id} now takes ${nb.product} instead of ${na.product}`);
  }
  for (const [id, nb] of openB)
    if (!openA.has(id) && !nb.optional) add("open-input", id, `new open input ${id} is required`);

  // Maturity.
  if (ia.maturity !== "L0" && ib.maturity === "L0")
    add("maturity", b.id, `${b.id} dropped to L0, which can't be expanded`);

  found.sort(
    (x, y) => compareCodeUnits(x.part, y.part) || compareCodeUnits(x.at, y.at) || compareCodeUnits(x.reason, y.reason),
  );
  return { compatibility: found.length ? "breaking" : "compatible", reasons: found };
}
