// The household's grocery list: one line per Product a recipe's shopping list needs, plus free-text items
// anyone adds, ticked off as they are bought. An item's amounts are recomputed from the recipes that added
// it, never stored; every read and write runs inside `withNamespace`, so a household sees only its own list.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import { type Expansion, type Library, expand, productName } from "@honestonions/engines/core";
import { shoppingList } from "@honestonions/engines/scale";
import { Ref } from "@honestonions/recipe-schema";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Context } from "hono";
import type { AppEnv } from "../context.ts";
import { getRef } from "../objects.ts";
import { problem, problemResponses, toValidationErrors } from "../problems.ts";
import { loadRecipe } from "../recipes.ts";
import { householdOf, paramFits } from "./library.ts";

export const GroceryItemSchema = z
  .object({
    id: z.string(),
    product: z.string().nullable().openapi({ description: "The Product the item buys; null for a manual item." }),
    text: z.string().openapi({ description: "What the list shows for it." }),
    checked: z.boolean(),
    totals: z.array(z.string()).openapi({ description: "One purchase amount per measure, as `shoppingList()` gives." }),
    unquantified: z
      .array(z.string())
      .openapi({ description: "The texts of amounts with no quantity, such as 'to taste'." }),
    recipes: z.array(z.string()).openapi({ description: "The ref of each recipe that added it, once." }),
  })
  .openapi("GroceryItem", { description: "One line of a household's grocery list, with its amounts as computed." });

export const GroceryListSchema = z
  .object({ items: z.array(GroceryItemSchema) })
  .openapi("GroceryList", { description: "A household's grocery list, in the order items were added." });

export const NewGroceryItemSchema = z
  .object({ text: z.string().openapi({ description: "What to buy, in words." }) })
  .openapi("NewGroceryItem", { description: "A free-text item to add to the list." });

export const CreatedGroceryItemSchema = z
  .object({ id: z.string() })
  .openapi("CreatedGroceryItem", { description: "An added item's id." });

export const FromRecipeSchema = z
  .object({
    // The ref rule comes from the schema, so an invalid name is refused with a pointer to `/body/ref`.
    ref: Ref.shape.name,
    params: z
      .record(z.string(), z.string())
      .optional()
      .openapi({ description: "A root param's value as canonical text." }),
    choose: z
      .record(z.string(), z.string())
      .optional()
      .openapi({ description: "The cook's pick among a choice's options." }),
  })
  .openapi("GroceryFromRecipe", { description: "A recipe to add the shopping list of, at chosen params and choices." });

export const AddedGroceryItemsSchema = z
  .object({ ids: z.array(z.string()) })
  .openapi("AddedGroceryItems", { description: "The items inserted or added to." });

export const CheckGroceryItemSchema = z
  .object({ checked: z.boolean() })
  .openapi("CheckGroceryItem", { description: "Whether the item is ticked off." });

const IdParams = z.object({ id: z.string() });

export const getGroceryList = createRoute({
  method: "get",
  path: "/api/v1/grocery",
  operationId: "getGroceryList",
  tags: ["grocery"],
  summary: "The household's grocery list",
  description: "Every item on the list, in the order it was added, with the amounts its recipes call for.",
  responses: {
    200: {
      description: "The grocery list.",
      content: { "application/json": { schema: GroceryListSchema } },
    },
    ...problemResponses,
  },
});

export const addGroceryItem = createRoute({
  method: "post",
  path: "/api/v1/grocery",
  operationId: "addGroceryItem",
  tags: ["grocery"],
  summary: "Add a manual item",
  description: "Adds a free-text item to the list; it is never merged with anything.",
  request: { body: { required: true, content: { "application/json": { schema: NewGroceryItemSchema } } } },
  responses: {
    201: {
      description: "The added item.",
      content: { "application/json": { schema: CreatedGroceryItemSchema } },
    },
    ...problemResponses,
  },
});

