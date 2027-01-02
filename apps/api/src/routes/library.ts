// The household's library: its recipes by ref, the Version each head points at, saving a new Version onto
// that head by compare-and-swap, a recipe's history along its first parents, a recipe's view at chosen
// params and choices, checking a draft Version without saving it, and searching its Products. Every read runs
// inside `withNamespace`, so a household sees only its own refs and objects.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import {
  choicePrompts,
  compareCodeUnits,
  expand,
  extractSubRecipe,
  graphIssues,
  inlineWithLineage,
  nodeOfRef,
  productName,
  slotTypes,
  unusableRecipe,
  type Expansion,
  type Library,
  type XNode,
} from "@honestonions/engines/core";
import { lintImplementation } from "@honestonions/engines/lint";
import { renderExpansion, renderImplementation, stepText } from "@honestonions/engines/render";
import { shoppingList } from "@honestonions/engines/scale";
import {
  CanonicalError,
  EquipmentTypeId,
  type Implementation,
  MaturityLevel,
  ProductId,
  ReferenceSlug,
  privateProductId,
  Ref,
  Version,
  ZERO,
  cmp,
  parseQuantity,
  quantityRatio,
  versionId,
} from "@honestonions/recipe-schema";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Context } from "hono";
import type { AppDeps, AppEnv } from "../context.ts";
import { prepareNutrition, RecipeNutrition } from "../nutrition.ts";
import { type CommitResult, commitVersions } from "../commit.ts";
import { containsInvalidJsonbText } from "../jsonb.ts";
import { compareCandidate } from "../fork-preview.ts";
import { getRef, getVersion, listRefs } from "../objects.ts";
import { problem, problemResponses, toValidationErrors } from "../problems.ts";
import { type LoadedRecipe, loadDraft, loadProducts, loadRecipe } from "../recipes.ts";
import { labels } from "../references.ts";

import { firstQueryValue, householdOf, invalidField, jsonOf, requireHousehold, type RouteResult } from "../request.ts";

/**
 * A Version as the document shows it: an opaque object, because a client only stores one and passes it back.
 * The handlers validate it with `Version` from recipe-schema.
 */
export const RecipeVersionSchema = z
  .record(z.string(), z.unknown())
  .openapi("RecipeVersion", { description: "One immutable recipe Version, as stored." });

const LibraryEntrySchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    seq: z.number().int(),
    title: z.string().openapi({ description: "The Implementation's name, or its id without one." }),
    maturity: MaturityLevel.nullable(),
    updatedAt: z.string().openapi({ description: "When the ref last moved, as an ISO string." }),
  })
  .openapi("LibraryEntry", { description: "One recipe the household holds." });

const LibrarySchema = z
  .object({ recipes: z.array(LibraryEntrySchema) })
  .openapi("Library", { description: "The household's recipes, ordered by ref." });

const RecipeSchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    seq: z.number().int(),
    updatedAt: z.string(),
    version: RecipeVersionSchema,
  })
  .openapi("Recipe", { description: "A recipe's head: its ref, the Version it names, and that Version itself." });

const SavedVersionSchema = z
  .object({ id: z.string(), seq: z.number().int() })
  .openapi("SavedVersion", { description: "A stored Version's content id and the ref's new seq." });

const RecipeHistorySchema = z
  .object({ versions: z.array(z.object({ id: z.string(), version: RecipeVersionSchema })) })
  .openapi("RecipeHistory", { description: "A recipe's Version chain from the head along `parents[0]`." });

export const ComparisonSchema = z.object({
  compatibility: z.object({
    compatibility: z.enum(["compatible", "breaking"]),
    reasons: z.array(z.object({ part: z.string(), at: z.string(), reason: z.string() })).readonly(),
  }),
  uses: z.array(
    z.object({
      path: z.string(),
      parentId: Ref.shape.target,
      product: z.string(),
      oldPort: z.string().optional(),
      newPort: z.string().optional(),
    }),
  ),
});
const CheckedDraftSchema = z
  .object({
    comparison: ComparisonSchema.optional(),
    issues: z.array(z.string()),
    productNames: z
      .record(ProductId, z.string())
      .openapi({ description: "Names for the draft’s inputs, uses and default choice options, keyed by Product ID." }),
    findings: z.array(
      z.object({
        rule: z.string(),
        severity: z.enum(["error", "warning"]),
        at: z.string().openapi({ description: "`impl/node` or `impl/node.port`, the form fixtures record." }),
        message: z.string(),
      }),
    ),
  })
  .openapi("CheckedDraft", {
    description: "A draft Version's library, lock, and expansion issues, and its recipe lint findings.",
  });

const ProductMatchSchema = z
  .object({ id: ProductId, slug: ReferenceSlug, name: z.string() })
  .openapi("ProductMatch", { description: "One of the household's Products." });

