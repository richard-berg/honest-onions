// The household's library: its recipes by ref, the Version each head points at, saving a new Version onto
// that head by compare-and-swap, a recipe's history along its first parents, a recipe's view at chosen
// params and choices, checking a draft Version without saving it, and searching its Products. Every read runs
// inside `withNamespace`, so a household sees only its own refs and objects.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import {
  compareCodeUnits,
  expand,
  extractSubRecipe,
  graphIssues,
  inlineWithLineage,
  nodeOfRef,
  productName,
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
  type Implementation,
  MaturityLevel,
  Product,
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
import type { AppEnv } from "../context.ts";
import { getRef, getVersion, listRefs, moveRef, moveRefIn, putVersion, putVersionIn } from "../objects.ts";
import { problem, problemResponses, toValidationErrors } from "../problems.ts";
import { type LoadedRecipe, loadDraft, loadRecipe } from "../recipes.ts";
import { dependenciesOf, versionProblems } from "../sync.ts";
import { membershipOf } from "./household.ts";

/**
 * A Version as the document shows it: an opaque object, because a client only stores one and passes it back.
 * The handlers validate it with `Version` from recipe-schema.
 */
export const RecipeVersionSchema = z
  .record(z.string(), z.unknown())
  .openapi("RecipeVersion", { description: "One immutable recipe Version, as stored." });

export const LibraryEntrySchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    seq: z.number().int(),
    title: z.string().openapi({ description: "The Implementation's name, or its id without one." }),
    maturity: MaturityLevel.nullable(),
    updatedAt: z.string().openapi({ description: "When the ref last moved, as an ISO string." }),
  })
  .openapi("LibraryEntry", { description: "One recipe the household holds." });

export const LibrarySchema = z
  .object({ recipes: z.array(LibraryEntrySchema) })
  .openapi("Library", { description: "The household's recipes, ordered by ref." });

export const RecipeSchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    seq: z.number().int(),
    updatedAt: z.string(),
    version: RecipeVersionSchema,
  })
  .openapi("Recipe", { description: "A recipe's head: its ref, the Version it names, and that Version itself." });

export const SavedVersionSchema = z
  .object({ id: z.string(), seq: z.number().int() })
  .openapi("SavedVersion", { description: "A stored Version's content id and the ref's new seq." });

export const RecipeHistorySchema = z
  .object({ versions: z.array(z.object({ id: z.string(), version: RecipeVersionSchema })) })
  .openapi("RecipeHistory", { description: "A recipe's Version chain from the head along `parents[0]`." });

