import * as z from "zod";
import {
  EquipmentTypeId,
  ProductId,
  ProductStateRef,
  ReferenceAlias,
  ReferenceSlug,
  TechniqueId,
} from "./reference-id.ts";
import {
  AMOUNT_PATTERN,
  BATCH_QUANTITY_PATTERN,
  EQUIPMENT_COUNT_PATTERN,
  QUANTITY_PATTERN,
  UNIT_PATTERN,
  isCanonicalQuantity,
  isCanonicalRate,
  parsePer,
} from "./quantity.ts";
import { isNamedUnit, unitDef } from "./units.ts";

const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, "ids are lowercase [a-z0-9_-]");
const QtyStr = z
  .string()
  .refine(isCanonicalQuantity, { message: "not a canonical quantity" })
  .meta({ pattern: QUANTITY_PATTERN });
/** A quantity, or an amount per unit of a param ("1 [cup_us] per {guest}"). */
const Amount = z
  .string()
  .refine((s) => isCanonicalQuantity(s) || isCanonicalRate(s), { message: "not a canonical quantity or rate" })
  .meta({ pattern: AMOUNT_PATTERN });
const ParamRef = z.string().regex(/^\$[a-z_][a-z0-9_]*$/);
const QtyField = z.union([Amount, ParamRef]);
const EdgeQty = z.union([Amount, z.literal("remainder")]);
const Loose = z.record(z.string(), z.unknown());
/** State name -> a value, or the values accepted (at least one). */
const State = z.record(z.string(), z.union([z.string(), z.array(z.string()).min(1)]));
/** The recipe graph format accepted by readers and emitted by writers (spec §2). */
export const FORMAT = "recipe-graph/2.0";
const Format = z.string().regex(new RegExp("^" + FORMAT.replace(".", "\\.") + "$"), "unknown format version");
const Measured = z.enum(["before", "after"]);

const Provenance = z.looseObject({
  status: z.enum(["original", "paraphrased", "private-source"]).optional(),
  spans: z.array(z.string()).optional(),
  authored: z.array(z.string()).optional(),
  inferred: z.boolean().optional(),
  note: z.string().optional(),
});

/** A parent's limit on how long a used Product may wait; it may only tighten the child's storage. */
const Hold = z.strictObject({
  condition: z.string().optional(),
  min: QtyStr.optional(),
  max: QtyStr.optional(),
  note: z.string().optional(),
});

const Duration = z.union([
  QtyStr,
  z
    .record(z.string(), z.string())
    .refine((d) => Object.entries(d).every(([k, v]) => k === "by" || isCanonicalQuantity(v)), {
      message: "duration table values must be canonical quantities",
    }),
]);

const Attention = z.enum(["active", "passive", "intermittent"]);
export const MaturityLevel = z.enum(["L0", "L1", "L2", "L3"]);
/** Polling ("stir occasionally"): a check interval or a count over the step, and the time per check. Intermittent only (graph check). */
const Polling = z.strictObject({
  class: Attention,
  polls: QtyStr.optional(),
  poll_every: QtyStr.optional(),
  poll_cost: QtyStr.optional(),
});
const Time = z.strictObject({
  attention: z.union([Attention, Polling]),
  duration: Duration.optional(),
  endpoint: Loose.optional(),
});

/** How to move a food into or out of a storage condition (cool, then refrigerate; thaw). */
const StorageStep = z.strictObject({
  technique: TechniqueId,
  text: z.string(),
  time: Time.optional(),
  provenance: Provenance.optional(),
});

/** Shelf life under one condition; no condition means as made, where it is. */
const StorageEntry = z.strictObject({
  condition: z.string().optional(),
  min: QtyStr.optional(),
  max: QtyStr.optional(),
  note: z.string().optional(),
  enter: StorageStep.optional(),
  exit: StorageStep.optional(),
});
const Storage = z.array(StorageEntry).min(1);

const Conversion = z.strictObject({ qty: QtyStr, equals: QtyStr, provenance: Provenance.optional() });

/**
 * Food that enters an op while it runs (domain model › Edges): for the last stretch, at a point, or repeatedly.
 * `cost` is the cook's time per addition; a Scheduler assumes 15 s without it.
 */
export const Interjection = z.union([
  z.strictObject({ before: z.literal("end"), for: QtyStr, cost: QtyStr.optional() }),
  z.strictObject({ at: QtyStr, cost: QtyStr.optional() }),
  z.strictObject({ every: QtyStr, cost: QtyStr.optional() }),
]);

const PortRef = z.union([Id, z.string().regex(/^[a-z0-9][a-z0-9_-]*\.[a-z0-9_-]+$/, "port refs are node.port")]);

