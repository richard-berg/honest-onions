// Semantic diff between two Versions (domain model › Versioning › Semantic diff, #46). Entities are matched by
// key, never by position, and each field is compared whole, by canonical JSON.
import {
  type ControlEdge,
  Implementation,
  type Node,
  type Version,
  canonicalForm,
  canonicalJson,
} from "@honestonions/recipe-schema";
import { nodeOfRef, refOf } from "./graph.ts";
import { compareCodeUnits } from "./order.ts";

/**
 * What a diff compares of a Version: its recipe and its Lock. A Version is one.
 * @experimental
 */
export type Recipe = Pick<Version, "implementation" | "lock">;

/**
 * What kind of thing a change is to.
 * @experimental
 */
export type EntityType =
  | "implementation"
  | "node"
  | "edge"
  | "control"
  | "after"
  | "uses"
  | "tag"
  | "option"
  | "bind"
  | "choose"
  | "settings"
  | "effects"
  | "out"
  | "param"
  | "applies"
  | "equipment"
  | "produces"
  | "output"
  | "storage";

/**
 * The key that matches an entity across two Versions. `node` and `kind` name the node it belongs to (a node whose
 * kind changes is another node), `port` the output, and `key` the source ref, target, value, name, path, or storage
 * condition. `index` numbers entities that are otherwise alike (two edges from one ref).
 * @experimental
 */
export interface Entity {
  readonly type: EntityType;
  readonly node?: string;
  readonly kind?: Node["kind"];
  readonly port?: string;
  readonly edge?: ControlEdge["type"];
  readonly key?: string;
  readonly index?: number;
}

/**
 * One field's old and new value; a missing side means the field is absent there.
 * @experimental
 */
export interface FieldChange {
  readonly from?: unknown;
  readonly to?: unknown;
}

/**
 * An entity added or removed (with all its fields), or changed (with the fields that differ).
 * @experimental
 */
export type Change =
  | { readonly change: "added" | "removed"; readonly entity: Entity; readonly fields: Record<string, unknown> }
  | { readonly change: "changed"; readonly entity: Entity; readonly fields: Record<string, FieldChange> };

/**
 * The ordered lists whose order is content: the nodes, a node's `in` edges, and `produces`.
 * @experimental
 */
export interface OrderList {
  readonly list: "nodes" | "in" | "produces";
  readonly node?: string;
  readonly kind?: Node["kind"];
}

/**
 * A list whose sequence of keys differs. `reordered` says the entities in both changed their relative order;
 * otherwise only additions and removals changed it.
 * @experimental
 */
export interface OrderChange {
  readonly list: OrderList;
  readonly from: readonly Entity[];
  readonly to: readonly Entity[];
  readonly reordered: boolean;
}

/**
 * How a refactor moved or minted node ids (domain model › Versioning › Lineage).
 * @experimental
 */
export type LineageRecord =
  | {
      readonly kind: "extract";
      readonly from: readonly string[];
      readonly to: readonly string[];
      readonly child: string;
    }
  | {
      readonly kind: "inline";
      readonly from: readonly string[];
      readonly to: readonly string[];
      readonly child: string;
      readonly renamed: Readonly<Record<string, string>>;
    }
  | { readonly kind: "split" | "merge"; readonly from: readonly string[]; readonly to: readonly string[] };

/**
 * What differs between two Versions. Applying it to the first gives the second (apart from the recipe's id).
 * @experimental
 */
export interface Diff {
  readonly changes: readonly Change[];
  readonly order: readonly OrderChange[];
  /** The records that explain removed or added node ids. */
  readonly lineage: readonly LineageRecord[];
}

interface Item {
  readonly entity: Entity;
  readonly fields: Record<string, unknown>;
}

interface Parts {
  readonly items: Map<string, Item>;
  /** Each ordered list's entity keys, by the list's key. */
  readonly lists: Map<string, { readonly list: OrderList; readonly keys: string[] }>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const record = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
const array = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

/** The members of `value` but the named ones. */
const without = (value: object, ...names: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([k]) => !names.includes(k)));

