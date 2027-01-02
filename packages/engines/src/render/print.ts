import {
  displayQuantity,
  quantityRatio,
  add,
  ZERO,
  displayScale,
  mul,
  rat,
  displayRational,
  pluralizeNamed,
} from "@honestonions/recipe-schema";
import {
  type Expansion,
  type Library,
  type XNode,
  nodeOfRef,
  compareCodeUnits,
  displayAmount,
  productName,
  upstream,
} from "../core/index.ts";
import { recipeIngredients, type ShoppingLine } from "../scale/index.ts";

const COOL = "t-gwx9redp23e";
const MEASURE = "t-9sqbm73e6sm";

/** Common fixed measures in the author's instructions, independent of scaled ingredient amounts.
 * @experimental
 */
export const WRITTEN_MEASURE = /\b\d+\s+(?:tablespoons?|teaspoons?|cups?|squares?|sticks?|pieces?|inches)\b/i;

/**
 * Presentation choices keyed by expanded recipe instance path.
 * @experimental
 */
export interface PrintOptions {
  readonly sections?: ReadonlySet<string>;
  readonly vessels?: ReadonlyMap<string, string>;
}

interface PrintText {
  readonly ingredient: (amount: string, name: string) => string;
  readonly instruction: (node: XNode) => string;
}

function component(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function componentName(n: XNode, exp: Expansion, lib: Library): string {
  const path = component(n.path);
  const batch = exp.batches.find((b) => b.path === path);
  if (batch) return `${productName(lib, batch.product)} (shared batch)`;

  const name = lib.implementations.get(n.impl)?.name ?? n.impl;
  if (!path) return name;

  const instance = path.slice(path.lastIndexOf("/") + 1).replace(/[_-]/g, " ");
  return `${name} (${instance})`;
}

/**
 * Keeps each batch requirement and shows repeated notes such as “to taste” only once.
 * @experimental
 */
export function shoppingNotes(line: ShoppingLine): string[] {
  const seen = new Set<string>();
  const notes: string[] = [];
  for (const { text, batchRequirement } of line.unquantified) {
    if (!batchRequirement) {
      if (seen.has(text)) continue;
      seen.add(text);
    }
    notes.push(text);
  }
  return notes;
}

function ingredients(exp: Expansion, lib: Library, text: PrintText): string[] {
  const groups = new Map<string, XNode[]>();

  for (const node of exp.nodes) {
    const key = component(node.path);
    const group = groups.get(key) ?? [];
    group.push(node);
    groups.set(key, group);
  }

  const lines: string[] = [];
  for (const nodes of groups.values()) {
    const first = nodes[0];
    if (!first) continue;

    const list = recipeIngredients({ ...exp, nodes }, lib);
    if (!list.length) continue;

    lines.push("", componentName(first, exp, lib));
    for (const line of list.toSorted((a, b) =>
      compareCodeUnits(lib.products.get(a.product)?.slug ?? a.product, lib.products.get(b.product)?.slug ?? b.product),
    )) {
      const name = productName(lib, line.product);
      for (const amount of line.totals) {
        lines.push(`- ${text.ingredient(amount, countName(amount, name))}`);
      }

      for (const note of shoppingNotes(line)) {
        lines.push(`- ${note ? `${name} (${note})` : name}`);
      }
    }
  }
  return lines;
}

/** Split membership comes from the requested states, including those withdrawn early.
 * @experimental
 */
export function batchShare(n: XNode, exp: Expansion) {
  if (!n.batch || n.node.kind !== "use") return undefined;
  const batch = exp.batches.find((b) => b.path === n.batch);
  const member = batch?.members.find((m) => m.path === n.path);
  if (!batch || !member) return undefined;
  const top = exp.selections.find((s) => s.at === n.batch)?.state;
  const lower = top && Object.entries(member.state).find(([k, v]) => top[k] !== v)?.[1];
  const earlier = lower !== undefined || (batch.continuing !== undefined && batch.continuing !== n.path);

  return { batch, member, earlier };
}

/** The measured share of a batch for this use, including its destination and state.
 * @experimental
 */
export function portion(n: XNode, exp: Expansion, lib: Library, reserve = false): string | undefined {
  const share = batchShare(n, exp);
  if (!share || n.node.kind !== "use") return undefined;
  const { batch, member } = share;

  const amount = displayAmount(lib, batch.product, member.demand);
  const impl = lib.implementations.get(n.impl);
  // Name the dish when just one output of the menu takes this portion.
  const dishes =
    impl && impl.id === exp.root && impl.produces.length > 1
      ? impl.produces.filter(({ port }) => upstream(exp, port).has(n.path))
      : [];
  const [dish] = dishes;
  const destination =
    dish && dishes.length === 1 && dish.product !== batch.product
      ? productName(lib, dish.product)
      : (impl?.name ?? n.impl);
  const state = Object.entries(member.state)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([key, value]) => (key === "peak" ? value + " peaks" : value))
    .join(", ");

  const when = state ? " at " + state : "";
  const ratio = n.node.measured === "before" ? quantityRatio(member.demand, batch.made) : undefined;
  const product = productName(lib, batch.product);
  if (ratio) {
    const sum = batch.members.reduce((total, m) => add(total, quantityRatio(m.demand, batch.made) ?? ZERO), ZERO);
    const last = exp.nodes.filter((x) => x.batch === n.batch).at(-1);
    if (last === n && sum.n === sum.d)
      return `${reserve ? "Reserve" : "Use"} all the remaining ${product}${when} for ${destination}.`;
    const percent = displayRational(mul(ratio, rat(100)));
    return `Take out ${percent}% of the original batch of ${product}${when} for ${destination} (the share made from ${amount} before preparation).`;
  }
  if (n.node.measured === "before")
    return `Reserve the share of ${product} made from ${amount} before preparation${when} for ${destination}.`;
  if (batch.continuing === n.path) return `Leave ${amount} of the ${product}${when} in the vessel for ${destination}.`;
  return `Take out ${amount} of the ${product}${when} for ${destination}.`;
}

