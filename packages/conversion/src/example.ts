// The worked example the prompts show: our own recipe, not anyone's prose. A test keeps it valid.
import type { ConversionSource } from "./source.ts";

export const EXAMPLE_SOURCE: ConversionSource = {
  id: "garlic-toast",
  title: "Garlic toast",
  ingredients: ["2 slices day-old bread", "1 tablespoon butter, softened", "1 clove garlic, minced"],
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
          prep: "day-old",
          provenance: { spans: ["src-garlic-toast ingredient 1"] },
        },
        {
          id: "butter",
          kind: "input",
          product: "butter-unsalted",
          qty: "1 [tbs_us]",
          provenance: { spans: ["src-garlic-toast ingredient 2"] },
        },
        {
          id: "garlic",
          kind: "input",
          product: "garlic",
          qty: "1 {clove}",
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
          in: ["soften", "mince"],
          uses: ["bowl"],
          text: "Mix {soften} and {mince}.",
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
          settings: { oven: "400 [degF]" },
          text: "Bake until golden.",
          time: { attention: "passive", duration: "5-7 min", endpoint: { sensory: "golden" } },
          provenance: { spans: ["src-garlic-toast step 2"] },
        },
        // Work that only an ingredient line asks for: it cites the line.
        {
          id: "soften",
          kind: "op",
          technique: "soften",
          in: ["butter"],
          text: "Leave {butter} out until soft.",
          time: { attention: "passive", duration: "30-60 min" },
          provenance: { spans: ["src-garlic-toast ingredient 2"] },
        },
        {
          id: "mince",
          kind: "op",
          technique: "mince",
          in: ["garlic"],
          text: "Mince {garlic}.",
          time: { attention: "active", duration: "1 min" },
          provenance: { spans: ["src-garlic-toast ingredient 3"] },
        },
      ],
      outputs: { out: { from: "bake" } },
    },
  ],
};