const ProductMatchesSchema = z
  .object({ products: z.array(ProductMatchSchema) })
  .openapi("ProductMatches", { description: "The household's Products that match a search, by name then id." });

export const RecipeViewSchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    title: z.string(),
    maturity: MaturityLevel.nullable(),
    params: z.array(
      z.object({
        name: z.string(),
        kind: z.enum(["state", "quantity", "scale"]),
        default: z.string().openapi({ description: "The recipe's default, as canonical text." }),
        value: z.string().openapi({ description: "The cook's value, else the default." }),
      }),
    ),
    choices: z.array(
      z.object({
        path: z.string(),
        options: z.array(z.string()),
        option: z.string(),
        by: z.enum(["parent", "cook", "preference", "default"]),
      }),
    ),
    card: z.string().openapi({ description: "The recipe as written, at any scale." }),
    expanded: z
      .string()
      .nullable()
      .openapi({ description: "The expansion at the chosen params and choices; null for an L0 recipe." }),
    equipment: z.array(z.array(EquipmentTypeId)).optional().openapi({
      description: "Distinct equipment requirements of the expanded steps. Each group lists alternatives for one slot.",
    }),
    nutrition: RecipeNutrition.optional(),

    shopping: z.array(
      z.object({
        product: ProductId,
        name: z.string(),
        totals: z.array(z.string()),
        unquantified: z
          .array(z.string())
          .openapi({ description: "The texts of amounts with no quantity, such as 'to taste'." }),
      }),
    ),
    issues: z.array(z.string()),
    graph: z
      .object({
        nodes: z.array(
          z.object({
            path: z.string(),
            kind: z.enum(["input", "choice", "op", "discard", "use"]),
            label: z.string().openapi({ description: "A step's words, a Product's name, an option key, or the path." }),
            group: z
              .object({ path: z.string(), name: z.string() })
              .nullable()
              .openapi({ description: "The sub-recipe the node belongs to, by its first path segment." }),
          }),
        ),
        edges: z.array(z.object({ from: z.string(), to: z.string() })),
      })
      .nullable()
      .openapi({ description: "The expansion's recipe graph; null for an L0 recipe." }),
  })
  .openapi("RecipeView", {
    description:
      "A recipe's head with its card, the expansion at the chosen params and choices, and the shopping list.",
  });

// The ref rule comes from the schema, so an invalid name is refused with a pointer to `/path/ref`.
const RefParams = z.object({ ref: Ref.shape.name });
const ObjectIdParams = z.object({ id: z.string() });

const listLibrary = createRoute({
  method: "get",
  path: "/api/v1/library",
  operationId: "listLibrary",
  tags: ["library"],
  summary: "The household's recipes",
  description: "Every recipe the household holds, by ref, with its title, maturity, and when it last moved.",
  responses: {
    200: {
      description: "The household's recipes, ordered by ref.",
      content: { "application/json": { schema: LibrarySchema } },
    },
    ...problemResponses,
  },
});

const getRecipe = createRoute({
  method: "get",
  path: "/api/v1/recipes/{ref}",
  operationId: "getRecipe",
  tags: ["library"],
  summary: "One recipe",
  description: "A recipe's head and the Version it names.",
  request: { params: RefParams },
  responses: {
    200: { description: "The recipe's head.", content: { "application/json": { schema: RecipeSchema } } },
    ...problemResponses,
  },
});

const getObject = createRoute({
  method: "get",
  path: "/api/v1/objects/{id}",
  operationId: "getObject",
  tags: ["library"],
  summary: "One stored Version",
  description: "A Version the household holds, by its content id.",
  request: { params: ObjectIdParams },
  responses: {
    200: { description: "The Version.", content: { "application/json": { schema: RecipeVersionSchema } } },
    ...problemResponses,
  },
});

const saveRecipeVersion = createRoute({
  method: "post",
  path: "/api/v1/recipes/{ref}/versions",
  operationId: "saveRecipeVersion",
  tags: ["library"],
  summary: "Save a new Version",
  description:
    "Stores the Version and moves its recipe's ref from `parents[0]` to it, so of two saves from one head exactly one wins.",
  request: {
    params: RefParams,
    body: { required: true, content: { "application/json": { schema: RecipeVersionSchema } } },
  },
  responses: {
    201: {
      description: "The stored Version and the ref's new seq.",
      content: { "application/json": { schema: SavedVersionSchema } },
    },
    ...problemResponses,
  },
});

const checkRecipeDraft = createRoute({
  method: "post",
  path: "/api/v1/recipes/{ref}/check",
  operationId: "checkRecipeDraft",
  tags: ["library"],
  summary: "Check a draft Version",
  description: "A draft Version's issues and recipe lint findings, without storing it or moving its recipe's ref.",
  request: {
    params: RefParams,
    body: { required: true, content: { "application/json": { schema: RecipeVersionSchema } } },
  },
  responses: {
    200: {
      description: "The draft's issues and recipe lint findings.",
      content: { "application/json": { schema: CheckedDraftSchema } },
    },
    ...problemResponses,
  },
});