// For independent branches in one recipe, prefer the author's order to
// the order graph traversal happened to visit their downstream consumers.
// Component boundaries and progressive batch withdrawals stay in place.
function ordered(exp: Expansion, lib: Library): XNode[] {
  const result: XNode[] = [];
  let group: XNode[] = [];
  function flush() {
    const first = group[0];
    if (!first) return;
    const impl = lib.implementations.get(first.impl);
    const ranks = new Map(impl?.nodes.map((n, i) => [n.id, i]));
    const sorted = group.slice().sort((a, b) => (ranks.get(a.node.id) ?? 0) - (ranks.get(b.node.id) ?? 0));
    const waiting = new Set(sorted.map((n) => n.path));
    const valid = sorted.every((n) => {
      waiting.delete(n.path);
      return (
        !n.control?.length &&
        !n.reached &&
        !n.inputs.some((e) => waiting.has(nodeOfRef(e.from))) &&
        !n.after.some((path) => waiting.has(nodeOfRef(path)))
      );
    });
    result.push(...(valid ? sorted : group));
    group = [];
  }
  // Complete self-contained shared batches before starting the first
  // consumer. This avoids stopping a hot pan to make its stock. Keep
  // progressive batches interleaved with their intermediate withdrawals.
  const promoted = new Set<XNode>();
  // An independent subrecipe ending in a cooling step (such as a
  // baked shell) must be ready before mixing the perishable filling.
  const early = new Set(exp.batches.map((batch) => batch.path));
  for (const n of exp.nodes) {
    const path = component(n.path);
    if (path && n.node.kind === "op" && n.node.technique === COOL) {
      const last = exp.nodes.findLast((other) => component(other.path) === path && other.node.kind === "op");
      if (last === n) early.add(path);
    }
  }
  for (const path of early) {
    const local = exp.nodes.filter((n) => n.path.startsWith(path + "/"));
    const paths = new Set(local.map((n) => n.path));
    if (
      local.some(
        (n) =>
          n.reached ||
          n.control?.length ||
          n.boundFrom ||
          n.batch ||
          n.after.some((p) => !paths.has(nodeOfRef(p))) ||
          n.inputs.some((e) => !paths.has(nodeOfRef(e.from))),
      )
    )
      continue;
    const actions = local.filter((n) => n.node.kind === "op" || n.node.kind === "discard");
    if (actions.length < 2) continue;
    for (const action of actions) promoted.add(action);
  }
  for (const n of [...promoted, ...exp.nodes.filter((node) => !promoted.has(node))]) {
    if (n.batch && n.node.kind === "use" && n.node.measured === "before") {
      flush();
      result.push(n);
      continue;
    }
    if (!n.batch && n.node.kind !== "op" && n.node.kind !== "discard") continue;
    if (group[0] && component(n.path) !== component(group[0].path)) flush();
    group.push(n);
  }
  flush();
  return result;
}

function countName(amount: string, name: string) {
  const count = amount.replace(/^about /, "");
  return /^[2-9]\d*$|^1\d+$/.test(count) && !name.endsWith("s") ? pluralizeNamed(name) : name;
}

/** Group a measured mixture and its immediate use in the same vessel on the printed card.
 * Keep both instructions and their own timing annotations. They remain separate scheduled tasks.
 */
function continuesInVessel(previous: XNode | undefined, step: XNode): boolean {
  if (previous?.node.kind !== "op" || step.node.kind !== "op" || previous.inputs.length < 2) return false;
  const slots = previous.node.uses;
  if (slots?.length !== 1 || step.node.uses?.length !== 1 || slots[0] !== step.node.uses[0]) return false;
  if (component(previous.path) !== component(step.path) || step.after.length || step.control?.length) return false;
  const [draw] = step.inputs;
  return step.inputs.length === 1 && !!draw?.timing && !draw.interject && draw.from.startsWith(previous.path + ".");
}

