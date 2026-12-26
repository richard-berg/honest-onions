import {
  type ControlEdge,
  type Implementation,
  type InItem,
  type LineageRecord,
  type Node,
  type OpNode,
  type Rational,
  type UseNode,
  canonicalJson,
  eq,
  formatQuantity,
  ONE,
  parseQuantity,
  parseRate,
  quantityRatio,
  scaleQuantity,
} from "@honestonions/recipe-schema";
import { dependencies, graphIssues, nodeOfRef, refOf } from "./graph.ts";
import type { Library } from "./library.ts";

/** One entry of an Implementation's `outputs` (the schema exports no name for it). */
type Output = Implementation["outputs"][string];

/** The raw references one node makes to other nodes, port suffix and all. */
function rawRefs(node: Node): string[] {
  const refs: string[] = [];
  if ("in" in node && node.in) refs.push(...node.in.map(refOf));
  const binds =
    node.kind === "use"
      ? [node.bind]
      : node.kind === "choice"
        ? Object.values(node.options).map((o) => ("bind" in o ? o.bind : undefined))
        : [];
  for (const bind of binds) for (const b of Object.values(bind ?? {})) if (b.from) refs.push(b.from);
  return refs;
}

/** The slots named by a recipe's ops, in source order of first use. */
function slotsOf(nodes: readonly Node[]): Set<string> {
  const slots = new Set<string>();
  for (const node of nodes) if (node.kind === "op") for (const slot of node.uses ?? []) slots.add(slot);
  return slots;
}

/** "a.b" -> "renamed(a).b". */
function renameText(ref: string, id: (s: string) => string): string {
  const node = nodeOfRef(ref);
  const renamed = id(node);
  return renamed === node ? ref : renamed + ref.slice(node.length);
}

/** An `in` item with its node reference renamed, keeping the port and everything else. */
function renameRef(item: InItem, id: (s: string) => string): InItem {
  if (typeof item === "string") return renameText(item, id);
  return { ...item, from: renameText(item.from, id) };
}

/** A control edge with its target renamed. */
function renameControl(edge: ControlEdge, id: (s: string) => string): ControlEdge {
  return edge.type === "start-when" ? { ...edge, from: id(edge.from) } : { ...edge, with: id(edge.with) };
}

/** A node's binds with each `from` renamed, keeping its port and everything else. */
function renameBind(bind: NonNullable<UseNode["bind"]>, id: (s: string) => string): NonNullable<UseNode["bind"]> {
  return Object.fromEntries(
    Object.entries(bind).map(([path, b]) => [path, b.from === undefined ? b : { ...b, from: renameText(b.from, id) }]),
  );
}

/** The node with its id, its node references, and its slot names renamed; every other field kept. */
function renameNode(node: Node, id: (s: string) => string, slot: (s: string) => string): Node {
  switch (node.kind) {
    case "op":
      return {
        ...node,
        id: id(node.id),
        ...(node.in ? { in: node.in.map((item) => renameRef(item, id)) } : {}),
        ...(node.after ? { after: node.after.map(id) } : {}),
        ...(node.control ? { control: node.control.map((edge) => renameControl(edge, id)) } : {}),
        ...(node.uses ? { uses: node.uses.map(slot) } : {}),
      };
    case "discard":
      return { ...node, id: id(node.id), in: node.in.map((item) => renameRef(item, id)) };
    case "use":
      return { ...node, id: id(node.id), ...(node.bind === undefined ? {} : { bind: renameBind(node.bind, id) }) };
    case "choice":
      return {
        ...node,
        id: id(node.id),
        options: Object.fromEntries(
          Object.entries(node.options).map(([name, option]) => [
            name,
            "bind" in option && option.bind !== undefined ? { ...option, bind: renameBind(option.bind, id) } : option,
          ]),
        ),
      };
    case "input":
      return { ...node, id: id(node.id) };
  }
}

/** Convert an edge amount, leaving "remainder" and a `%` share as they are. */
function scaleEdgeQty(qty: string, amount: (s: string) => string): string {
  if (qty === "remainder") return qty;
  if (qty.startsWith("$")) return amount(qty);
  if (parseRate(qty) === undefined && parseQuantity(qty).terms.some((t) => t.unit === "%")) return qty;
  return amount(qty);
}

/** A nested use binds Product amounts directly and draws from other nodes through edges. */
function scaleBind(bind: NonNullable<UseNode["bind"]>, amount: (s: string) => string): NonNullable<UseNode["bind"]> {
  return Object.fromEntries(
    Object.entries(bind).map(([path, b]) => {
      if (b.qty === undefined || b.qty === "remainder") return [path, b];
      const qty = b.from ? scaleEdgeQty(b.qty, amount) : amount(b.qty);
      return [path, { ...b, qty }];
    }),
  );
}