const ExtractRecipeBodySchema = z
  .object({
    expected: z.string().openapi({ description: "The head's content id, so a stale head is refused." }),
    nodes: z.array(z.string()).min(1).openapi({ description: "The ids of the nodes to move, at least one." }),
    product: z.string().openapi({ description: "The name of the Product the new recipe makes." }),
  })
  .openapi("ExtractRecipeBody", { description: "Which steps to move into a new recipe, and what it makes." });

const InlineRecipeBodySchema = z
  .object({
    expected: z.string().openapi({ description: "The head's content id, so a stale head is refused." }),
    node: z.string().openapi({ description: "The id of the `use` to replace with the recipe it pins." }),
  })
  .openapi("InlineRecipeBody", { description: "Which sub-recipe to put in place of its `use`." });

const ExtractedRecipeSchema = z
  .object({
    ref: z.string().openapi({ description: "The new recipe's ref." }),
    id: z.string().openapi({ description: "The parent's new Version." }),
    seq: z.number().int().openapi({ description: "The parent ref's new seq." }),
  })
  .openapi("ExtractedRecipe", { description: "The new recipe and the new Version of the recipe it came from." });

const extractSubRecipeRoute = createRoute({
  method: "post",
  path: "/api/v1/recipes/{ref}/extract",
  operationId: "extractSubRecipe",
  tags: ["library"],
  summary: "Extract steps into a new recipe",
  description:
    "Moves the chosen nodes, and everything they depend on, into a new recipe's first Version, and saves a new Version of this recipe that uses it.",
  request: {
    params: RefParams,
    body: { required: true, content: { "application/json": { schema: ExtractRecipeBodySchema } } },
  },
  responses: {
    201: {
      description: "The new recipe and the parent's new Version.",
      content: { "application/json": { schema: ExtractedRecipeSchema } },
    },
    ...problemResponses,
  },
});

const inlineSubRecipeRoute = createRoute({
  method: "post",
  path: "/api/v1/recipes/{ref}/inline",
  operationId: "inlineSubRecipe",
  tags: ["library"],
  summary: "Inline a sub-recipe",
  description:
    "Replaces one `use` with the nodes of the recipe it pins, and saves a new Version of this recipe with them.",
  request: {
    params: RefParams,
    body: { required: true, content: { "application/json": { schema: InlineRecipeBodySchema } } },
  },
  responses: {
    201: {
      description: "The stored Version and the ref's new seq.",
      content: { "application/json": { schema: SavedVersionSchema } },
    },
    ...problemResponses,
  },
});

const ProductQuery = z.object({
  q: z.preprocess(firstQueryValue, z.string()).optional().openapi({
    description: "Text a Product's id, slug, name, or an alias contains, ignoring case; one letter matches many.",
  }),
});

const searchProducts = createRoute({
  method: "get",
  path: "/api/v1/products",
  operationId: "searchProducts",
  tags: ["library"],
  summary: "Search the household's Products",
  description:
    "The household's Products whose id, slug, name, or an alias contains `q`, ignoring case, by name then id, at most 20.",
  request: { query: ProductQuery },
  responses: {
    200: {
      description: "The Products whose id, slug, name, or an alias contains `q`.",
      content: { "application/json": { schema: ProductMatchesSchema } },
    },
    ...problemResponses,
  },
});

const ViewQuery = z.object({
  param: z
    .array(z.string())
    .optional()
    .openapi({ description: "A root param as `name=value`, repeated for each (`param=pies%3D2%20%7Bpie%7D`)." }),
  choose: z
    .array(z.string())
    .optional()
    .openapi({ description: "The cook's pick among a choice's options as `path=option`, repeated for each." }),
});

const viewRecipe = createRoute({
  method: "get",
  path: "/api/v1/recipes/{ref}/view",
  operationId: "viewRecipe",
  tags: ["library"],
  summary: "A recipe at chosen params and choices",
  description:
    "A recipe's head: the card as written, the expansion at the chosen params and choices, and the shopping list.",
  request: { params: RefParams, query: ViewQuery },
  responses: {
    200: {
      description: "The recipe's card, expansion, and shopping list.",
      content: { "application/json": { schema: RecipeViewSchema } },
    },
    ...problemResponses,
  },
});

const getRecipeHistory = createRoute({
  method: "get",
  path: "/api/v1/recipes/{ref}/history",
  operationId: "getRecipeHistory",
  tags: ["library"],
  summary: "A recipe's history",
  description: "The recipe's Version chain, newest first, from the head along `parents[0]` to the first Version.",
  request: { params: RefParams },
  responses: {
    200: {
      description: "The Version chain, newest first.",
      content: { "application/json": { schema: RecipeHistorySchema } },
    },
    ...problemResponses,
  },
});

