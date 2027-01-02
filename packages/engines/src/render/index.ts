import { type PrintOptions, batchShare, printRecipe, shoppingNotes, WRITTEN_MEASURE } from "./print.ts";
import {
  type Implementation,
  type Node,
  type OpNode,
  type Quantity,
  type Rational,
  type StorageCondition,
  type StorageEntry,
  FORMAT,
  canonicalForm,
  implementationId,
  ZERO,
  cmp,
  convertQuantity,
  formatQuantity,
  quantityToBase,
  termToBase,
  sub,
  div,
  eq,
  displayQuantity,
  displayScale,
  isKitchen,
  parseQuantity,
  parseRate,
  pluralizeNamed,
  rat,
} from "@honestonions/recipe-schema";
import { buildMise, type MisePlan, type MiseTimeline } from "./mise.ts";
import {
  type Expansion,
  type Library,
  type XEdge,
  type XNode,
  additionalDuration,
  allergens,
  buildLibrary,
  dependents,
  displayAmount,
  durationSpan,
  expand,
  nodeOfRef,
  refOf,
  pinLabel,
  productName,
  stepPlaceholderPattern,
  branchOwners,
  topoOrder,
  unusableRecipe,
  upstream,
  withDefaultSteps,
} from "../core/index.ts";
import { buildFocusSteps, type FocusStep, type FocusTask } from "./focus.ts";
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

/** Keep the equivalent after the ingredient name, so named units still match the noun. */
interface IngredientAmount {
  readonly amount: string;
  readonly suffix: string;
}