/** An op's `out` with each string `qty` converted, leaving "remainder" and a `%` share as they are. */
function scaleOut(out: NonNullable<OpNode["out"]>, amount: (s: string) => string): NonNullable<OpNode["out"]> {
  return Object.fromEntries(
    Object.entries(out).map(([port, value]) => {
      const qty = value.qty;
      return [port, typeof qty === "string" ? { ...value, qty: scaleEdgeQty(qty, amount) } : value];
    }),
  );
}

/**
 * One node with its amounts converted: a `$param` ref becomes the use's `qty` at any factor; at
 * other than 1, an input's `qty` and `equivalent.qty` (unless fixed), a use's `qty` and bindings,
 * and an `in` edge's or an op's `out.qty` string are scaled. A choice or a rate cannot be scaled.
 */
function scaleNode(node: Node, factor: Rational, param: string, qty: string): Node {
  const one = eq(factor, ONE);
  const scaled = (s: string): string => formatQuantity(scaleQuantity(parseQuantity(s), factor));
  const convert = (s: string): string => {
    if (s === `$${param}`) return qty;
    if (s.startsWith("$")) throw new Error(`inline: ${s} is not the child's scale param ${param}`);
    if (one) return s;
    if (parseRate(s)) throw new Error(`inline: ${s} is a rate, not an amount to scale`);
    return scaled(s);
  };
  const scaleEdge = (item: InItem): InItem =>
    typeof item === "string" || item.qty === undefined ? item : { ...item, qty: scaleEdgeQty(item.qty, convert) };
  switch (node.kind) {
    case "choice":
      if (one) return node;
      throw new Error(`inline: ${node.id} is a choice and cannot be scaled`);
    case "input": {
      if (node.scaling === "fixed") {
        const q = node.qty;
        return q !== undefined && q.startsWith("$") ? { ...node, qty: convert(q) } : node;
      }
      const withQty = node.qty === undefined ? node : { ...node, qty: convert(node.qty) };
      if (one || node.equivalent === undefined) return withQty;
      return { ...withQty, equivalent: { ...node.equivalent, qty: scaled(node.equivalent.qty) } };
    }
    case "use":
      return {
        ...node,
        qty: convert(node.qty),
        ...(node.bind === undefined ? {} : { bind: scaleBind(node.bind, convert) }),
      };
    case "op":
      return {
        ...node,
        ...(node.in ? { in: node.in.map(scaleEdge) } : {}),
        ...(node.out !== undefined ? { out: scaleOut(node.out, convert) } : {}),
      };
    case "discard":
      return { ...node, in: node.in.map(scaleEdge) };
  }
}

/**
 * Moves the chosen nodes, and everything they depend on, into a new Implementation that the given
 * one draws through one `use`. Refuses when the branch has no single exit, or either recipe would
 * be structurally broken.
 * @experimental
 */
