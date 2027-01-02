import canonicalize from "canonicalize";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { type Bundle, Implementation, InItem, Product, Version } from "./schema.ts";

export class CanonicalError extends Error {}

/** Problems that would make the canonical form ambiguous (technical-design ADR-002). */
export function canonicalProblems(value: unknown, path = ""): string[] {
  const out: string[] = [];
  const walk = (v: unknown, p: string) => {
    if (v === null) out.push(`null at ${p || "/"}`);
    else if (typeof v === "number") {
      if (!Number.isSafeInteger(v)) out.push(`non-integer or unsafe number at ${p}`);
    } else if (typeof v === "string") {
      if (!v.isWellFormed()) out.push(`lone surrogate at ${p}`);
      else if (v.normalize("NFC") !== v) out.push(`string not NFC at ${p}`);
    } else if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) walk(x, `${p}[${i}]`);
    } else if (typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (k.normalize("NFC") !== k) out.push(`key not NFC at ${p}/${k}`);
        walk(x, `${p}/${k}`);
      }
    } else if (typeof v !== "boolean") out.push(`unsupported ${typeof v} at ${p}`);
  };
  walk(value, path);
  return out;
}

/** RFC 8785 (JCS) text, after checking our extra rules. */
export function canonicalJson(value: unknown): string {
  const problems = canonicalProblems(value);
  if (problems.length) throw new CanonicalError(problems.join("; "));
  const s = canonicalize(value);
  if (s === undefined) throw new CanonicalError("value has no JSON form");
  return s;
}

/** Content address of a JSON object: "sha-256:<64 hex>" (ADR-003). */
export function contentId(value: unknown): string {
  return "sha-256:" + bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));
}

/**
 * The format id a writer stamps on a new document. A writer declares the lowest version that defines what
 * it writes (spec §2).
 */
export const FORMAT = "recipe-graph/2.0";

/** The part of a format id that content ids hash: its major version ("recipe-graph/2" for "recipe-graph/2.0"). */
export const formatMajor = (format: string): string => format.replace(/\.\d+$/, "");

// Canonical form (technical-design ADR-002). Each rule maps a field's value; undefined omits the field.
// Only the fields named here change, so loose records (equipment, endpoint, yield, …) stay as written.
type Rule = (value: unknown) => unknown;
type Rules = Readonly<Record<string, Rule>>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const tidy =
  (rules: Rules): Rule =>
  (value) => {
    if (!isRecord(value)) return value;
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, v]) => {
        const rule = Object.hasOwn(rules, key) ? rules[key] : undefined;
        const out = rule ? rule(v) : v;
        return out === undefined ? [] : [[key, out]];
      }),
    );
  };

const list =
  (rule: Rule): Rule =>
  (value) =>
    Array.isArray(value) ? value.map(rule) : value;

const record =
  (rule: Rule): Rule =>
  (value) =>
    isRecord(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rule(v)])) : value;

const unlessEmpty =
  (rule: Rule = (v) => v): Rule =>
  (value) => {
    const out = rule(value);
    const empty = Array.isArray(out) ? out.length === 0 : isRecord(out) && Object.keys(out).length === 0;
    return empty ? undefined : out;
  };

/** Sorts a set-like array by its elements' canonical JSON, in UTF-16 code unit order. */
const sorted =
  (rule: Rule = (v) => v): Rule =>
  (value) => {
    if (!Array.isArray(value)) return value;
    const items = value.map((v) => {
      const item = rule(v);
      return { item, key: canonicalJson(item) };
    });
    items.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const twice = items.find((x, i) => items[i - 1]?.key === x.key);
    if (twice) throw new CanonicalError(`duplicate element in a set: ${twice.key}`);
    return items.map((x) => x.item);
  };

const set = (rule?: Rule) => unlessEmpty(sorted(rule));
const flag: Rule = (v) => (v === false ? undefined : v);

