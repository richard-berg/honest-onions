// One Implementation to Cooklang text (technical-design ADR-002). Lossy: the recipe graph flattens to steps
// in dependency order, with edges written as cooklang-rs step references. README.md lists what is lost.
import { defaultEquipmentTypes } from "./cooklang-import.ts";
import {
  displayQuantity,
  formatRational,
  parseQuantity,
  parseRate,
  type Implementation,
  type Node,
  type OpNode,
  type Product,
  type Term,
} from "@honestonions/recipe-schema";
import { COOKLANG_UNITS } from "./cooklang-units.ts";

/** A node that names food an op takes in from outside the steps. */
type Ingredient = Extract<Node, { kind: "input" | "use" | "choice" }>;

/** Text that Cooklang reads as prose: no markup sigils, comment openers, or braces. */
function plain(text: string): string {
  return text
    .replace(/@/g, "at ")
    .replace(/#/g, "no. ")
    .replace(/~/g, "about ")
    .replace(/--|\[-/g, "—")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A name that can sit between a sigil and its braces. */
const nameText = (name: string) => plain(name).replace(/[()%|]/g, "");

const words = (id: string) => id.replace(/[-_]+/g, " ");

/** The inside of `{…}` for one term: `3/2%cup`. */
function termText(term: Term): string {
  const amount = formatRational(term.lo) + (term.hi ? `-${formatRational(term.hi)}` : "");
  if (term.unit === undefined) return amount;
  const unit = COOKLANG_UNITS.get(term.unit) ?? term.unit.slice(1, -1);
  return `${amount}%${unit}`;
}

/** The inside of `{…}` for a node's amount: a param is its default, a per-unit rate is left out. */
function amountText(impl: Implementation, qty: string | undefined): string {
  if (qty === undefined || qty === "remainder") return "";
  const resolved = qty.startsWith("$") ? impl.params[qty.slice(1)]?.default : qty;
  if (resolved === undefined || parseRate(resolved)) return "";
  const parsed = parseQuantity(resolved);
  const [first, ...rest] = parsed.terms;
  // A compound amount ("1 cup + 2 tbsp") has no Cooklang form, so it stays as words.
  return first && rest.length === 0 ? termText(first) : plain(displayQuantity(parsed));
}

function selected(node: Extract<Node, { kind: "choice" }>) {
  const option = node.options[node.default];
  return option && "inline" in option && typeof option.result !== "string" && "absent" in option.result
    ? Object.values(node.options).find((o) => o.product)
    : option;
}

/** `(chopped)` after an ingredient: its prep and required state. */
function preparation(node: Ingredient): string {
  const state = node.kind === "choice" ? selected(node)?.state : node.state;
  const parts = [
    ...(node.kind === "use" || node.prep === undefined ? [] : [node.prep]),
    ...Object.values(state ?? {}).flatMap((value) => value),
  ];
  return parts.length === 0 ? "" : `(${parts.map((p) => nameText(words(p))).join(", ")})`;
}

/** An ingredient's first mention: `@?flour{3%cup}(sifted)`, or a recipe reference for a pinned recipe. */
function markup(impl: Implementation, node: Ingredient, nameOfProduct: (id: string) => string): string {
  const optional =
    node.kind === "choice" &&
    Object.values(node.options).some((o) => "inline" in o && typeof o.result !== "string" && "absent" in o.result)
      ? "?"
      : "";
  const prep = preparation(node);
  if (node.kind === "use") {
    const target =
      "implementation" in node.select ? `./${node.select.implementation}` : nameText(nameOfProduct(node.product));
    return `@${optional}${target}{${amountText(impl, node.qty)}}${prep}`;
  }
  if (node.kind === "input") {
    // Cooklang can retain the written rate as words without reporting it as a whole-recipe amount.
    const amount =
      node.per_batch && node.qty
        ? nameText(`${displayQuantity(parseQuantity(node.qty))} per ${words(node.per_batch)} batch`)
        : amountText(impl, node.qty);
    return `@${optional}${nameText(nameOfProduct(node.product))}{${amount}}${prep}`;
  }
  const chosen = selected(node);
  const product = chosen?.product ?? node.id;
  return `@${optional}${nameText(nameOfProduct(product))}{${amountText(impl, chosen?.qty)}}${prep}`;
}

const inRef = (item: NonNullable<OpNode["in"]>[number]) => (typeof item === "string" ? item : item.from);
const nodeId = (ref: string) => ref.split(".")[0] ?? ref;

/** Ops in an order where each follows what it takes in or waits for; document order otherwise. */
function stepsOf(impl: Implementation): OpNode[] {
  const ops = impl.nodes.filter((n): n is OpNode => n.kind === "op");
  const opIds = new Set(ops.map((o) => o.id));
  const done = new Set<string>();
  const order: OpNode[] = [];
  while (order.length < ops.length) {
    const next = ops.find(
      (o) =>
        !done.has(o.id) &&
        [...(o.in ?? []).map((i) => nodeId(inRef(i))), ...(o.after ?? [])].every((d) => done.has(d) || !opIds.has(d)),
    );
    if (!next) throw new Error(`${impl.id}: the recipe graph has a cycle`);
    done.add(next.id);
    order.push(next);
  }
  return order;
}

/** One Implementation as Cooklang, with cooklang-rs step references (`@&(~1)dough{}`) for the edges between steps. */
export function toCooklang(
  impl: Implementation,
  options: {
    readonly products?: readonly Product[];
    readonly equipmentTypes?: readonly { id: string; slug: string }[];
  } = {},
): string {
  const types = new Map((options.equipmentTypes ?? defaultEquipmentTypes).map((t) => [t.id, t.slug]));
  const names = new Map((options.products ?? []).map((p) => [p.id, p.name]));
  const nameOfProduct = (id: string) => names.get(id) ?? words(id);
  const byId = new Map(impl.nodes.map((n) => [n.id, n]));
  const steps = stepsOf(impl);
  const stepIndex = new Map(steps.map((s, i) => [s.id, i]));
  const introduced = new Set<string>();
  const cookware = new Set<string>();

  /** How step `at` writes a reference to node `ref` ("dry", "separate.white"). */
  const mention = (ref: string, at: number): string => {
    const node = byId.get(nodeId(ref));
    if (!node) return plain(words(ref));
    if (node.kind === "op") {
      const back = at - (stepIndex.get(node.id) ?? at);
      return back > 0 ? `@&(~${back})${nameText(words(ref.replace(".", " ")))}{}` : plain(words(ref));
    }
    if (node.kind === "discard") return plain(words(node.id));
    if (introduced.has(node.id)) {
      const product = node.kind === "choice" ? (selected(node)?.product ?? node.id) : node.product;
      return plain(nameOfProduct(product));
    }
    introduced.add(node.id);
    return markup(impl, node, nameOfProduct);
  };

  const paragraphs = steps.map((op, at) => {
    const mentioned = new Set<string>();
    let text = op.text
      .split(/(\{[a-z0-9_.-]+\})/)
      .map((piece, i) => {
        if (i % 2 === 0) return piece.trim() === "" ? piece : piece.replace(piece.trim(), plain(piece.trim()));
        const ref = piece.slice(1, -1);
        mentioned.add(nodeId(ref));
        return mention(ref, at);
      })
      .join("");
    const rest = (op.in ?? []).map(inRef).filter((ref) => !mentioned.has(nodeId(ref)));
    const added = rest.filter((ref) => byId.get(nodeId(ref))?.kind !== "op").map((ref) => mention(ref, at));
    if (added.length > 0) text += ` Add ${added.join(", ")}.`;
    const from = rest.filter((ref) => byId.get(nodeId(ref))?.kind === "op").map((ref) => mention(ref, at));
    if (from.length > 0) text += ` With ${from.join(", ")}.`;
    const tools = (op.uses ?? []).flatMap((slot) => {
      const type = impl.equipment?.[slot]?.["type"];
      // Two slots of one type are one piece of cookware to Cooklang.
      if (typeof type !== "string" || cookware.has(type)) return [];
      cookware.add(type);
      return [`#${nameText(words(types.get(type) ?? slot))}{}`];
    });
    if (tools.length > 0) text += ` Use ${tools.join(", ")}.`;
    const duration = op.time?.duration;
    if (typeof duration === "string") {
      const timers = parseQuantity(duration).terms.map((term) => `~{${termText(term)}}`);
      text += ` Time: ${timers.join(" plus ")}.`;
    }
    return text.trim();
  });

  // Food no step takes (a garnish a discard or a serving suggestion names) still belongs in the list.
  const unused = impl.nodes.filter(
    (n): n is Ingredient => (n.kind === "input" || n.kind === "use" || n.kind === "choice") && !introduced.has(n.id),
  );
  if (unused.length > 0) paragraphs.push(`Also: ${unused.map((n) => markup(impl, n, nameOfProduct)).join(", ")}.`);

  const servings = impl.produces[0]?.qty;
  const front = [
    "---",
    `title: ${JSON.stringify(impl.name ?? words(impl.id))}`,
    ...(servings === undefined || parseRate(servings)
      ? []
      : [`servings: ${JSON.stringify(displayQuantity(parseQuantity(servings)))}`]),
    ...(impl.tags?.length ? [`tags: ${JSON.stringify(impl.tags)}`] : []),
    "---",
  ].join("\n");
  const notes = (impl.notes ?? []).map((note) => `> ${plain(note)}`).join("\n>\n");
  return [front, ...(notes === "" ? [] : [notes]), ...paragraphs].join("\n\n") + "\n";
}
