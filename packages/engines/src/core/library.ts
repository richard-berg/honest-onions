import { requiredPorts, missingPorts } from "./choice-branches.ts";
import {
  type Bundle,
  type Conversion,
  FORMAT,
  ReferenceSlug,
  type Implementation,
  type Pin,
  type Product,
  type StorageEntry,
  type UseNode,
  compareQuantities,
  implementationId,
  isAllergen,
  isCanonicalQuantity,
  parseQuantity,
  parseRate,
  quantityRatio,
} from "@honestonions/recipe-schema";
import type { XNode } from "./expand.ts";
import { nodeOfRef, storageAttentionIssues } from "./graph.ts";
import { compareCodeUnits } from "./order.ts";
import { madeStorage, parseCondition } from "./storage.ts";

/**
 * Short label for a pin: the Implementation id, or "buy" ("buy:sku").
 * @experimental
 */
export function pinLabel(pin: Pin): string {
  if ("implementation" in pin) return pin.implementation;
  return pin.buy.sku ? `buy:${pin.buy.sku}` : "buy";
}

/**
 * Every pinned dependency in a recipe: `use` nodes, and choice options that are uses (at "choice:option").
 * @experimental
 */
export function usesIn(
  impl: Implementation,
): { at: string; use: Pick<UseNode, "product" | "measured" | "select" | "hold" | "qty"> }[] {
  return impl.nodes.flatMap((n) => {
    if (n.kind === "use") return [{ at: n.id, use: n }];
    if (n.kind !== "choice") return [];
    return Object.entries(n.options).flatMap(([k, o]) => ("select" in o ? [{ at: `${n.id}:${k}`, use: o }] : []));
  });
}

/**
 * One ordered reference fact for a Product in a particular state.
 * @experimental
 */
export interface StateConversion extends Conversion {
  readonly state: Readonly<Record<string, string>>;
}

type StateConversions = ReadonlyMap<string, readonly StateConversion[]>;

/** @experimental */
export interface Library {
  /** State-specific reference data by Product id, separate from recipe-graph 2.0. */
  readonly stateConversions?: StateConversions;
  readonly products: ReadonlyMap<string, Product>;
  /** Exact ids, slugs and redirectable aliases in this library. Ambiguous names are excluded. */
  readonly productsByName: ReadonlyMap<string, Product>;
  readonly implementations: ReadonlyMap<string, Implementation>;
  /** Implementations by produced Product, in load order. */
  readonly byProduct: ReadonlyMap<string, readonly Implementation[]>;
  readonly issues: readonly string[];
  /** Implementation id → the format of the bundle it came from. */
  readonly formats: ReadonlyMap<string, string>;
}

type Products = Pick<Library, "products" | "stateConversions">;

/**
 * The Product and its `is_a` ancestors, nearest first.
 * @experimental
 */
export function lineage(lib: Products, id: string): string[] {
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const p = queue.shift()!;
    if (out.includes(p)) continue;
    out.push(p);
    queue.push(...(lib.products.get(p)?.is_a ?? []));
  }
  return out;
}

/** @experimental */
export const isA = (lib: Products, sub: string, sup: string) => lineage(lib, sub).includes(sup);

/**
 * Whether a nonempty reference state uses only values declared on this Product.
 * @experimental
 */
export function supportsState(product: Product | undefined, state: Readonly<Record<string, string>>): boolean {
  const conditions = Object.entries(state);
  const declared = product?.state;
  return (
    !!declared &&
    conditions.length > 0 &&
    conditions.every(([key, value]) => Object.hasOwn(declared, key) && declared[key]?.values.includes(value))
  );
}

/**
 * Output conversions, then the nearest Product first, with matching state facts before each Product’s defaults.
 * @experimental
 */
export function conversionsOf(
  lib: Products,
  id: string,
  state?: Readonly<Record<string, string>>,
  output: readonly Conversion[] = [],
) {
  const factsByProduct = lineage(lib, id).flatMap((p) => {
    const defaults = lib.products.get(p)?.conversions ?? [];
    const facts = state && lib.stateConversions?.get(p);
    if (!facts) return defaults;
    const matches = facts.filter((fact) => Object.entries(fact.state).every(([key, value]) => state[key] === value));
    return [...matches, ...defaults];
  });
  return output.length ? [...output, ...factsByProduct] : factsByProduct;
}

/**
 * Storage for a Product: its own, or the nearest ancestor's.
 * @experimental
 */
