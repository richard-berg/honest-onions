import {
  type ChoiceOption,
  type ControlEdge,
  type Implementation,
  type InItem,
  type LineageRecord,
  type Node,
  type OpNode,
  type Placement,
  type Rational,
  type UseNode,
  canonicalJson,
  eq,
  formatQuantity,
  ONE,
  ProductId,
  parseQuantity,
  parseRate,
  quantityRatio,
} from "@honestonions/recipe-schema";
import { bindingsOf } from "./bindings.ts";
import { branchOwners } from "./choice-branches.ts";
import { dependencies, graphIssues, nodeOfRef, refOf, stepPlaceholderPattern } from "./graph.ts";
import type { Library } from "./library.ts";
import { type Scaling, scaled } from "./scaling.ts";

/** One entry of an Implementation's `outputs` (the schema exports no name for it). */
type Output = Implementation["outputs"][string];

function stateNames(impl: Implementation) {
  return new Set(Object.keys(impl.params).filter((key) => impl.params[key]?.kind === "state"));
}

/** Instruction references are local to a recipe, even when they aren't draws. */
function* instructionRefs(nodes: readonly Node[]) {
  for (const node of nodes) {
    if (node.kind !== "op") continue;
    for (const [, key] of node.text.matchAll(stepPlaceholderPattern())) if (key) yield { step: node.id, key };
  }
}

/** Text that renderPrint fills from state alone. The endpoint is an open object. */
function* detailTemplates(op: OpNode) {
  for (const edge of op.control ?? []) if (edge.type === "start-when" && edge.note) yield edge.note;
  const endpoint = op.time?.endpoint;
  if (!endpoint) return;
  const { sensory, measurable, undershoot, overshoot } = endpoint;
  // The printer joins sensory text, including lists, into the endpoint line.
  for (const part of [sensory].flat(Infinity)) if (typeof part === "string") yield part;

  // qtyText passes through $ references verbatim, but removes the braces around named units.
  const verbatim = (value: unknown): value is string => typeof value === "string" && value.startsWith("$");
  if (verbatim(measurable)) yield measurable;
  if (measurable && typeof measurable === "object") {
    for (const [label, value] of Object.entries(measurable)) {
      if (label === "by") continue;
      yield label;
      if (verbatim(value)) yield value;
    }
  }
  for (const [warning, key] of [
    [undershoot, "below"],
    [overshoot, "above"],
  ] as const) {
    if (typeof warning === "string") yield warning;
    else if (warning && typeof warning === "object" && "sign" in warning && typeof warning.sign === "string") {
      yield warning.sign;
      const value = key === "below" ? "below" in warning && warning.below : "above" in warning && warning.above;
      if (verbatim(value)) yield value;
    }
  }
}

/** The extracted or inlined child has just a scale param, so only the parent's states can change binding. */
function checkDetailStates(child: Implementation, states: ReadonlySet<string>, action: "extract" | "inline") {
  if (!states.size) return;
  for (const node of child.nodes) {
    if (node.kind !== "op") continue;
    for (const text of detailTemplates(node)) {
      for (const [, key] of text.matchAll(stepPlaceholderPattern())) {
        if (!key || !states.has(key)) continue;
        const change = action === "extract" ? "lose" : "gain";
        throw new Error(`${action}: ${node.id} would ${change} the state reference {${key}}`);
      }
    }
  }
}