export function extractSubRecipe(
  impl: Implementation,
  nodeIds: readonly string[],
  product: string,
  childId: string = product,
): { parent: Implementation; child: Implementation; lineage: LineageRecord[] } {
  const nodes = impl.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  if (nodeIds.length === 0) throw new Error("extract: choose at least one node");
  const unknown = nodeIds.find((id) => !byId.has(id));
  if (unknown !== undefined) throw new Error(`extract: unknown node ${JSON.stringify(unknown)}`);
  // The moved nodes: the chosen ones plus everything they depend on, transitively.
  const moved = new Set<string>();
  const queue = [...nodeIds];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (id === undefined || moved.has(id)) continue;
    const node = byId.get(id);
    if (node === undefined) throw new Error(`extract: unknown dependency ${JSON.stringify(id)}`);
    moved.add(id);
    queue.push(...dependencies(node));
  }
  const stays = nodes.filter((n) => !moved.has(n.id));
  const outputs = Object.values(impl.outputs);
  const drawn = (id: string) =>
    stays.some((n) => dependencies(n).includes(id)) || outputs.some((o) => nodeOfRef(o.from) === id);
  const results = nodes.filter((n) => moved.has(n.id) && drawn(n.id)).map((n) => n.id);
  const [result, ...others] = results;
  if (result === undefined) throw new Error("extract: nothing outside the sub-recipe draws the chosen nodes");
  if (others.length > 0) throw new Error(`extract: ${results.join(", ")} are all drawn outside the sub-recipe`);
  // The use that replaces the branch has one port, so nothing may ask for a port of the result.
  for (const ref of [...stays.flatMap((n) => rawRefs(n)), ...outputs.map((o) => o.from)])
    if (nodeOfRef(ref) === result && ref !== result) throw new Error(`extract: ${ref} draws the result through a port`);
  const slots = slotsOf(nodes.filter((n) => moved.has(n.id)));
  const equipment = Object.fromEntries(Object.entries(impl.equipment ?? {}).filter(([slot]) => slots.has(slot)));
  const child: Implementation = {
    id: childId,
    ...(impl.maturity === undefined ? {} : { maturity: impl.maturity }),
    produces: [{ port: "out", product }],
    params: { batch: { kind: "scale", default: "1 {recipe}" } },
    ...(Object.keys(equipment).length ? { equipment } : {}),
    nodes: nodes.filter((n) => moved.has(n.id)),
    outputs: { out: { from: result } },
  };
  const childIssues = graphIssues(child);
  if (childIssues.length) throw new Error(`extract: the sub-recipe is not a recipe: ${childIssues.join("; ")}`);
  const keep = nodes.filter((n) => !moved.has(n.id));
  const stillUsed = slotsOf(keep);
  const parentEquipment = Object.fromEntries(
    Object.entries(impl.equipment ?? {}).filter(([slot]) => !(slots.has(slot) && !stillUsed.has(slot))),
  );
  const use: UseNode = {
    id: result,
    kind: "use",
    product,
    qty: "1 {recipe}",
    measured: "after",
    select: { implementation: childId },
  };
  const at = nodes.findIndex((n) => n.id === result);
  const before = nodes.slice(0, at < 0 ? 0 : at).filter((n) => !moved.has(n.id)).length;
  const parent: Implementation = {
    ...impl,
    nodes: [...keep.slice(0, before), use, ...keep.slice(before)],
    outputs: impl.outputs,
  };
  if (Object.keys(parentEquipment).length) parent.equipment = parentEquipment;
  else delete parent.equipment;
  const parentIssues = graphIssues(parent);
  if (parentIssues.length) throw new Error(`extract: the parent would be broken: ${parentIssues.join("; ")}`);
  const lineage: LineageRecord[] = [
    { kind: "extract", from: child.nodes.map((n) => n.id), to: [result], child: childId },
  ];
  return { parent, child, lineage };
}

/**
 * `inlineWithLineage`, for a caller that records no lineage.
 * @experimental
 */
export function inlineSubRecipe(impl: Implementation, useNodeId: string, lib: Library): Implementation {
  return inlineWithLineage(impl, useNodeId, lib).implementation;
}

/**
 * Replaces one `use` with the nodes of the recipe it pins in `lib`, scaled to what the use asked
 * for, renaming what collides with the parent. Refuses a use it cannot reproduce or scale, and a
 * result `graphIssues()` rejects.
 *
 * Recorded as intended, not carried into the parent: the child's implementation `notes`, its
 * output `conversions`, output `storage` when the result node is not an op, and Product-level
 * storage.
 * @experimental
 */