export const CheckedDraftSchema = z
  .object({
    issues: z.array(z.string()),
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

export const ProductMatchSchema = z
  .object({ id: z.string(), name: z.string() })
  .openapi("ProductMatch", { description: "One of the household's Products." });

export const ProductMatchesSchema = z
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
    shopping: z.array(
      z.object({
        product: z.string(),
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

export const listLibrary = createRoute({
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

export const getRecipe = createRoute({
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

export const getObject = createRoute({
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

export const saveRecipeVersion = createRoute({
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

export const checkRecipeDraft = createRoute({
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

export const ExtractRecipeBodySchema = z
  .object({
    expected: z.string().openapi({ description: "The head's content id, so a stale head is refused." }),
    nodes: z.array(z.string()).min(1).openapi({ description: "The ids of the nodes to move, at least one." }),
    product: z.string().openapi({ description: "The name of the Product the new recipe makes." }),
  })
  .openapi("ExtractRecipeBody", { description: "Which steps to move into a new recipe, and what it makes." });

export const InlineRecipeBodySchema = z
  .object({
    expected: z.string().openapi({ description: "The head's content id, so a stale head is refused." }),
    node: z.string().openapi({ description: "The id of the `use` to replace with the recipe it pins." }),
  })
  .openapi("InlineRecipeBody", { description: "Which sub-recipe to put in place of its `use`." });

export const ExtractedRecipeSchema = z
  .object({
    ref: z.string().openapi({ description: "The new recipe's ref." }),
    id: z.string().openapi({ description: "The parent's new Version." }),
    seq: z.number().int().openapi({ description: "The parent ref's new seq." }),
  })
  .openapi("ExtractedRecipe", { description: "The new recipe and the new Version of the recipe it came from." });

export const extractSubRecipeRoute = createRoute({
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

export const inlineSubRecipeRoute = createRoute({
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
  q: z.string().optional().openapi({
    description: "Text a Product's id, name, or an alias contains, ignoring case; one letter matches many.",
  }),
});

export const searchProducts = createRoute({
  method: "get",
  path: "/api/v1/products",
  operationId: "searchProducts",
  tags: ["library"],
  summary: "Search the household's Products",
  description:
    "The household's Products whose id, name, or an alias contains `q`, ignoring case, by name then id, at most 20.",
  request: { query: ProductQuery },
  responses: {
    200: {
      description: "The Products whose id, name, or an alias contains `q`.",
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

export const viewRecipe = createRoute({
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

export const getRecipeHistory = createRoute({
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

/** A Product name's id: marks dropped, lowercased, every run outside `a-z0-9` as `-`, edges trimmed. */
function productSlugOf(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Unwinds the extract transaction with the error answer it owes the client. */
class ExtractRollback extends Error {
  readonly answer: "conflict" | "internal-error";

  constructor(answer: "conflict" | "internal-error") {
    super(answer);
    this.answer = answer;
  }
}

/** The node a Lock key names: the part before a `:option` suffix. */
function lockNodeOf(key: string): string {
  const at = key.indexOf(":");
  return at < 0 ? key : key.slice(0, at);
}

/** The id of the household Product that is `slug` or whose name is `name`, ignoring case; else `undefined`. */
async function productIdOf(
  db: NodePgDatabase,
  householdId: string,
  slug: string,
  name: string,
): Promise<string | undefined> {
  const rows = await withNamespace(db, householdId, (tx) =>
    tx.select({ body: schema.products.body }).from(schema.products).where(eq(schema.products.namespaceId, householdId)),
  );
  const wanted = name.toLowerCase();
  return rows
    .map((row) => Product.parse(row.body))
    .find((product) => product.id === slug || product.name.toLowerCase() === wanted)?.id;
}

/** The first free ref for `name`: the name itself, then `-2`, `-3`, and so on. */
async function freeNameOf(db: NodePgDatabase, householdId: string, name: string): Promise<string> {
  let candidate = name;
  for (let n = 2; (await getRef(db, householdId, candidate)) !== undefined; n++) candidate = `${name}-${n}`;
  return candidate;
}

/** The caller's household id, or the problem response that answers instead. */
export async function householdOf(c: Context<AppEnv>, db: NodePgDatabase): Promise<string | Response> {
  const user = c.var.ctx.user;
  if (user === undefined) return problem(c, "unauthorized");
  const membership = await membershipOf(db, user.id);
  if (membership === undefined) return problem(c, "not-found");
  return membership.householdId;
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

/**
 * Adds the ten library routes and their operations. The paths are registered rather than passed to
 * `app.openapi` because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerLibrary(app: OpenAPIHono<AppEnv>, db: NodePgDatabase): void {
  app.openAPIRegistry.registerPath(listLibrary);
  app.openAPIRegistry.registerPath(getRecipe);
  app.openAPIRegistry.registerPath(getObject);
  app.openAPIRegistry.registerPath(saveRecipeVersion);
  app.openAPIRegistry.registerPath(viewRecipe);
  app.openAPIRegistry.registerPath(getRecipeHistory);
  app.openAPIRegistry.registerPath(checkRecipeDraft);
  app.openAPIRegistry.registerPath(extractSubRecipeRoute);
  app.openAPIRegistry.registerPath(inlineSubRecipeRoute);
  app.openAPIRegistry.registerPath(searchProducts);

  app.get("/api/v1/library", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    // A draft waits for the reviewer on `draft/<ref>`, so the library leaves those refs out.
    const held = (await listRefs(db, householdId)).filter(({ ref }) => !ref.name.startsWith("draft/"));
    return c.json({
      recipes: held.map(({ ref, version, updatedAt }) => ({
        ref: ref.name,
        target: ref.target,
        seq: ref.seq,
        title: version.implementation.name ?? version.implementation.id,
        maturity: version.implementation.maturity ?? null,
        updatedAt: updatedAt.toISOString(),
      })),
    });
  });

  app.get("/api/v1/recipes/:ref", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const ref = await getRef(db, householdId, c.req.param("ref"));
    if (ref === undefined) return problem(c, "not-found");
    const version = await getVersion(db, householdId, ref.target);
    const updatedAt = await refUpdatedAt(db, householdId, ref.name);
    if (version === undefined || updatedAt === undefined) return problem(c, "not-found");
    return c.json({
      ref: ref.name,
      target: ref.target,
      seq: ref.seq,
      updatedAt: updatedAt.toISOString(),
      version,
    });
  });

  app.get("/api/v1/objects/:id", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const version = await getVersion(db, householdId, c.req.param("id"));
    if (version === undefined) return problem(c, "not-found");
    return c.json(version);
  });

  app.post("/api/v1/recipes/:ref/versions", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") return problem(c, "unsupported-media-type");

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return problem(c, "malformed-request");
    }

    const params = RefParams.safeParse({ ref: c.req.param("ref") });
    if (!params.success) return problem(c, "validation-failed", { errors: toValidationErrors("param", params.error) });

    const parsed = Version.safeParse(body);
    if (!parsed.success) {
      // One error per pointer: Zod reports a bad type and a bad length for one wrong field.
      const errors = toValidationErrors("json", parsed.error).filter(
        (error, index, all) => all.findIndex((other) => other.pointer === error.pointer) === index,
      );
      return problem(c, "validation-failed", { errors });
    }
    const version = parsed.data;

    const needed = [...new Set(dependenciesOf(version))];
    const held = new Set<string>();
    for (const id of needed) if ((await getVersion(db, householdId, id)) !== undefined) held.add(id);
    const problems = versionProblems(version, held);
    if (problems.length > 0) {
      return problem(c, "validation-failed", {
        errors: problems.map(({ pointer, code }) => ({ pointer: `/body${pointer}`, code })),
      });
    }

    let id: string;
    try {
      id = versionId(version);
    } catch (error) {
      if (!(error instanceof CanonicalError)) throw error;
      return problem(c, "validation-failed", { errors: [{ pointer: "/body", code: "custom" }] });
    }
    await putVersion(db, householdId, id, version);
    const moved = await moveRef(db, householdId, {
      name: params.data.ref,
      expected: version.parents[0] ?? null,
      target: id,
    });
    if (!moved.ok) return moved.reason === "conflict" ? problem(c, "conflict") : problem(c, "internal-error");
    return c.json({ id, seq: moved.seq }, 201);
  });

  app.get("/api/v1/recipes/:ref/view", async (c) => {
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
    const unusable = [...loaded.library.implementations.values()].flatMap((impl) => unusableRecipe(impl).issues);
    if (unusable.length > 0)
      return c.json({
        ...head,
        choices: [],
        expanded: null,
        shopping: [],
        issues: [...loaded.issues, ...unusable],
        graph: null,
      });
    const card = renderImplementation(impl, loaded.library);
    // An L0 recipe has no graph to expand: the card's raw lines are all there is to show.
    if (impl.maturity === "L0")
      return c.json({
        ...head,
        card,
        choices: [],
        expanded: null,
        shopping: [],
        issues: [...loaded.issues],
        graph: null,
      });

    const expansion = expand(loaded.library, loaded.root, { params, choose });
    const shopping = shoppingList(expansion, loaded.library).lines.map((line) => ({
      product: line.product,
      name: productName(loaded.library, line.product),
      totals: [...line.totals],
      unquantified: line.unquantified.map((part) => part.text),
    }));
    return c.json({
      ...head,
      card,
      choices: expansion.decisions.map((d) => ({
        path: d.path,
        options: [...d.options],
        option: d.option,
        by: d.by,
      })),
      expanded: renderExpansion(expansion, loaded.library),
      shopping,
      issues: [...loaded.issues, ...expansion.issues],
      graph: graphOf(expansion, loaded.library),
    });
  });

  app.get("/api/v1/recipes/:ref/history", async (c) => {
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
    return c.json({ versions });
  });

  app.post("/api/v1/recipes/:ref/check", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") return problem(c, "unsupported-media-type");

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return problem(c, "malformed-request");
    }

    const params = RefParams.safeParse({ ref: c.req.param("ref") });
    if (!params.success) return problem(c, "validation-failed", { errors: toValidationErrors("param", params.error) });

    const parsed = Version.safeParse(body);
    if (!parsed.success) {
      // One error per pointer: Zod reports a bad type and a bad length for one wrong field.
      const errors = toValidationErrors("json", parsed.error).filter(
        (error, index, all) => all.findIndex((other) => other.pointer === error.pointer) === index,
      );
      return problem(c, "validation-failed", { errors });
    }
    const version = parsed.data;

    // A draft belongs to a recipe the household holds; checking it stores nothing and moves no ref.
    if ((await getRef(db, householdId, params.data.ref)) === undefined) return problem(c, "not-found");

    let loaded: LoadedRecipe;
    try {
      loaded = await loadDraft(db, householdId, version);
    } catch (error) {
      if (!(error instanceof CanonicalError)) throw error;
      return problem(c, "validation-failed", { errors: [{ pointer: "/body", code: "custom" }] });
    }
    const impl = version.implementation;
    const issues = [...loaded.issues, ...graphIssues(impl)];
    // An L0 draft has no graph to expand: its card's raw lines are all there is to check.
    if (issues.length === 0 && impl.maturity !== "L0") issues.push(...expand(loaded.library, loaded.root).issues);
    return c.json({
      issues,
      findings: lintImplementation(impl, loaded.library).map(({ rule, severity, at, message }) => ({
        rule,
        severity,
        at,
        message,
      })),
    });
  });

  app.post("/api/v1/recipes/:ref/extract", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") return problem(c, "unsupported-media-type");

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return problem(c, "malformed-request");
    }

    const params = RefParams.safeParse({ ref: c.req.param("ref") });
    if (!params.success) return problem(c, "validation-failed", { errors: toValidationErrors("param", params.error) });

    const parsed = ExtractRecipeBodySchema.safeParse(body);
    if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });
    const { expected, nodes, product } = parsed.data;

    const ref = await getRef(db, householdId, params.data.ref);
    if (ref === undefined) return problem(c, "not-found");
    if (ref.target !== expected) return problem(c, "conflict");

    const name = product.trim();
    const slug = productSlugOf(name);
    if (slug === "") return problem(c, "validation-failed", { errors: [{ pointer: "/body/product", code: "custom" }] });

    const held = await productIdOf(db, householdId, slug, name);
    const productId = held ?? slug;
    const head = await getVersion(db, householdId, ref.target);
    if (head === undefined) return problem(c, "not-found");

    const childId = await freeNameOf(db, householdId, productId);
    let made: { parent: Implementation; child: Implementation; lineage: Version["lineage"] } | undefined;
    try {
      made = extractSubRecipe(head.implementation, nodes, productId, childId);
    } catch {
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/nodes", code: "custom" }] });
    }
    const child: Implementation = { ...made.child, name };

    // The child keeps the Lock entries of the nodes it took, and the parent the rest plus its new use.
    const childNodes = new Set(child.nodes.map((node) => node.id));
    const childLock = Object.fromEntries(Object.entries(head.lock).filter(([key]) => childNodes.has(lockNodeOf(key))));
    const childVersion: Version = { format: head.format, implementation: child, parents: [], lock: childLock };
    let childVersionId: string;
    try {
      childVersionId = versionId(childVersion);
    } catch (error) {
      if (!(error instanceof CanonicalError)) throw error;
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/product", code: "custom" }] });
    }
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
    let parentId: string;
    try {
      parentId = versionId(parentVersion);
    } catch (error) {
      if (!(error instanceof CanonicalError)) throw error;
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/product", code: "custom" }] });
    }

    let movedParent: { ok: true; seq: number };
    try {
      movedParent = await withNamespace(db, householdId, async (tx) => {
        if (!(await putVersionIn(tx, householdId, parentId, parentVersion)).ok)
          throw new ExtractRollback("internal-error");
        if (!(await putVersionIn(tx, householdId, childVersionId, childVersion)).ok)
          throw new ExtractRollback("internal-error");
        const parentMove = await moveRefIn(tx, householdId, { name: ref.name, expected, target: parentId });
        if (!parentMove.ok) throw new ExtractRollback(parentMove.reason === "conflict" ? "conflict" : "internal-error");
        const movedChild = await moveRefIn(tx, householdId, {
          name: childId,
          expected: null,
          target: childVersionId,
        });
        if (!movedChild.ok) throw new ExtractRollback(movedChild.reason === "conflict" ? "conflict" : "internal-error");

        // A Product the household lacks is added only once both Versions and both refs are in place.
        if (held === undefined)
          await tx
            .insert(schema.products)
            .values({ namespaceId: householdId, id: productId, body: { id: productId, name } })
            .onConflictDoNothing();
        return parentMove;
      });
    } catch (error) {
      if (error instanceof ExtractRollback) return problem(c, error.answer);
      throw error;
    }
    return c.json({ ref: childId, id: parentId, seq: movedParent.seq }, 201);
  });

  app.post("/api/v1/recipes/:ref/inline", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") return problem(c, "unsupported-media-type");

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return problem(c, "malformed-request");
    }

    const params = RefParams.safeParse({ ref: c.req.param("ref") });
    if (!params.success) return problem(c, "validation-failed", { errors: toValidationErrors("param", params.error) });

    const parsed = InlineRecipeBodySchema.safeParse(body);
    if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });
    const { expected, node } = parsed.data;

    const ref = await getRef(db, householdId, params.data.ref);
    if (ref === undefined) return problem(c, "not-found");
    if (ref.target !== expected) return problem(c, "conflict");

    const loaded = await loadRecipe(db, householdId, ref.target);
    if (loaded === undefined) return problem(c, "not-found");
    const head = loaded.version;

    let inlined: { implementation: Implementation; lineage: Version["lineage"] } | undefined;
    try {
      inlined = inlineWithLineage(head.implementation, node, loaded.library);
    } catch {
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/node", code: "custom" }] });
    }

    const heldLock = head.lock[node];
    if (heldLock === undefined) return problem(c, "not-found");
    const held = await getVersion(db, householdId, heldLock);
    if (held === undefined) return problem(c, "not-found");

    // The child's Lock entries move up, keyed by the ids the lineage record says the nodes took.
    const record = inlined.lineage?.find((entry) => entry.kind === "inline");
    const renamed = record?.renamed ?? {};
    const lock: Record<string, string> = {};
    for (const [key, id] of Object.entries(head.lock)) if (key !== node) lock[key] = id;
    for (const [key, id] of Object.entries(held.lock)) {
      const at = key.indexOf(":");
      const named = at < 0 ? key : key.slice(0, at);
      const suffix = at < 0 ? "" : key.slice(at);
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
    const id = versionId(version);
    if (!(await putVersion(db, householdId, id, version)).ok) return problem(c, "internal-error");
    const moved = await moveRef(db, householdId, { name: ref.name, expected, target: id });
    if (!moved.ok) return moved.reason === "conflict" ? problem(c, "conflict") : problem(c, "internal-error");
    return c.json({ id, seq: moved.seq }, 201);
  });

  app.get("/api/v1/products", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const needle = (c.req.query("q") ?? "").toLowerCase();
    const rows = await withNamespace(db, householdId, (tx) =>
      tx
        .select({ body: schema.products.body })
        .from(schema.products)
        .where(eq(schema.products.namespaceId, householdId)),
    );
    const products = rows
      .map((row) => Product.parse(row.body))
      .filter((product) =>
        [product.id, product.name, ...(product.aliases ?? [])].some((text) => text.toLowerCase().includes(needle)),
      )
      .sort((a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.id, b.id))
      .slice(0, 20)
      .map((product) => ({ id: product.id, name: product.name }));
    return c.json({ products });
  });
}