/** The raw references one node makes to other nodes, port suffix and all. */
function rawRefs(node: Node): string[] {
  const refs: string[] = [];
  if (node.kind === "choice")
    for (const option of Object.values(node.options))
      if ("inline" in option && typeof option.result === "string") refs.push(option.result);
  if ("in" in node && node.in) refs.push(...node.in.map(refOf));
  for (const [, binding] of bindingsOf(node)) if (binding.from) refs.push(binding.from);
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
function renameRef(item: InItem, ref: (s: string) => string): InItem {
  if (typeof item === "string") return ref(item);
  return { ...item, from: ref(item.from) };
}

/** A control edge with its target renamed. */
function renameControl(edge: ControlEdge, id: (s: string) => string): ControlEdge {
  return edge.type === "start-when" ? { ...edge, from: id(edge.from) } : { ...edge, with: id(edge.with) };
}

/** Rename the same inputs and equipment as the op, keeping local placement ids intact. */
function renamePlacement(p: Placement, ref: (s: string) => string, slot: (s: string) => string): Placement {
  const { subject, at } = p;
  return {
    ...p,
    subject: "from" in subject ? { from: ref(subject.from) } : { slot: slot(subject.slot) },
    ...(at && "vessel" in at ? { at: { ...at, vessel: slot(at.vessel) } } : {}),
  };
}

/** A node's binds with each `from` renamed, keeping its port and everything else. */
function renameBind(bind: NonNullable<UseNode["bind"]>, ref: (s: string) => string): NonNullable<UseNode["bind"]> {
  return Object.fromEntries(
    Object.entries(bind).map(([path, b]) => [path, b.from === undefined ? b : { ...b, from: ref(b.from) }]),
  );
}

/** The node with its id, its node references, and its slot names renamed; every other field kept. */
function renameNode(
  node: Node,
  id: (s: string) => string,
  slot: (s: string) => string,
  states?: ReadonlySet<string>,
  ref: (s: string) => string = (s) => renameText(s, id),
): Node {
  switch (node.kind) {
    case "op":
      return {
        ...node,
        id: id(node.id),
        // Like fillText, resolve a state name before a node with the same id.
        text: node.text.replace(stepPlaceholderPattern(), (token: string, key: string) =>
          states?.has(key) ? token : `{${id(key)}}`,
        ),
        ...(node.in ? { in: node.in.map((item) => renameRef(item, ref)) } : {}),
        ...(node.after ? { after: node.after.map(id) } : {}),
        ...(node.control ? { control: node.control.map((edge) => renameControl(edge, id)) } : {}),
        ...(node.placements ? { placements: node.placements.map((p) => renamePlacement(p, ref, slot)) } : {}),
        ...(node.uses ? { uses: node.uses.map(slot) } : {}),
        ...(node.settings
          ? { settings: Object.fromEntries(Object.entries(node.settings).map(([key, value]) => [slot(key), value])) }
          : {}),
      };
    case "discard":
      return { ...node, id: id(node.id), in: node.in.map((item) => renameRef(item, ref)) };
    case "use":
      return { ...node, id: id(node.id), ...(node.bind === undefined ? {} : { bind: renameBind(node.bind, ref) }) };
    case "choice":
      return {
        ...node,
        id: id(node.id),
        options: Object.fromEntries(
          Object.entries(node.options).map(([name, option]) => [
            name,
            "inline" in option
              ? {
                  ...option,
                  inline: option.inline.map(id),
                  result: renameResult(option.result, id, ref),
                }
              : "bind" in option && option.bind !== undefined
                ? { ...option, bind: renameBind(option.bind, ref) }
                : option,
          ]),
        ),
      };
    case "input":
      return { ...node, id: id(node.id), ...(node.per_batch ? { per_batch: slot(node.per_batch) } : {}) };
  }
}

type InlineOption = Extract<ChoiceOption, { inline: string[] }>;

function renameResult(
  result: InlineOption["result"],
  id: (s: string) => string,
  ref: (s: string) => string = (s) => renameText(s, id),
) {
  if (typeof result === "string") return ref(result);
  return "after" in result ? { after: id(result.after) } : result;
}

/**
 * Compile option-local names into stable Implementation IDs before saving a choice.
 * Put the returned nodes in the Implementation and the option under the supplied key.
 * @experimental
 */
export function inlineAlternative(
  impl: Implementation,
  choiceId: string,
  key: string,
  nodes: readonly Node[],
  result: InlineOption["result"],
): { nodes: Node[]; option: InlineOption } {
  // Length-prefix the choice and encode arbitrary option keys without underscores.
  const encoded = Array.from(key, (c) => c.codePointAt(0)?.toString(16)).join("-");
  const prefix = `${choiceId.length}_${choiceId}_${encoded}_`;
  const local = new Set(nodes.map((n) => n.id));
  if (local.size !== nodes.length) throw new Error("inline: repeated local id");
  const scope = (id: string) => (local.has(id) ? prefix + id : id);
  const reserved = new Set([choiceId, ...impl.nodes.map((n) => n.id)]);
  const states = stateNames(impl);
  const inner = branchOwners({ ...impl, nodes: [...nodes] });
  const scoped = nodes.map((n) => {
    if (reserved.has(scope(n.id)) || states.has(scope(n.id)))
      throw new Error("inline: duplicate scoped id " + scope(n.id));
    return renameNode(n, scope, (slot) => slot, states);
  });
  const inline = nodes.filter((n) => !inner.has(n.id)).map((n) => scope(n.id));
  return { nodes: scoped, option: { inline, result: renameResult(result, scope) } };
}

/** An op's `out` with each string `qty` converted as a draw. */
function scaleOut(out: NonNullable<OpNode["out"]>, draw: (s: string) => string): NonNullable<OpNode["out"]> {
  return Object.fromEntries(
    Object.entries(out).map(([port, value]) => [
      port,
      typeof value.qty === "string" ? { ...value, qty: draw(value.qty) } : value,
    ]),
  );
}

/**
 * Replaces a child's scale param with the demand and scales the amounts written in the child,
 * including the bindings it supplies to its own sub-recipes.
 */
function scaleNode(node: Node, factor: Rational, param: string, qty: string, approx: boolean): Node {
  const one = eq(factor, ONE);
  const convert = (s: string, scaling: Scaling = "linear"): string => {
    if (s === "remainder") return s;
    if (s === `$${param}`) return qty;
    if (s.startsWith("$")) throw new Error(`inline: ${s} is not the child's scale param ${param}`);
    if (one && !approx) return s;
    if (parseRate(s)) throw new Error(`inline: ${s} is a rate, not an amount to scale`);
    return formatQuantity(scaled(parseQuantity(s), factor, approx, scaling));
  };
  const draw = (s: string) => convert(s, "edge");
  const scaleEdge = (item: InItem): InItem =>
    typeof item === "string" || item.qty === undefined ? item : { ...item, qty: draw(item.qty) };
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
      if (node.equivalent === undefined) return withQty;
      return { ...withQty, equivalent: { ...node.equivalent, qty: convert(node.equivalent.qty) } };
    }
    case "use": {
      const use = { ...node, qty: convert(node.qty) };
      if (node.bind !== undefined) {
        use.bind = Object.fromEntries(
          Object.entries(node.bind).map(([path, b]) => [
            path,
            b.qty === undefined ? b : { ...b, qty: b.from ? draw(b.qty) : convert(b.qty) },
          ]),
        );
      }
      return use;
    }
    case "op":
      return {
        ...node,
        ...(node.in ? { in: node.in.map(scaleEdge) } : {}),
        ...(node.out !== undefined ? { out: scaleOut(node.out, draw) } : {}),
      };
    case "discard":
      return { ...node, in: node.in.map(scaleEdge) };
  }
}

