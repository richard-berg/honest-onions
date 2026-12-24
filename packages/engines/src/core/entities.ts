// The entities a Version decomposes into, shared by diff and merge. Not part of the public API.
import { Implementation, canonicalForm, canonicalJson } from "@honestonions/recipe-schema";
import type { Entity, EntityType, OrderList, Recipe } from "./diff.ts";
import { refOf } from "./graph.ts";

/**
 * One entity with its fields.
 * @experimental
 */
export interface Item {
  readonly entity: Entity;
  readonly fields: Record<string, unknown>;
}

/**
 * A Version's entities and ordered lists.
 * @experimental
 */
export interface Parts {
  readonly items: Map<string, Item>;
  /** Each ordered list's entity keys, by the list's key. */
  readonly lists: Map<string, { readonly list: OrderList; readonly keys: string[] }>;
}

/**
 * Whether a value is a plain object.
 * @experimental
 */
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
/**
 * The value if it is a plain object, else an empty one.
 * @experimental
 */
export const record = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
/**
 * The value if it is an array, else an empty one.
 * @experimental
 */
export const array = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

/** The members of `value` but the named ones. */
const without = (value: object, ...names: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([k]) => !names.includes(k)));

/**
 * Every entity of a Version, and the order of its ordered lists.
 * @experimental
 */
export function decompose(recipe: Recipe): Parts {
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

/**
 * The Version's recipe and Lock that have these parts.
 * @experimental
 */
export function compose(id: string, parts: Parts): Recipe {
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
    // Only canonicalForm knows which references allow string shorthand.
    const edges = inOrder({ list: "in", node, ...(kind ? { kind } : {}) }).map((e) => ({
      from: e.entity.key,
      ...e.fields,
    }));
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

/**
 * Whether two values have the same canonical JSON.
 * @experimental
 */
export const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