function ingredientAmount(primary: string, other: string | undefined, node: Node): IngredientAmount {
  const batch = node.kind === "input" && node.per_batch ? ` per ${node.per_batch} batch` : "";
  if (!other) return { amount: primary, suffix: batch };
  const measured = node.kind === "input" && node.equivalent?.measured;
  const basis = measured ? ` ${measured} prep` : "";
  return primary ? { amount: primary, suffix: ` (${other}${basis})${batch}` } : { amount: other, suffix: basis };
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
function amountWithPath(amount: string, path: string): string {
  const segment = path.slice(path.lastIndexOf("/") + 1);
  return joinAmount(amount, path, segment.split(/[_.-]/));
}

/** A name such as "constructor" is a state only when the recipe declares it. */
function placeholderState(state: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(state, key) ? state[key] : undefined;
}

type ProductLabel = (product: string, node: string) => string;

/**
 * Fills "{id}" placeholders with Product names (inputs, uses, choices) or state values.
 * Open inputs use the Product bound by this recipe instance when supplied.
 * Drafts can supply a name lookup when only the checked Product names are available.
 * @experimental
 */
export function fillText(
  text: string,
  impl: Implementation,
  lib: Library | ProductLabel,
  state: Readonly<Record<string, string>> = {},
  amountOf: (id: string, offset: number) => string | IngredientAmount | undefined = () => undefined,
  optionOf?: (id: string) => string | undefined,
  boundProductOf?: (id: string) => string | undefined,
): string {
  if (!text.includes("{")) return text;
  const byId = new Map(impl.nodes.map((n) => [n.id, n]));
  return text.replace(stepPlaceholderPattern(), (whole, id: string, offset: number) => {
    const value = placeholderState(state, id);
    if (value !== undefined) return value;
    const n = byId.get(id);
    if (!n) return whole;
    const shown = amountOf(id, offset);
    const { amount, suffix } = typeof shown === "object" ? shown : { amount: shown, suffix: "" };
    const productLabel = (product: string) =>
      typeof lib === "function" ? lib(product, id) : productName(lib, product);
    const named = (name: string) => (amount ? amountWithName(amount, name) + suffix : name);
    if (n.kind === "input" || n.kind === "use") {
      const bound = n.kind === "input" && n.open ? boundProductOf?.(id) : undefined;
      return named(productLabel(bound ?? n.product));
    }
    if (n.kind === "choice") {
      const option = optionOf?.(id) ?? n.default;
      const p = n.options[option]?.product;
      return named(p ? productLabel(p) : id);
    }
    return amount ? `${amount} ${id.replace(/_/g, " ")}` : `the ${id.replace(/_/g, " ")}`;
  });
}

/** A recipe names requirements. The people and places belong to a particular Cook. */
function serviceText({ place, role }: OpNode): string {
  return [place && `Place — ${place.replaceAll(/[-_]/g, " ")}.`, role && `Role — ${role}.`].filter(Boolean).join(" ");
}

/** Show one line of plating guidance. Omitted components also remove placements relative to them. */
function placementText(op: OpNode, sources?: ReadonlyMap<string, string>): string {
  if (!op.placements) return "";
  const labels = new Map<string, string>();
  const lines = new Map<string, string>();
  for (const { id, subject, at } of op.placements) {
    const source = "slot" in subject ? subject.slot : sources ? sources.get(subject.from) : subject.from;
    if (source === undefined) continue;
    const name = source.replaceAll("_", " ");
    if (!at) {
      labels.set(id, name);
    } else if ("vessel" in at) {
      const position = typeof at.position === "number" ? `${at.position} o'clock` : `the ${at.position}`;
      const label = `${name} at ${position} in ${at.vessel.replaceAll("_", " ")}`;
      labels.set(id, label);
      lines.set(id, label);
    } else {
      const target = labels.get(at.target);
      if (!target) continue;
      // "Plaque atop powder at 10 o'clock" already describes the powder's position.
      lines.delete(at.target);
      const label = `${name} ${at.relation} ${target}`;
      labels.set(id, label);
      lines.set(id, label);
    }
  }
  return lines.size ? `Plating — ${[...lines.values()].join(", ")}.` : "";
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

/** Keep the written duration unit when it can express the extra time without rounding. */
function stateDuration(table: Record<string, string>, picked: string, reached: XNode["reached"]): string {
  // A canonical fraction can overflow when converted to seconds. Either row can be affected,
  // even if subtraction would clamp a non-finite difference to zero.
  const values: number[] = [];
  let approx = false;
  const read = (text: string) => {
    const span = durationSpan(text);
    if (span) {
      approx ||= parseQuantity(text).terms.some((term) => term.approx);
      values.push(span.min, span.typ);
      if (span.max !== undefined) values.push(span.max);
    }
    return span;
  };
  const extra = reached && additionalDuration(table, reached, read(picked), read);
  if (!extra) return qtyText(picked);
  if (!values.every(Number.isSafeInteger)) return `${qtyText(picked)} total`;
  const { min, max } = extra;
  const written = parseQuantity(picked);
  const seconds: Quantity = {
    terms: [
      {
        unit: "s",
        approx,
        lo: rat(min),
        ...(max === undefined ? { bound: ">=" } : max !== min ? { hi: rat(max) } : {}),
      },
    ],
  };
  const sameUnit = convertQuantity(seconds, written, []);
  return displayQuantity(
    sameUnit?.terms.every((t) => isKitchen(t.lo) && (!t.hi || isKitchen(t.hi))) ? sameUnit : seconds,
  );
}

function timeText(node: Node, step?: XNode): string {
  if (node.kind !== "op" || !node.time) return "";
  const t = node.time;
  const att = attentionText(t.attention);
  let d = "";
  if (typeof t.duration === "string") d = qtyText(t.duration);
  else if (t.duration) {
    const by = t.duration["by"];
    const state = by === undefined ? undefined : step?.state[by];
    const picked = state === undefined ? undefined : t.duration[state];
    d =
      picked !== undefined
        ? stateDuration(t.duration, picked, step?.reached)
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

/** A fixed state is guaranteed on the output. Param references are listed with the recipe's params. */
function fixedState(output: Implementation["produces"][number]): string {
  const values = Object.values(output.state ?? {}).filter((v) => typeof v === "string" && !v.startsWith("$"));
  return values.length ? ` [${values.join(", ")}]` : "";
}

/**
 * One Implementation as a readable recipe card.
 * @experimental
 */
export function renderImplementation(
  authored: Implementation,
  lib: Library,
  conditions: readonly StorageCondition[] = [],
  labels?: ReadonlyMap<string, string>,
): string {
  // The canonical form, so sets (tags, control edges, storage) print in one order.
  const impl = canonicalForm(authored);
  const id = implementationId(lib.formats.get(impl.id) ?? FORMAT, impl);
  const L: string[] = [`## ${impl.name ?? impl.id}  (${impl.id})`, `   ${id}`];
  if (impl.maturity) L.push(`   maturity: ${impl.maturity}`);
  for (const p of impl.produces)
    L.push(`   makes: ${productName(lib, p.product)}${fixedState(p)}${p.qty ? " — " + qtyText(p.qty) : ""}`);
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
      if (n.kind === "input") {
        const primary = n.open ? "(open)" : amountText(lib, n.product, n.qty);
        const { amount, suffix } = ingredientAmount(primary, amountText(lib, n.product, n.equivalent?.qty), n);
        const name = productName(lib, n.product);
        const label = n.equivalent || n.per_batch ? amountWithName(amount, name) : `${amount} ${name}`;
        L.push(`     - ${label}${suffix}${!n.open && n.utility ? " (utility)" : ""}`);
      } else if (n.kind === "use") {
        const st = n.state ? ` [${Object.values(n.state).join(", ")}]` : "";
        L.push(
          `     - ${qtyText(n.qty)} ${productName(lib, n.product)}${st}${n.step ? ` (in whole batches of ${qtyText(n.step)})` : ""} → ${pinLabel(n.select)} (${n.measured} transform)`,
        );
      } else if (n.kind === "choice") {
        const opts = Object.entries(n.options)
          .map(
            ([k, o]) =>
              `${k}${o.qty ? " " + qtyText(o.qty) : "qty_text" in o && o.qty_text ? " " + o.qty_text : ""}${"select" in o ? ` → ${pinLabel(o.select)}` : ""}`,
          )
          .join(" | ");
        L.push(`     - choose ${n.id}: ${opts} (default ${n.default})`);
      }
    }
  }
  const owners = branchOwners(impl);
  L.push("   steps:");
  let i = 0;
  for (const n of topoOrder(impl.nodes)) {
    if (n.kind !== "op") continue;
    const branch = owners.get(n.id);
    const extra = [
      branch ? `only for ${branch.choice.id} = ${branch.key}` : "",
      ...controlText(n.control),
      serviceText(n),
      placementText(n),
      endpointText(n),
      ...endpointWarnings(n),
      storageText(n.storage, conditions, labels),
    ].filter(Boolean);
    L.push(`     ${String(++i).padStart(2)}. ${fillText(n.text, impl, lib)}${timeText(n)}`);
    for (const e of extra) L.push(`         ${e}`);
  }
  for (const [port, out] of Object.entries(impl.outputs)) {
    const keeps = storageText(out.storage, conditions, labels);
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

function storageText(
  storage: readonly StorageEntry[] | undefined,
  conditions: readonly StorageCondition[],
  labels?: ReadonlyMap<string, string>,
): string {
  return (storage ?? [])
    .map((s) => {
      const full = withDefaultSteps(s, conditions);
      const step = (label: string, own: StorageEntry["enter"], used: StorageEntry["enter"]) =>
        used ? `${label}: ${labels?.get(used.technique) ?? used.text}${own ? "" : " (default)"}` : "";
      const steps = [step("in", s.enter, full.enter), step("out", s.exit, full.exit)].filter(Boolean).join(", ");
      return `keeps ${s.max ? "≤ " + qtyText(s.max) : "(no limit given)"}${s.condition ? " " + s.condition : ""}${steps ? ` [${steps}]` : ""}`;
    })
    .join("; ");
}

export { renderMise, type BowlSize, type MiseBowl, type MiseInput, type MisePlan, type MiseTimeline } from "./mise.ts";

/**
 * Group scheduled inputs into reusable prep bowls and weighing sequences.
 * @experimental
 */
export function miseEnPlace(exp: Expansion, timeline: MiseTimeline, lib: Library): MisePlan {
  return buildMise(exp, timeline, lib, {
    stepText,
    sourceQuantity,
    displayEdgeAmount,
    isWholeDraw,
  });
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
  const counted: string[] = [];
  const count = (label: string, { exact, qty }: Pick<XNode, "exact" | "qty">, basis = "scaled") => {
    if (exact && qty)
      counted.push(
        `  ${label}: ${displayQuantity(exact)} ${basis}, use ${displayQuantity(qty)} (${countDifference(exact, qty)})`,
      );
  };
  for (const n of exp.nodes) {
    count(n.path, n);
    if (n.perBatch) count(n.path, n.perBatch, `per ${n.perBatch.slot} batch`);
    for (const input of n.blend ?? []) count(`${n.path} (${productName(lib, input.product)})`, input);
  }
  if (counted.length) L.push("", "rounded to whole counts:", ...counted);
  if (exp.warnings.length) L.push("", "warnings:", ...exp.warnings.map((s) => `  ! ${s}`));
  if (exp.decisions.length) {
    L.push("", "decisions:");
    for (const d of exp.decisions)
      L.push(`  ${d.path} = ${d.option} (${d.by}${d.ambiguous ? ", ambiguous: ask" : ""}) of ${d.options.join(" | ")}`);
  }
  const root = lib.implementations.get(exp.root);
  if (root && (root.produces.length > 1 || root.produces.some(fixedState))) {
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
      L.push(
        `  ${p.port}: ${productName(lib, p.product)}${fixedState(p)} ← ${exp.outputs[p.port] ?? from}${rest ? ` (${left})` : ""}`,
      );
    }
  }
  // Shared pools and unlinked L1 ingredients have measures that don't belong to a single step.
  const linked = new Set(
    exp.nodes.flatMap((n) =>
      n.node.kind === "op" || n.node.kind === "discard" ? n.inputs.map((e) => nodeOfRef(e.from)) : [],
    ),
  );
  const sources = exp.nodes.flatMap((n) => {
    if (!n.sharedPool && linked.has(n.path)) return [];
    const shown = displaySourceEquivalent(lib, n);
    return shown ? [`  - ${shown}`] : [];
  });
  if (sources.length) L.push("", "source equivalents:", ...sources);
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
    L.push(`  ${String(++i).padStart(2)}. ${where}${stepText(n, exp, lib)}${timeText(n.node, n)}`);
    const ins = n.inputs.map((e) => edgeText(e, exp, lib)).join(", ");
    if (ins) L.push(`      ← ${ins}`);
    for (const c of controlText(n.control)) L.push(`      ${c}`);
  }
  if (exp.issues.length) L.push("", "issues:", ...exp.issues.map((s) => `  ! ${s}`));
  return L.join("\n");
}

/** "½ egg more", "¼ egg less": how far a rounded count is from the scaled amount. */
function countDifference(exact: Quantity, used: Quantity): string {
  const [x] = exact.terms;
  const [u] = used.terms;
  if (!x || !u) return "";
  const difference = (d: Rational) => {
    if (eq(d, ZERO)) return "unchanged";
    const more = cmp(d, ZERO) > 0;
    const amount = { approx: false, lo: more ? d : sub(ZERO, d), ...(u.unit ? { unit: u.unit } : {}) };
    return `${displayQuantity({ terms: [amount] })} ${more ? "more" : "less"}`;
  };
  const lower = difference(sub(u.lo, x.lo));
  if (!x.hi) return lower;
  const upper = difference(sub(u.hi ?? u.lo, x.hi));
  return `lower end ${lower}, upper end ${upper}`;
}

const drawLimit = (amount: string, asNeeded?: boolean) => (asNeeded ? `up to ${amount}` : amount);

/**
 * How much a step takes from its source Product, with as-needed amounts shown as limits.
 * @experimental
 */
export function displayDraw(
  lib: Library,
  src: XNode | { product: string } | undefined,
  qty: Quantity | "remainder",
  asNeeded?: boolean,
): string {
  const product = src?.product ?? (src && "node" in src && src.node.kind === "input" ? src.node.product : undefined);
  const amount = qty === "remainder" ? "the rest" : displayAmount(lib, product, qty);
  return drawLimit(amount, asNeeded);
}

/** A parent-fed open input carries the parent's scaled measure on its binding edge. */
function sourceQuantity(src: XNode): Quantity | undefined {
  const bound = src.boundFrom ? src.inputs[0]?.qty : undefined;
  return src.qty ?? (bound === "remainder" ? undefined : bound);
}

/**
 * A draw takes the whole input when unmeasured or when it matches the scaled source amount.
 * @experimental
 */
export function isWholeDraw(src: XNode, qty: XEdge["qty"]): boolean {
  if (qty === undefined) return true;
  if (qty === "remainder") return false;
  // A percentage is relative to this input, even if its parent also supplied a percentage.
  if (qty.terms.some((t) => t.unit === "%")) {
    return qty.terms.every((t) => t.unit === "%") && sameMeasure(qty, parseQuantity("100 %"));
  }
  const source = sourceQuantity(src);
  return source !== undefined && sameMeasure(qty, source);
}

function sameMeasure(a: Quantity, b: Quantity): boolean {
  if (formatQuantity(a) === formatQuantity(b)) return true;
  // Don't infer equivalence across different qualifiers or affine units.
  if ([...a.terms, ...b.terms].some((t) => t.bound || t.approx || !termToBase(t))) return false;
  const upper = (q: Quantity): Quantity => ({ terms: q.terms.map((t) => ({ ...t, lo: t.hi ?? t.lo })) });
  const equalTotals = (x: Quantity, y: Quantity) => {
    const left = quantityToBase(x);
    const right = quantityToBase(y);
    return (
      left.size === right.size &&
      [...left].every(([key, total]) => {
        const other = right.get(key);
        return other !== undefined && eq(total, other);
      })
    );
  };
  return equalTotals(a, b) && equalTotals(upper(a), upper(b));
}

/** The whole input's measures, never the amount of an explicit partial draw. */
function sourceAmount(lib: Library, src: XNode, asNeeded?: boolean): IngredientAmount | undefined {
  if (!src.qty && !src.equivalent && !src.perBatch) return undefined;
  const qty = src.perBatch?.qty ?? sourceQuantity(src);
  const primary = qty ? displayDraw(lib, src, qty) : "";
  const other = src.equivalent && displayDraw(lib, src, src.equivalent);
  const { amount, suffix } = ingredientAmount(primary, other, src.node);
  return { amount: drawLimit(amount, asNeeded), suffix };
}

/**
 * A named source's measures, with a shared pool explicitly labelled as a total.
 * @experimental
 */
export function displaySourceEquivalent(lib: Library, src: XNode): string | undefined {
  if (!src.equivalent || !src.product) return undefined;
  const shown = sourceAmount(lib, src);
  if (!shown) return undefined;
  const label = amountWithName(shown.amount, productName(lib, src.product)) + shown.suffix;
  return src.sharedPool ? `${label} total across steps` : label;
}

/** A shared input's primary amount can still limit an as-needed draw, but its equivalent belongs to the total. */
function implicitAmount(lib: Library, src: XNode, asNeeded?: boolean): IngredientAmount | undefined {
  if (!src.sharedPool) return sourceAmount(lib, src, asNeeded);
  return asNeeded && src.qty ? { amount: displayDraw(lib, src, src.qty, asNeeded), suffix: "" } : undefined;
}

/** Keep the draw's own units and limit, even when it takes the whole input. */
function explicitAmount(
  lib: Library,
  src: XNode | undefined,
  qty: Quantity | "remainder",
  asNeeded?: boolean,
): IngredientAmount {
  const amount = displayDraw(lib, src, qty, asNeeded);
  if (!src?.equivalent || src.sharedPool || !isWholeDraw(src, qty)) return { amount, suffix: "" };
  return ingredientAmount(amount, displayDraw(lib, src, src.equivalent), src.node);
}

/**
 * The amount a cook fetches for one draw, including the source's equivalent for whole inputs.
 * @experimental
 */
export function displayEdgeAmount(lib: Library, edge: XEdge, src: XNode | undefined): string | null {
  const shown = edge.qty
    ? explicitAmount(lib, src, edge.qty, edge.asNeeded)
    : src && implicitAmount(lib, src, edge.asNeeded);
  return shown ? shown.amount + shown.suffix : null;
}

/** A purchase supplies its full amount only as the limit for an as-needed draw without a quantity. */
function showSourceAmount(src: XNode, edge: XEdge | undefined): boolean {
  if (src.node.kind === "input" || src.node.kind === "choice") return true;
  return src.bought === true && edge?.asNeeded === true && edge.qty === undefined;
}

const MEASURE_BEFORE_NAME = new RegExp(`${WRITTEN_MEASURE.source}\\s+of\\s+$`, "i");

/**
 * The option that supplies a step's ingredient.
 * @experimental
 */
export function stepOption(exp: Expansion, path: string): string | undefined {
  return exp.decisions.findLast((d) => d.path === path)?.option;
}

/** Follow a single ingredient through whole preparation steps, stopping at mixtures and partial draws. */
function preparedFrom(draw: XEdge, path: string, exp: Expansion): boolean {
  const seen = new Set<string>();
  let from = draw.from;
  while (!seen.has(from)) {
    if (from === path) return true;
    seen.add(from);
    const step = exp.nodes.find((x) => x.path === from);
    if (step?.node.kind !== "op" || step.inputs.length !== 1) return false;
    const [input] = step.inputs;
    if (!input || input.asNeeded || input.interject || (input.qty && input.qty !== "remainder")) return false;
    from = input.from;
  }
  return false;
}

/**
 * What one expanded step says, at the cook's params and choices: its words, with Product names and amounts.
 * @experimental
 */
export function stepText(n: XNode, exp: Expansion, lib: Library): string {
  if (n.node.kind !== "op") return `discard ${n.inputs.map((e) => e.from).join(", ")}`;
  const { continuation, text } = stepWords(n, exp, lib, n.node.text);
  return [continuation, text, serviceText(n.node), placementText(n.node, n.placementSources)].filter(Boolean).join(" ");
}

/**
 * Show a draft's references at its default quantities, with Product names from the draft check.
 * A draft has no library of pinned recipes or Product facts. Omitted or unusable steps get names only.
 * @experimental
 */
export function draftStepWords(impl: Implementation, names: Readonly<Record<string, string>>) {
  const lib = buildLibrary([{ format: FORMAT, implementations: [impl] }]);
  const exp = unusableRecipe(impl).issues.length ? undefined : expand(lib, impl.id);
  // Never let a duplicate node id silently pick one of two ingredients on an invalid draft.
  const fallback = exp
    ? impl
    : {
        ...impl,
        nodes: [...Map.groupBy(impl.nodes, (node) => node.id).values()].filter((group) => group.length === 1).flat(),
      };
  const state = Object.fromEntries(
    Object.entries(impl.params).flatMap(([key, param]) => (param.kind === "state" ? [[key, param.default]] : [])),
  );
  const productLabel = (product: string, id: string) => names[product] ?? id.replaceAll("_", " ");
  const steps = new Map(exp?.nodes.map((n) => [n.path, n]));
  return (op: OpNode, text = op.text, offset = 0) => {
    const step = steps.get(op.id);
    return step && exp
      ? stepWords(step, exp, lib, text, offset, productLabel).text
      : fillText(text, fallback, productLabel, state);
  };
}

/** Keep batch guidance separate from the editable instruction or reference. */
function stepWords(n: XNode, exp: Expansion, lib: Library, text: string, start = 0, names?: ProductLabel) {
  const impl = lib.implementations.get(n.impl)!;
  const prefix = n.path.slice(0, n.path.lastIndexOf("/") + 1);
  const op = n.node;
  if (op.kind !== "op") return { continuation: "", text };
  const first = n.inputs[0];
  const continues = n.reached !== undefined;
  // State templates may already describe the remainder through a direct ingredient slot.
  let continuation = continues ? "Continue with the rest." : "";
  const amountOf = (id: string, offset: number) => {
    const path = prefix + id;
    let e = n.inputs.find((x) => nodeOfRef(x.from) === path || x.from.startsWith(`${path}/`));
    // The copied template still names the first stage's ingredients. Only the remainder of
    // the prepared batch is drawn now. A mixture gives no separate amount for each ingredient.
    if (!e && continues && first?.qty === "remainder") {
      if (op.in?.length !== 1) return undefined;
      if (!op.in.some((item) => nodeOfRef(refOf(item)) === id) && !preparedFrom(first, path, exp)) return undefined;
      e = first;
    }
    const source = e?.qty ? nodeOfRef(e.from) : path;
    const src = exp.nodes.find((x) => x.path === source);
    if (e?.qty) {
      // "5 tablespoons of {soda}" gives the per-serving amount. Keep the scaled total on the draw line.
      if (
        !e.asNeeded &&
        !src?.equivalent &&
        MEASURE_BEFORE_NAME.test(op.text.slice(0, start + offset)) &&
        op.in?.some((item) => typeof item === "object" && item.from === id && item.qty && parseRate(item.qty))
      )
        return undefined;
      if (e.qty === "remainder") continuation = "";
      const { amount, suffix } = explicitAmount(lib, src, e.qty, e.asNeeded);
      return { amount: `${amount} of the`, suffix };
    }
    return src && showSourceAmount(src, e) ? implicitAmount(lib, src, e?.asNeeded) : undefined;
  };
  const optionOf = (id: string) => stepOption(exp, prefix + id);
  const boundProductOf = (id: string) => exp.nodes.find((x) => x.path === prefix + id)?.product;
  const filled = fillText(text, impl, names ?? lib, n.state, amountOf, optionOf, boundProductOf);
  return { continuation, text: filled };
}

/** A use's share taken out of a split batch before the rest goes on to a later state: a step for the cook. */
function splitShare(n: XNode, exp: Expansion): string | undefined {
  const share = batchShare(n, exp);
  if (!share?.earlier || n.node.kind !== "use" || !n.qty) return undefined;
  const when = " at " + Object.values(share.member.state).join(", ");
  return `Take out the share for ${n.path} (${displayQuantity(n.qty)}, measured ${n.node.measured} the transform)${when}.`;
}

function edgeText(e: XEdge, exp: Expansion, lib: Library): string {
  const src = exp.nodes.find((n) => n.path === e.from || e.from.startsWith(n.path + "."));
  let label = e.from;
  if (src && (showSourceAmount(src, e) || src.batch)) {
    const shown = implicitAmount(lib, src, e.qty === undefined && e.asNeeded);
    if (shown) label = amountWithPath(shown.amount, e.from) + shown.suffix;
  }
  if (e.qty) label += ` (${displayDraw(lib, src, e.qty)}${e.asNeeded ? ", as needed" : ""})`;
  return label;
}

/** @experimental */
export function renderShopping(list: ShoppingList, lib: Library): string {
  const L = ["shopping list:"];
  for (const line of list.lines) {
    const total = [...line.totals, ...shoppingNotes(line)].join(" + ");
    L.push(`  - ${productName(lib, line.product)}: ${total}`);
    if (line.parts.length + line.unquantified.length > 1) {
      for (const p of line.parts) L.push(`      ${p.qty}  ← ${p.path}`);
    }
  }
  return L.join("\n");
}

export type { XNode };

const containsText = (m: Map<string, string[]>, lib: Library) =>
  [...m].map(([a, ps]) => `${a} (${ps.map((p) => productName(lib, p)).join(", ")})`).join("; ") ||
  "no listed allergens";

export {
  type FocusTask,
  type FocusTimer,
  type FocusRunning,
  type FocusReminder,
  type FocusInterjection,
  type FocusStep,
  renderFocus,
  storageInstruction,
} from "./focus.ts";

/**
 * One focus step per scheduled task, with timers, parallel work and scheduled prompts.
 * @experimental
 */
export function focusSteps(
  timeline: { readonly tasks: readonly FocusTask[] },
  exp: Expansion,
  lib: Library,
  labels?: ReadonlyMap<string, string>,
): FocusStep[] {
  return buildFocusSteps(timeline, exp, lib, stepText, labels);
}

/**
 * Recipes reached through pins, showing each chain of Products by its current slugs.
 * @experimental
 */
export function renderDependents(lib: Library, product: string): string[] {
  return dependents(lib, product).map(({ impl, pin, via }) => {
    const chain = via
      .slice(1)
      .map((id) => lib.products.get(id)?.slug ?? id)
      .join(" → ");
    return `${impl}  [${pin}]${chain ? `  (via ${chain})` : ""}`;
  });
}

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
      for (const line of renderDependents(lib, product)) L.push(`    ${line}`);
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

/**
 * Instance-specific presentation choices for a printed recipe.
 * @experimental
 */
export type { PrintOptions };

/**
 * One printable recipe with resolved ingredients and numbered instructions.
 * @experimental
 */
export function renderPrint(exp: Expansion, lib: Library, options: PrintOptions = {}): string {
  return printRecipe(exp, lib, options, {
    ingredient: amountWithName,
    instruction: (n) => {
      if (n.node.kind === "discard") {
        const sources = n.inputs.map((e) => {
          const ref = e.from;
          const port = ref.slice(Math.max(ref.lastIndexOf("/"), ref.lastIndexOf(".")) + 1);
          return port.replace(/[_-]/g, " ");
        });
        return "Discard the unused " + sources.join(" and the unused ") + ". Keep any reserved portions.";
      }
      const main = stepText(n, exp, lib) + timeText(n.node, n);
      const details = [...controlText(n.control), endpointText(n.node), ...endpointWarnings(n.node)].filter(
        (line) => line !== undefined,
      );

      return [
        main,
        ...details.map((line) =>
          line.replace(
            stepPlaceholderPattern(),
            (whole: string, key: string) => placeholderState(n.state, key) ?? whole,
          ),
        ),
      ].join("\n   ");
    },
  });
}