const provenance = unlessEmpty(tidy({ spans: set(), authored: set() }));
/** A state requirement: each list of accepted values is a set; the params themselves all stay. */
const requirement = unlessEmpty(record(sorted()));
const conversion = tidy({ provenance });
const time = tidy({
  attention: (a) => (isRecord(a) && Object.keys(a).join() === "class" ? a["class"] : a),
});
const storageStep = tidy({ time, provenance });
const storage = set(tidy({ enter: storageStep, exit: storageStep }));

const inItem: Rule = (value) => {
  const out = tidy({ as_needed: flag, requires: requirement })(value);
  if (!isRecord(out) || Object.keys(out).join() !== "from") return out;
  const from = out["from"];
  return typeof from === "string" && InItem.safeParse(from).success ? from : out;
};

const optionInput = tidy({ state: requirement, utility: flag });
const option = tidy({ state: requirement, inputs: set(optionInput), bind: unlessEmpty() });

const nodeRules: Rules = {
  provenance,
  state: requirement,
  utility: flag,
  open: flag,
  scaling: (v) => (v === "linear" ? undefined : v),
  bind: unlessEmpty(),
  choose: unlessEmpty(),
  options: record(option),
  in: unlessEmpty(list(inItem)),
  after: set(),
  uses: set(),
  control: set(),
  settings: unlessEmpty(),
  effects: unlessEmpty(),

  time,
  storage,
  out: unlessEmpty(),
};
const otherNode = tidy(nodeRules);
/** A discard's `in` is required, so it stays when empty. */
const discardNode = tidy({ ...nodeRules, in: list(inItem) });
const node: Rule = (v) => (isRecord(v) && v["kind"] === "discard" ? discardNode(v) : otherNode(v));

const implementation = tidy({
  raw_ingredients: unlessEmpty(),
  tags: set(),
  provenance,
  notes: unlessEmpty(),
  applies: unlessEmpty(),
  equipment: unlessEmpty(),
  produces: list(tidy({ state: requirement })),
  nodes: list(node),
  outputs: record(tidy({ storage, conversions: set(conversion), provenance })),
});

const product = tidy({
  is_a: set(),
  aliases: set(),
  allergens: set(),
  purchase_units: set(),
  conversions: set(conversion),
  storage,
  provenance,
  state: unlessEmpty(record(tidy({ progressive: flag }))),
});

/** Set errors in a parsed bundle, before a pin or Version needs the canonical form. */
export function canonicalSetProblems(bundle: Bundle): string[] {
  const problems: string[] = [];
  const check = (label: string, rule: Rule, value: unknown) => {
    try {
      rule(value);
    } catch (error) {
      if (!(error instanceof CanonicalError)) throw error;
      problems.push(`${label}: ${error.message}`);
    }
  };
  for (const p of bundle.products ?? []) check(p.slug, product, p);
  for (const impl of bundle.implementations) check(impl.id, implementation, impl);
  return problems;
}

/** The one canonical form of a recipe: sets sorted, defaults omitted. Throws CanonicalError on a duplicate set element. */
export function canonicalForm(impl: Implementation): Implementation {
  return Implementation.parse(implementation(impl));
}

/** The canonical form of a Product, by the same rules. */
export function canonicalProduct(value: Product): Product {
  return Product.parse(product(value));
}

/** A recipe's content id: its canonical form and the format's major version, hashed together. */
export function implementationId(format: string, impl: Implementation): string {
  return contentId({ format: formatMajor(format), implementation: canonicalForm(impl) });
}

const version = tidy({
  implementation: (v) => implementation(v),
  meta: unlessEmpty(),
  lineage: unlessEmpty(list(tidy({ renamed: unlessEmpty() }))),
});

/** The canonical form of a Version: its recipe in canonical form, an empty `meta` omitted; `parents` keep their order. */
export function canonicalVersion(value: Version): Version {
  return Version.parse(version(value));
}

/** A Version's content id (ADR-003): the hash of its canonical form with the format cut to its major, so it covers the parents and Lock. */
export function versionId(value: Version): string {
  const canonical = canonicalVersion(value);
  return contentId({ ...canonical, format: formatMajor(canonical.format) });
}