export function storageOf(lib: Products, id: string): readonly StorageEntry[] | undefined {
  for (const p of lineage(lib, id)) {
    const s = lib.products.get(p)?.storage;
    if (s) return s;
  }
  return undefined;
}

/** The Product and storage of a scheduled producer. Step storage takes precedence over the output and Product.
 * @experimental
 */
export function storedOutput(source: XNode, lib: Library) {
  const impl = lib.implementations.get(source.impl);
  // Split batches have distinct task paths (high@soft, high) but share the authored output op.
  const port =
    impl &&
    (source.choiceOutputPort ??
      Object.entries(impl.outputs).find(([, o]) => nodeOfRef(o.from) === source.node.id)?.[0]);
  const product = port && impl.produces.find((x) => x.port === port)?.product;
  const storage =
    (source.node.kind === "op" ? source.node.storage : undefined) ??
    (port ? impl.outputs[port]?.storage : undefined) ??
    (product ? madeStorage(storageOf(lib, product)) : undefined);
  return { product, storage };
}

/** The producer's storage: its own, else its Implementation output's, else the Product's.
 * @experimental
 */
export function storageFor(p: XNode, lib: Library): readonly StorageEntry[] | undefined {
  return storedOutput(p, lib).storage;
}

/**
 * The port of `impl` that serves a use of `product`: the Product itself, else a subtype.
 * @experimental
 */
export function portFor(lib: Products, impl: Implementation, product: string) {
  return impl.produces.find((p) => p.product === product) ?? impl.produces.find((p) => isA(lib, p.product, product));
}

/**
 * Indexes exact slugs and identifier aliases alongside stable IDs. Free text remains searchable on the record.
 * @experimental
 */
export function referenceIndex<T extends { id: string; slug: string; aliases?: readonly string[] | undefined }>(
  records: ReadonlyMap<string, T>,
  kind: string,
  issues: string[],
): ReadonlyMap<string, T> {
  const names = new Map(records);
  const ambiguous = new Set<string>();
  for (const record of records.values()) {
    for (const name of [record.slug, ...(record.aliases ?? [])]) {
      if (!ReferenceSlug.safeParse(name).success || ambiguous.has(name)) continue;
      const other = names.get(name);
      if (other && record !== other) {
        issues.push(`${kind} ${name} names both ${other.id} and ${record.id}`);
        names.delete(name);
        ambiguous.add(name);
      } else names.set(name, record);
    }
  }
  return names;
}

/**
 * Loads recipes and optional state-specific Product facts in precedence order.
 * @experimental
 */