/** Every entity of a Version, and the order of its ordered lists. */
function decompose(recipe: Recipe): Parts {
  const impl = canonicalForm(recipe.implementation);
  const items = new Map<string, Item>();
  const lists: Parts["lists"] = new Map();

  /** Records an entity, numbering it if one with the same key is already there; returns its key. */
  const add = (entity: Entity, fields: Record<string, unknown>): string => {
    let key = canonicalJson(entity);
    let numbered = entity;
    for (let index = 1; items.has(key); index++) {
      numbered = { ...entity, index };
      key = canonicalJson(numbered);
    }
    items.set(key, { entity: numbered, fields });
    return key;
  };
  const listed = (list: OrderList, keys: string[]) => {
    if (keys.length) lists.set(canonicalJson(list), { list, keys });
  };
  const storage = (owner: Pick<Entity, "node" | "kind" | "port">, entries: unknown) => {
    for (const entry of array(entries)) {
      const e = record(entry);
      const condition = e["condition"];
      add(
        { type: "storage", ...owner, ...(typeof condition === "string" ? { key: condition } : {}) },
        without(e, "condition"),
      );
    }
  };
  /** A pin and its Lock entry are one field: a merge never pairs one side's pin with the other's Lock. */
  const select = (pin: unknown, at: string) => {
    const lock = Object.hasOwn(recipe.lock, at) ? recipe.lock[at] : undefined;
    return { pin, ...(lock === undefined ? {} : { lock }) };
  };

  add(
    { type: "implementation" },
    without(impl, "id", "nodes", "outputs", "params", "applies", "equipment", "produces", "tags"),
  );
  for (const tag of impl.tags ?? []) add({ type: "tag", key: tag }, {});
  for (const [name, param] of Object.entries(impl.params)) add({ type: "param", key: name }, { ...param });
  for (const [name, range] of Object.entries(impl.applies ?? {})) add({ type: "applies", key: name }, { ...range });
  for (const [slot, spec] of Object.entries(impl.equipment ?? {})) add({ type: "equipment", key: slot }, { ...spec });
  listed(
    { list: "produces" },
    impl.produces.map((p) => add({ type: "produces", port: p.port }, without(p, "port"))),
  );
  for (const [port, output] of Object.entries(impl.outputs)) {
    add({ type: "output", port }, without(output, "storage"));
    storage({ port }, output.storage);
  }

  const nodes = impl.nodes.map((node) => {
    const owner = { node: node.id, kind: node.kind };
    const fields = without(
      node,
      "id",
      "kind",
      "in",
      "after",
      "control",
      "uses",
      "options",
      "bind",
      "choose",
      "settings",
      "effects",
      "out",
      "storage",
      "select",
    );
    if (node.kind === "use") fields["select"] = select(node.select, node.id);
    const key = add({ type: "node", ...owner }, fields);

    if ("in" in node && node.in) {
      listed(
        { list: "in", ...owner },
        node.in.map((item) =>
          add({ type: "edge", ...owner, key: refOf(item) }, typeof item === "string" ? {} : without(item, "from")),
        ),
      );
    }
    if (node.kind === "op") {
      for (const value of node.after ?? []) add({ type: "after", ...owner, key: value }, {});
      for (const value of node.uses ?? []) add({ type: "uses", ...owner, key: value }, {});
      for (const edge of node.control ?? []) {
        const target = edge.type === "start-when" ? edge.from : edge.with;
        add({ type: "control", ...owner, edge: edge.type, key: target }, without(edge, "type", "from", "with"));
      }
      for (const type of ["settings", "effects", "out"] as const) {
        for (const [k, value] of Object.entries(node[type] ?? {})) add({ type, ...owner, key: k }, { value });
      }
      storage(owner, node.storage);
    }
    if (node.kind === "use") {
      for (const [k, value] of Object.entries(node.bind ?? {})) add({ type: "bind", ...owner, key: k }, { value });
      for (const [k, value] of Object.entries(node.choose ?? {})) add({ type: "choose", ...owner, key: k }, { value });
    }
    if (node.kind === "choice") {
      for (const [name, option] of Object.entries(node.options)) {
        const optionFields = without(option, "select", "bind");
        if ("select" in option) optionFields["select"] = select(option.select, `${node.id}:${name}`);
        if ("bind" in option) {
          for (const [path, value] of Object.entries(option.bind ?? {})) optionFields[`bind/${path}`] = value;
        }
        add({ type: "option", ...owner, key: name }, optionFields);
      }
    }
    return key;
  });
  listed({ list: "nodes" }, nodes);
  return { items, lists };
}