export const addRecipeToGroceryList = createRoute({
  method: "post",
  path: "/api/v1/grocery/from-recipe",
  operationId: "addRecipeToGroceryList",
  tags: ["grocery"],
  summary: "Add a recipe's shopping list",
  description:
    "Adds a recipe's shopping-list lines, one unchecked item per Product, merging into an unchecked item for the same Product.",
  request: { body: { required: true, content: { "application/json": { schema: FromRecipeSchema } } } },
  responses: {
    201: {
      description: "The items inserted or added to.",
      content: { "application/json": { schema: AddedGroceryItemsSchema } },
    },
    ...problemResponses,
  },
});

export const checkGroceryItem = createRoute({
  method: "patch",
  path: "/api/v1/grocery/{id}",
  operationId: "checkGroceryItem",
  tags: ["grocery"],
  summary: "Tick an item off",
  description: "Marks an item as bought, or puts it back on the list.",
  request: {
    params: IdParams,
    body: { required: true, content: { "application/json": { schema: CheckGroceryItemSchema } } },
  },
  responses: { 204: { description: "The item was updated." }, ...problemResponses },
});

export const deleteGroceryItem = createRoute({
  method: "delete",
  path: "/api/v1/grocery/{id}",
  operationId: "deleteGroceryItem",
  tags: ["grocery"],
  summary: "Delete an item",
  description: "Removes one item from the list.",
  request: { params: IdParams },
  responses: { 204: { description: "The item was deleted." }, ...problemResponses },
});

export const clearCheckedGroceryItems = createRoute({
  method: "post",
  path: "/api/v1/grocery/clear-checked",
  operationId: "clearCheckedGroceryItems",
  tags: ["grocery"],
  summary: "Clear the checked items",
  description: "Deletes every item the household has ticked off.",
  responses: { 204: { description: "The checked items were deleted." }, ...problemResponses },
});

/** A 422 naming one body field, in the shape a Zod failure would have. */
function invalidField(c: Context<AppEnv>, field: string): Response {
  return problem(c, "validation-failed", { errors: [{ pointer: `/body/${field}`, code: "custom" }] });
}

/** A source's params and choices as a key, so one Version at that source is expanded once per request. */
function sourceKey(source: schema.GrocerySource): string {
  const pairs = (record: Readonly<Record<string, string>>) =>
    Object.entries(record)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) => [name, value]);
  return JSON.stringify([source.version, pairs(source.params), pairs(source.choose)]);
}

/** One expanded source: the library it was expanded with, and the expansion itself. */
interface ExpandedSource {
  readonly library: Library;
  readonly expansion: Expansion;
}

