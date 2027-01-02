// Three-way merge of two Versions against their common base (domain model › Versioning › Three-way merge, #47).
// Each entity (the unit `diff()` compares) is merged field by field; a conflict is data and leaves `base`'s value in
// the draft, so the draft doesn't depend on which side is `ours`.
import { type Implementation, canonicalJson } from "@honestonions/recipe-schema";
import type { Entity, LineageRecord, Recipe } from "./diff.ts";
import { type Item, type Parts, compose, decompose, record, same } from "./entities.ts";
import { graphIssues, nodeOfRef, refOf } from "./graph.ts";
import { compareCodeUnits } from "./order.ts";

/**
 * One thing the merge couldn't settle. `base`, `ours`, and `theirs` are left out where that side has no value.
 * @experimental
 */
export interface Conflict {
  readonly class: "edit-edit" | "edit-delete" | "add-add" | "order" | "lock" | "refactor" | "dangling-ref" | "invalid";
  readonly entity?: Entity;
  readonly field?: string;
  readonly base?: unknown;
  readonly ours?: unknown;
  readonly theirs?: unknown;
  readonly message?: string;
}

/**
 * What the caller knows that the Versions don't say: each side's lineage since the base, whether one Lock value
 * (a Version id) descends from another, and the recipe checks `hon check` runs beyond the recipe graph's.
 * @experimental
 */
export interface MergeOptions {
  readonly lineage?: { readonly ours?: readonly LineageRecord[]; readonly theirs?: readonly LineageRecord[] };
  /** True only after comparing older to newer under their exact Locks. */
  readonly compatibleUpgrade?: (older: string, newer: string) => boolean;
  readonly descends?: (newer: string, older: string) => boolean;
  /** An explicit choice for an edit-edit or lock conflict. Returning undefined leaves it unresolved. */
  readonly resolveField?: (conflict: Conflict) => "ours" | "theirs" | undefined;
  readonly check?: (draft: Implementation) => readonly string[];
}

/**
 * A merge's draft (under `ours`'s Implementation id) and its conflicts. The draft can be saved as a Version only
 * when `conflicts` is empty.
 * @experimental
 */
export interface Merge {
  readonly draft: Recipe;
  readonly conflicts: readonly Conflict[];
}

/** A value that may be absent: a one-element tuple when it's there. */
type Slot = readonly [unknown] | undefined;
const TEXT_FIELDS = new Set(["text", "note", "prep"]);

const sameSlot = (a: Slot, b: Slot) => (a === undefined ? b === undefined : b !== undefined && same(a[0], b[0]));
const slotOf = (item: Item | undefined, name: string): Slot =>
  item !== undefined && Object.hasOwn(item.fields, name) ? [item.fields[name]] : undefined;
const sameItem = (a: Item | undefined, b: Item | undefined) =>
  a === undefined ? b === undefined : b !== undefined && same(a.fields, b.fields);

function conflict(
  c: Pick<Conflict, "class" | "entity" | "field" | "message">,
  sides: { base?: Slot; ours?: Slot; theirs?: Slot } = {},
): Conflict {
  return {
    class: c.class,
    ...(c.entity === undefined ? {} : { entity: c.entity }),
    ...(c.field === undefined ? {} : { field: c.field }),
    ...(sides.base === undefined ? {} : { base: sides.base[0] }),
    ...(sides.ours === undefined ? {} : { ours: sides.ours[0] }),
    ...(sides.theirs === undefined ? {} : { theirs: sides.theirs[0] }),
    ...(c.message === undefined ? {} : { message: c.message }),
  };
}

/** Conflicts sort by everything but which side holds which value, so swapping the sides keeps the order. */
function sortKey(c: Conflict): string {
  const json = (v: unknown) => (v === undefined ? "" : canonicalJson(v));
  const sides = [json(c.ours), json(c.theirs)].sort(compareCodeUnits);
  return [c.class, json(c.entity), c.field ?? "", c.message ?? "", json(c.base), ...sides].join("\u0000");
}

/** The pairs of indexes at which two line lists match, by a longest common subsequence. */
function matches(a: readonly string[], b: readonly string[]): [number, number][] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = table[i];
      const below = table[i + 1];
      if (row === undefined || below === undefined) continue;
      row[j] = a[i] === b[j] ? (below[j + 1] ?? 0) + 1 : Math.max(below[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if ((table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0)) i++;
    else j++;
  }
  return pairs;
}

/** `base[start, end)` replaced by `lines`. */
interface Hunk {
  readonly start: number;
  readonly end: number;
  readonly lines: readonly string[];
}