export const InItem = z.union([
  PortRef,
  z.strictObject({
    from: z.string(),
    qty: EdgeQty.optional(),
    as_needed: z.boolean().optional(),
    /** This occurrence supplies the quantity for the consuming op's per duration. */
    timing: z.literal(true).optional(),
    accepts_absence: z.literal(true).optional(),
    /** The state the food must be in when this step starts ("dough at 65-70 °F when rolled"); the scheduler picks how to get it there. */
    requires: State.optional(),
    interject: Interjection.optional(),
  }),
]);

/** One occurrence of a component on the plate. Targets are local to this op (spec §6.6). */
export const Placement = z.strictObject({
  id: Id,
  subject: z.union([z.strictObject({ from: PortRef }), z.strictObject({ slot: z.string() })]),
  at: z
    .union([
      z.strictObject({
        vessel: z.string(),
        position: z.union([z.int().min(1).max(12), z.enum(["center", "perimeter"])]),
      }),
      z.strictObject({ relation: z.enum(["atop", "beside", "underneath"]), target: Id }),
    ])
    .optional(),
});

export const ControlEdge = z.discriminatedUnion("type", [
  /** B starts when A starts, or `offset` after. `note` is the source's wording, for people. */
  z.strictObject({ type: z.literal("start-when"), from: Id, offset: QtyStr.optional(), note: z.string().optional() }),
  z.strictObject({ type: z.literal("finish-together"), with: Id }),
]);

const common = {
  id: Id,

  provenance: Provenance.optional(),
  note: z.string().optional(),
};

const BatchQty = QtyStr.regex(new RegExp(BATCH_QUANTITY_PATTERN, "u"));
const InputNode = z
  .strictObject({
    ...common,
    kind: z.literal("input"),
    product: ProductId,
    state: State.optional(),
    qty: QtyField.optional(),
    measured: Measured.optional(),
    utility: z.boolean().optional(),
    open: z.boolean().optional(),
    scaling: z.enum(["linear", "fixed"]).optional(),
    /** A fixed quantity for each batch handled by this equipment slot at the consuming op. */
    per_batch: z.string().min(1).optional(),
    prep: z.string().optional(),
    ratio_group: z.string().optional(),
    /** The source's own estimate of the same amount, often on the other side of the transform: "1 medium onion, minced (about 1 cup)". */
    equivalent: z.strictObject({ qty: QtyStr, measured: Measured.optional() }).optional(),
  })
  .refine(
    (input) =>
      !input.per_batch ||
      (input.scaling === "fixed" &&
        BatchQty.safeParse(input.qty).success &&
        input.ratio_group === undefined &&
        !input.open &&
        !input.utility),
    {
      message: "per_batch needs one fixed count, mass, volume or length on a purchased input without a ratio_group",
      path: ["per_batch"],
    },
  )
  .meta({
    if: { required: ["per_batch"] },
    then: {
      required: ["qty", "scaling"],
      properties: {
        qty: { type: "string", pattern: BATCH_QUANTITY_PATTERN },
        ratio_group: false,
        scaling: { const: "fixed" },
        open: { const: false },
        utility: { const: false },
      },
    },
  });

const Bind = z.strictObject({ from: z.string().optional(), product: ProductId.optional(), qty: EdgeQty.optional() });

/** A content address: "sha-256:<64 hex>" (ADR-003). */
const ContentId = z.string().regex(/^sha-256:[0-9a-f]{64}$/);

/** What a use resolves to: a recipe (optionally locked to a version) or something bought. */
export const Pin = z.union([
  z.strictObject({
    implementation: Id,
    version: ContentId.optional(),
  }),
  z.strictObject({ buy: z.strictObject({ sku: z.string().optional(), note: z.string().optional() }) }),
]);

const OptionInput = z.strictObject({
  product: ProductId,
  qty: QtyStr,
  state: State.optional(),
  utility: z.boolean().optional(),
});
const PlainOption = z.strictObject({
  product: ProductId.optional(),
  state: State.optional(),
  qty: Amount.optional(),
  qty_text: z.string().optional(),
  inputs: z.array(OptionInput).optional(),
});
/** An option that is a `use`: pinned like one, with its own quantity. */
const UseOption = z.strictObject({
  product: ProductId,
  state: State.optional(),
  qty: Amount,
  measured: Measured,
  select: Pin,
  bind: z.record(z.string(), Bind).optional(),
});
// Branch members use the Implementation's existing node and Lock namespace.
const InlineOption = z.strictObject({
  inline: z.array(Id),
  result: z.union([PortRef, z.strictObject({ absent: z.literal(true) }), z.strictObject({ after: Id })]),
  product: ProductId.optional(),
  state: State.optional(),
  qty: Amount.optional(),
});
const ChoiceOption = z.union([UseOption, PlainOption, InlineOption]);