/** A Drizzle transaction opened by `withNamespace()`. */
type Transaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/** Serializes one household's grocery writes in Postgres until the transaction ends, across API processes. */
async function lockGroceryList(tx: Transaction, householdId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${householdId}), hashtext('grocery-list'))`);
}

/**
 * An item's amounts: the shopping-list line for its Product over the recipes that added it, each expanded at
 * the params and choices it was added at. A recipe added twice contributes twice, and a manual item has none.
 */
async function amountsOf(
  db: NodePgDatabase,
  householdId: string,
  product: string | null,
  sources: readonly schema.GrocerySource[],
  expanded: Map<string, ExpandedSource>,
): Promise<{ totals: string[]; unquantified: string[] }> {
  if (product === null) return { totals: [], unquantified: [] };

  const nodes: Expansion["nodes"][number][] = [];
  let first: ExpandedSource | undefined;
  for (const source of sources) {
    const key = sourceKey(source);
    let held = expanded.get(key);
    if (held === undefined) {
      const recipe = await loadRecipe(db, householdId, source.version);
      // A Version the household no longer holds contributes nothing; the item keeps the others.
      if (recipe === undefined) continue;
      held = {
        library: recipe.library,
        expansion: expand(recipe.library, recipe.root, { params: source.params, choose: source.choose }),
      };
      expanded.set(key, held);
    }
    first ??= held;
    nodes.push(...held.expansion.nodes);
  }
  if (first === undefined) return { totals: [], unquantified: [] };

  const line = shoppingList({ ...first.expansion, nodes, dropped: [] }, first.library).lines.find(
    (found) => found.product === product,
  );
  return {
    totals: line === undefined ? [] : [...line.totals],
    unquantified: line === undefined ? [] : line.unquantified.map((part) => part.text),
  };
}

/**
 * Adds the six grocery routes and their operations. The paths are registered rather than passed to
 * `app.openapi` because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerGrocery(app: OpenAPIHono<AppEnv>, db: NodePgDatabase): void {
  app.openAPIRegistry.registerPath(getGroceryList);
  app.openAPIRegistry.registerPath(addGroceryItem);
  app.openAPIRegistry.registerPath(addRecipeToGroceryList);
  app.openAPIRegistry.registerPath(checkGroceryItem);
  app.openAPIRegistry.registerPath(deleteGroceryItem);
  app.openAPIRegistry.registerPath(clearCheckedGroceryItems);

  app.get("/api/v1/grocery", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;

    const rows = await withNamespace(db, householdId, (tx) =>
      tx
        .select({
          id: schema.groceryItems.id,
          product: schema.groceryItems.product,
          text: schema.groceryItems.text,
          checked: schema.groceryItems.checked,
          source: schema.groceryItems.source,
        })
        .from(schema.groceryItems)
        .where(eq(schema.groceryItems.namespaceId, householdId))
        .orderBy(asc(schema.groceryItems.createdAt), asc(schema.groceryItems.id)),
    );

    // Each distinct source is expanded once, however many items it added.
    const expanded = new Map<string, ExpandedSource>();
    const items = [];
    for (const row of rows) {
      const amounts = await amountsOf(db, householdId, row.product, row.source, expanded);
      items.push({
        id: row.id,
        product: row.product,
        text: row.text,
        checked: row.checked,
        totals: amounts.totals,
        unquantified: amounts.unquantified,
        recipes: [...new Set(row.source.map((source) => source.ref))],
      });
    }
    return c.json({ items });
  });

  app.post("/api/v1/grocery", async (c) => {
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
    const parsed = NewGroceryItemSchema.safeParse(body);
    if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });
    const text = parsed.data.text.trim();
    if (text === "") return invalidField(c, "text");

    const id = await withNamespace(db, householdId, async (tx) => {
      const [row] = await tx
        .insert(schema.groceryItems)
        .values({ namespaceId: householdId, product: null, text, source: [] })
        .returning({ id: schema.groceryItems.id });
      if (row === undefined) throw new Error("grocery item was not stored");
      return row.id;
    });
    return c.json({ id }, 201);
  });

  app.post("/api/v1/grocery/from-recipe", async (c) => {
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
    const parsed = FromRecipeSchema.safeParse(body);
    if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });

    const ref = await getRef(db, householdId, parsed.data.ref);
    if (ref === undefined) return problem(c, "not-found");
    const loaded = await loadRecipe(db, householdId, ref.target);
    if (loaded === undefined) return problem(c, "not-found");

    const impl = loaded.version.implementation;
    // An L0 recipe has no shopping list to take: its ingredients are still raw lines.
    if (impl.maturity === "L0") return invalidField(c, "ref");

    const params = parsed.data.params ?? {};
    const choose = parsed.data.choose ?? {};
    for (const [name, value] of Object.entries(params))
      if (!paramFits(impl, name, value)) return invalidField(c, "params");

    const expansion = expand(loaded.library, loaded.root, { params, choose });
    const lines = shoppingList(expansion, loaded.library).lines;
    const source: schema.GrocerySource = { ref: ref.name, version: ref.target, params, choose };

    const ids = await withNamespace(db, householdId, async (tx) => {
      await lockGroceryList(tx, householdId);
      const added: string[] = [];
      for (const line of lines) {
        // One unchecked item per Product: a checked one is never reopened, so a later add starts a new item.
        const [open] = await tx
          .select({ id: schema.groceryItems.id, source: schema.groceryItems.source })
          .from(schema.groceryItems)
          .where(
            and(
              eq(schema.groceryItems.namespaceId, householdId),
              eq(schema.groceryItems.product, line.product),
              eq(schema.groceryItems.checked, false),
            ),
          )
          .orderBy(asc(schema.groceryItems.createdAt), asc(schema.groceryItems.id))
          .limit(1);
        if (open !== undefined) {
          await tx
            .update(schema.groceryItems)
            .set({ source: [...open.source, source] })
            .where(and(eq(schema.groceryItems.namespaceId, householdId), eq(schema.groceryItems.id, open.id)));
          added.push(open.id);
          continue;
        }
        const [row] = await tx
          .insert(schema.groceryItems)
          .values({
            namespaceId: householdId,
            product: line.product,
            text: productName(loaded.library, line.product),
            source: [source],
          })
          .returning({ id: schema.groceryItems.id });
        if (row === undefined) throw new Error("grocery item was not stored");
        added.push(row.id);
      }
      return added;
    });
    return c.json({ ids }, 201);
  });

  app.patch("/api/v1/grocery/:id", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const itemId = c.req.param("id");
    // A non-uuid id never reaches Postgres, where it would be a type error rather than a missing row.
    if (!z.uuid().safeParse(itemId).success) return problem(c, "not-found");

    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") return problem(c, "unsupported-media-type");

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return problem(c, "malformed-request");
    }
    const parsed = CheckGroceryItemSchema.safeParse(body);
    if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });

    const updated = await withNamespace(db, householdId, async (tx) => {
      await lockGroceryList(tx, householdId);
      const [item] = await tx
        .select({
          id: schema.groceryItems.id,
          product: schema.groceryItems.product,
          source: schema.groceryItems.source,
        })
        .from(schema.groceryItems)
        .where(and(eq(schema.groceryItems.namespaceId, householdId), eq(schema.groceryItems.id, itemId)))
        .limit(1);
      if (item === undefined) return false;

      if (parsed.data.checked || item.product === null) {
        await tx
          .update(schema.groceryItems)
          .set({ checked: parsed.data.checked })
          .where(and(eq(schema.groceryItems.namespaceId, householdId), eq(schema.groceryItems.id, itemId)));
        return true;
      }

      // Unticking a Product's item takes in any other unchecked item for it, keeping this item and its id.
      const others = await tx
        .select({ id: schema.groceryItems.id, source: schema.groceryItems.source })
        .from(schema.groceryItems)
        .where(
          and(
            eq(schema.groceryItems.namespaceId, householdId),
            eq(schema.groceryItems.product, item.product),
            eq(schema.groceryItems.checked, false),
            ne(schema.groceryItems.id, itemId),
          ),
        )
        .orderBy(asc(schema.groceryItems.createdAt), asc(schema.groceryItems.id));
      await tx
        .update(schema.groceryItems)
        .set({ checked: false, source: [...item.source, ...others.flatMap((other) => other.source)] })
        .where(and(eq(schema.groceryItems.namespaceId, householdId), eq(schema.groceryItems.id, itemId)));
      for (const other of others) {
        await tx
          .delete(schema.groceryItems)
          .where(and(eq(schema.groceryItems.namespaceId, householdId), eq(schema.groceryItems.id, other.id)));
      }
      return true;
    });
    if (!updated) return problem(c, "not-found");
    return c.body(null, 204);
  });

  app.delete("/api/v1/grocery/:id", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const itemId = c.req.param("id");
    if (!z.uuid().safeParse(itemId).success) return problem(c, "not-found");

    const deleted = await withNamespace(db, householdId, (tx) =>
      tx
        .delete(schema.groceryItems)
        .where(and(eq(schema.groceryItems.namespaceId, householdId), eq(schema.groceryItems.id, itemId)))
        .returning({ id: schema.groceryItems.id }),
    );
    if (deleted.length === 0) return problem(c, "not-found");
    return c.body(null, 204);
  });

  app.post("/api/v1/grocery/clear-checked", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    await withNamespace(db, householdId, (tx) =>
      tx
        .delete(schema.groceryItems)
        .where(and(eq(schema.groceryItems.namespaceId, householdId), eq(schema.groceryItems.checked, true))),
    );
    return c.body(null, 204);
  });
}