/** The Version's recipe and Lock that have these parts. */
function compose(id: string, parts: Parts): Recipe {
  const lock: Record<string, string> = {};
  const byType = (type: EntityType) => [...parts.items.values()].filter((i) => i.entity.type === type);
  const named = (type: EntityType) =>
    Object.fromEntries(byType(type).map((i) => [i.entity.key ?? i.entity.port ?? "", i.fields]));
  const ownedBy = (type: EntityType, node: Entity) =>
    byType(type).filter((i) => i.entity.node === node.node && i.entity.kind === node.kind);
  const values = (type: EntityType, node: Entity) =>
    Object.fromEntries(ownedBy(type, node).map((i) => [i.entity.key ?? "", i.fields["value"]]));
  const keys = (type: EntityType, node: Entity) => ownedBy(type, node).map((i) => i.entity.key);
  const storageEntry = (i: Item) => ({
    ...i.fields,
    ...(i.entity.key === undefined ? {} : { condition: i.entity.key }),
  });
  /** The entities of an ordered list, in its order. */
  const inOrder = (list: OrderList): Item[] =>
    (parts.lists.get(canonicalJson(list))?.keys ?? []).flatMap((key) => {
      const item = parts.items.get(key);
      return item ? [item] : [];
    });
  const nonEmpty = (name: string, value: object) => (Object.keys(value).length ? { [name]: value } : {});
  /** A `select` field back into the pin, recording its Lock entry. */
  const unselect = (fields: Record<string, unknown>, at: string): Record<string, unknown> => {
    if (!("select" in fields)) return fields;
    const { pin, lock: version } = record(fields["select"]);
    if (typeof version === "string") lock[at] = version;
    return { ...fields, select: pin };
  };

  const nodes = inOrder({ list: "nodes" }).map(({ entity, fields }) => {
    const { node = "", kind } = entity;
    const edges = inOrder({ list: "in", node, ...(kind ? { kind } : {}) }).map((e) =>
      Object.keys(e.fields).length ? { from: e.entity.key, ...e.fields } : e.entity.key,
    );
    const control = ownedBy("control", entity).map((c) => ({
      type: c.entity.edge,
      [c.entity.edge === "start-when" ? "from" : "with"]: c.entity.key,
      ...c.fields,
    }));
    const options = ownedBy("option", entity).map((o) => {
      const name = o.entity.key ?? "";
      const bind = Object.fromEntries(
        Object.entries(o.fields).flatMap(([k, v]) => (k.startsWith("bind/") ? [[k.slice("bind/".length), v]] : [])),
      );
      const rest = Object.fromEntries(Object.entries(o.fields).filter(([k]) => !k.startsWith("bind/")));
      return [name, { ...unselect(rest, `${node}:${name}`), ...nonEmpty("bind", bind) }] as const;
    });
    return {
      id: node,
      kind,
      ...unselect(fields, node),
      ...(edges.length || kind === "discard" ? { in: edges } : {}),
      ...(kind === "choice" ? { options: Object.fromEntries(options) } : {}),
      ...nonEmpty("after", keys("after", entity)),
      ...nonEmpty("uses", keys("uses", entity)),
      ...nonEmpty("control", control),
      ...nonEmpty("settings", values("settings", entity)),
      ...nonEmpty("effects", values("effects", entity)),
      ...nonEmpty("out", values("out", entity)),
      ...nonEmpty("bind", values("bind", entity)),
      ...nonEmpty("choose", values("choose", entity)),
      ...nonEmpty("storage", ownedBy("storage", entity).map(storageEntry)),
    };
  });

  const outputs = Object.fromEntries(
    byType("output").map(({ entity, fields }) => {
      const storage = byType("storage").filter((s) => s.entity.port === entity.port);
      return [entity.port ?? "", { ...fields, ...nonEmpty("storage", storage.map(storageEntry)) }];
    }),
  );
  const implementation = Implementation.parse({
    ...byType("implementation")[0]?.fields,
    id,
    params: named("param"),
    produces: inOrder({ list: "produces" }).map((p) => ({ port: p.entity.port, ...p.fields })),
    nodes,
    outputs,
    ...nonEmpty(
      "tags",
      byType("tag").map((t) => t.entity.key),
    ),
    ...nonEmpty("applies", named("applies")),
    ...nonEmpty("equipment", named("equipment")),
  });
  return { implementation: canonicalForm(implementation), lock };
}

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

