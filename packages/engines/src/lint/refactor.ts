import {
  type Implementation,
  type InItem,
  type Node,
  type OpNode,
  type Product,
  type UseNode,
  FORMAT,
  implementationId,
} from "@honestonions/recipe-schema";
import {
  type Library,
  inlineWithLineage,
  isA,
  madeStorage,
  nodeOfRef,
  parseCondition,
  portFor,
  productName,
  refOf,
} from "../core/index.ts";

/**
 * A possible refactor for the author to review. Only an inline preview has a patch.
 * The split itself still needs the author's choice of steps.
 * @experimental
 */
export interface RefactorSuggestion {
  readonly rule: "hidden-sub-recipe" | "hidden-byproduct" | "child-input-narrowing" | "refactor-inline-split";
  readonly at: string;
  readonly product: string;
  readonly technique?: string;
  readonly postcondition?: string;
  readonly suggest: string;
  readonly patch?: ReturnType<typeof inlineWithLineage>;
}

type PrepLexicon = {
  readonly techniques: ReadonlyMap<
    string,
    { readonly slug?: string; readonly postconditions?: readonly string[] | undefined }
  >;
};

/** A choice's shared prep applies only when every option is a plain input of the same Product. */
function prepProduct(node: Extract<Node, { kind: "input" | "choice" }>): string | undefined {
  if (node.kind === "input") return node.utility ? undefined : node.product;
  const options = Object.values(node.options);
  const product = options[0]?.product;
  return options.every((o) => !("select" in o) && !("inline" in o) && !o.inputs && o.product === product)
    ? product
    : undefined;
}

type Ingredient = Extract<Node, { kind: "input" | "choice" }>;
type Verbs = ReadonlyMap<string, string | undefined>;

/** Match only a single preparation, preserving the cook's qualifier and amount note. */
function preparation(n: Ingredient, product: Product, verbs: Verbs): string | undefined {
  if (n.prep) {
    const prep = n.prep
      .trim()
      .toLowerCase()
      .replace(/ \((?:about )?\d[^()]*\)$/, "");
    return /^(?:(?:thinly|thickly|finely|roughly|coarsely) )?([a-z-]+)(?: fine| coarse)?$/.exec(prep)?.[1];
  }
  if (n.kind !== "input") return;
  const declared = new Map(Object.entries(product.state ?? {}));
  const matches = Object.entries(n.state ?? {}).flatMap(([key, value]) =>
    typeof value === "string" && declared.get(key)?.values.includes(value) && verbs.has(value) ? [value] : [],
  );
  return matches.length === 1 ? matches[0] : undefined;
}

type Hint = Pick<RefactorSuggestion, "rule" | "suggest"> & { postcondition: string };