/** A Product name's slug: marks dropped, lowercased, every run outside `a-z0-9` as `-`, edges trimmed. */
function productSlugOf(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Preserve the error order shared by recipe writes and checks. JSON decoding precedes ref validation. */
async function recipeInput(c: Context<AppEnv>, db: NodePgDatabase) {
  const householdId = await householdOf(c, db);
  if (typeof householdId !== "string") return householdId;
  const json = await jsonOf(c);
  if (json instanceof Response) return json;
  const params = RefParams.safeParse({ ref: c.req.param("ref") });
  if (!params.success) return problem(c, "validation-failed", { errors: toValidationErrors("param", params.error) });
  return { householdId, ref: params.data.ref, body: json.body };
}

/** Saving and checking a Version report just the first issue at each pointer. */
async function versionInput(c: Context<AppEnv>, db: NodePgDatabase) {
  const input = await recipeInput(c, db);
  if (input instanceof Response) return input;
  const parsed = Version.safeParse(input.body);
  if (!parsed.success) {
    const seen = new Set<string>();
    const errors = toValidationErrors("json", parsed.error).filter(({ pointer }) => {
      if (seen.has(pointer)) return false;
      seen.add(pointer);
      return true;
    });
    return problem(c, "validation-failed", { errors });
  }
  return { householdId: input.householdId, ref: input.ref, version: parsed.data };
}

/** Both extraction and inlining operate on the expected head, checked again at commit. */
async function refactorInput<T extends { expected: string }>(
  c: Context<AppEnv>,
  db: NodePgDatabase,
  schema: z.ZodType<T>,
) {
  const input = await recipeInput(c, db);
  if (input instanceof Response) return input;
  const parsed = schema.safeParse(input.body);
  if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });
  const ref = await getRef(db, input.householdId, input.ref);
  if (!ref) return problem(c, "not-found");
  if (ref.target !== parsed.data.expected) return problem(c, "conflict");
  return { householdId: input.householdId, ref, body: parsed.data };
}

/** Point canonical-form refusals at the submitted Version or the field used to build it. */
function checkedVersionId(c: Context<AppEnv>, version: Version, field?: string) {
  try {
    return versionId(version);
  } catch (error) {
    if (!(error instanceof CanonicalError)) throw error;
    return invalidField(c, field);
  }
}

/**
 * The problem response for a refused commit: a lost race is a conflict, and a refused Version is `invalid`,
 * pointing into the request's body when the client sent the Version.
 */
function refusedCommit(c: Context<AppEnv>, result: Exclude<CommitResult, { ok: true }>, sent: boolean) {
  if (result.reason === "conflict") return problem(c, "conflict");
  if (result.reason === "missing-object") return problem(c, "internal-error");
  if (!sent) return invalidField(c);
  const errors = result.refusals.map(({ path, code }) => ({ pointer: `/${path.join("/")}`, code }));
  return problem(c, "validation-failed", { errors });
}

/** Each successful recipe write moves its own ref first, even when it also creates a child ref. */
function firstSeq(saved: Extract<CommitResult, { ok: true }>): number {
  const [seq] = saved.seqs;
  if (seq === undefined) throw new Error("recipe commit returned no sequence for the first ref move");
  return seq;
}

/** The node a Lock key names: the part before a `:option` suffix. */
function lockNodeOf(key: string): string {
  const at = key.indexOf(":");
  return at < 0 ? key : key.slice(0, at);
}

/** Reuse the household's stored identity, even after a rename. Avoid reissuing an ID for a different Product. */
async function extractionProduct(db: NodePgDatabase, householdId: string, slug: string, name: string) {
  const products = await loadProducts(db, householdId);
  const wanted = name.toLowerCase();
  const matches = products.filter(
    (product) => product.slug === slug || product.name.toLowerCase() === wanted || product.aliases?.includes(slug),
  );
  if (matches.length > 1) return undefined;
  const held = matches[0];
  if (held) return { product: held, create: false };
  const taken = new Set(products.map((product) => product.id));
  let id = privateProductId(slug);
  for (let n = 2; taken.has(id); n++) id = privateProductId(`${slug}#${n}`);
  return { product: { id, slug, name }, create: true };
}

/** The first free ref for `name`: the name itself, then `-2`, `-3`, and so on. */
async function freeNameOf(db: NodePgDatabase, householdId: string, name: string): Promise<string> {
  let candidate = name;
  for (let n = 2; (await getRef(db, householdId, candidate)) !== undefined; n++) candidate = `${name}-${n}`;
  return candidate;
}

/**
 * Whether `name` is one of the Implementation's params and `value` is text it takes: any text for a state
 * param, and a non-zero quantity comparable with the param's default for a quantity or scale one.
 */