export function inlineWithLineage(
  impl: Implementation,
  useNodeId: string,
  lib: Library,
): { implementation: Implementation; lineage: LineageRecord[] } {
  const found = impl.nodes.find((n) => n.id === useNodeId);
  if (found === undefined) throw new Error(`inline: unknown node ${JSON.stringify(useNodeId)}`);
  if (found.kind !== "use") throw new Error(`inline: ${useNodeId} is not a use`);
  const use: UseNode = found;
  if (use.optional) throw new Error(`inline: ${useNodeId} is optional`);
  if (use.state) throw new Error(`inline: ${useNodeId} asks for a state`);
  if (use.bind) throw new Error(`inline: ${useNodeId} binds the child's inputs`);
  if (use.choose) throw new Error(`inline: ${useNodeId} fixes choices`);
  if (use.hold) throw new Error(`inline: ${useNodeId} holds the child`);
  if (use.step) throw new Error(`inline: ${useNodeId} is made in whole batches`);
  if (use.measured !== "after") throw new Error(`inline: ${useNodeId} is measured before`);
  if (!("implementation" in use.select)) throw new Error(`inline: ${useNodeId} is bought, not a recipe`);
  const child = lib.implementations.get(use.select.implementation);
  if (child === undefined) throw new Error(`inline: no implementation ${JSON.stringify(use.select.implementation)}`);
  const [produced] = child.produces;
  if (produced === undefined || child.produces.length > 1)
    throw new Error(`inline: ${child.id} produces ${child.produces.length} ports; inline needs one`);
  const params = Object.entries(child.params);
  const [scale] = params;
  if (params.length !== 1 || scale === undefined || scale[1].kind !== "scale")
    throw new Error(`inline: ${child.id} needs exactly one scale param`);
  if (scale[1].step !== undefined) throw new Error(`inline: ${child.id} is made in whole batches`);
  const out = child.outputs[produced.port];
  if (out === undefined) throw new Error(`inline: ${child.id} has no output ${produced.port}`);
  if (nodeOfRef(out.from) !== out.from)
    throw new Error(`inline: ${child.id} draws its output through a port (${out.from})`);
  if (!child.nodes.some((n) => n.id === out.from)) throw new Error(`inline: ${child.id} has no node ${out.from}`);
  const qty = use.qty;
  if (qty.startsWith("$")) throw new Error(`inline: ${qty} is a param, not an amount to scale by`);
  if (parseRate(qty)) throw new Error(`inline: ${qty} is a rate, not an amount to scale by`);
  const factor = quantityRatio(parseQuantity(qty), parseQuantity(scale[1].default));
  if (factor === undefined)
    throw new Error(`inline: ${qty} is not comparable with ${child.id}'s ${scale[0]} (${scale[1].default})`);
  // A child id the parent already has takes the use's name as a prefix; so does a slot it differs on.
  const parentIds = new Set(impl.nodes.filter((n) => n.id !== useNodeId).map((n) => n.id));
  const childIds = new Set(child.nodes.map((n) => n.id));
  const parentSlots = impl.equipment ?? {};
  const childSlots = child.equipment ?? {};
  const taken = new Set([...parentIds, ...childIds, ...Object.keys(parentSlots), ...Object.keys(childSlots)]);
  const renames = new Map<string, string>();
  for (const node of child.nodes) {
    if (!parentIds.has(node.id)) continue;
    const base = `${useNodeId}_${node.id}`;
    let candidate = base;
    for (let n = 2; taken.has(candidate); n++) candidate = `${base}_${n}`;
    taken.add(candidate);
    renames.set(node.id, candidate);
  }
  const renameId = (id: string) => renames.get(id) ?? id;
  const resultId = renameId(out.from);
  // A parent reference to a port of the use cannot move to one node of the child.
  for (const node of impl.nodes)
    if (node.id !== useNodeId)
      for (const ref of rawRefs(node))
        if (nodeOfRef(ref) === useNodeId && ref !== useNodeId)
          throw new Error(`inline: ${node.id} draws ${ref}, a port of the use`);
  const outputs: Record<string, Output> = {};
  for (const [port, o] of Object.entries(impl.outputs)) {
    if (nodeOfRef(o.from) === useNodeId && o.from !== useNodeId)
      throw new Error(`inline: output ${port} draws ${o.from}, a port of the use`);
    outputs[port] = nodeOfRef(o.from) === useNodeId ? { ...o, from: resultId } : o;
  }
  const equipment = { ...parentSlots };
  const slotRenames = new Map<string, string>();
  for (const [slot, spec] of Object.entries(childSlots)) {
    const existing = parentSlots[slot];
    if (existing === undefined) equipment[slot] = spec;
    else if (canonicalJson(existing) !== canonicalJson(spec)) {
      const base = `${useNodeId}_${slot}`;
      let candidate = base;
      for (let n = 2; taken.has(candidate); n++) candidate = `${base}_${n}`;
      taken.add(candidate);
      slotRenames.set(slot, candidate);
      equipment[candidate] = spec;
    }
  }
  const carried = child.nodes.map((n) =>
    n.id === out.from && n.kind === "op" && n.storage === undefined && out.storage !== undefined
      ? { ...n, storage: out.storage }
      : n,
  );
  const childNodes = carried
    .map((n) => scaleNode(n, factor, scale[0], qty))
    .map((n) => renameNode(n, renameId, (slot) => slotRenames.get(slot) ?? slot));
  const kept = impl.nodes
    .filter((n) => n.id !== useNodeId)
    .map((n) =>
      renameNode(
        n,
        (id) => (id === useNodeId ? resultId : id),
        (slot) => slot,
      ),
    );
  const at = impl.nodes.findIndex((n) => n.id === useNodeId);
  const before = impl.nodes.slice(0, at).filter((n) => n.id !== useNodeId).length;
  const back: Implementation = {
    ...impl,
    nodes: [...kept.slice(0, before), ...childNodes, ...kept.slice(before)],
    outputs,
  };
  if (Object.keys(equipment).length) back.equipment = equipment;
  else delete back.equipment;
  const issues = graphIssues(back);
  if (issues.length) throw new Error(`inline: ${issues.join("; ")}`);
  const record: LineageRecord = {
    kind: "inline",
    from: [useNodeId],
    to: childNodes.map((n) => n.id),
    child: child.id,
    ...(renames.size ? { renamed: Object.fromEntries(renames) } : {}),
  };
  return { implementation: back, lineage: [record] };
}
