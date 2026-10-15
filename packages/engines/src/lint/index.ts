import type { Implementation } from "@honestonions/recipe-schema";

export interface MaturitySuggestion {
  readonly rule: "maturity-l1" | "maturity-l2";
  readonly at: string;
  readonly suggest: string;
}

export function maturitySuggestions(impl: Implementation): MaturitySuggestion[] {
  if (impl.maturity !== "L0") return [];
  const ingredientCount = impl.raw_ingredients?.length ?? 0;
  return [
    {
      rule: "maturity-l1",
      at: impl.id,
      suggest: `Parse the ${ingredientCount} raw ingredient lines into quantities, units, and resolved Products.`,
    },
    {
      rule: "maturity-l2",
      at: impl.id,
      suggest: "Add ingredient-to-operation edges, time models, and equipment.",
    },
  ];
}