/** Keep the method's shared food in the parent and bind it to a typed open input. */
function methodInputs(moved: Set<string>, byId: Map<string, Node>) {
  const inputs: Node[] = [];
  const bind: NonNullable<UseNode["bind"]> = {};
  const names = new Map<string, string>();
  const feed = (ref: string) => {
    const id = nodeOfRef(ref);
    if (moved.has(id)) return ref;
    const existing = names.get(ref);
    if (existing) return existing;
    const source = byId.get(id);
    const port = ref.split(".")[1];
    const product =
      source?.kind === "op" && port
        ? source.out?.[port]?.product
        : !port && (source?.kind === "input" || source?.kind === "use")
          ? source.product
          : undefined;
    if (!product) throw new Error(`extract: shared input ${ref} needs a Product`);
    let name = "shared_" + String(inputs.length);
    while (byId.has(name) || Object.hasOwn(bind, name)) name += "_";
    names.set(ref, name);
    inputs.push({ id: name, kind: "input", product, open: true });
    bind[name] = { from: ref };
    return name;
  };
  const steps = [...byId.values()]
    .filter((n) => moved.has(n.id))
    .map((n) =>
      renameNode(
        n,
        (id) => id,
        (slot) => slot,
        undefined,
        feed,
      ),
    );
  return { nodes: [...inputs, ...steps], bind };
}