const ChoiceNode = z.strictObject({
  ...common,
  kind: z.literal("choice"),
  default: z.string(),
  options: z.record(z.string(), ChoiceOption),
  prep: z.string().optional(),
});

const OpNode = z
  .strictObject({
    ...common,
    kind: z.literal("op"),
    technique: TechniqueId,
    actor: z.enum(["cook", "food", "appliance"]).optional(),
    place: Id.optional(),
    role: z.enum(["cook", "server", "guest"]).optional(),
    in: z.array(InItem).optional(),
    after: z.array(Id).optional(),
    control: z.array(ControlEdge).optional(),
    placements: z.array(Placement).min(1).optional(),
    uses: z.array(z.string()).optional(),
    settings: z.record(z.string(), z.string()).optional(),
    effects: z.record(z.string(), z.string()).optional(),

    text: z.string(),
    time: Time.optional(),
    storage: Storage.optional(),
    out: z.record(z.string(), z.looseObject({ product: ProductId.optional() })).optional(),
  })
  .refine((op) => (op.actor ?? "cook") === "cook" || !op.role, {
    message: "only human operations can require a performer role",
    path: ["role"],
  })
  .meta({
    if: { required: ["role"] },
    then: { properties: { actor: { const: "cook" } } },
  });

const DiscardNode = z.strictObject({
  ...common,
  kind: z.literal("discard"),
  in: z.array(InItem),
  frees: z.string().optional(),
});

const UseNode = z.strictObject({
  ...common,
  kind: z.literal("use"),
  product: ProductId,
  state: State.optional(),
  qty: QtyField,
  measured: Measured,
  select: Pin,
  bind: z.record(z.string(), Bind).optional(),
  /** Fixes choices inside the pinned recipe: path relative to it -> option. */
  choose: z.record(z.string(), z.string()).optional(),
  hold: Hold.optional(),
  /** Make the child in whole batches of this much (the source's "1 recipe; you'll use 100 g"): ceil(demand / step); what the parent doesn't draw is left over. */
  step: QtyStr.optional(),
});

export const Node = z.discriminatedUnion("kind", [InputNode, UseNode, ChoiceNode, OpNode, DiscardNode]);

const Param = z.strictObject({
  kind: z.enum(["state", "quantity", "scale"]),
  of: ProductStateRef.optional(),
  default: z.string(),
  measures: z.enum(["input", "output"]).optional(),
  /** Made only in whole multiples of this (one 9-inch pie); a parent's demand rounds up, and the surplus is reported. */
  step: QtyStr.optional(),
});

const Output = z.strictObject({
  from: z.string(),
  vessel: z.string().optional(),
  yield: Loose.optional(),
  loss: Loose.optional(),
  storage: Storage.optional(),
  /** Overrides the Product's facts for what this recipe makes (density depends on yield). */
  conversions: z.array(Conversion).optional(),
  provenance: Provenance.optional(),
});

const EquipmentCount = z
  .string()
  .refine((s) => parsePer(s) !== undefined || isCanonicalQuantity(s), {
    message: "equipment count must be a quantity or 'n per {unit}'",
  })
  .meta({ pattern: EQUIPMENT_COUNT_PATTERN });

export const Implementation = z
  .strictObject({
    id: Id,
    name: z.string().optional(),
    maturity: MaturityLevel.optional(),
    raw_ingredients: z.array(z.string().min(1)).optional(),
    produces: z
      .array(z.strictObject({ port: z.string(), product: ProductId, state: State.optional(), qty: Amount.optional() }))
      .min(1),
    params: z.record(z.string(), Param),
    applies: z.record(z.string(), z.strictObject({ min: QtyStr.optional(), max: QtyStr.optional() })).optional(),
    tags: z.array(z.string()).optional(),
    provenance: Provenance.optional(),
    notes: z.array(z.string()).optional(),
    equipment: z
      .record(
        z.string(),
        z.looseObject({
          count: EquipmentCount.optional(),
          type: EquipmentTypeId.optional(),
          choice: z
            .array(z.looseObject({ type: EquipmentTypeId }))
            .min(1)
            .optional(),
        }),
      )
      .optional(),
    nodes: z.array(Node),
    outputs: z.record(z.string(), Output),
  })
  .superRefine((impl, ctx) => {
    if (impl.maturity !== "L0") return;
    if (!impl.raw_ingredients?.length || impl.raw_ingredients.some((line) => !line.trim())) {
      ctx.addIssue({
        code: "custom",
        path: ["raw_ingredients"],
        message: "L0 requires non-empty unparsed ingredient lines",
      });
    }
    const orderedRawSteps = impl.nodes.every(
      (node, index) =>
        node.kind === "op" &&
        !node.in?.length &&
        (index === 0 ? !node.after?.length : node.after?.length === 1 && node.after[0] === impl.nodes[index - 1]?.id),
    );
    if (!impl.nodes.length || !orderedRawSteps) {
      ctx.addIssue({
        code: "custom",
        path: ["nodes"],
        message: "L0 requires an ordered chain of op nodes without structured inputs",
      });
    }
  });