function hunks(base: readonly string[], side: readonly string[]): Hunk[] {
  const out: Hunk[] = [];
  let bi = 0;
  let si = 0;
  for (const [pb, ps] of [...matches(base, side), [base.length, side.length] as const]) {
    if (pb > bi || ps > si) out.push({ start: bi, end: pb, lines: side.slice(si, ps) });
    bi = pb + 1;
    si = ps + 1;
  }
  return out;
}

/** Line-by-line diff3: the merged text, or `undefined` when two sides' edits touch or overlap. */
function mergeText(base: string, ours: string, theirs: string): string | undefined {
  const lines = base.split("\n");
  const tagged = [
    ...hunks(lines, ours.split("\n")).map((h) => ({ h, side: 0 })),
    ...hunks(lines, theirs.split("\n")).map((h) => ({ h, side: 1 })),
  ].sort((x, y) => x.h.start - y.h.start || x.h.end - y.h.end || x.side - y.side);
  const clusters: { start: number; end: number; parts: typeof tagged }[] = [];
  for (const t of tagged) {
    const last = clusters.at(-1);
    if (last && t.h.start <= last.end) {
      last.end = Math.max(last.end, t.h.end);
      last.parts.push(t);
    } else clusters.push({ start: t.h.start, end: t.h.end, parts: [t] });
  }
  const out: string[] = [];
  let pos = 0;
  for (const cluster of clusters) {
    const [first, second, ...more] = cluster.parts;
    if (!first) continue;
    if (second && (more.length > 0 || !same(first.h, second.h))) return undefined;
    out.push(...lines.slice(pos, first.h.start), ...first.h.lines);
    pos = first.h.end;
  }
  out.push(...lines.slice(pos));
  return out.join("\n");
}

/** Order addition blocks by the first key that differs, even when both sides added the same prefix. */
function compareBlocks(a: readonly string[], b: readonly string[]): number {
  for (const [i, key] of a.entries()) {
    const other = b[i];
    if (other === undefined) break;
    if (key !== other) return compareCodeUnits(key, other);
  }
  return a.length - b.length;
}

/** One ordered list's merged sequence of entity keys, or `undefined` when placements disagree. */
function mergeOrder(
  base: readonly string[],
  ours: readonly string[],
  theirs: readonly string[],
  keep: (key: string) => boolean,
): string[] | undefined {
  const baseSet = new Set(base);
  const own = (side: readonly string[]) => side.filter((k) => baseSet.has(k));
  const reordered = (side: readonly string[]) => {
    const kept = new Set(side);
    return !same(
      base.filter((k) => kept.has(k)),
      own(side),
    );
  };
  const reorderedOurs = reordered(ours);
  const reorderedTheirs = reordered(theirs);
  if (reorderedOurs && reorderedTheirs && !same(own(ours), own(theirs))) return undefined;
  const backbone = reorderedOurs ? own(ours) : reorderedTheirs ? own(theirs) : [...base];

  // Keys of the base that the reordering side dropped but the draft keeps go back after their base predecessor.
  const seq = [...backbone];
  base.forEach((k, i) => {
    if (seq.includes(k) || !keep(k)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const before = base[j];
      if (before !== undefined && seq.includes(before)) {
        at = seq.indexOf(before) + 1;
        break;
      }
    }
    seq.splice(at, 0, k);
  });
  const kept = seq.filter(keep);

  // A side's new keys follow the surviving key they followed there.
  const blocks = (side: readonly string[]) => {
    const byAnchor = new Map<string | undefined, string[]>();
    let anchor: string | undefined;
    for (const k of side) {
      if (!keep(k)) continue;
      if (baseSet.has(k)) anchor = k;
      else byAnchor.set(anchor, [...(byAnchor.get(anchor) ?? []), k]);
    }
    return byAnchor;
  };
  const added = new Map<string | undefined, string[]>();
  const fromOurs = blocks(ours);
  const fromTheirs = blocks(theirs);
  for (const anchor of new Set([...fromOurs.keys(), ...fromTheirs.keys()])) {
    const a = fromOurs.get(anchor) ?? [];
    const b = fromTheirs.get(anchor) ?? [];
    const ordered = [a, b].sort(compareBlocks);
    added.set(anchor, [...new Set(ordered.flat())]);
  }
  const merged = [...(added.get(undefined) ?? []), ...kept.flatMap((k) => [k, ...(added.get(k) ?? [])])];
  // The same addition under different anchors has two competing positions.
  // Intentional repeated draws already have distinct occurrence keys.
  return new Set(merged).size === merged.length ? merged : undefined;
}

