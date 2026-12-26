import {
  type Implementation,
  type InputNode,
  type Node,
  type Quantity,
  type StorageCondition,
  type StorageEntry,
  FORMAT,
  canonicalForm,
  implementationId,
  ZERO,
  cmp,
  sub,
  div,
  eq,
  displayQuantity,
  displayScale,
  isKitchen,
  parseQuantity,
  parseRate,
  pluralizeNamed,
} from "@honestonions/recipe-schema";
import {
  type Expansion,
  type Library,
  type XNode,
  allergens,
  dependents,
  displayAmount,
  nodeOfRef,
  pinLabel,
  productName,
  topoOrder,
  upstream,
  withDefaultSteps,
} from "../core/index.ts";
import type { BatchSize, TrimResult } from "../scale/index.ts";
import { type ShoppingList, shoppingList } from "../scale/index.ts";

const rateText = (q: string) => {
  const r = parseRate(q);
  return r ? `${displayQuantity(r.qty)} per ${r.per.slice(1, -1)}` : undefined;
};

const qtyText = (q: string | Quantity | undefined) =>
  q === undefined
    ? ""
    : typeof q === "string"
      ? q.startsWith("$") || q === "remainder"
        ? q
        : (rateText(q) ?? displayQuantity(parseQuantity(q)))
      : displayQuantity(q);

/** A card's ingredient amount: {@link qtyText}, with a Product's pinches read as a measure. */
const amountText = (lib: Library, product: string, q: string | undefined) =>
  q === undefined || q.startsWith("$") || q === "remainder" || parseRate(q)
    ? qtyText(q)
    : displayAmount(lib, product, parseQuantity(q));

/**
 * The source's other measure in parentheses, with the preparation when measured after it.
 * @experimental
 */
export function equivalentText(lib: Library, input: InputNode | XNode): string {
  if (!input.equivalent) return "";
  const { qty, measured } = input.equivalent;
  const amount = displayAmount(lib, input.product, typeof qty === "string" ? parseQuantity(qty) : qty);
  const node = "node" in input ? input.node : input;
  const prep = node.kind === "input" && node.prep;
  const when = measured === "after" ? prep || "after prep" : measured === "before" ? "before prep" : "";
  return ` (${amount}${when ? " " + when : ""})`;
}

/** Whether two words name one noun, in either number: "egg", "eggs". */
const sameNoun = (a: string, b: string): boolean => a === b || pluralizeNamed(a) === b || a === pluralizeNamed(b);

/** The amount's unit word: "eggs" in "3 eggs", "egg" in "about ½ egg"; undefined for a bare count. */
function unitWord(amount: string): string | undefined {
  const i = amount.lastIndexOf(" ");
  return i < 0 ? undefined : amount.slice(i + 1);
}

/** Joins an amount to a label, dropping the unit when the label's first or last word names the same noun. */
function joinAmount(amount: string, label: string, words: readonly string[]): string {
  const unit = unitWord(amount);
  const first = words[0];
  const last = words[words.length - 1];
  if (unit === undefined || first === undefined || last === undefined) return `${amount} ${label}`;
  if (!sameNoun(unit, first) && !sameNoun(unit, last)) return `${amount} ${label}`;
  return `${amount.slice(0, amount.length - unit.length - 1)} ${label}`;
}

/** "3 eggs" + "egg" is "3 eggs"; "½ egg" + "egg yolk" is "½ egg yolk"; "3 cloves" + "garlic" is "3 cloves garlic". */
function amountWithName(amount: string, name: string): string {
  const words = name.split(" ");
  const unit = unitWord(amount);
  if (words.length === 1 && unit !== undefined && sameNoun(unit, name)) return amount;
  return joinAmount(amount, name, words);
}