/** Who saved a Version, when (UTC), and why; all of it is hashed. */
const VersionMeta = z.strictObject({
  author: z.string().min(1).optional(),
  created: z.iso.datetime({ precision: 0 }).optional(),
  message: z.string().min(1).optional(),
});

const distinct = (ids: readonly string[]) => new Set(ids).size === ids.length;
const Ids = z.array(Id).min(1).refine(distinct, "ids repeat");
const OneId = z.array(Id).length(1);

/** How a refactor moved or minted node ids since `parents[0]` (domain model › Change requests › Lineage). */
export const LineageRecord = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("extract"), from: Ids, to: OneId, child: Id }),
  z.strictObject({ kind: z.literal("inline"), from: OneId, to: Ids, child: Id, renamed: z.record(Id, Id).optional() }),
  z
    .strictObject({ kind: z.literal("split"), from: OneId, to: z.array(Id).min(2).refine(distinct, "ids repeat") })
    .refine((r) => r.to[0] === r.from[0], { message: "a split's first `to` is its `from`", path: ["to"] }),
  z
    .strictObject({ kind: z.literal("merge"), from: z.array(Id).min(2).refine(distinct, "ids repeat"), to: OneId })
    .refine((r) => r.from.includes(r.to[0] ?? ""), { message: "a merge keeps one of its `from` ids", path: ["to"] }),
]);

const VersionMembers = z.strictObject({
  format: Format,
  implementation: Implementation,
  /** None for the first Version, one for an edit, two for a merge (the branch merged into comes first). */
  parents: z
    .array(ContentId)
    .max(2)
    .refine((p) => new Set(p).size === p.length, { message: "duplicate parent" }),
  /** The Lock: each recipe-pinned `use` ("node") and choice option ("choice:option") -> the Version it resolves to. */
  lock: z.record(z.string(), ContentId),
  meta: VersionMeta.optional(),
  lineage: z.array(LineageRecord).optional(),
});

/** An immutable, content-addressed recipe in the history graph (domain model › Version). */
export const Version = VersionMembers.superRefine((v, ctx) => {
  if (v.lineage?.length && !v.parents.length)
    ctx.addIssue({ code: "custom", path: ["lineage"], message: "lineage needs a parent to describe a change from" });
});

/** A mutable branch: a name pointing at a Version. Never hashed. */
export const Ref = z.strictObject({
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/, "ref names are lowercase ids joined by /"),
  target: ContentId,
  /** The branch's display counter ("v12"). */
  seq: z.int().min(1).optional(),
});

export const Product = z.strictObject({
  id: ProductId,
  slug: ReferenceSlug,
  name: z.string(),
  base: ProductId.optional(),
  /** Subtype of these Products: a use of a parent Product may pin a recipe or purchase of the subtype. */
  is_a: z.array(ProductId).optional(),
  aliases: z.array(ReferenceAlias).optional(),
  state: z
    .record(
      z.string(),
      z.strictObject({
        values: z.array(z.string()),
        doc: z.string().optional(),
        /** Values in order, each reached on the way to the next (soft peaks before stiff), so one batch can be split along the way. */
        progressive: z.boolean().optional(),
      }),
    )
    .optional(),
  conversions: z.array(Conversion).optional(),
  /** Scaled inputs in this unit round to a whole multiple of it ("1 {egg}"); inherited through `is_a`. */
  round_to: QtyStr.optional(),
  /** Allergens of the bought form; a made Product's allergens come from its expanded leaves. */
  allergens: z.array(Id).optional(),
  /** Units a shopper buys it in (sticks, pounds); the shopping list picks the biggest that wastes at most one of the smallest. */
  purchase_units: z
    .array(
      z
        .string()
        .refine((u) => unitDef(u) !== undefined || isNamedUnit(u), { message: "unknown unit" })
        .meta({ pattern: UNIT_PATTERN }),
    )
    .optional(),
  storage: Storage.optional(),
  provenance: Provenance.optional(),
});

