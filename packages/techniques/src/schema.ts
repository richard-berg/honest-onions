import { z } from "zod";
import {
  EquipmentTypeId,
  ReferenceAlias,
  ReferenceSlug,
  TechniqueId,
  isCanonicalQuantity,
  measureKey,
  parseQuantity,
} from "@honestonions/recipe-schema";

const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, "ids are lowercase [a-z0-9_-]");

const Duration = z
  .string()
  .refine((s) => isCanonicalQuantity(s) && parseQuantity(s).terms.every((t) => measureKey(t) === "time"), {
    message: "not a canonical duration",
  });

/** True when every item sorts strictly after the one before it, by code unit: sorted and unique. */
const ascending = (xs: readonly string[]) => xs.every((x, i) => i === 0 || (xs[i - 1] ?? "") < x);

/** A list that is a set: kept sorted, so that equal lexicons have equal content ids. */
const StringSet = z.array(z.string().min(1)).min(1).refine(ascending, { message: "must be sorted and unique" });

/** One cooking verb and the defaults an op takes from it when the recipe doesn't say. */
export const Technique = z
  .strictObject({
    id: TechniqueId,
    slug: ReferenceSlug,
    aliases: z.array(ReferenceSlug).min(1).refine(ascending, "must be sorted and unique").optional(),
    name: z.string().min(1),
    /** Parameter names, in the order the verb takes them: `baste(target, frequency)`. */
    slots: z.array(Id).min(1),
    attention: z.enum(["active", "passive", "intermittent"]),
    /** How duration depends on quantity: fixed, proportional, or in batches of the equipment's capacity. */
    duration_model: z.enum(["constant", "linear", "batched"]),
    /** For an intermittent step: how often to check, and how long each check takes. */
    polling: z.strictObject({ every: Duration, cost: Duration }).optional(),
    /** Never leave this unattended, whatever the equipment allows. */
    never_unattended: z.literal(true).optional(),
    /** Typical equipment, as EquipmentType ids. */
    equipment: z.array(EquipmentTypeId).min(1).refine(ascending, "must be sorted and unique").optional(),
    preconditions: StringSet.optional(),
    postconditions: StringSet.optional(),
    synonyms: z.array(ReferenceAlias).min(1).refine(ascending, "must be sorted and unique").optional(),
  })
  .refine((t) => t.attention !== "intermittent" || t.polling !== undefined, {
    message: "an intermittent technique needs polling defaults",
    path: ["polling"],
  });

/** The lexicon file. Entries are sorted by id, and no id, slug, alias or synonym names two entries. */
export const LexiconFile = z
  .strictObject({
    format: z.string(),
    provenance: z.strictObject({ status: z.literal("original"), note: z.string() }),
    techniques: z.array(Technique),
  })
  .superRefine((file, ctx) => {
    if (!ascending(file.techniques.map((t) => t.id)))
      ctx.addIssue({ code: "custom", path: ["techniques"], message: "entries must be sorted by id, without repeats" });
    const owner = new Map(file.techniques.map((t) => [t.id, t.id]));
    for (const t of file.techniques)
      for (const word of [t.slug, ...(t.aliases ?? []), ...(t.synonyms ?? [])]) {
        const other = owner.get(word);
        if (other !== undefined)
          ctx.addIssue({ code: "custom", path: ["techniques"], message: `"${word}" names ${other} and ${t.id}` });
        owner.set(word, t.id);
      }
  });

export type Technique = z.infer<typeof Technique>;
export type LexiconFile = z.infer<typeof LexiconFile>;