/** English preparation idioms. These identify candidates, never new Product identities or pins. */
function ingredientHint(
  n: Ingredient,
  product: Product,
  consumers: OpNode[],
  lexicon: PrepLexicon,
  verbs: Verbs,
): Hint | undefined {
  const { name } = product;
  const prep = n.prep?.trim().toLowerCase();
  const extraction = (postcondition: string, suggest: string): Hint => ({
    rule: "hidden-sub-recipe",
    postcondition,
    suggest,
  });
  const byproduct = (saved: string): Hint => {
    return {
      rule: "hidden-byproduct",
      postcondition: "set aside",
      suggest: `Consider setting aside the ${saved} of the ${name} as a byproduct output.`,
    };
  };
  const zest = () => {
    return extraction(
      "zested",
      `Extract the zest of the ${name}. Keep the zested ${name} as a byproduct or discard it explicitly.`,
    );
  };
  // A preparation written as its own step can still be a reusable recipe.
  // Restrict these hints to one unconditional operation on the whole input.
  const [step] = consumers;
  const [draw] = step?.in ?? [];
  if (
    !prep &&
    consumers.length === 1 &&
    step &&
    step.in?.length === 1 &&
    draw &&
    wholeRef(draw) === n.id &&
    Object.keys(step.out ?? {}).length < 2
  ) {
    const text = step.text.toLowerCase();
    if (step.technique === verbs.get("trimmed")) {
      const saved = /(?:^|[.] )(?:keep|save|reserve) (?:the )?([a-z -]+) for another use\.?$/.exec(text)?.[1];
      if (saved) return byproduct(saved);
    }
    if (step.technique === verbs.get("zested")) {
      if (/\bjuice\b/.test(text) && verbs.get("juiced"))
        return extraction("zested", `Consider separate zest and juice outputs for the ${name}.`);
      if (/\bonly the zest\b/.test(text)) return zest();
    }
    if (step.technique === verbs.get("toasted")) return extraction("toasted", `Consider a use of ${name}, toasted.`);
    if (step.technique === verbs.get("sliced") && /^thinly slice\b/.test(text))
      return extraction("sliced", `Consider a use of ${name}, thinly sliced.`);
    if (step.technique === verbs.get("chopped") && /^chop \{[\w-]+\} fine\./.test(text))
      return extraction("chopped", `Consider a use of ${name}, chopped fine.`);
  }
  if (prep) {
    const saved = /^[a-z -]+ only; (?:keep|save|reserve) (?:the )?([a-z -]+) for another use\.?$/.exec(prep)?.[1];
    if (saved && !consumers.some((op) => Object.keys(op.out ?? {}).length > 1)) return byproduct(saved);
    if (/^(?:dry-)?brined overnight$/.test(prep))
      return extraction("brined", `Consider a use of ${name}, ${prep}. Record the make-ahead window for the cook.`);
    if (prep === "zest only") return zest();
    if (
      /^(?:[\d/ ]+ (?:tsp|tbsp|cups?) )?(?:grated )?zest and (?:[\d/ ]+ (?:tsp|tbsp|cups?) )?juice$/.test(prep) &&
      verbs.get("juiced")
    )
      return extraction("zested", `Consider separate zest and juice outputs for the ${name} (${n.prep}).`);
  }
  const result = preparation(n, product, verbs);
  const technique = result && verbs.get(result);
  if (result && technique)
    return extraction(
      result,
      `Consider a use of ${name}, ${n.prep || result} (Technique ${lexicon.techniques.get(technique)?.slug ?? technique}).`,
    );
  if (n.prep || n.kind !== "input") return;
  if (name === "egg yolk" || name === "egg white") {
    const other = name === "egg yolk" ? "egg white" : "egg yolk";
    return extraction(
      "separated",
      `Consider a use of ${name}. Separate the eggs and account for the ${other} byproduct.`,
    );
  }
  if (/ syrup \(\d+:\d+\)$/i.test(name))
    return extraction("dissolved", `Consider extracting ${name}. Confirm the sugar and water ratio with the author.`);
  if (
    /\b(?:grease|drippings)$/.test(name) &&
    /^(?:the )?fat (?:left (?:in the pan )?after cooking|rendered from) /i.test(n.note ?? "")
  )
    return extraction("fat rendered", `Could another recipe supply the rendered fat for ${name}?`);
}

/** An unqualified object draw and its string shorthand both take the whole ingredient. */
function wholeRef(item: InItem): string | undefined {
  if (typeof item !== "string" && (item.qty !== undefined || item.as_needed || item.requires || item.interject)) return;
  return refOf(item);
}

/** A pinned mixture of powder and water, never the reverse substitution. */
function inlineSplit(
  impl: Implementation,
  n: UseNode,
  child: Implementation,
  lib: Library,
  lexicon: PrepLexicon,
): RefactorSuggestion | undefined {
  if (
    n.bind ||
    n.choose ||
    n.hold ||
    n.step ||
    n.state ||
    n.measured !== "after" ||
    child.produces.length !== 1 ||
    child.nodes.length !== 3
  )
    return;
  const [output] = child.produces;
  const inputs = child.nodes.filter((x) => x.kind === "input");
  const powder = inputs.find((x) => /\bpowder$/i.test(productName(lib, x.product)));
  const water = inputs.find((x) => productName(lib, x.product) === "water");
  const mix = child.nodes.find((x) => x.kind === "op");
  const draws = mix?.in?.map(wholeRef);
  if (
    !powder ||
    !water ||
    inputs.some((x) => x.open || x.prep || !x.qty) ||
    !mix ||
    draws?.length !== 2 ||
    !draws.includes(powder.id) ||
    !draws.includes(water.id) ||
    !output ||
    child.outputs[output.port]?.from !== mix.id
  )
    return;
  const postcondition = "combined";
  if (!lexicon.techniques.get(mix.technique)?.postconditions?.includes(postcondition)) return;
  const hint: RefactorSuggestion = {
    rule: "refactor-inline-split",
    at: `${impl.id}/${n.id}`,
    product: n.product,
    technique: mix.technique,
    postcondition,
    suggest: `Consider inlining ${child.id}. Could the ${productName(lib, powder.product)} go with the dry ingredients and the water with the wet?`,
  };
  try {
    const patch = inlineWithLineage(impl, n.id, lib);
    // Keep the automatic preview conservative: leave any template edits or
    // interactions with parent state for an explicit inline by the author.
    for (const [key, param] of Object.entries(impl.params)) {
      if (param.kind === "state" && mix.text.includes("{" + key + "}")) return hint;
    }
    for (const record of patch.lineage) {
      if (record.kind !== "inline") continue;
      const changed = [...record.from, ...record.to];
      if (impl.nodes.some((step) => step.kind === "op" && changed.some((id) => step.text.includes(`{${id}}`))))
        return hint;
      if (Object.keys(record.renamed ?? {}).some((id) => mix.text.includes(`{${id}}`))) return hint;
    }
    return { ...hint, patch };
  } catch {
    // The canonical inliner refuses e.g. incomparable units. Do not invent a scale or a replacement.
    return hint;
  }
}