/** The node ids a draft refers to that aren't in it. */
function danglingRefs(impl: Implementation): Conflict[] {
  const ids = new Set(impl.nodes.map((n) => n.id));
  const out: Conflict[] = [];
  const check = (entity: Entity, ref: string) => {
    if (!ids.has(nodeOfRef(ref))) {
      out.push(conflict({ class: "dangling-ref", entity, message: `${ref} isn't a node of the merged recipe` }));
    }
  };
  for (const n of impl.nodes) {
    const owner = { node: n.id, kind: n.kind };
    if ("in" in n && n.in) for (const item of n.in) check({ type: "edge", ...owner, key: refOf(item) }, refOf(item));
    if (n.kind !== "op") continue;
    for (const a of n.after ?? []) check({ type: "after", ...owner, key: a }, a);
    for (const c of n.control ?? []) {
      const target = c.type === "start-when" ? c.from : c.with;
      check({ type: "control", ...owner, edge: c.type, key: target }, target);
    }
  }
  for (const [port, out2] of Object.entries(impl.outputs)) check({ type: "output", port }, out2.from);
  return out;
}

/**
 * Merges two Versions of one recipe against their common base: a draft (with `ours`'s id) and the conflicts, which
 * are data, never exceptions. Where the sides agree, or only one changed a field, the draft takes it; at a conflict
 * it holds `base`'s value unless the caller chooses a side for that field. The recipe checks (`graphIssues` and
 * `options.check`) run only when nothing else conflicts.
 * Conflicts come in the code unit order of their canonical JSON, not depending on which side is `ours`.
 * @experimental
 */