export function buildLibrary(bundles: readonly Bundle[], reference?: StateConversions): Library {
  const products = new Map<string, Product>();
  const implementations = new Map<string, Implementation>();
  const byProduct = new Map<string, Implementation[]>();
  const issues: string[] = [];
  const formats = new Map<string, string>();
  for (const b of bundles) {
    for (const p of b.products ?? []) {
      if (products.has(p.id)) issues.push(`duplicate product ${p.id}`);
      products.set(p.id, p);
    }
    for (const impl of b.implementations) {
      if (implementations.has(impl.id)) issues.push(`duplicate implementation ${impl.id}`);
      implementations.set(impl.id, impl);
      formats.set(impl.id, b.format);
      for (const out of impl.produces) {
        const list = byProduct.get(out.product) ?? [];
        list.push(impl);
        byProduct.set(out.product, list);
      }
    }
  }
  const stateConversions = new Map<string, StateConversion[]>();
  for (const [id, facts] of reference ?? []) {
    const product = products.get(id);
    if (!product) {
      issues.push(`state conversions: unknown product ${id}`);
      continue;
    }
    stateConversions.set(
      id,
      facts.filter((fact, i) => {
        if (!supportsState(product, fact.state)) {
          issues.push(`product ${product.slug}: invalid state in conversion ${i + 1}`);
          return false;
        }
        if (!isCanonicalQuantity(fact.qty) || !isCanonicalQuantity(fact.equals)) {
          issues.push(`product ${product.slug}: invalid quantity in state conversion ${i + 1}`);
          return false;
        }
        return true;
      }),
    );
  }
  const productsByName = referenceIndex(products, "product", issues);
  const lib = { products, productsByName, ...(stateConversions.size ? { stateConversions } : {}) };
  for (const p of products.values()) {
    for (const sup of p.is_a ?? []) {
      if (!products.has(sup)) issues.push(`product ${p.slug}: unknown is_a ${sup}`);
      else if (lineage(lib, sup).includes(p.id)) issues.push(`product ${p.slug}: is_a cycle through ${sup}`);
    }
    for (const a of p.allergens ?? []) {
      if (!isAllergen(a)) issues.push(`product ${p.slug}: unknown allergen ${a}`);
    }
    for (const m of storageAttentionIssues(p.storage)) issues.push(`product ${p.slug}: ${m}`);
  }
  // Storage limits: the Product carries defaults per condition; a use or an output may only tighten them.
  const loosens = (
    where: string,
    kind: "hold" | "storage",
    entry: { condition?: string | undefined; max?: string | undefined } | undefined,
    productId: string,
  ) => {
    if (!entry?.max) return;
    for (const limit of storageOf(lib, productId) ?? []) {
      if (!limit.max) continue;
      if (entry.condition !== limit.condition) {
        // An output with no condition is stored as made (spec §12).
        if (kind === "storage" || (entry.condition && limit.condition)) continue;
        // An opened package's shelf life bounds only an entry about the opened package.
        if (parseCondition(limit.condition).opened) continue;
      }
      if ((compareQuantities(parseQuantity(entry.max), parseQuantity(limit.max)) ?? 0) > 0)
        issues.push(
          `${where}: ${kind} ${entry.max} loosens ${products.get(productId)?.slug ?? productId}'s ${limit.max}`,
        );
    }
  };
  // Invariant 2: every use resolves: a recipe of its Product or a subtype (at the locked version, if any), or a purchase.
  for (const impl of implementations.values()) {
    const ports = requiredPorts(impl);
    for (const { at: id, use: n } of usesIn(impl)) {
      const at = `${impl.id}/${id}`;
      if ("implementation" in n.select) {
        const child = implementations.get(n.select.implementation);
        if (!child) issues.push(`${at}: unknown implementation ${n.select.implementation}`);
        else if (!portFor(lib, child, n.product))
          issues.push(`${at}: ${child.id} does not produce ${products.get(n.product)?.slug ?? n.product}`);
        else if (n.select.version) {
          const actual = implementationId(formats.get(child.id) ?? FORMAT, child);
          if (n.select.version !== actual)
            issues.push(`${at}: locked to ${n.select.version} but ${child.id} is ${actual}`);
        }
      } else if ("buy" in n.select && n.measured !== "after") {
        issues.push(`${at}: a bought Product is measured as bought (measured: after)`);
      }
      const resolved = "implementation" in n.select ? implementations.get(n.select.implementation) : undefined;
      for (const problem of missingPorts(ports.get(id), resolved)) issues.push(at + ": " + problem);
      loosens(at, "hold", n.hold, n.product);
    }
    for (const n of impl.nodes) {
      if (n.kind !== "use" || !n.choose || !("implementation" in n.select)) continue;
      const child = implementations.get(n.select.implementation);
      for (const [path, option] of Object.entries(n.choose)) {
        const [head, ...rest] = path.split("/");
        const target = child?.nodes.find((c) => c.id === head);
        const ok = rest.length
          ? target?.kind === "use"
          : target?.kind === "choice" && Object.hasOwn(target.options, option);
        if (child && !ok)
          issues.push(`${impl.id}/${n.id}: choose ${path}=${option} doesn't match a choice in ${child.id}`);
      }
    }
    // A duration table's rows are its state's values (spec §11), where the Product lists them.
    for (const n of impl.nodes) {
      if (n.kind !== "op") continue;
      const duration = n.time?.duration;
      if (duration === undefined || typeof duration === "string") continue;
      const by = duration["by"];
      const param = by === undefined ? undefined : impl.params[by];
      if (by === undefined || param?.kind !== "state") continue;
      const [productId = "", state = ""] = param.of?.split(".") ?? [];
      const values = products.get(productId)?.state?.[state]?.values;
      if (!values) continue;
      // `batch` and `overhead` in a table are the graph check's.
      const known = new Set([...values, param.default, "by", "per", "batch", "overhead"]);
      for (const key of Object.keys(duration))
        if (!known.has(key)) issues.push(`${impl.id}/${n.id}: duration: ${JSON.stringify(key)} isn't a value of ${by}`);
    }
    for (const p of impl.produces) {
      for (const entry of impl.outputs[p.port]?.storage ?? [])
        loosens(`${impl.id} output ${p.port}`, "storage", entry, p.product);
    }
    for (const [k, p] of Object.entries(impl.params)) {
      if (p.kind === "state" || !p.step) continue;
      let defaultQ;
      try {
        defaultQ = parseQuantity(p.default);
      } catch {
        continue;
      }
      if (!quantityRatio(parseQuantity(p.step), defaultQ))
        issues.push(`${impl.id}: param ${k} step ${p.step} not comparable with ${p.default}`);
    }
  }
  // A serving is the Product's, so anything counted in {serving} needs the Product's serving fact.
  const servings = (q: string | undefined) => {
    if (q === undefined || q.startsWith("$")) return false;
    try {
      return (parseRate(q)?.qty ?? parseQuantity(q)).terms.some((t) => t.unit === "{serving}");
    } catch {
      return false;
    }
  };
  const counted = new Set<string>();
  for (const impl of implementations.values()) {
    if (Object.values(impl.params).some((p) => p.kind !== "state" && servings(p.default)))
      counted.add(impl.produces[0]!.product);
    for (const { use } of usesIn(impl)) if (servings(use.qty)) counted.add(use.product);
    for (const n of impl.nodes) if (n.kind === "input" && servings(n.qty)) counted.add(n.product);
  }
  for (const id of counted) {
    const facts = conversionsOf(lib, id).flatMap((c) => [c.qty, c.equals]);
    if (!facts.some(servings))
      issues.push(`product ${products.get(id)?.slug ?? id}: counted in {serving} but has no serving fact`);
  }
  return { ...lib, implementations, byProduct, issues, formats };
}