/** A ← label: "3 cloves garlic"; "2 sprigs" + "sage_sprigs" is "2 sage_sprigs". */
function amountWithPath(amount: string, path: string, preferUnit: boolean): string {
  const segment = path.slice(path.lastIndexOf("/") + 1);
  const words = segment.split(/[_.-]/);
  if (preferUnit && words.length === 1) return amountWithName(amount, path);
  return joinAmount(amount, path, words);
}

/**
 * Fills "{id}" placeholders with Product names (inputs, uses, choices) or state values.
 * @experimental
 */
export function fillText(
  text: string,
  impl: Implementation,
  lib: Library,
  state: Readonly<Record<string, string>> = {},
  amountOf: (id: string) => string | { amount: string; suffix: string } | undefined = () => undefined,
  optionOf: (id: string) => string | undefined = () => undefined,
): string {
  const byId = new Map(impl.nodes.map((n) => [n.id, n]));
  return text.replace(/\{([a-z0-9_-]+)\}/g, (whole, id: string) => {
    if (state[id] !== undefined) return state[id];
    const n = byId.get(id);
    if (!n) return whole;
    const value = amountOf(id);
    const { amount, suffix } = typeof value === "object" ? value : { amount: value, suffix: "" };
    const named = (name: string) => (amount ? amountWithName(amount, name) + suffix : name);
    if (n.kind === "input" || n.kind === "use") return named(productName(lib, n.product));
    if (n.kind === "choice") {
      const p = n.options[optionOf(id) ?? n.default]?.product;
      return named(p ? productName(lib, p) : id);
    }
    return amount ? `${amount} ${id.replace(/_/g, " ")}` : `the ${id.replace(/_/g, " ")}`;
  });
}

