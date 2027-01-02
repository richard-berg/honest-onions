// Semantic diff between two Versions (domain model › Semantic diff). Entities are matched by
// key, never by position, and each field is compared whole, by canonical JSON.
import {
  type ControlEdge,
  type Node,
  type Version,
  canonicalJson,
  type LineageRecord as FormatLineageRecord,
} from "@honestonions/recipe-schema";
import { type Parts, compose, decompose, same } from "./entities.ts";
import { nodeOfRef } from "./graph.ts";
import { compareCodeUnits } from "./order.ts";

type Frozen<T> = T extends object ? { readonly [K in keyof T]: Frozen<T[K]> } : T;

/**
 * How a refactor moved or minted node ids: the format's record (`Version.lineage`), read-only.
 * @experimental
 */
export type LineageRecord = Frozen<FormatLineageRecord>;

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
 * What differs between two Versions. Applying it to the first gives the second (apart from the recipe's id).
 * @experimental
 */
export interface Diff {
  readonly changes: readonly Change[];
  readonly order: readonly OrderChange[];
  /** The records that explain removed or added node ids. */
  readonly lineage: readonly LineageRecord[];
}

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

/**
 * Trace node additions and removals through first-parent edits in chronological order.
 * A node id absent at any saved snapshot cannot carry lineage across that gap.
 * @experimental
 */
export function lineageBetween(
  a: Recipe,
  b: Recipe,
  steps: readonly { records: readonly LineageRecord[]; nodes: ReadonlySet<string> }[],
): LineageRecord[] {
  const start = new Set(a.implementation.nodes.map((node) => node.id));
  const end = new Set(b.implementation.nodes.map((node) => node.id));
  const removed = new Set([...start].filter((id) => !end.has(id)));
  const added = new Set([...end].filter((id) => !start.has(id)));
  // Track each occurrence separately, even if two edits share a record object.
  const edits = steps.map(({ records, nodes }) => ({
    nodes,
    records: records.map((record) => ({ record, keep: false })),
  }));
  function retain(ids: Set<string>, nodes: ReadonlySet<string>) {
    for (const id of ids) if (!nodes.has(id)) ids.delete(id);
  }

  // Stop at retained ids. Replace tracked ids at each step because a later
  // refactor can reuse a freed id.
  for (const { records, nodes } of edits) {
    for (const entry of records) {
      const { record } = entry;
      if (!record.from.some((id) => removed.has(nodeOfRef(id)))) continue;
      entry.keep = true;
      for (const id of record.from) removed.delete(nodeOfRef(id));
      for (const id of record.to) if (!end.has(id)) removed.add(id);
    }
    retain(removed, nodes);
  }
  for (const { records, nodes } of edits.toReversed()) {
    retain(added, nodes);
    for (const entry of records.toReversed()) {
      const { record } = entry;
      if (!record.to.some((id) => added.has(id))) continue;
      entry.keep = true;
      for (const id of record.to) added.delete(id);
      for (const id of record.from.map(nodeOfRef)) if (!start.has(id)) added.add(id);
    }
  }
  return edits.flatMap(({ records }) => records.filter((entry) => entry.keep).map((entry) => entry.record));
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
  return {
    changes,
    order,
    lineage: lineage.length
      ? lineageBetween(a, b, [{ records: lineage, nodes: new Set(b.implementation.nodes.map((node) => node.id)) }])
      : [],
  };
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