/** An explicit source qualification can narrow a child's broader ingredient without a declared subtype. */
function narrowing(n: UseNode, child: Implementation, lib: Library): string | undefined {
  if (!n.note || n.bind) return;
  const specific = lib.productsByName.get(n.note);
  const source = /^source: [\d/ ]+ (?:cups?|ml|l) ([a-z-]+ milk) \((sweetened|unsweetened)[,)]/i.exec(n.note);
  for (const input of child.nodes) {
    if (input.kind !== "input" || input.utility || input.state || input.prep) continue;
    const broad = productName(lib, input.product);
    if (
      source &&
      broad === "nut milk" &&
      /^(?:almond|cashew|hazelnut|macadamia|pistachio|walnut) milk$/i.test(source[1] ?? "")
    )
      return `The source specifies ${source[1]} (${source[2]}). ${child.id} calls for ${broad}. Check the sweetener before narrowing that input.`;
    if (specific && specific.id !== input.product && isA(lib, specific.id, input.product))
      return `The parent names ${specific.name} and ${child.id} calls for ${broad}. Consider narrowing that input.`;
  }
}

/** Follow only food edges, never control or ordering edges. */
function upstreamInputs(start: OpNode, nodes: ReadonlyMap<string, Node>): Node[] {
  const seen = new Set<Node>([start]);
  for (const node of seen) {
    if (node.kind !== "op") continue;
    for (const item of node.in ?? []) {
      const source = nodes.get(nodeOfRef(refOf(item)));
      if (source) seen.add(source);
    }
  }
  seen.delete(start);
  return [...seen];
}

/** Suggest a skim only for a cold stock that still has a plausible source of fat. */
function stockHints(
  impl: Implementation,
  op: OpNode,
  lib: Library,
  nodes: ReadonlyMap<string, Node>,
  consumers: ReadonlyMap<string, OpNode[]>,
  verbs: Verbs,
): RefactorSuggestion[] {
  const technique = verbs.get("skimmed");
  if (
    !technique ||
    op.technique !== verbs.get("strained") ||
    Object.entries(op.out ?? {}).some(
      ([port, value]) =>
        /^(fat|grease|schmaltz)$/.test(port) || (value.product && /\bfat$/.test(productName(lib, value.product))),
    )
  )
    return [];
  const upstream = upstreamInputs(op, nodes);
  const isSkim = (n: Node) => n.kind === "op" && n.technique === technique;
  if (
    upstream.some(isSkim) ||
    !upstream.some(
      (n) => n.kind === "input" && /\b(?:oil|fat|butter|lard|bones|whole chicken)$/.test(productName(lib, n.product)),
    )
  )
    return [];
  const hints: RefactorSuggestion[] = [];
  for (const { port, product } of impl.produces) {
    const out = impl.outputs[port];
    if (
      !out ||
      nodeOfRef(out.from) !== op.id ||
      consumers.get(out.from)?.some(isSkim) ||
      !madeStorage(out.storage)?.some((s) => parseCondition(s.condition).place === "fridge")
    )
      continue;
    const name = lib.products.get(product)?.name;
    if (!name || !/\bstock$/i.test(name)) continue;
    hints.push({
      rule: "hidden-byproduct",
      at: `${impl.id}/${out.from}`,
      product,
      technique,
      postcondition: "skimmed",
      suggest: `If the chilled ${name} forms a cap, consider skimming the fat into a byproduct port.`,
    });
  }
  return hints;
}