function fieldChanges(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, FieldChange> {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(compareCodeUnits);
  return Object.fromEntries(
    names.flatMap((name) => {
      const inA = Object.hasOwn(a, name);
      const inB = Object.hasOwn(b, name);
      if (inA && inB && same(a[name], b[name])) return [];
      return [[name, { ...(inA ? { from: a[name] } : {}), ...(inB ? { to: b[name] } : {}) }]];
    }),
  );
}

/** The records that name a node id removed or added. */
function explaining(lineage: readonly LineageRecord[], changes: readonly Change[]): LineageRecord[] {
  const ids = (change: Change["change"]) =>
    new Set(changes.flatMap((c) => (c.change === change && c.entity.type === "node" ? [c.entity.node] : [])));
  const removed = ids("removed");
  const added = ids("added");
  return lineage.filter((r) => r.from.map(nodeOfRef).some((n) => removed.has(n)) || r.to.some((n) => added.has(n)));
}

/**
 * What differs between two Versions: entities added, removed, or changed field by field, and lists reordered.
 * The recipes' ids, format, parents, and meta aren't compared. `lineage` is `b`'s records since `a`.
 * Changes come in the code unit order of their entities' canonical JSON.
 * @experimental
 */
export function diff(a: Recipe, b: Recipe, lineage: readonly LineageRecord[] = []): Diff {
  const before = decompose(a);
  const after = decompose(b);
  const changes: Change[] = [];
  for (const key of [...new Set([...before.items.keys(), ...after.items.keys()])].sort(compareCodeUnits)) {
    const old = before.items.get(key);
    const now = after.items.get(key);
    if (old && now) {
      const fields = fieldChanges(old.fields, now.fields);
      if (Object.keys(fields).length) changes.push({ change: "changed", entity: old.entity, fields });
    } else if (old) changes.push({ change: "removed", entity: old.entity, fields: old.fields });
    else if (now) changes.push({ change: "added", entity: now.entity, fields: now.fields });
  }

  const order: OrderChange[] = [];
  for (const key of [...new Set([...before.lists.keys(), ...after.lists.keys()])].sort(compareCodeUnits)) {
    const old = before.lists.get(key);
    const now = after.lists.get(key);
    const list = old?.list ?? now?.list;
    const from = old?.keys ?? [];
    const to = now?.keys ?? [];
    if (!list || same(from, to)) continue;
    const reordered = !same(
      from.filter((k) => to.includes(k)),
      to.filter((k) => from.includes(k)),
    );
    const entities = (keys: readonly string[], parts: Parts) =>
      keys.flatMap((k) => {
        const item = parts.items.get(k);
        return item ? [item.entity] : [];
      });
    order.push({ list, from: entities(from, before), to: entities(to, after), reordered });
  }
  return { changes, order, lineage: explaining(lineage, changes) };
}

/**
 * `a` with a diff applied: `applyDiff(a, diff(a, b))` is `b`'s recipe (under `a`'s id) and Lock, in canonical
 * form. The diff must have been taken from `a`.
 * @experimental
 */
export function applyDiff(a: Recipe, d: Diff): Recipe {
  const parts = decompose(a);
  for (const change of d.changes) {
    const key = canonicalJson(change.entity);
    if (change.change === "changed") {
      const item = parts.items.get(key);
      if (!item) throw new Error(`the diff changes an entity that isn't there: ${key}`);
      const fields = new Map(Object.entries(item.fields));
      for (const [name, value] of Object.entries(change.fields)) {
        if ("to" in value) fields.set(name, value.to);
        else fields.delete(name);
      }
      parts.items.set(key, { entity: item.entity, fields: Object.fromEntries(fields) });
    } else if (change.change === "removed") parts.items.delete(key);
    else parts.items.set(key, { entity: change.entity, fields: change.fields });
  }
  for (const { list, to } of d.order) {
    parts.lists.set(canonicalJson(list), { list, keys: to.map((entity) => canonicalJson(entity)) });
  }
  return compose(a.implementation.id, parts);
}

/** "node mix" | "edge mix ← flour" | "param servings". */
function label(e: Entity): string {
  const at = e.node ?? (e.port === undefined ? undefined : `output ${e.port}`);
  const nth = e.index === undefined ? "" : ` #${e.index + 1}`;
  if (e.type === "edge") return `edge ${at} ← ${e.key}${nth}`;
  if (e.type === "storage") return `storage ${at} ${e.key ?? "as made"}${nth}`;
  if (e.type === "control") return `${e.edge} ${at} ${e.key}${nth}`;
  return [e.type, at, e.key].filter((part) => part !== undefined).join(" ") + nth;
}

/**
 * A diff as text, one line per change.
 * @experimental
 */
export function renderDiff(d: Diff): string {
  const value = (v: unknown) => (v === undefined ? "(absent)" : canonicalJson(v));
  const lines = d.changes.flatMap((c) => {
    if (c.change === "changed") {
      return Object.entries(c.fields).map(
        ([name, f]) => `~ ${label(c.entity)}: ${name} ${value(f.from)} → ${value(f.to)}`,
      );
    }
    return [`${c.change === "added" ? "+" : "-"} ${label(c.entity)}`];
  });
  for (const o of d.order) {
    if (!o.reordered) continue;
    const where = o.list.node === undefined ? o.list.list : `${o.list.node} ${o.list.list}`;
    lines.push(`~ order of ${where}`);
  }
  for (const r of d.lineage) lines.push(`lineage: ${r.kind} ${r.from.join(", ")} → ${r.to.join(", ")}`);
  return lines.join("\n");
}