/** @experimental */
export function productName(lib: Library, id: string): string {
  return lib.products.get(id)?.name ?? id;
}

/**
 * Implementations that use `productId`: directly (whatever they pin), or through a pinned
 * sub-recipe that does. `pin` is the Implementation chosen at the first hop.
 * @experimental
 */
export function dependents(lib: Library, productId: string): { impl: string; via: string[]; pin: string }[] {
  const out: { impl: string; via: string[]; pin: string }[] = [];
  const seen = new Set<string>();
  const usesOf = (impl: Implementation) => usesIn(impl).map((u) => u.use);
  for (const impl of lib.implementations.values()) {
    const use = usesOf(impl).find((n) => n.product === productId);
    if (!use || seen.has(impl.id)) continue;
    seen.add(impl.id);
    out.push({ impl: impl.id, via: [productId], pin: pinLabel(use.select) });
  }
  for (let i = 0; i < out.length; i++) {
    const found = out[i]!;
    for (const impl of lib.implementations.values()) {
      if (seen.has(impl.id)) continue;
      const use = usesOf(impl).find((n) => "implementation" in n.select && n.select.implementation === found.impl);
      if (!use) continue;
      seen.add(impl.id);
      out.push({ impl: impl.id, via: [...found.via, use.product], pin: found.pin });
    }
  }
  return out;
}

/**
 * Every technique id on a step or a storage step that the lexicon doesn't have, in Product then Implementation id order.
 * @experimental
 */
export function techniqueIssues(
  lib: Pick<Library, "products" | "implementations">,
  techniques: { has(id: string): boolean },
): string[] {
  const issues: string[] = [];
  const storage = (at: string, entries: readonly StorageEntry[] | undefined) => {
    for (const e of entries ?? [])
      for (const which of ["enter", "exit"] as const) {
        const id = e[which]?.technique;
        if (id !== undefined && !techniques.has(id))
          issues.push(`${at} storage ${e.condition ?? "as made"} ${which}: unknown technique "${id}"`);
      }
  };
  for (const id of [...lib.products.keys()].sort(compareCodeUnits))
    storage(`product ${lib.products.get(id)?.slug ?? id}`, lib.products.get(id)?.storage);
  for (const id of [...lib.implementations.keys()].sort(compareCodeUnits)) {
    const impl = lib.implementations.get(id);
    if (!impl) continue;
    for (const n of impl.nodes) {
      if (n.kind !== "op") continue;
      if (!techniques.has(n.technique)) issues.push(`${id}/${n.id}: unknown technique "${n.technique}"`);
      storage(`${id}/${n.id}`, n.storage);
    }
    for (const name of Object.keys(impl.outputs).sort(compareCodeUnits))
      storage(`${id}/${name}`, impl.outputs[name]?.storage);
  }
  return issues;
}