export const Bundle = z.strictObject({
  format: Format,
  fixture: Loose.optional(),
  sources: z.array(Loose).optional(),
  products: z.array(Product).optional(),
  implementations: z.array(Implementation),
  expect: Loose.optional(),
});

/** How many ops one item serves at once: 1 (a pot), racks (an oven), or no limit (the fridge). */
const Holds = z.union([z.int().min(1), z.literal("unlimited")]);

/** Reference data (CC0): a kind of equipment that recipes' slots name and households own. */
export const EquipmentType = z.strictObject({
  id: EquipmentTypeId,
  slug: ReferenceSlug,
  name: z.string(),
  /** Alternate lookup names ("mixing-bowl" for "bowl"). */
  aliases: z.array(ReferenceSlug).optional(),
  /** Types it can stand in for (a Dutch oven for a pot). */
  satisfies: z.array(EquipmentTypeId).optional(),
  /** Used up (foil, twine): never a scheduling resource. */
  consumable: z.literal(true).optional(),
  /** Default 1. */
  holds: Holds.optional(),
  /** Holds food between steps (a bowl, a pan): a scheduling resource until the next step takes over. */
  vessel: z.literal(true).optional(),
  /** Safe to leave running while the cook is away (domain model › Equipment state › Unattended). */
  unattended: z.boolean(),
  preheat: QtyStr.optional(),
  /** Time to wash it between uses; absent if it isn't washed between uses. */
  clean: QtyStr.optional(),
  note: z.string().optional(),
});

export const EquipmentTypes = z.strictObject({
  format: Format,
  provenance: Provenance.optional(),
  equipment_types: z.array(EquipmentType),
});

/** A storage condition and the steps into and out of it that an entry inherits when it writes none. */
const StorageCondition = z.strictObject({
  id: Id,
  name: z.string(),
  /** Other words recipes write for it ("refrigerator" for "fridge"). */
  aliases: z.array(z.string()).optional(),
  enter: StorageStep.optional(),
  exit: StorageStep.optional(),
  provenance: Provenance.optional(),
  note: z.string().optional(),
});

/** Reference data (CC0): the storage-condition lexicon. */
export const StorageConditions = z.strictObject({
  format: Format,
  provenance: Provenance.optional(),
  storage_conditions: z.array(StorageCondition),
});

/** What a household owns of one type. Attributes are free-form, as on recipe slots (size, volume, surface). */
export const EquipmentItem = z.strictObject({
  type: EquipmentTypeId,
  count: z.int().min(1).optional(),
  holds: Holds.optional(),
  /** The household's override of the type's default. */
  unattended: z.boolean().optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  note: z.string().optional(),
});

/** A kitchen's equipment: a kitchen-profile template or a household's inventory; a Cook binds it resolved. */
export const EquipmentSnapshot = z.strictObject({
  format: Format,
  id: Id,
  name: z.string(),
  provenance: Provenance.optional(),
  items: z.array(EquipmentItem),
});

export type Node = z.infer<typeof Node>;
export type InItem = z.infer<typeof InItem>;
export type Interjection = z.infer<typeof Interjection>;
export type Placement = z.infer<typeof Placement>;
export type ControlEdge = z.infer<typeof ControlEdge>;
export type Implementation = z.infer<typeof Implementation>;
export type MaturityLevel = z.infer<typeof MaturityLevel>;
export type Product = z.infer<typeof Product>;
export type Version = z.infer<typeof Version>;
export type LineageRecord = z.infer<typeof LineageRecord>;
export type Ref = z.infer<typeof Ref>;
export type Bundle = z.infer<typeof Bundle>;
export type OpNode = z.infer<typeof OpNode>;
export type UseNode = z.infer<typeof UseNode>;
export type Pin = z.infer<typeof Pin>;
export type InputNode = z.infer<typeof InputNode>;
export type ChoiceNode = z.infer<typeof ChoiceNode>;
export type ChoiceOption = z.infer<typeof ChoiceOption>;
export type UseOption = z.infer<typeof UseOption>;
export type StorageEntry = z.infer<typeof StorageEntry>;
export type StorageCondition = z.infer<typeof StorageCondition>;
export type EquipmentType = z.infer<typeof EquipmentType>;
export type EquipmentTypes = z.infer<typeof EquipmentTypes>;
export type EquipmentItem = z.infer<typeof EquipmentItem>;
export type EquipmentSnapshot = z.infer<typeof EquipmentSnapshot>;
