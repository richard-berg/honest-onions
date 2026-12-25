import {
  type EquipmentSnapshot,
  type EquipmentType,
  type Implementation,
  measureKey,
  parseQuantity,
} from "@honestonions/recipe-schema";

/** @experimental */
export interface EquipmentRegistry {
  /** By canonical id. */
  readonly types: ReadonlyMap<string, EquipmentType>;
  /** By id or alias. */
  readonly byName: ReadonlyMap<string, EquipmentType>;
  readonly issues: readonly string[];
}

/** @experimental */
export function buildEquipmentRegistry(types: readonly EquipmentType[]): EquipmentRegistry {
  const byId = new Map<string, EquipmentType>();
  const byName = new Map<string, EquipmentType>();
  const issues: string[] = [];
  for (const t of types) {
    if (byId.has(t.id)) issues.push(`duplicate equipment type ${t.id}`);
    else byId.set(t.id, t);
  }
  for (const t of byId.values()) {
    for (const name of [t.id, ...(t.aliases ?? [])]) {
      const prev = byName.get(name);
      if (prev && prev !== t) issues.push(`equipment ${name} names both ${prev.id} and ${t.id}`);
      else byName.set(name, t);
    }
  }
  for (const t of byId.values()) {
    for (const s of t.satisfies ?? [])
      if (!byId.has(s)) issues.push(`equipment type ${t.id}: satisfies unknown type ${s}`);
    for (const k of ["preheat", "clean"] as const) {
      const q = t[k];
      if (q !== undefined && !parseQuantity(q).terms.every((x) => measureKey(x) === "time"))
        issues.push(`equipment type ${t.id}: ${k} ${q} is not a duration`);
    }
    if (t.consumable && (t.holds !== undefined || t.preheat || t.clean))
      issues.push(`equipment type ${t.id}: a consumable takes no holds, preheat, or clean`);
  }
  return { types: byId, byName, issues };
}

/**
 * Whether an item of type `have` can fill a slot that needs `need`: the same type (by id or alias), or one it satisfies, transitively.
 * @experimental
 */
export function canServe(reg: EquipmentRegistry, have: string, need: string): boolean {
  const target = reg.byName.get(need);
  const start = reg.byName.get(have);
  if (!target || !start) return false;
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length) {
    const t = queue.shift()!;
    if (t === target) return true;
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    for (const s of t.satisfies ?? []) {
      if (reg.types.has(s)) queue.push(reg.types.get(s)!);
    }
  }
  return false;
}

/**
 * The types a recipe's equipment slot names: `type`, or each `choice` option's type.
 * @experimental
 */
export function slotTypes(slot: Record<string, unknown>): string[] {
  if (typeof slot["type"] === "string") return [slot["type"]];
  const choice = slot["choice"];
  if (!Array.isArray(choice)) return [];
  return choice.flatMap((c: unknown) => {
    const type = typeof c === "object" && c !== null && "type" in c ? c.type : undefined;
    return typeof type === "string" ? [type] : [];
  });
}

/**
 * Equipment slots whose types the registry doesn't know.
 * @experimental
 */
export function equipmentIssues(impl: Implementation, reg: EquipmentRegistry): string[] {
  return Object.entries(impl.equipment ?? {}).flatMap(([slot, spec]) => {
    const types = slotTypes(spec);
    if (!types.length) return [`${impl.id}: equipment ${slot} names no type`];
    return types.flatMap((t) => (reg.byName.has(t) ? [] : [`${impl.id}: equipment ${slot}: unknown type ${t}`]));
  });
}

/** @experimental */
export interface ResolvedItem {
  /** Canonical type id. */
  readonly type: string;
  readonly count: number;
  readonly holds: number | "unlimited";
  readonly unattended: boolean;
  readonly attributes: Readonly<Record<string, string | boolean>>;
}

/** @experimental */
export interface ResolvedEquipment {
  readonly id: string;
  readonly name: string;
  readonly items: readonly ResolvedItem[];
  readonly issues: readonly string[];
}

/**
 * What a Cook binds: aliases resolved, and each item's count, holds, and `unattended` filled from the type unless the household overrides them.
 * @experimental
 */
export function resolveEquipment(snapshot: EquipmentSnapshot, reg: EquipmentRegistry): ResolvedEquipment {
  const issues: string[] = [];
  const items: ResolvedItem[] = [];
  for (const item of snapshot.items) {
    const t = reg.byName.get(item.type);
    if (!t) {
      issues.push(`${snapshot.id}: unknown equipment type ${item.type}`);
      continue;
    }
    if (t.consumable) {
      issues.push(`${snapshot.id}: ${item.type} is a consumable, not equipment`);
      continue;
    }
    items.push({
      type: t.id,
      count: item.count ?? 1,
      holds: item.holds ?? t.holds ?? 1,
      unattended: item.unattended ?? t.unattended,
      attributes: item.attributes ?? {},
    });
  }
  return { id: snapshot.id, name: snapshot.name, items, issues };
}