export function paramFits(impl: Implementation, name: string, value: string): boolean {
  const spec = Object.hasOwn(impl.params, name) ? impl.params[name] : undefined;
  if (spec === undefined) return false;
  if (spec.kind !== "quantity" && spec.kind !== "scale") return true;
  try {
    const ratio = quantityRatio(parseQuantity(value), parseQuantity(spec.default));
    return ratio !== undefined && cmp(ratio, ZERO) !== 0;
  } catch {
    return false;
  }
}

/** Problems that prevent expansion of a locked sub-recipe, whether the root is stored or a draft. */
function lockedRecipeIssues(loaded: LoadedRecipe): string[] {
  return [...loaded.library.implementations.values()].flatMap((impl) =>
    impl.id === loaded.root ? [] : unusableRecipe(impl).issues,
  );
}

/** Problems that prevent expansion of the root recipe or any of its locked sub-recipes. */
export function unusableRecipeIssues(loaded: LoadedRecipe): string[] {
  return [...unusableRecipe(loaded.version.implementation).issues, ...lockedRecipeIssues(loaded)];
}

/** When the namespace's ref last moved, or `undefined` when it holds no such ref. */
async function refUpdatedAt(db: NodePgDatabase, namespaceId: string, name: string): Promise<Date | undefined> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ updatedAt: schema.refs.updatedAt })
      .from(schema.refs)
      .where(and(eq(schema.refs.namespaceId, namespaceId), eq(schema.refs.name, name)))
      .limit(1),
  );
  return rows[0]?.updatedAt;
}

/** The name of the Implementation `expansion` uses at `path` (a batch's or a selection's), else its id. */
function groupName(expansion: Expansion, library: Library, path: string): string | undefined {
  const impl =
    expansion.batches.find((batch) => batch.path === path)?.impl ??
    expansion.selections.find((selection) => selection.at === path)?.impl;
  return impl === undefined ? undefined : (library.implementations.get(impl)?.name ?? impl);
}

/** One expanded node's label: a step's words, a discard, a Product's name, an option key, or its path. */
function labelOf(expansion: Expansion, library: Library, node: XNode, byPath: ReadonlyMap<string, XNode>): string {
  if (node.node.kind === "op") return stepText(node, expansion, library);
  if (node.node.kind === "discard") return "Discard";
  const product =
    node.product ?? node.inputs.map((edge) => byPath.get(nodeOfRef(edge.from))?.product).find((id) => id !== undefined);
  if (product !== undefined) return productName(library, product);
  return node.option ?? node.path;
}

/** Preview the types used by the selected steps, including locked sub-recipes. Counts depend on scheduling. */
function equipmentOf(expansion: Expansion, library: Library): string[][] {
  const requirements = new Map<string, string[]>();
  for (const { node, impl } of expansion.nodes) {
    if (node.kind !== "op") continue;
    const slots = library.implementations.get(impl)?.equipment;
    for (const key of node.uses ?? []) {
      const slot = slots?.[key];
      if (!slot) continue;
      const types = slotTypes(slot);
      if (types.length > 0) requirements.set(types.join(" "), types);
    }
  }
  return [...requirements.values()];
}

/** The expansion's recipe graph: a node per expanded node in order, and an edge for each input and `after`. */
function graphOf(
  expansion: Expansion,
  library: Library,
): {
  nodes: { path: string; kind: XNode["node"]["kind"]; label: string; group: { path: string; name: string } | null }[];
  edges: { from: string; to: string }[];
} {
  const byPath = new Map(expansion.nodes.map((node) => [node.path, node] as const));
  const nodes = expansion.nodes.map((node) => {
    const at = node.path.indexOf("/");
    const head = at < 0 ? undefined : node.path.slice(0, at);
    return {
      path: node.path,
      kind: node.node.kind,
      label: labelOf(expansion, library, node, byPath),
      group: head === undefined ? null : { path: head, name: groupName(expansion, library, head) ?? head },
    };
  });
  const present = new Set(nodes.map((node) => node.path));
  const seen = new Set<string>();
  const edges: { from: string; to: string }[] = [];
  for (const node of expansion.nodes)
    for (const from of [...node.inputs.map((edge) => nodeOfRef(edge.from)), ...node.after]) {
      const key = `${from} ${node.path}`;
      if (from === node.path || !present.has(from) || seen.has(key)) continue;
      seen.add(key);
      edges.push({ from, to: node.path });
    }
  return { nodes, edges };
}

