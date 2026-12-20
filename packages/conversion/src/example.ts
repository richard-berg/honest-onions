// The worked example the prompts show: our own recipe, not anyone's prose. A test keeps it valid.
import type { ConversionSource } from "./source.ts";

export const EXAMPLE_SOURCE: ConversionSource = {
  id: "garlic-toast",
  title: "Garlic toast",
  ingredients: ["2 slices bread", "1 tablespoon butter, softened", "1 clove garlic, minced"],
  steps: [
    "Heat the oven to 400 F.",
    "Mix the butter and garlic, spread on the bread, and bake until golden, 5 to 7 minutes.",
  ],
};

export const EXAMPLE_BUNDLE = {
  products: [
    { id: "bread", name: "bread" },
    { id: "butter-unsalted", name: "unsalted butter" },
    { id: "garlic", name: "garlic" },
    { id: "garlic-toast", name: "garlic toast" },
  ],
  implementations: [
    {
      id: "garlic-toast",
      name: "Garlic toast",
      produces: [{ port: "out", product: "garlic-toast", qty: "2 {slice}" }],
      params: { slices: { kind: "scale", default: "2 {slice}" } },
      equipment: {
        oven: { type: "oven" },
        bowl: { type: "mixing-bowl", size: "small" },
        sheet: { type: "sheet-pan" },
      },
      nodes: [
        {
          id: "bread",
          kind: "input",
          product: "bread",
          qty: "2 {slice}",
          provenance: { spans: ["src-garlic-toast ingredient 1"] },
        },
        {
          id: "butter",
          kind: "input",
          product: "butter-unsalted",
          qty: "1 [tbs_us]",
          prep: "softened",
          provenance: { spans: ["src-garlic-toast ingredient 2"] },
        },
        {
          id: "garlic",
          kind: "input",
          product: "garlic",
          qty: "1 {clove}",
          prep: "minced",
          provenance: { spans: ["src-garlic-toast ingredient 3"] },
        },
        {
          id: "preheat",
          kind: "op",
          technique: "preheat",
          uses: ["oven"],
          settings: { oven: "400 [degF]" },
          text: "Heat the oven.",
          time: { attention: "passive", duration: "10-15 min" },
          provenance: { spans: ["src-garlic-toast step 1"] },
        },
        {
          id: "mix",
          kind: "op",
          technique: "mix",
          in: ["butter", "garlic"],
          uses: ["bowl"],
          text: "Mix {butter} and {garlic}.",
          time: { attention: "active", duration: "1-2 min" },
          provenance: { spans: ["src-garlic-toast step 2"] },
        },
        {
          id: "spread",
          kind: "op",
          technique: "spread",
          in: ["bread", "mix"],
          uses: ["sheet"],
          text: "Spread the butter on {bread}, on the sheet pan.",
          time: { attention: "active", duration: "1-2 min" },
          provenance: { spans: ["src-garlic-toast step 2"] },
        },
        {
          id: "bake",
          kind: "op",
          technique: "bake",
          in: ["spread"],
          after: ["preheat"],
          uses: ["sheet", "oven"],
          text: "Bake until golden.",
          time: { attention: "passive", duration: "5-7 min", endpoint: { sensory: "golden" } },
          provenance: { spans: ["src-garlic-toast step 2"] },
        },
      ],
      outputs: { out: { from: "bake" } },
    },
  ],
};