export function merge(base: Recipe, ours: Recipe, theirs: Recipe, options: MergeOptions = {}): Merge {
  const b = decompose(base);
  const o = decompose(ours);
  const t = decompose(theirs);
  const conflicts: Conflict[] = [];
  const items = new Map<string, Item>();
  const editDeleted: string[] = [];

  const keys = [...new Set([...b.items.keys(), ...o.items.keys(), ...t.items.keys()])].sort(compareCodeUnits);
  for (const key of keys) {
    const bi = b.items.get(key);
    const oi = o.items.get(key);
    const ti = t.items.get(key);
    const take = (item: Item | undefined) => {
      if (item) items.set(key, item);
    };
    if (sameItem(oi, ti)) take(oi);
    else if (sameItem(oi, bi)) take(ti);
    else if (sameItem(ti, bi)) take(oi);
    else if (!bi) {
      const entity = oi?.entity ?? ti?.entity;
      conflicts.push(
        conflict(
          { class: "add-add", ...(entity ? { entity } : {}) },
          { ours: oi && [oi.fields], theirs: ti && [ti.fields] },
        ),
      );
    } else if (!oi || !ti) {
      items.set(key, bi);
      editDeleted.push(key);
      conflicts.push(
        conflict(
          { class: "edit-delete", entity: bi.entity },
          { base: [bi.fields], ours: oi && [oi.fields], theirs: ti && [ti.fields] },
        ),
      );
    } else {
      const fields: Record<string, unknown> = {};
      const names = new Set([...Object.keys(bi.fields), ...Object.keys(oi.fields), ...Object.keys(ti.fields)]);
      for (const name of [...names].sort(compareCodeUnits)) {
        const bv = slotOf(bi, name);
        const ov = slotOf(oi, name);
        const tv = slotOf(ti, name);
        let chosen: Slot | "conflict";
        if (sameSlot(ov, tv) || sameSlot(tv, bv)) chosen = ov;
        else if (sameSlot(ov, bv)) chosen = tv;
        else chosen = "conflict";
        if (chosen === "conflict" && bv && ov && tv && TEXT_FIELDS.has(name)) {
          const [bt, ot, tt] = [bv[0], ov[0], tv[0]];
          if (typeof bt === "string" && typeof ot === "string" && typeof tt === "string") {
            const merged = mergeText(bt, ot, tt);
            if (merged !== undefined) chosen = [merged];
          }
        }
        if (chosen === "conflict" && name === "select" && ov && tv) {
          const [oSel, tSel] = [record(ov[0]), record(tv[0])];
          const [oLock, tLock] = [oSel["lock"], tSel["lock"]];
          if (same(oSel["pin"], tSel["pin"]) && typeof oLock === "string" && typeof tLock === "string") {
            if (options.descends?.(oLock, tLock) && options.compatibleUpgrade?.(tLock, oLock)) chosen = ov;
            else if (options.descends?.(tLock, oLock) && options.compatibleUpgrade?.(oLock, tLock)) chosen = tv;
          }
        }
        if (chosen === "conflict") {
          const pending = conflict(
            { class: name === "select" ? "lock" : "edit-edit", entity: bi.entity, field: name },
            { base: bv, ours: ov, theirs: tv },
          );
          const side = options.resolveField?.(pending);
          if (side === "ours") chosen = ov;
          else if (side === "theirs") chosen = tv;
          else {
            conflicts.push(pending);
            chosen = bv;
          }
        }
        if (chosen) fields[name] = chosen[0];
      }
      items.set(key, { entity: bi.entity, fields });
    }
  }

  // A node kept at its base value because one side removed it keeps everything that hangs off it.
  for (const key of editDeleted) {
    const node = b.items.get(key)?.entity;
    if (node?.type !== "node") continue;
    for (const [k, item] of b.items) {
      const e = item.entity;
      const refs =
        (e.type === "edge" || e.type === "after" || e.type === "control") && nodeOfRef(e.key ?? "") === node.node;
      if (k !== key && (e.node === node.node || refs)) items.set(k, item);
    }
  }

  const lists: Parts["lists"] = new Map();
  const listKeys = [...new Set([...b.lists.keys(), ...o.lists.keys(), ...t.lists.keys()])].sort(compareCodeUnits);
  for (const lk of listKeys) {
    const [bl, ol, tl] = [b.lists.get(lk), o.lists.get(lk), t.lists.get(lk)];
    const list = (bl ?? ol ?? tl)?.list;
    if (!list) continue;
    const baseKeys = bl?.keys ?? [];
    const merged = mergeOrder(baseKeys, ol?.keys ?? [], tl?.keys ?? [], (k) => items.has(k));
    const entities = (side: readonly string[]) =>
      side.flatMap((k) => {
        const e = (b.items.get(k) ?? o.items.get(k) ?? t.items.get(k))?.entity;
        return e ? [e] : [];
      });
    if (merged === undefined) {
      const label = `order of ${list.list}${list.node === undefined ? "" : ` ${list.node}`}`;
      conflicts.push(
        conflict(
          { class: "order", field: label },
          { base: [entities(baseKeys)], ours: [entities(ol?.keys ?? [])], theirs: [entities(tl?.keys ?? [])] },
        ),
      );
    }
    const keysOut = (merged ?? mergeOrder(baseKeys, baseKeys, baseKeys, (k) => items.has(k)) ?? []).slice();
    if (keysOut.length) lists.set(lk, { list, keys: keysOut });
  }

  // A side's lineage that moves a node the other side changed.
  const sides = [
    { lineage: options.lineage?.ours ?? [], other: t, theirs: false },
    { lineage: options.lineage?.theirs ?? [], other: o, theirs: true },
  ];
  for (const { lineage, other, theirs: isTheirs } of sides) {
    for (const r of lineage) {
      for (const id of new Set(r.from.map(nodeOfRef))) {
        const changed = keys.some((k) => {
          const e = (other.items.get(k) ?? b.items.get(k))?.entity;
          return e?.node === id && !sameItem(b.items.get(k), other.items.get(k));
        });
        if (!changed) continue;
        const found = [b, other]
          .flatMap((p) => [...p.items.values()])
          .find((i) => i.entity.type === "node" && i.entity.node === id);
        const entity: Entity = found?.entity ?? { type: "node", node: id };
        conflicts.push(
          conflict(
            {
              class: "refactor",
              entity,
              message: `a ${r.kind} of ${r.from.join(", ")} moves ${id}, which the other side changed`,
            },
            isTheirs ? { theirs: [r] } : { ours: [r] },
          ),
        );
      }
    }
  }

  let draft: Recipe;
  try {
    draft = compose(ours.implementation.id, { items, lists });
  } catch (e) {
    draft = { implementation: { ...base.implementation, id: ours.implementation.id }, lock: { ...base.lock } };
    conflicts.push(conflict({ class: "invalid", message: `the merged recipe doesn't parse: ${String(e)}` }));
    return { draft, conflicts: conflicts.sort((x, y) => compareCodeUnits(sortKey(x), sortKey(y))) };
  }
  conflicts.push(...danglingRefs(draft.implementation));
  if (conflicts.length === 0) {
    const issues = [...graphIssues(draft.implementation), ...(options.check?.(draft.implementation) ?? [])];
    for (const message of issues) conflicts.push(conflict({ class: "invalid", message }));
  }
  return { draft, conflicts: conflicts.sort((x, y) => compareCodeUnits(sortKey(x), sortKey(y))) };
}