function instructions(exp: Expansion, lib: Library, options: PrintOptions, text: PrintText): string[] {
  const lines: string[] = [];
  let previous = "";
  let number = 0;

  // A rounded withdrawal from a common pool can use up the next
  // ingredient share. Express exact integral percentages in that case.
  const withdrawals = new Map<string, Map<XNode, string>>();
  for (const source of exp.nodes) {
    const qty = source.qty;
    if (!qty || !source.product) continue;
    const draws = exp.nodes.flatMap((node) =>
      node.inputs.filter((e) => nodeOfRef(e.from) === source.path && e.qty).map((e) => ({ node, qty: e.qty })),
    );
    if (
      !draws.some((draw) => draw.qty === "remainder") ||
      !draws.some((draw) => draw.qty && draw.qty !== "remainder" && displayQuantity(draw.qty).includes("about "))
    )
      continue;
    const portions = new Map<XNode, string>();
    let total = 0n;
    for (const draw of draws) {
      if (!draw.qty || draw.qty === "remainder") continue;
      const ratio = quantityRatio(draw.qty, qty);
      if (!ratio || (ratio.n * 100n) % ratio.d !== 0n || portions.has(draw.node)) {
        portions.clear();
        break;
      }
      const percent = (ratio.n * 100n) / ratio.d;
      total += percent;
      portions.set(draw.node, percent.toString() + "% of the original");
    }
    if (!portions.size || total > 100n) continue;
    for (const draw of draws) if (draw.qty === "remainder" && total === 100n) portions.set(draw.node, "any remaining");
    withdrawals.set(source.path, portions);
  }
  const warned = new Set<string>();
  const sequence = ordered(exp, lib);
  for (const [index, n] of sequence.entries()) {
    const share = portion(n, exp, lib);
    if (!share && n.node.kind !== "op" && n.node.kind !== "discard") continue;

    const path = component(n.path);
    const section = options.sections?.has(path) ? path : "";

    if (section !== previous) {
      const heading = section ? componentName(n, exp, lib) : (lib.implementations.get(exp.root)?.name ?? exp.root);
      lines.push("", heading);
      previous = section;
    }

    if (share) {
      lines.push(`${++number}. ${share}`);
      continue;
    }

    if (n.factor.n !== n.factor.d && !warned.has(path)) {
      const impl = lib.implementations.get(n.impl);
      if (impl?.nodes.some((node) => node.kind === "op" && WRITTEN_MEASURE.test(node.text))) {
        lines.push(
          `Scaling note for ${impl.name} (${displayScale(n.factor)}): the ingredient amounts are scaled. Adjust fixed amounts and cutting instructions in the original directions before starting.`,
        );
      }
      warned.add(path);
    }
    const vessel = options.vessels?.get(path);
    const step = vessel ? { ...n, state: { vessel, ...n.state } } : n;

    let prose = text.instruction(step);
    for (const e of n.inputs) {
      const source = exp.nodes.find((src) => src.path === nodeOfRef(e.from));
      const allocation = source && withdrawals.get(source.path)?.get(n);
      if (allocation && source.product && e.qty) {
        const name = productName(lib, source.product);
        const before = e.qty === "remainder" ? "the rest" : displayAmount(lib, source.product, e.qty);
        prose = prose.replace(before + " of the " + name, allocation + " " + name);
      }
      const q = source?.qty?.terms[0];
      if (!q || q.unit || q.lo.n <= q.lo.d || !source.product) continue;
      const name = productName(lib, source.product);
      const original = displayRational(q.lo);
      const plural = countName(original, name);
      prose = prose
        .replaceAll(original + " " + name, original + " " + plural)
        .replaceAll("of the " + name, "of the " + plural);
    }
    // When measuring off a share, empty the vessel before the
    // instruction reuses it. Only fold a discard from that same draw.
    const next = sequence[index + 1];
    if (
      n.node.kind === "op" &&
      n.node.technique === MEASURE &&
      next?.node.kind === "discard" &&
      next.inputs.length === 1 &&
      next.inputs.some((e) => e.qty === "remainder" && n.inputs.some((input) => input.from === e.from)) &&
      /; then return\b[^.]*\bempty\b/i.test(prose) &&
      !next.after.length &&
      !next.control?.length
    ) {
      prose = prose.replace(/; then return\b/i, () => ". " + text.instruction(next) + " Then return");
      sequence.splice(index + 1, 1);
    }
    const prior = lines.at(-1);
    if (prior && continuesInVessel(sequence[index - 1], n)) lines[lines.length - 1] = prior + " " + prose;
    else lines.push(`${++number}. ${prose}`);
  }

  return lines;
}

/**
 * Compile resolved ingredients and instructions in expansion order.
 * @experimental
 */
export function printRecipe(exp: Expansion, lib: Library, options: PrintOptions, text: PrintText): string {
  const title = lib.implementations.get(exp.root)?.name ?? exp.root;
  const lines = [title];

  if (exp.rounded) {
    lines.push(`Makes ${displayQuantity(exp.rounded.made)}.`);
  }

  for (const warning of exp.warnings) lines.push(`Note: ${warning}`);

  lines.push("", "Ingredients", ...ingredients(exp, lib, text));
  lines.push("", "Method", ...instructions(exp, lib, options, text));

  if (exp.issues.length) {
    lines.push("", "Problems", ...exp.issues.map((issue) => `- ${issue}`));
  }

  return lines.join("\n");
}
