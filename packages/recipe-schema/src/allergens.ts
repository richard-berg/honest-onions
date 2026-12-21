/**
 * The allergen ids a Product may carry (#118): the EU's 14 and the US's 9 (ours say `dairy` for
 * milk and `soy` for soybeans), plus `beef` and `pork`, which the fixtures already tag. `wheat` and
 * `gluten` are separate: a wheat allergy and celiac disease avoid different grains.
 */
export const ALLERGENS = [
  "beef",
  "celery",
  "crustacean",
  "dairy",
  "egg",
  "fish",
  "gluten",
  "lupin",
  "mollusk",
  "mustard",
  "peanut",
  "pork",
  "sesame",
  "soy",
  "sulfites",
  "tree-nut",
  "wheat",
] as const;

/** One of {@link ALLERGENS}. */
export type Allergen = (typeof ALLERGENS)[number];

const known: ReadonlySet<string> = new Set(ALLERGENS);

/** Whether `id` is in the fixed allergen vocabulary. */
export const isAllergen = (id: string): id is Allergen => known.has(id);