/**
 * Opt-in extraction and byproduct hints in node order. They never change a pin or fail fixture checks.
 * @experimental
 */
export function refactorSuggestions(impl: Implementation, lib: Library, lexicon: PrepLexicon): RefactorSuggestion[] {
  // A shared postcondition cannot identify a Technique. Never break ties by lexicon order.
  const verbs = new Map<string, string | undefined>();
  for (const [id, technique] of lexicon.techniques) {
    for (const result of technique.postconditions ?? []) verbs.set(result, verbs.has(result) ? undefined : id);
  }

  const found: RefactorSuggestion[] = [];
  const nodes = new Map(impl.nodes.map((n) => [n.id, n]));
  const consumers = new Map<string, OpNode[]>();
  for (const n of impl.nodes)
    if (n.kind === "op")
      for (const item of n.in ?? []) {
        const id = refOf(item);
        const list = consumers.get(id) ?? [];
        list.push(n);
        consumers.set(id, list);
      }
  for (const n of impl.nodes) {
    const at = `${impl.id}/${n.id}`;
    if (n.kind === "use" && "implementation" in n.select) {
      const child = lib.implementations.get(n.select.implementation);
      if (!child || child.id === impl.id || !lib.products.has(n.product) || !portFor(lib, child, n.product)) continue;
      if (n.select.version && implementationId(lib.formats.get(child.id) ?? FORMAT, child) !== n.select.version)
        continue;
      const suggest = narrowing(n, child, lib);
      if (suggest) found.push({ rule: "child-input-narrowing", product: n.product, at, suggest });
      const split = inlineSplit(impl, n, child, lib, lexicon);
      if (split) found.push(split);
    }
    if (n.kind === "op") {
      found.push(...stockHints(impl, n, lib, nodes, consumers, verbs));
      // A fitted dough, lined and baked without filling. A rim finish may still differ.
      const technique = verbs.get("crust set");
      if (n.technique === verbs.get("fitted") && technique) {
        const dough = upstreamInputs(n, nodes).find(
          (x) => (x.kind === "input" || x.kind === "use") && /\bdough$/.test(productName(lib, x.product)),
        );
        const next = (id: string, result: string) => consumers.get(id)?.find((x) => x.technique === verbs.get(result));
        const brushed = consumers.get(n.id)?.find((op) => lexicon.techniques.get(op.technique)?.slug === "brush");
        const line = next(n.id, "lined") ?? (brushed && next(brushed.id, "lined"));
        if (dough && "product" in dough && line && line.in?.length === 1 && next(line.id, "baked")?.in?.length === 1)
          found.push({
            rule: "hidden-sub-recipe",
            at,
            product: dough.product,
            technique,
            postcondition: "crust set",
            suggest: "Consider extracting a blind-baked shell. Keep any rim finish as an open input.",
          });
      }
    }
    if (n.kind !== "input" && n.kind !== "choice") continue;
    const id = prepProduct(n);
    const product = id && lib.products.get(id);
    if (!product) continue;
    const uses = consumers.get(n.id) ?? [];
    const hint = ingredientHint(n, product, uses, lexicon, verbs);
    if (hint) {
      const technique = verbs.get(hint.postcondition);
      if (technique) found.push({ ...hint, at, product: product.id, technique });
    }
    const bloom = verbs.get("hydrated");
    if (
      !hint &&
      !n.prep &&
      bloom &&
      /\bgelatin$/.test(product.name) &&
      uses.some((op) => {
        if (lexicon.techniques.get(op.technique)?.slug !== "sprinkle" || op.in?.length !== 2) return false;
        const [first, second] = op.in.map(wholeRef);
        if (!first || second !== n.id) return false;
        const target = nodes.get(first);
        if (target?.kind !== "choice") return false;
        const options = Object.values(target.options);
        return (
          options.every((o) => "select" in o && /\bstock$/.test(productName(lib, o.product))) &&
          options.some((o) => "select" in o && "buy" in o.select) &&
          options.some((o) => "select" in o && "implementation" in o.select)
        );
      })
    )
      found.push({
        rule: "hidden-sub-recipe",
        at,
        product: product.id,
        technique: bloom,
        postcondition: "hydrated",
        suggest:
          "Consider extracting the bloom of gelatin in bought stock. Check whether the homemade option needs it.",
      });
  }
  return found;
}