/**
 * Moves an inline method, or a shared step and its dependencies, into a new Implementation that the given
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
  if (impl.maturity === "L0") throw new Error("extract: structure the ingredients of an L0 import first");
  if (!ProductId.safeParse(product).success) throw new Error("extract: invalid Product ID");
  const nodes = impl.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const first = nodeIds[0];
  if (first === undefined) throw new Error("extract: choose at least one node");
  const unknown = nodeIds.find((id) => !byId.has(id));
  if (unknown !== undefined) throw new Error(`extract: unknown node ${JSON.stringify(unknown)}`);
  const owner = branchOwners(impl).get(first);
  const option = owner?.choice.options[owner.key];
  const method = option && "inline" in option ? option : undefined;
  if (
    method &&
    (typeof method.result !== "string" ||
      !nodeIds.includes(method.result) ||
      nodeIds.some((id) => !method.inline.includes(id)))
  )
    throw new Error("extract: select the food result of one inline method");
  const moved = new Set<string>();
  const queue = [...(method?.inline ?? nodeIds)];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (id === undefined || moved.has(id)) continue;
    const node = byId.get(id);
    if (node === undefined) throw new Error(`extract: unknown dependency ${JSON.stringify(id)}`);
    moved.add(id);
    if (!method) queue.push(...dependencies(node));
    else if (node.kind === "choice")
      for (const inner of Object.values(node.options)) if ("inline" in inner) queue.push(...inner.inline);
  }
  const movedNodes = nodes.filter((n) => moved.has(n.id));
  const replaceMethod = (n: Node): Node => {
    if (!owner || !method || n !== owner.choice || typeof method.result !== "string") return n;
    return {
      ...owner.choice,
      options: { ...owner.choice.options, [owner.key]: { ...method, inline: [method.result] } },
    };
  };
  const stays = nodes.filter((n) => !moved.has(n.id)).map(replaceMethod);
  const shared = method ? methodInputs(moved, byId) : undefined;
  const outputs = Object.values(impl.outputs);
  const drawn = new Set([...stays.flatMap(dependencies), ...outputs.map((o) => nodeOfRef(o.from))]);
  const results = movedNodes.filter((n) => drawn.has(n.id)).map((n) => n.id);
  const [result, ...others] = results;
  if (result === undefined) throw new Error("extract: nothing outside the sub-recipe draws the chosen nodes");
  if (others.length > 0) throw new Error(`extract: ${results.join(", ")} are all drawn outside the sub-recipe`);
  // The result keeps its id on both sides. Other references must stay with their step.
  const states = stateNames(impl);
  for (const { step, key } of instructionRefs(nodes)) {
    const losesReference = states.has(key)
      ? moved.has(step)
      : byId.has(key) && key !== result && moved.has(key) !== moved.has(step);
    if (losesReference) throw new Error(`extract: ${step} would lose the reference {${key}}`);
  }
  // The use that replaces the branch has one port, so nothing may ask for a port of the result.
  for (const ref of [...stays.flatMap(rawRefs), ...outputs.map((o) => o.from)])
    if (nodeOfRef(ref) === result && ref !== result) throw new Error(`extract: ${ref} draws the result through a port`);
  const slots = slotsOf(movedNodes);
  const equipment = Object.fromEntries(Object.entries(impl.equipment ?? {}).filter(([slot]) => slots.has(slot)));
  const child: Implementation = {
    id: childId,
    ...(impl.maturity === undefined ? {} : { maturity: impl.maturity }),
    produces: [{ port: "out", product }],
    params: { batch: { kind: "scale", default: "1 {recipe}" } },
    ...(Object.keys(equipment).length ? { equipment } : {}),
    nodes: shared?.nodes ?? movedNodes,
    outputs: { out: { from: result } },
  };
  const childIssues = graphIssues(child);
  if (childIssues.length) throw new Error(`extract: the sub-recipe is not a recipe: ${childIssues.join("; ")}`);
  checkDetailStates(child, states, "extract");
  const stillUsed = slotsOf(stays);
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
    ...(shared && Object.keys(shared.bind).length ? { bind: shared.bind } : {}),
  };
  const parent: Implementation = {
    ...impl,
    nodes: nodes
      .filter((n) => n.id === result || !moved.has(n.id))
      .map((n) => (n.id === result ? use : replaceMethod(n))),
  };
  if (Object.keys(parentEquipment).length) parent.equipment = parentEquipment;
  else delete parent.equipment;
  const parentIssues = graphIssues(parent);
  if (parentIssues.length) throw new Error(`extract: the parent would be broken: ${parentIssues.join("; ")}`);
  const lineage: LineageRecord[] = [
    { kind: "extract", from: movedNodes.map((n) => n.id), to: [result], child: childId },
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

  if (use.state) throw new Error(`inline: ${useNodeId} asks for a state`);
  if (use.choose) throw new Error(`inline: ${useNodeId} fixes choices`);
  if (use.hold) throw new Error(`inline: ${useNodeId} holds the child`);
  if (use.step) throw new Error(`inline: ${useNodeId} is made in whole batches`);
  if (use.measured !== "after") throw new Error(`inline: ${useNodeId} is measured before`);
  if (!("implementation" in use.select)) throw new Error(`inline: ${useNodeId} is bought, not a recipe`);
  const child = lib.implementations.get(use.select.implementation);
  if (child === undefined) throw new Error(`inline: no implementation ${JSON.stringify(use.select.implementation)}`);
  const feeds = new Map<string, string>();
  for (const [name, binding] of Object.entries(use.bind ?? {})) {
    const input = child.nodes.find((n) => n.id === name);
    if (
      !binding.from ||
      binding.qty ||
      binding.product ||
      input?.kind !== "input" ||
      !input.open ||
      Object.keys(input).some((k) => !["id", "kind", "open", "product"].includes(k))
    )
      throw new Error("inline: cannot reproduce binding " + name);
    feeds.set(name, binding.from);
  }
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
  if (feeds.has(out.from)) throw new Error("inline: the output is a bound input");
  const qty = use.qty;
  if (qty.startsWith("$")) throw new Error(`inline: ${qty} is a param, not an amount to scale by`);
  if (parseRate(qty)) throw new Error(`inline: ${qty} is a rate, not an amount to scale by`);
  const demand = parseQuantity(qty);
  const factor = quantityRatio(demand, parseQuantity(scale[1].default));
  const approx = demand.terms[0]?.approx ?? false;
  if (factor === undefined)
    throw new Error(`inline: ${qty} is not comparable with ${child.id}'s ${scale[0]} (${scale[1].default})`);
  // Only an instruction that names a node can lose it to a state of the same name.
  const states = stateNames(impl);
  checkDetailStates(child, states, "inline");
  const reserved = new Set(impl.nodes.filter((n) => n.id !== useNodeId).map((n) => n.id));
  const childIds = new Set(child.nodes.map((n) => n.id));
  const parentSlots = impl.equipment ?? {};
  const childSlots = child.equipment ?? {};
  const taken = new Set([...reserved, ...states, ...childIds, ...Object.keys(parentSlots), ...Object.keys(childSlots)]);
  // Unresolved placeholders must stay unresolved, even if we mint a new id.
  for (const { step, key } of instructionRefs(child.nodes)) {
    if (feeds.has(key)) throw new Error("inline: instruction names bound input " + key);
    if (states.has(key)) reserved.add(key);
    if (!childIds.has(key) && reserved.has(key))
      throw new Error(`inline: ${step} would resolve {${key}} in the parent`);
    taken.add(key);
  }
  for (const { key } of instructionRefs(impl.nodes)) {
    if (states.has(key)) continue;
    if (key === useNodeId) {
      // A parent placeholder for the use will name the child's result.
      if (states.has(out.from)) reserved.add(out.from);
    } else {
      reserved.add(key);
      taken.add(key);
    }
  }
  const renames = new Map<string, string>();
  for (const node of child.nodes) {
    if (feeds.has(node.id) || !reserved.has(node.id)) continue;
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
  const nested = branchOwners(child);
  const privateIds = child.nodes.filter((n) => !feeds.has(n.id) && !nested.has(n.id)).map((n) => renameId(n.id));
  const childNodes = carried
    .filter((n) => !feeds.has(n.id))
    .map((n) => scaleNode(n, factor, scale[0], qty, approx))
    .map((n) =>
      renameNode(
        n,
        renameId,
        (slot) => slotRenames.get(slot) ?? slot,
        undefined,
        (ref) => feeds.get(ref) ?? renameText(ref, renameId),
      ),
    );
  // Inlining a private use places every carried step in that same alternative.
  const kept = impl.nodes
    .filter((n) => n.id !== useNodeId)
    .map((n) =>
      renameNode(
        n,
        (id) => (id === useNodeId ? resultId : id),
        (slot) => slot,
        states,
      ),
    );
  for (const n of kept)
    if (n.kind === "choice")
      for (const option of Object.values(n.options)) {
        if ("inline" in option && option.inline.includes(resultId))
          option.inline = option.inline.flatMap((id) => (id === resultId ? privateIds : [id]));
      }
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