/** "intermittent: check every 2 min, 15 sec each". It names no verb ("stir"). */
function attentionText(a: NonNullable<Extract<Node, { kind: "op" }>["time"]>["attention"]): string {
  if (typeof a === "string") return a;
  const how = [
    a.poll_every
      ? `check every ${qtyText(a.poll_every)}`
      : a.polls === "1"
        ? "check once"
        : a.polls
          ? `check ${qtyText(a.polls)} times`
          : "",
    a.poll_cost ? `${qtyText(a.poll_cost)} ${a.poll_every || a.polls ? "each" : "per check"}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return how ? `${a.class}: ${how}` : a.class;
}

function timeText(node: Node, state: Readonly<Record<string, string>> = {}): string {
  if (node.kind !== "op" || !node.time) return "";
  const t = node.time;
  const att = attentionText(t.attention);
  let d = "";
  if (typeof t.duration === "string") d = qtyText(t.duration);
  else if (t.duration) {
    const by = t.duration["by"];
    const picked = by !== undefined && state[by] !== undefined ? t.duration[state[by]] : undefined;
    d =
      picked !== undefined
        ? qtyText(picked)
        : Object.entries(t.duration)
            .filter(([k]) => k !== "by" && k !== "per")
            .map(([k, v]) => `${k} ${qtyText(v)}`)
            .join(", ");
    if (t.duration["per"] !== undefined) d += ` per ${qtyText(t.duration["per"])}`;
  }
  return ` [${[d, att].filter(Boolean).join("; ")}]`;
}

function endpointText(node: Node): string | undefined {
  if (node.kind !== "op") return undefined;
  const ep = node.time?.endpoint as { measurable?: string | Record<string, string>; sensory?: string } | undefined;
  if (!ep) return undefined;
  // A measurable may be a table by a state param ({ by: "doneness", "medium-rare": "125 [degF]", ... }).
  const m = ep.measurable;
  const measurable =
    typeof m === "string"
      ? qtyText(m)
      : m
        ? Object.entries(m)
            .filter(([k]) => k !== "by")
            .map(([k, v]) => `${qtyText(v)} for ${k}`)
            .join(" or ")
        : "";
  return "until " + [measurable, ep.sensory ?? ""].filter(Boolean).join("; ");
}

/** A threshold as the cook reads it, or undefined when it isn't a quantity. */
function thresholdText(q: unknown): string | undefined {
  if (typeof q !== "string") return undefined;
  try {
    return qtyText(q);
  } catch {
    return undefined;
  }
}

/** One side of an endpoint's warnings: a sign alone, or one with the threshold it is read at. */
function warningText(value: unknown, lead: string, key: "above" | "below"): string | undefined {
  if (typeof value === "string") return `${lead}: ${value}`;
  if (typeof value !== "object" || value === null || !("sign" in value) || typeof value.sign !== "string")
    return undefined;
  const raw = key === "above" ? "above" in value && value.above : "below" in value && value.below;
  const at = thresholdText(raw);
  return at === undefined ? `${lead}: ${value.sign}` : `${lead} (${key} ${at}): ${value.sign}`;
}

/**
 * What goes wrong short of a step's endpoint, then past it: one line each.
 * @experimental
 */
export function endpointWarnings(node: Node): string[] {
  const ep = node.kind === "op" ? node.time?.endpoint : undefined;
  if (!ep) return [];
  return [
    warningText(ep["undershoot"], "not far enough", "below"),
    warningText(ep["overshoot"], "too far", "above"),
  ].filter((line) => line !== undefined);
}

/**
 * One Implementation as a readable recipe card.
 * @experimental
 */
export function renderImplementation(
  authored: Implementation,
  lib: Library,
  conditions: readonly StorageCondition[] = [],
): string {
  // The canonical form, so sets (tags, control edges, storage) print in one order.
  const impl = canonicalForm(authored);
  const id = implementationId(lib.formats.get(impl.id) ?? FORMAT, impl);
  const L: string[] = [`## ${impl.name ?? impl.id}  (${impl.id})`, `   ${id}`];
  if (impl.maturity) L.push(`   maturity: ${impl.maturity}`);
  for (const p of impl.produces)
    L.push(`   makes: ${productName(lib, p.product)}${p.qty ? " — " + qtyText(p.qty) : ""}`);
  if (impl.tags?.length) L.push(`   tags: ${impl.tags.join(", ")}`);
  if (Object.keys(impl.params).length)
    L.push(
      "   params: " +
        Object.entries(impl.params)
          .map(([k, p]) => `${k}=${p.kind === "state" ? p.default : qtyText(p.default)}`)
          .join(", "),
    );
  if (impl.applies) {
    L.push(
      "   applies: " +
        Object.entries(impl.applies)
          .map(([k, b]) => `${k}${b.min ? " ≥ " + qtyText(b.min) : ""}${b.max ? " ≤ " + qtyText(b.max) : ""}`)
          .join("; "),
    );
  }
  if (impl.maturity === "L0") {
    L.push("   raw ingredient lines:");
    for (const line of impl.raw_ingredients ?? []) L.push(`     - ${line}`);
  } else {
    L.push("   ingredients:");
    for (const n of impl.nodes) {
      const opt = n.optional ? " (optional)" : "";
      if (n.kind === "input") {
        const name = productName(lib, n.product);
        if (n.open) L.push(`     - (open) ${name}${opt}`);
        else {
          const amount = amountText(lib, n.product, n.qty);
          const label = n.equivalent ? amountWithName(amount, name) + equivalentText(lib, n) : `${amount} ${name}`;
          L.push(`     - ${label}${n.utility ? " (utility)" : ""}${opt}`);
        }
      } else if (n.kind === "use") {
        const st = n.state ? ` [${Object.values(n.state).join(", ")}]` : "";
        L.push(
          `     - ${qtyText(n.qty)} ${productName(lib, n.product)}${st}${n.step ? ` (in whole batches of ${qtyText(n.step)})` : ""} → ${pinLabel(n.select)} (${n.measured} transform)${opt}`,
        );
      } else if (n.kind === "choice") {
        const opts = Object.entries(n.options)
          .map(
            ([k, o]) =>
              `${k}${o.qty ? " " + qtyText(o.qty) : "qty_text" in o && o.qty_text ? " " + o.qty_text : ""}${"select" in o ? ` → ${pinLabel(o.select)}` : ""}`,
          )
          .join(" | ");
        L.push(`     - choose ${n.id}${opt}: ${opts} (default ${n.default})`);
      }
    }
  }
  L.push("   steps:");
  let i = 0;
  for (const n of topoOrder(impl.nodes)) {
    if (n.kind !== "op") continue;
    const extra = [
      n.when
        ? `only if ${Object.entries(n.when)
            .map(([k, v]) => `${k} ∈ ${[v].flat().join("/")}`)
            .join(", ")}`
        : "",
      ...controlText(n.control),
      endpointText(n),
      ...endpointWarnings(n),
      storageText(n.storage, conditions),
    ].filter(Boolean);
    L.push(
      `     ${String(++i).padStart(2)}. ${fillText(n.text, impl, lib)}${timeText(n)}${n.optional ? " (optional)" : ""}`,
    );
    for (const e of extra) L.push(`         ${e}`);
  }
  for (const [port, out] of Object.entries(impl.outputs)) {
    const keeps = storageText(out.storage, conditions);
    L.push(`   output ${port} ← ${out.from}${keeps ? `; ${keeps}` : ""}`);
  }
  return L.join("\n");
}

/** Control edges, for a reader: list order alone hides them (a step listed late may start early). */
function controlText(
  control:
    | readonly (
        | { type: "start-when"; from: string; offset?: string | undefined; note?: string | undefined }
        | { type: "finish-together"; with: string }
      )[]
    | undefined,
): string[] {
  return (control ?? []).map((c) =>
    c.type === "start-when"
      ? `⇢ starts ${c.offset ? `${displayQuantity(parseQuantity(c.offset))} after` : "when"} ${c.from} starts${c.note ? ` ("${c.note}")` : ""}`
      : `⇉ finishes together with ${c.with}`,
  );
}

function storageText(storage: readonly StorageEntry[] | undefined, conditions: readonly StorageCondition[]): string {
  return (storage ?? [])
    .map((s) => {
      const full = withDefaultSteps(s, conditions);
      const step = (label: string, own: StorageEntry["enter"], used: StorageEntry["enter"]) =>
        used ? `${label}: ${used.technique}${own ? "" : " (default)"}` : "";
      const steps = [step("in", s.enter, full.enter), step("out", s.exit, full.exit)].filter(Boolean).join(", ");
      return `keeps ${s.max ? "≤ " + qtyText(s.max) : "(no limit given)"}${s.condition ? " " + s.condition : ""}${steps ? ` [${steps}]` : ""}`;
    })
    .join("; ");
}

/**
 * The whole expanded recipe graph as one flat sequence, labelled by sub-recipe.
 * @experimental
 */
export function renderExpansion(exp: Expansion, lib: Library): string {
  const L: string[] = [
    `# ${lib.implementations.get(exp.root)?.name ?? exp.root} — expanded (scale ${displayScale(exp.factor)})`,
  ];
  if (exp.rounded)
    L.push(
      `  ${exp.rounded.param}: asked ${displayQuantity(exp.rounded.asked)}, makes ${displayQuantity(exp.rounded.made)} (whole batches only)`,
    );
  if (exp.selections.length) {
    L.push("", "sub-recipe choices:");
    for (const s of exp.selections) {
      const tag = s.override ? " (what-if override)" : "";
      const made = s.made
        ? ` (makes ${displayQuantity(s.made)}${s.surplus ? `; ${displayQuantity(s.surplus)} over` : ""})`
        : "";
      const batch = s.batch ? ` (from ${s.batch})` : "";
      L.push(
        `  ${s.at}${s.option ? `:${s.option}` : ""}: ${productName(lib, s.product)}${Object.keys(s.state).length ? ` [${Object.values(s.state).join(", ")}]` : ""}, ${displayQuantity(s.demand)} (${s.measured}) → ${s.impl}${made}${batch}${tag}${s.problems.length ? `\n      problems: ${s.problems.join("; ")}` : ""}`,
      );
    }
  }
  if (exp.batches.length) {
    L.push("", "shared batches:");
    for (const b of exp.batches) {
      L.push(
        `  ${b.path}: ${productName(lib, b.product)}, ${displayQuantity(b.made)}, for ${b.members.map((m) => `${m.path}${Object.keys(m.state).length ? ` [${Object.values(m.state).join(", ")}]` : ""} (${displayQuantity(m.demand)})`).join(", ")}`,
      );
    }
  }
  const counted = exp.nodes.flatMap(({ path, exact, qty }) =>
    exact && qty
      ? [`  ${path}: ${displayQuantity(exact)} scaled, use ${displayQuantity(qty)} (${countDifference(exact, qty)})`]
      : [],
  );
  if (counted.length) L.push("", "rounded to whole counts:", ...counted);
  if (exp.warnings.length) L.push("", "warnings:", ...exp.warnings.map((s) => `  ! ${s}`));
  if (exp.decisions.length) {
    L.push("", "decisions:");
    for (const d of exp.decisions)
      L.push(`  ${d.path} = ${d.option} (${d.by}${d.ambiguous ? ", ambiguous: ask" : ""}) of ${d.options.join(" | ")}`);
  }
  const root = lib.implementations.get(exp.root);
  if (root && root.produces.length > 1) {
    L.push("", "outputs:");
    for (const p of root.produces) {
      const from = root.outputs[p.port]!.from;
      // An output from a node the recipe also draws a set amount from is what's left of it.
      const rest = root.nodes.some(
        (n) =>
          "in" in n && n.in?.some((i) => typeof i !== "string" && i.from === from && i.qty && i.qty !== "remainder"),
      );
      const sel = exp.selections.find((s) => s.at === from);
      // A use's surplus is known; an op port's amount isn't recorded, so it's just "the rest".
      const left = sel ? `left over: ${sel.surplus ? displayQuantity(sel.surplus) : "none"}` : "the rest";
      L.push(`  ${p.port}: ${productName(lib, p.product)} ← ${exp.outputs[p.port] ?? from}${rest ? ` (${left})` : ""}`);
    }
  }
  // An omitted step can pass an input straight to an output, leaving no step to show its amounts.
  const unshown = new Set(exp.nodes.filter((n) => n.equivalent).map((n) => n.path));
  L.push("", "steps:");
  let i = 0;
  for (const n of exp.nodes) {
    const share = splitShare(n, exp);
    if (share) {
      L.push(`  ${String(++i).padStart(2)}. ${share}`, `      ← ${n.inputs.map((e) => e.from).join(", ")}`);
      continue;
    }
    if (n.node.kind !== "op" && n.node.kind !== "discard") continue;
    const name = lib.implementations.get(n.impl)?.name ?? n.impl;
    const where = n.path.includes("/") ? `[${name}] ` : "";
    L.push(`  ${String(++i).padStart(2)}. ${where}${stepText(n, exp, lib)}${timeText(n.node, n.state)}`);
    const ins = n.inputs.map((e) => edgeText(e, exp, lib)).join(", ");
    if (unshown.size) for (const edge of n.inputs) unshown.delete(nodeOfRef(edge.from));
    if (ins) L.push(`      ← ${ins}`);
    for (const c of controlText(n.control)) L.push(`      ${c}`);
  }
  if (unshown.size) {
    L.push("", "ingredients:");
    for (const from of unshown) L.push(`  - ${edgeText({ from }, exp, lib)}`);
  }
  const skipped = exp.dropped.filter((d) => d.reason === "state-guard");
  if (skipped.length) L.push("", "skipped by state: " + skipped.map((d) => d.path).join(", "));
  if (exp.issues.length) L.push("", "issues:", ...exp.issues.map((s) => `  ! ${s}`));
  return L.join("\n");
}

/** "½ egg more", "¼ egg less": how far a rounded count is from the scaled amount. */
function countDifference(exact: Quantity, used: Quantity): string {
  const [x] = exact.terms;
  const [u] = used.terms;
  if (!x || !u) return "";
  const d = sub(u.lo, x.lo);
  const more = cmp(d, ZERO) >= 0;
  const amount = { approx: false, lo: more ? d : sub(ZERO, d), ...(u.unit ? { unit: u.unit } : {}) };
  return `${displayQuantity({ terms: [amount] })} ${more ? "more" : "less"}`;
}

/**
 * What one expanded step says, at the cook's params and choices: its words, with Product names and amounts.
 * @experimental
 */
export function stepText(n: XNode, exp: Expansion, lib: Library): string {
  if (n.node.kind !== "op") return `discard ${n.inputs.map((e) => e.from).join(", ")}`;
  const impl = lib.implementations.get(n.impl)!;
  const prefix = n.path.slice(0, n.path.lastIndexOf("/") + 1);
  const amountOf = (id: string) => {
    const e = n.inputs.find((x) => x.from === prefix + id || x.from.startsWith(`${prefix}${id}/`));
    if (e?.qty) return e.qty === "remainder" ? "the rest of the" : `${displayQuantity(e.qty)} of the`;
    const src = exp.nodes.find((x) => x.path === prefix + id);
    return src?.qty && (src.node.kind === "input" || src.node.kind === "choice")
      ? { amount: displayAmount(lib, src.product, src.qty), suffix: equivalentText(lib, src) }
      : undefined;
  };
  const optionOf = (id: string) => exp.decisions.find((d) => d.path === prefix + id)?.option;
  return fillText(n.node.text, impl, lib, n.state, amountOf, optionOf);
}

/** A use's share taken out of a split batch before the rest goes on to a later state: a step for the cook. */
function splitShare(n: XNode, exp: Expansion): string | undefined {
  if (!n.batch || n.node.kind !== "use" || !n.qty) return undefined;
  const member = exp.batches.find((b) => b.path === n.batch)?.members.find((m) => m.path === n.path);
  const top = exp.selections.find((s) => s.at === n.batch)?.state;
  if (!member || !top || Object.entries(member.state).every(([k, v]) => top[k] === v)) return undefined;
  return `Take out the share for ${n.path} (${displayQuantity(n.qty)}, measured ${n.node.measured} the transform) at ${Object.values(member.state).join(", ")}.`;
}

function edgeText(
  e: { from: string; qty?: Quantity | "remainder"; asNeeded?: boolean },
  exp: Expansion,
  lib: Library,
): string {
  const src = exp.nodes.find((n) => n.path === e.from || e.from.startsWith(n.path + "."));
  let label = e.from;
  if (src && (src.node.kind === "input" || src.node.kind === "choice" || src.batch) && src.qty) {
    const preferUnit = src.equivalent !== undefined && e.from === src.product;
    label = amountWithPath(displayAmount(lib, src.product, src.qty), e.from, preferUnit);
  }
  if (src?.equivalent) label += equivalentText(lib, src);
  if (e.qty)
    label += ` (${e.qty === "remainder" ? "the rest" : displayQuantity(e.qty)}${e.asNeeded ? ", as needed" : ""})`;
  return label;
}

/** @experimental */
export function renderShopping(list: ShoppingList, lib: Library): string {
  const L = ["shopping list:"];
  for (const line of list.lines) {
    const total = [...line.totals, ...new Set(line.unquantified.map((u) => u.text))].join(" + ");
    L.push(`  - ${productName(lib, line.product)}: ${total}`);
    if (line.parts.length + line.unquantified.length > 1) {
      for (const p of line.parts) L.push(`      ${p.qty}  ← ${p.path}`);
    }
  }
  if (list.optional.length) {
    L.push("optional (not included):");
    for (const o of list.optional)
      L.push(`  - ${o.product ? productName(lib, o.product) : o.path}${o.text ? ` (${o.text})` : ""}  ← ${o.path}`);
  }
  return L.join("\n");
}

export type { XNode };

const containsText = (m: Map<string, string[]>, lib: Library) =>
  [...m].map(([a, ps]) => `${a} (${ps.map((p) => productName(lib, p)).join(", ")})`).join("; ") ||
  "no listed allergens";

/**
 * One pass for review: the expansion, the merged shopping list, allergens per output, and reverse deps of sub-recipe Products that outputs share.
 * @experimental
 */
export function renderReview(exp: Expansion, lib: Library): string {
  const L = [renderExpansion(exp, lib), "", renderShopping(shoppingList(exp, lib), lib), "", "allergens by output:"];
  const feeds = new Map(Object.keys(exp.outputs).map((port) => [port, upstream(exp, port)]));
  for (const [port, paths] of feeds)
    L.push(
      `  ${port}: ${containsText(
        allergens(exp, lib, (p) => paths.has(p)),
        lib,
      )}`,
    );
  L.push(`  all: ${containsText(allergens(exp, lib), lib)}`);
  const owners = new Map<string, Set<string>>();
  for (const s of exp.selections) {
    if (s.at.startsWith("batch:")) continue;
    const set = owners.get(s.product) ?? new Set<string>();
    for (const [port, paths] of feeds)
      if ([...paths].some((p) => p === s.at || p.startsWith(`${s.at}/`))) set.add(port);
    owners.set(s.product, set);
  }
  const shared = [...owners].filter(([, o]) => o.size > 1);
  if (shared.length) {
    L.push("", "shared sub-recipe Products:");
    for (const [product, o] of shared) {
      L.push(`  ${productName(lib, product)} (${[...o].join(", ")}); depends on it:`);
      for (const d of dependents(lib, product))
        L.push(`    ${d.impl}  [${d.pin}]${d.via.length > 1 ? `  (via ${d.via.slice(1).join(" → ")})` : ""}`);
    }
  }
  return L.join("\n");
}

/**
 * Waste-minimizing batch sizes (#129): each sub-recipe that would change or still has leftovers, as
 * written and as suggested. A batch count is shown only when it is a kitchen fraction.
 * @experimental
 */
export function renderTrim(result: TrimResult, lib: Library): string {
  const size = (b: BatchSize) => `${displayQuantity(b.made)}${b.left ? ` (${displayQuantity(b.left)} left over)` : ""}`;
  const lines = result.suggestions.flatMap((s) => {
    const changed = !eq(s.before.batches, s.after.batches);
    if (!changed && !s.after.left) return [];
    const ratio = div(s.after.batches, s.before.batches);
    const scale = changed && isKitchen(ratio) ? `, ${displayScale(ratio)}` : "";
    const why = s.limit === "step" ? "; made in whole batches" : s.limit === "min" ? "; its smallest batch" : "";
    const head = changed ? `make ${size(s.after)} instead of ${size(s.before)}${scale}` : `keep ${size(s.after)}`;
    const draws = changed && s.alsoDraws.length ? `; check there is still enough ${s.alsoDraws.join(", ")}` : "";
    return [`  ${s.at} (${productName(lib, s.product)}): ${head}${why}${draws}`];
  });
  const issues = result.issues.length
    ? ["", "problems with the smaller batches:", ...result.issues.map((i) => `  ${i}`)]
    : [];
  return lines.length
    ? ["suggested batch sizes (nothing changes until you confirm):", ...lines, ...issues].join("\n")
    : "no sub-recipe batch to resize";
}