/** Register the library routes. */
export function registerLibrary(app: OpenAPIHono<AppEnv>, db: NodePgDatabase, nutrition?: AppDeps["nutrition"]): void {
  const estimates = new Map<string, ReturnType<typeof prepareNutrition>>();
  for (const [household, reviewed] of nutrition ?? []) {
    if (reviewed.products.size && reviewed.nutrients.length) estimates.set(household, prepareNutrition(reviewed));
  }
  const middleware = requireHousehold(db);

  app.openapi({ ...listLibrary, middleware }, async (c) => {
    const { householdId } = c.var;
    // A draft waits for the reviewer on `draft/<ref>`, so the library leaves those refs out.
    const held = (await listRefs(db, householdId)).filter(({ ref }) => !ref.name.startsWith("draft/"));
    return c.json(
      {
        recipes: held.map(({ ref, version, updatedAt }) => ({
          ref: ref.name,
          target: ref.target,
          seq: ref.seq,
          title: version.implementation.name ?? version.implementation.id,
          maturity: version.implementation.maturity ?? null,
          updatedAt: updatedAt.toISOString(),
        })),
      },
      200,
    );
  });

  // Recipe reads look up the raw ref before interpreting the view query. Keep missing refs a 404
  // and check each response against its route without installing automatic input validators.
  app.openAPIRegistry.registerPath(getRecipe);
  app.get(getRecipe.getRoutingPath(), async (c): RouteResult<typeof getRecipe> => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const ref = await getRef(db, householdId, c.req.param("ref"));
    if (ref === undefined) return problem(c, "not-found");
    const version = await getVersion(db, householdId, ref.target);
    const updatedAt = await refUpdatedAt(db, householdId, ref.name);
    if (version === undefined || updatedAt === undefined) return problem(c, "not-found");
    return c.json(
      {
        ref: ref.name,
        target: ref.target,
        seq: ref.seq,
        updatedAt: updatedAt.toISOString(),
        version,
      },
      200,
    );
  });

  app.openapi({ ...getObject, middleware }, async (c) => {
    const version = await getVersion(db, c.var.householdId, c.req.valid("param").id);
    if (version === undefined) return problem(c, "not-found");
    return c.json(version, 200);
  });

  app.openAPIRegistry.registerPath(saveRecipeVersion);
  app.post(saveRecipeVersion.getRoutingPath(), async (c): RouteResult<typeof saveRecipeVersion> => {
    const input = await versionInput(c, db);
    if (input instanceof Response) return input;
    const { householdId, ref, version } = input;

    const id = checkedVersionId(c, version);
    if (typeof id !== "string") return id;
    // A first parent is what the ref must hold.
    const saved = await commitVersions(db, householdId, {
      versions: [{ body: version }],
      moves: [{ name: ref, expected: version.parents[0] ?? null, target: id }],
    });
    // `path` starts with `body`, so the pointers are the request's.
    if (!saved.ok) return refusedCommit(c, saved, true);
    return c.json({ id, seq: firstSeq(saved) }, 201);
  });

  app.openAPIRegistry.registerPath(viewRecipe);
  app.get(viewRecipe.getRoutingPath(), async (c): RouteResult<typeof viewRecipe> => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const ref = await getRef(db, householdId, c.req.param("ref"));
    if (ref === undefined) return problem(c, "not-found");
    const loaded = await loadRecipe(db, householdId, ref.target);
    if (loaded === undefined) return problem(c, "not-found");

    const impl = loaded.version.implementation;
    const invalid = (key: "param" | "choose") =>
      problem(c, "validation-failed", { errors: [{ pointer: `/query/${key}`, code: "custom" }] });
    // Each entry is `name=value`, split at the first `=`, so a value may hold one.
    const entries = (key: "param" | "choose") => {
      const out: { name: string; value: string }[] = [];
      for (const entry of c.req.queries()[key] ?? []) {
        const at = entry.indexOf("=");
        if (at < 0) return undefined;
        out.push({ name: entry.slice(0, at), value: entry.slice(at + 1) });
      }
      return out;
    };

    const asked = entries("param");
    if (asked === undefined) return invalid("param");
    const params: Record<string, string> = {};
    for (const { name, value } of asked) {
      if (!paramFits(impl, name, value)) return invalid("param");
      params[name] = value;
    }

    const picks = entries("choose");
    if (picks === undefined) return invalid("choose");
    const choose: Record<string, string> = {};
    for (const { name, value } of picks) choose[name] = value;

    const head = {
      ref: ref.name,
      target: ref.target,
      title: impl.name ?? impl.id,
      maturity: impl.maturity ?? null,
      params: Object.entries(impl.params).map(([name, spec]) => ({
        name,
        kind: spec.kind,
        default: spec.default,
        value: params[name] ?? spec.default,
      })),
      card: "",
    };
    const unusable = unusableRecipeIssues(loaded);
    if (unusable.length > 0)
      return c.json(
        {
          ...head,
          choices: [],
          expanded: null,
          shopping: [],
          issues: [...loaded.issues, ...unusable],
          graph: null,
        },
        200,
      );
    const card = renderImplementation(impl, loaded.library, [], labels);
    // An L0 recipe has no graph to expand: the card's raw lines are all there is to show.
    if (impl.maturity === "L0")
      return c.json(
        {
          ...head,
          card,
          choices: [],
          expanded: null,
          shopping: [],
          issues: [...loaded.issues],
          graph: null,
        },
        200,
      );

    const expansion = expand(loaded.library, loaded.root, { params, choose });
    const decisions = choicePrompts(loaded.library, expansion.decisions);
    const list = shoppingList(expansion, loaded.library);
    const shopping = list.lines.map((line) => ({
      product: line.product,
      name: productName(loaded.library, line.product),
      totals: [...line.totals],
      unquantified: line.unquantified.map((part) => part.text),
    }));
    const estimate = estimates.get(householdId)?.(expansion, loaded.library, loaded.issues);
    return c.json(
      {
        ...head,
        card,
        choices: decisions.map((d) => ({
          path: d.path,
          options: [...d.options],
          option: d.option,
          by: d.by,
        })),

        expanded: renderExpansion(expansion, loaded.library),
        equipment: equipmentOf(expansion, loaded.library),
        ...(estimate ? { nutrition: estimate } : {}),
        shopping,
        issues: [...loaded.issues, ...expansion.issues],
        graph: graphOf(expansion, loaded.library),
      },
      200,
    );
  });

  app.openAPIRegistry.registerPath(getRecipeHistory);
  app.get(getRecipeHistory.getRoutingPath(), async (c): RouteResult<typeof getRecipeHistory> => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const ref = await getRef(db, householdId, c.req.param("ref"));
    if (ref === undefined) return problem(c, "not-found");
    const versions: { id: string; version: Version }[] = [];
    let id: string | undefined = ref.target;
    while (id !== undefined) {
      const version = await getVersion(db, householdId, id);
      if (version === undefined) break;
      versions.push({ id, version });
      id = version.parents[0];
    }
    return c.json({ versions }, 200);
  });

  app.openAPIRegistry.registerPath(checkRecipeDraft);
  app.post(checkRecipeDraft.getRoutingPath(), async (c): RouteResult<typeof checkRecipeDraft> => {
    const input = await versionInput(c, db);
    if (input instanceof Response) return input;
    const { householdId, ref, version } = input;

    // A draft belongs to a recipe the household holds; checking it stores nothing and moves no ref.
    const receiving = await getRef(db, householdId, ref);
    if (!receiving) return problem(c, "not-found");

    if (containsInvalidJsonbText(version)) return invalidField(c);
    let loaded: LoadedRecipe;
    try {
      loaded = await loadDraft(db, householdId, version);
    } catch (error) {
      if (!(error instanceof CanonicalError)) throw error;
      return invalidField(c);
    }
    const impl = version.implementation;
    const issues = [...loaded.issues, ...graphIssues(impl), ...lockedRecipeIssues(loaded)];
    // An L0 draft has no graph to expand: its card's raw lines are all there is to check.
    if (issues.length === 0 && impl.maturity !== "L0") issues.push(...expand(loaded.library, loaded.root).issues);
    const head =
      version.parents.length === 2 && version.parents[0] === receiving.target && !issues.length
        ? await loadRecipe(db, householdId, receiving.target)
        : undefined;
    const comparison = head && (await compareCandidate(db, householdId, head, loaded));
    const checked = {
      ...(comparison ? { comparison } : {}),
      issues,
      productNames: Object.fromEntries(
        impl.nodes.flatMap((node) => {
          if (node.kind !== "input" && node.kind !== "use" && node.kind !== "choice") return [];
          if (node.kind === "choice" && !Object.hasOwn(node.options, node.default)) return [];
          const id = node.kind === "choice" ? node.options[node.default]?.product : node.product;
          if (id === undefined) return [];
          const product = loaded.library.products.get(id);
          return product ? [[product.id, product.name]] : [];
        }),
      ),
      findings: lintImplementation(impl, loaded.library).map(({ rule, severity, at, message }) => ({
        rule,
        severity,
        at,
        message,
      })),
    };
    return c.json(checked, 200);
  });

  app.openAPIRegistry.registerPath(extractSubRecipeRoute);
  app.post(extractSubRecipeRoute.getRoutingPath(), async (c): RouteResult<typeof extractSubRecipeRoute> => {
    const input = await refactorInput(c, db, ExtractRecipeBodySchema);
    if (input instanceof Response) return input;
    const { householdId, ref, body } = input;
    const { expected, nodes, product } = body;

    if (containsInvalidJsonbText(product)) return invalidField(c, "product");
    const name = product.trim();
    const slug = productSlugOf(name);
    if (!ReferenceSlug.safeParse(slug).success) return invalidField(c, "product");

    const match = await extractionProduct(db, householdId, slug, name);
    if (!match) return invalidField(c, "product");
    const head = await getVersion(db, householdId, ref.target);
    if (head === undefined) return problem(c, "not-found");

    const childId = await freeNameOf(db, householdId, match.product.slug);
    let made: ReturnType<typeof extractSubRecipe>;
    try {
      made = extractSubRecipe(head.implementation, nodes, match.product.id, childId);
    } catch {
      return invalidField(c, "nodes");
    }
    const child: Implementation = { ...made.child, name };

    // The child keeps the Lock entries of the nodes it took, and the parent the rest plus its new use.
    const childNodes = new Set(child.nodes.map((node) => node.id));
    const childLock = Object.fromEntries(Object.entries(head.lock).filter(([key]) => childNodes.has(lockNodeOf(key))));
    const childVersion: Version = { format: head.format, implementation: child, parents: [], lock: childLock };
    const childVersionId = checkedVersionId(c, childVersion, "product");
    if (typeof childVersionId !== "string") return childVersionId;
    const useNode = made.parent.nodes.find(
      (node) => node.kind === "use" && "implementation" in node.select && node.select.implementation === childId,
    );
    if (useNode === undefined) return problem(c, "internal-error");
    const parentLock = Object.fromEntries(
      Object.entries(head.lock).filter(([key]) => !childNodes.has(lockNodeOf(key))),
    );
    const parentVersion: Version = {
      format: head.format,
      implementation: made.parent,
      parents: [expected],
      lock: { ...parentLock, [useNode.id]: childVersionId },
      lineage: made.lineage,
    };
    const parentId = checkedVersionId(c, parentVersion, "product");
    if (typeof parentId !== "string") return parentId;

    const saved = await commitVersions(db, householdId, {
      versions: [{ body: parentVersion }, { body: childVersion }],
      moves: [
        { name: ref.name, expected, target: parentId },
        { name: childId, expected: null, target: childVersionId },
      ],
      products: match.create ? [match.product] : [],
    });
    if (!saved.ok) return refusedCommit(c, saved, false);
    return c.json({ ref: childId, id: parentId, seq: firstSeq(saved) }, 201);
  });

  app.openAPIRegistry.registerPath(inlineSubRecipeRoute);
  app.post(inlineSubRecipeRoute.getRoutingPath(), async (c): RouteResult<typeof inlineSubRecipeRoute> => {
    const input = await refactorInput(c, db, InlineRecipeBodySchema);
    if (input instanceof Response) return input;
    const { householdId, ref, body } = input;
    const { expected, node } = body;

    const loaded = await loadRecipe(db, householdId, ref.target);
    if (loaded === undefined) return problem(c, "not-found");
    const head = loaded.version;

    let inlined: ReturnType<typeof inlineWithLineage>;
    try {
      inlined = inlineWithLineage(head.implementation, node, loaded.library);
    } catch {
      return invalidField(c, "node");
    }

    const heldLock = head.lock[node];
    if (heldLock === undefined) return problem(c, "not-found");
    const held = await getVersion(db, householdId, heldLock);
    if (held === undefined) return problem(c, "not-found");

    // The child's Lock entries move up, keyed by the ids the lineage record says the nodes took.
    const record = inlined.lineage.find((entry) => entry.kind === "inline");
    const renamed = record?.renamed ?? {};
    const lock: Record<string, string> = {};
    for (const [key, id] of Object.entries(head.lock)) if (key !== node) lock[key] = id;
    for (const [key, id] of Object.entries(held.lock)) {
      const named = lockNodeOf(key);
      const suffix = key.slice(named.length);
      const moved = Object.hasOwn(renamed, named) ? renamed[named] : undefined;
      lock[`${moved ?? named}${suffix}`] = id;
    }

    const version: Version = {
      format: head.format,
      implementation: inlined.implementation,
      parents: [expected],
      lock,
      lineage: inlined.lineage,
    };
    const id = checkedVersionId(c, version, "node");
    if (typeof id !== "string") return id;
    const saved = await commitVersions(db, householdId, {
      versions: [{ body: version }],
      moves: [{ name: ref.name, expected, target: id }],
    });
    if (!saved.ok) return refusedCommit(c, saved, false);
    return c.json({ id, seq: firstSeq(saved) }, 201);
  });

  app.openapi({ ...searchProducts, middleware }, async (c) => {
    const { householdId } = c.var;
    const needle = (c.req.valid("query").q ?? "").toLowerCase();
    const products = (await loadProducts(db, householdId))
      .filter((product) =>
        [product.id, product.slug, product.name, ...(product.aliases ?? [])].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      )
      .sort((a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.id, b.id))
      .slice(0, 20)
      .map((product) => ({ id: product.id, slug: product.slug, name: product.name }));
    return c.json({ products }, 200);
  });
}
