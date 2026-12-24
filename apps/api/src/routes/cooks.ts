// The cook routes: starting a Cook of a recipe's current Version at chosen params and choices for a serve-by
// time, reading it back with `schedule()`'s timeline, and recording what happened as events. Every read and
// write runs inside `withNamespace`, so a household sees only its own cooks.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import {
  type Expansion,
  type Library,
  type XNode,
  buildEquipmentRegistry,
  displayAmount,
  expand,
  nodeOfRef,
  productName,
  resolveEquipment,
} from "@honestonions/engines/core";
import { endpointWarnings, fillText, stepText } from "@honestonions/engines/render";
import { type Progress, type Timeline, replan, schedule, setting, stationDataOf } from "@honestonions/engines/schedule";
import { EquipmentSnapshot, EquipmentTypes, type Implementation, Ref } from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Context } from "hono";
import type { AppEnv } from "../context.ts";
import { getRef, getVersion } from "../objects.ts";
import { problem, problemResponses, toValidationErrors } from "../problems.ts";
import { type LoadedRecipe, loadRecipe } from "../recipes.ts";
import { householdOf, paramFits } from "./library.ts";

// The sample kitchen every cook uses until households have their own (#110). A JSON `import` doesn't typecheck
// here, so the files are read from the package by path.
const require = createRequire(import.meta.url);
const readReference = (path: string): unknown =>
  JSON.parse(readFileSync(require.resolve(`@honestonions/reference-data/${path}`), "utf8"));
const registry = buildEquipmentRegistry(EquipmentTypes.parse(readReference("equipment-types.json")).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(readReference("kitchens/typical-us-apartment.json")),
  registry,
);
// The Technique lexicon the scheduler takes an intermittent step's polling defaults from.
const lexicon = loadLexicon();
// The station data the scheduler takes moves and hand-washes from.
const stations = stationDataOf(readReference("stations.json"));

export const CookModeSchema = z
  .enum(["jit", "relaxed"])
  .openapi("CookMode", { description: "How a Cook works back from its serve-by time." });

export const CookEventTypeSchema = z
  .enum(["step-start", "step-done", "timer-start", "timer-stop", "note", "deviation"])
  .openapi("CookEventType", { description: "What a cook recorded." });

export const CookTaskSchema = z
  .object({
    node: z.string().openapi({ description: "The expanded node path." }),
    start: z.number().int().openapi({ description: "Seconds relative to serving; before it is negative." }),
    end: z.number().int(),
    load: z.number().openapi({ description: "Share of the cook's attention, 0–100." }),
    resources: z.array(z.string()).openapi({ description: "`cook`, and each equipment type the task uses." }),
    range: z.object({ min: z.number().int(), max: z.number().int().optional() }),
    settings: z.record(z.string(), z.string()).optional(),
    inferred: z
      .literal(true)
      .optional()
      .openapi({ description: "A preheat, temperature change, cleaning, move, or hand-wash the scheduler added." }),
    defaulted: z.literal(true).optional().openapi({
      description: "The step says nothing about time, and its attention is the Technique's default from the lexicon.",
    }),
    imputedKeep: z.number().int().optional(),
    stored: z.string().optional().openapi({
      description: "The listed storage condition the output waits in, when it waits longer than it keeps as made.",
    }),
    polls: z.array(z.number().int()).optional().openapi({
      description: "When the cook checks an intermittent step, in seconds relative to serving, ascending.",
    }),
    additions: z
      .array(z.object({ from: z.string(), at: z.number().int(), cost: z.number().int() }))
      .optional()
      .openapi({
        description:
          "When food is added while the step runs: from which node, when (seconds relative to serving), and the cook's seconds.",
      }),
  })
  .openapi("CookTask", { description: "One step of a Cook, when it starts and ends, and what it occupies." });

/** `schedule()`'s timeline as stored at creation: its mode, tasks, goals, and every issue the cook should know. */
export const CookTimelineSchema = z
  .object({
    mode: CookModeSchema,
    tasks: z.array(CookTaskSchema),
    goals: z.object({ F: z.number(), S: z.number().int(), O: z.number().int() }),
    issues: z.array(z.string()),
    lexicon: z
      .string()
      .optional()
      .openapi({ description: "The content id of the Technique lexicon the schedule took its defaults from." }),
    stations: z.literal(true).optional().openapi({ description: "Present when the schedule used the station data." }),
  })
  .openapi("CookTimeline", { description: "A Cook's timeline: its tasks in time order, its goals, and its issues." });

export const CookStepIngredientSchema = z
  .object({
    name: z.string(),
    amount: z.string().nullable().openapi({ description: "As the cook reads it, or null when the recipe gives none." }),
  })
  .openapi("CookStepIngredient", { description: "What a step takes from the pantry, and how much." });

export const CookStepAdditionSchema = z
  .object({
    from: z.string().openapi({ description: "The source node, as the task's additions name it." }),
    name: z.string(),
    amount: z.string().nullable().openapi({ description: "As the cook reads it, or null when the recipe gives none." }),
  })
  .openapi("CookStepAddition", { description: "What is added to a step while it runs, and how much." });

export const CookStepSchema = z
  .object({
    node: z.string().openapi({ description: "The expanded node path, as the timeline names it." }),
    text: z.string().openapi({ description: "What the cook reads for this step." }),
    ingredients: z.array(CookStepIngredientSchema),
    recipe: z.string().nullable().openapi({ description: "The sub-recipe the step belongs to, if any." }),
    additions: z
      .array(CookStepAdditionSchema)
      .optional()
      .openapi({ description: "What is added while the step runs; absent when nothing is." }),
    warnings: z
      .array(z.string())
      .optional()
      .openapi({ description: "What goes wrong short of or past the step's endpoint; absent when nothing is said." }),
  })
  .openapi("CookStep", { description: "One step of a Cook, as the cook reads it." });

export const CookEventSchema = z
  .object({
    id: z.string(),
    type: CookEventTypeSchema,
    node: z.string().nullable().openapi({ description: "The task, or an L0 recipe's op, the event names." }),
    text: z.string().nullable(),
    at: z.string().openapi({ description: "When it happened, as an ISO date-time." }),
  })
  .openapi("CookEvent", { description: "One thing that happened during a Cook." });

export const CookSchema = z
  .object({
    id: z.string(),
    ref: z.string(),
    version: z.string().openapi({ description: "The Version the Cook started from, whatever its ref names now." }),
    title: z.string().openapi({ description: "The stored Version's name, or its id without one." }),
    params: z.record(z.string(), z.string()),
    choose: z.record(z.string(), z.string()),
    serveBy: z.string().openapi({ description: "When the cook serves, as an ISO date-time." }),
    mode: CookModeSchema,
    kitchen: z.string(),
    timeline: CookTimelineSchema,
    steps: z.array(CookStepSchema).openapi({ description: "One per timeline task, in the timeline's order." }),
    events: z.array(CookEventSchema).openapi({ description: "In time order." }),
    now: z.string().openapi({ description: "The server's time when it answered, as an ISO date-time." }),
  })
  .openapi("Cook", { description: "One Cook: the recipe, its deadline, its timeline, and what happened." });

export const CookMoveSchema = z
  .object({
    node: z.string(),
    start: z.number().int(),
    end: z.number().int(),
    wasStart: z.number().int(),
    wasEnd: z.number().int(),
  })
  .openapi("CookMove", { description: "A step whose times the replan moved, and where it was." });

export const CookReplanSchema = z
  .object({
    serveBy: z
      .string()
      .openapi({ description: "The new serve-by time: the stored one plus how much later the last task ends." }),
    tasks: z.array(CookTaskSchema).openapi({ description: "The timeline replanned from what has happened." }),
    moved: z
      .array(CookMoveSchema)
      .openapi({ description: "The steps whose start or end differs from the stored timeline." }),
    issues: z.array(z.string()).openapi({ description: "The hard constraints the new times break." }),
  })
  .openapi("CookReplan", { description: "A Cook's timeline re-placed from what has happened, and what moved." });

export const CreatedCookSchema = z
  .object({ id: z.string() })
  .openapi("CreatedCook", { description: "A started Cook's id." });

export const CreatedCookEventSchema = z
  .object({
    id: z.string(),
    at: z.string().openapi({ description: "When the event was stored, as an ISO date-time." }),
  })
  .openapi("CreatedCookEvent", { description: "A recorded event's id and stored time." });

export const NewCookSchema = z
  .object({
    // The ref rule comes from the schema, so an invalid name is refused with a pointer to `/body/ref`.
    ref: Ref.shape.name,
    serveBy: z.iso.datetime().openapi({ description: "When the cook serves, as an ISO date-time." }),
    params: z
      .record(z.string(), z.string())
      .optional()
      .openapi({ description: "A root param's value as canonical text." }),
    choose: z
      .record(z.string(), z.string())
      .optional()
      .openapi({ description: "The cook's pick among a choice's options, by path." }),
    mode: CookModeSchema.optional(),
  })
  .openapi("NewCook", {
    description: "A Cook to start: which recipe, for when, and at what params, choices, and mode.",
  });

export const NewCookEventSchema = z
  .object({
    type: CookEventTypeSchema,
    node: z.string().optional().openapi({ description: "The task, or an L0 recipe's op, the event names." }),
    text: z.string().optional().openapi({ description: "A note's or a deviation's words." }),
    at: z.iso.datetime().optional().openapi({ description: "When it happened; now when absent." }),
  })
  .openapi("NewCookEvent", { description: "A Cook event to record." });

const IdParams = z.object({ id: z.string() });

const ReplanQuery = z.object({
  at: z.iso
    .datetime()
    .optional()
    .openapi({ description: "When to replan from, as an ISO date-time; now when absent." }),
});

export const createCook = createRoute({
  method: "post",
  path: "/api/v1/cooks",
  operationId: "createCook",
  tags: ["cooks"],
  summary: "Start a Cook",
  description: "Starts cooking a recipe's current Version at the given params and choices, for a serve-by time.",
  request: { body: { required: true, content: { "application/json": { schema: NewCookSchema } } } },
  responses: {
    201: { description: "The started Cook.", content: { "application/json": { schema: CreatedCookSchema } } },
    ...problemResponses,
  },
});

export const getCook = createRoute({
  method: "get",
  path: "/api/v1/cooks/{id}",
  operationId: "getCook",
  tags: ["cooks"],
  summary: "One Cook",
  description: "A Cook's recipe, its deadline, its timeline as computed at creation, and the events recorded since.",
  request: { params: IdParams },
  responses: {
    200: { description: "The Cook.", content: { "application/json": { schema: CookSchema } } },
    ...problemResponses,
  },
});

export const replanCook = createRoute({
  method: "get",
  path: "/api/v1/cooks/{id}/replan",
  operationId: "replanCook",
  tags: ["cooks"],
  summary: "Replan a Cook",
  description:
    "Re-places a Cook's stored timeline from what has happened by `at`, and says what moved and the new serve time.",
  request: { params: IdParams, query: ReplanQuery },
  responses: {
    200: { description: "The replanned timeline.", content: { "application/json": { schema: CookReplanSchema } } },
    ...problemResponses,
  },
});

export const addCookEvent = createRoute({
  method: "post",
  path: "/api/v1/cooks/{id}/events",
  operationId: "addCookEvent",
  tags: ["cooks"],
  summary: "Record a Cook event",
  description: "Records a step starting or finishing, a timer, a note, or a deviation, at a time or now.",
  request: {
    params: IdParams,
    body: { required: true, content: { "application/json": { schema: NewCookEventSchema } } },
  },
  responses: {
    201: { description: "The recorded event.", content: { "application/json": { schema: CreatedCookEventSchema } } },
    ...problemResponses,
  },
});

/** The event types that name the step or timer they are about. */
const ON_A_NODE: ReadonlySet<string> = new Set(["step-start", "step-done", "timer-start", "timer-stop"]);

/** The event types that are words rather than a step or a timer. */
const WITH_TEXT: ReadonlySet<string> = new Set(["note", "deviation"]);

/** The node ids an event may name: each timeline task's, and an L0 recipe's ops, whose steps have no tasks. */
function eventNodes(timeline: z.infer<typeof CookTimelineSchema>, impl: Implementation | undefined): Set<string> {
  const nodes = new Set(timeline.tasks.map((task) => task.node));
  if (impl?.maturity === "L0") for (const node of impl.nodes) if (node.kind === "op") nodes.add(node.id);
  return nodes;
}

/** A 422 naming one body field, in the shape a Zod failure would have. */
function invalidField(c: Context<AppEnv>, field: string): Response {
  return problem(c, "validation-failed", { errors: [{ pointer: `/body/${field}`, code: "custom" }] });
}

/** What an inferred task the scheduler added says: a preheat's equipment type and state, a cleaning, a move, or a hand-wash. */
function inferredStep(task: z.infer<typeof CookTaskSchema>): z.infer<typeof CookStepSchema> {
  const name = task.node.replace(/^(preheat|clean|move|wash)@/, "").replace(/#\d+$/, "");
  if (task.node.startsWith("clean@"))
    return { node: task.node, text: `Clean the ${name.replace(/-/g, " ")}.`, ingredients: [], recipe: null };
  if (task.node.startsWith("move@"))
    return { node: task.node, text: `Go to the ${name.replace(/-/g, " ")}.`, ingredients: [], recipe: null };
  if (task.node.startsWith("wash@"))
    return {
      node: task.node,
      text: `Wash your hands at the ${name.replace(/-/g, " ")}.`,
      ingredients: [],
      recipe: null,
    };
  const settings = task.settings ?? {};
  const state = settings[name] ?? Object.values(settings)[0];
  const to = state === undefined ? "" : ` to ${setting(state)}`;
  return { node: task.node, text: `Set the ${name.replace(/-/g, " ")}${to}.`, ingredients: [], recipe: null };
}

/** What the cook fetches for a step: an input or choice node, or a use pinned to a purchase; never another op's output. */
function isFetched(src: XNode): boolean {
  if (src.node.kind === "input") return src.boundFrom === undefined;
  if (src.node.kind === "choice") return true;
  return src.node.kind === "use" && src.bought === true;
}

/** The step's ingredients: one entry per input edge whose source the cook fetches, with its amount. */
function stepIngredients(n: XNode, exp: Expansion, lib: Library): z.infer<typeof CookStepIngredientSchema>[] {
  const out: z.infer<typeof CookStepIngredientSchema>[] = [];
  for (const edge of n.inputs) {
    const src = exp.nodes.find((x) => x.path === edge.from);
    if (src === undefined || !isFetched(src)) continue;
    const product = src.product ?? (src.node.kind === "input" ? src.node.product : undefined);
    if (product === undefined) continue;
    out.push({ name: productName(lib, product), amount: edgeAmount(lib, product, edge, src) });
  }
  return out;
}

/** How much an edge takes, as the cook reads it: its own `qty`, "the rest", else the source's, else null. */
function edgeAmount(
  lib: Library,
  product: string | undefined,
  edge: XNode["inputs"][number],
  src: XNode | undefined,
): string | null {
  if (edge.qty === "remainder") return "the rest";
  const qty = edge.qty ?? src?.qty;
  return qty === undefined ? null : displayAmount(lib, product, qty);
}

/** What is added to a step while it runs: one entry per source its interjecting edges draw from, in their order. */
function stepAdditions(n: XNode, exp: Expansion, lib: Library): z.infer<typeof CookStepAdditionSchema>[] {
  const impl = lib.implementations.get(n.impl);
  if (impl === undefined) return [];
  const prefix = n.path.slice(0, n.path.lastIndexOf("/") + 1);
  const optionOf = (id: string) => exp.decisions.find((d) => d.path === prefix + id)?.option;
  const interjecting = n.inputs.filter((edge) => edge.interject !== undefined);
  const sources = new Set(interjecting.map((edge) => nodeOfRef(edge.from)));
  return [...sources].map((from) => {
    const [edge, ...more] = interjecting.filter((e) => nodeOfRef(e.from) === from);
    const src = exp.nodes.find((x) => x.path === from);
    const id = from.slice(prefix.length).split("/")[0] ?? from;
    const product = src?.product ?? (src?.node.kind === "input" ? src.node.product : undefined);
    return {
      from,
      name: fillText(`{${id}}`, impl, lib, {}, undefined, optionOf),
      amount: edge === undefined || more.length > 0 ? null : edgeAmount(lib, product, edge, src),
    };
  });
}

/** A step's `warnings` field, absent when its endpoint says neither. */
function warningsOf(node: XNode["node"]): { warnings?: string[] } {
  const warnings = endpointWarnings(node);
  return warnings.length === 0 ? {} : { warnings };
}

/**
 * What the cook reads for each timeline task, and an L0 recipe's ops in the order written when it has none.
 * The stored timeline is not recomputed; the words come from expanding the stored Version as it was stored.
 */
function cookSteps(
  loaded: LoadedRecipe | undefined,
  timeline: z.infer<typeof CookTimelineSchema>,
  params: Record<string, string>,
  choose: Record<string, string>,
): z.infer<typeof CookStepSchema>[] {
  if (loaded === undefined) return [];
  const impl = loaded.version.implementation;
  if (impl.maturity === "L0")
    return impl.nodes
      .filter((node) => node.kind === "op")
      .map((node) => ({
        node: node.id,
        text: fillText(node.text, impl, loaded.library),
        ingredients: [],
        recipe: null,
        ...warningsOf(node),
      }));
  const expansion = expand(loaded.library, loaded.root, { params, choose });
  const at = new Map(expansion.nodes.map((node) => [node.path, node]));
  return timeline.tasks.map((task): z.infer<typeof CookStepSchema> => {
    if (task.inferred) return inferredStep(task);
    const node = at.get(task.node);
    if (node === undefined) return { node: task.node, text: "", ingredients: [], recipe: null };
    const recipe = node.path.includes("/") ? (loaded.library.implementations.get(node.impl)?.name ?? node.impl) : null;
    const additions = stepAdditions(node, expansion, loaded.library);
    const warnings = warningsOf(node.node);
    return {
      node: task.node,
      text: stepText(node, expansion, loaded.library),
      ingredients: stepIngredients(node, expansion, loaded.library),
      recipe,
      ...(additions.length === 0 ? {} : { additions }),
      ...warnings,
    };
  });
}

/** A stored timeline as the engines read it: a task's `range.max` and other optional fields are absent, not undefined. */
function timelineOf(stored: z.infer<typeof CookTimelineSchema>): Timeline {
  return {
    mode: stored.mode,
    goals: stored.goals,
    issues: stored.issues,
    tasks: stored.tasks.map((task) => ({
      node: task.node,
      start: task.start,
      end: task.end,
      load: task.load,
      resources: task.resources,
      range: task.range.max === undefined ? { min: task.range.min } : { min: task.range.min, max: task.range.max },
      ...(task.settings === undefined ? {} : { settings: task.settings }),
      ...(task.inferred === undefined ? {} : { inferred: task.inferred }),
      ...(task.defaulted === undefined ? {} : { defaulted: task.defaulted }),
      ...(task.imputedKeep === undefined ? {} : { imputedKeep: task.imputedKeep }),
      ...(task.stored === undefined ? {} : { stored: task.stored }),
      ...(task.polls === undefined ? {} : { polls: task.polls }),
      ...(task.additions === undefined ? {} : { additions: task.additions }),
    })),
    ...(stored.lexicon === undefined ? {} : { lexicon: stored.lexicon }),
  };
}

/**
 * What has happened to each of the stored timeline's tasks, read from the Cook's events: a task with a
 * `step-done` is done, from its first start or timer (else its planned length) to that time, and one with a
 * start or timer and no `step-done` is running from the first of them. Events on other nodes are ignored.
 */
function progressOf(
  timeline: Timeline,
  serveBy: Date,
  at: Date,
  events: readonly { type: string; node: string | null; at: Date }[],
): Progress {
  const planned = new Map(timeline.tasks.map((task) => [task.node, task]));
  const secondsFrom = (when: Date) => Math.round((when.getTime() - serveBy.getTime()) / 1000);
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  const earliest = (seen: Map<string, number>, node: string, when: number) => {
    const first = seen.get(node);
    if (first === undefined || when < first) seen.set(node, when);
  };
  for (const event of events) {
    const node = event.node;
    if (node === null || !planned.has(node)) continue;
    const when = secondsFrom(event.at);
    if (event.type === "step-start" || event.type === "timer-start") earliest(starts, node, when);
    if (event.type === "step-done") earliest(ends, node, when);
  }
  const done: { node: string; start: number; end: number }[] = [];
  const running: { node: string; start: number }[] = [];
  for (const task of timeline.tasks) {
    const end = ends.get(task.node);
    if (end !== undefined) {
      done.push({ node: task.node, start: starts.get(task.node) ?? end - (task.end - task.start), end });
      continue;
    }
    const start = starts.get(task.node);
    if (start !== undefined) running.push({ node: task.node, start });
  }
  return { now: secondsFrom(at), done, running };
}

/**
 * Adds the four cook routes and their operations. The paths are registered rather than passed to
 * `app.openapi` because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerCooks(app: OpenAPIHono<AppEnv>, db: NodePgDatabase): void {
  app.openAPIRegistry.registerPath(createCook);
  app.openAPIRegistry.registerPath(getCook);
  app.openAPIRegistry.registerPath(replanCook);
  app.openAPIRegistry.registerPath(addCookEvent);

  app.post("/api/v1/cooks", async (c) => {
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
    const parsed = NewCookSchema.safeParse(body);
    if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });

    const params = parsed.data.params ?? {};
    const choose = parsed.data.choose ?? {};
    const mode = parsed.data.mode ?? "jit";
    const ref = await getRef(db, householdId, parsed.data.ref);
    if (ref === undefined) return problem(c, "not-found");
    const loaded = await loadRecipe(db, householdId, ref.target);
    if (loaded === undefined) return problem(c, "not-found");

    const impl = loaded.version.implementation;
    for (const [name, value] of Object.entries(params))
      if (!paramFits(impl, name, value)) return invalidField(c, "params");

    const expansion = expand(loaded.library, loaded.root, { params, choose });
    const timeline = schedule(expansion, loaded.library, { mode, equipment: { kitchen, registry }, lexicon, stations });
    const stored = {
      mode: timeline.mode,
      tasks: timeline.tasks,
      goals: timeline.goals,
      issues: [...loaded.issues, ...expansion.issues, ...kitchen.issues, ...timeline.issues],
      ...(timeline.lexicon === undefined ? {} : { lexicon: timeline.lexicon }),
      stations: true,
    };

    const id = await withNamespace(db, householdId, async (tx) => {
      const [row] = await tx
        .insert(schema.cooks)
        .values({
          namespaceId: householdId,
          ref: ref.name,
          version: ref.target,
          params,
          choose,
          serveBy: new Date(parsed.data.serveBy),
          mode,
          kitchen: kitchen.id,
          timeline: stored,
        })
        .returning({ id: schema.cooks.id });
      if (row === undefined) throw new Error("cook was not stored");
      return row.id;
    });
    return c.json({ id }, 201);
  });

  app.get("/api/v1/cooks/:id", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const id = c.req.param("id");
    // A non-uuid id never reaches Postgres, where it would be a type error rather than a missing row.
    if (!z.uuid().safeParse(id).success) return problem(c, "not-found");

    const [cook] = await withNamespace(db, householdId, (tx) =>
      tx
        .select({
          id: schema.cooks.id,
          ref: schema.cooks.ref,
          version: schema.cooks.version,
          params: schema.cooks.params,
          choose: schema.cooks.choose,
          serveBy: schema.cooks.serveBy,
          mode: schema.cooks.mode,
          kitchen: schema.cooks.kitchen,
          timeline: schema.cooks.timeline,
        })
        .from(schema.cooks)
        .where(and(eq(schema.cooks.namespaceId, householdId), eq(schema.cooks.id, id)))
        .limit(1),
    );
    if (cook === undefined) return problem(c, "not-found");

    const version = await getVersion(db, householdId, cook.version);
    const loaded = await loadRecipe(db, householdId, cook.version);
    const timeline = CookTimelineSchema.parse(cook.timeline);
    const events = await withNamespace(db, householdId, (tx) =>
      tx
        .select({
          id: schema.cookEvents.id,
          type: schema.cookEvents.type,
          node: schema.cookEvents.node,
          text: schema.cookEvents.text,
          at: schema.cookEvents.at,
        })
        .from(schema.cookEvents)
        .where(and(eq(schema.cookEvents.namespaceId, householdId), eq(schema.cookEvents.cookId, id)))
        .orderBy(schema.cookEvents.at, schema.cookEvents.createdAt, schema.cookEvents.id),
    );
    return c.json({
      id: cook.id,
      ref: cook.ref,
      version: cook.version,
      title: version?.implementation.name ?? cook.version,
      params: cook.params,
      choose: cook.choose,
      serveBy: cook.serveBy.toISOString(),
      mode: cook.mode,
      kitchen: cook.kitchen,
      timeline,
      steps: cookSteps(loaded, timeline, cook.params, cook.choose),
      events: events.map((event) => ({
        id: event.id,
        type: event.type,
        node: event.node,
        text: event.text,
        at: event.at.toISOString(),
      })),
      now: new Date().toISOString(),
    });
  });

  app.get("/api/v1/cooks/:id/replan", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;

    const queried = ReplanQuery.safeParse({ at: c.req.query("at") });
    if (!queried.success)
      return problem(c, "validation-failed", { errors: toValidationErrors("query", queried.error) });
    const at = queried.data.at === undefined ? new Date() : new Date(queried.data.at);

    const id = c.req.param("id");
    // A non-uuid id never reaches Postgres, where it would be a type error rather than a missing row.
    if (!z.uuid().safeParse(id).success) return problem(c, "not-found");
    const [cook] = await withNamespace(db, householdId, (tx) =>
      tx
        .select({
          version: schema.cooks.version,
          params: schema.cooks.params,
          choose: schema.cooks.choose,
          serveBy: schema.cooks.serveBy,
          mode: schema.cooks.mode,
          timeline: schema.cooks.timeline,
        })
        .from(schema.cooks)
        .where(and(eq(schema.cooks.namespaceId, householdId), eq(schema.cooks.id, id)))
        .limit(1),
    );
    if (cook === undefined) return problem(c, "not-found");

    const loaded = await loadRecipe(db, householdId, cook.version);
    if (loaded === undefined) return problem(c, "not-found");
    const stored = CookTimelineSchema.parse(cook.timeline);
    const timeline = timelineOf(stored);
    const events = await withNamespace(db, householdId, (tx) =>
      tx
        .select({ type: schema.cookEvents.type, node: schema.cookEvents.node, at: schema.cookEvents.at })
        .from(schema.cookEvents)
        .where(and(eq(schema.cookEvents.namespaceId, householdId), eq(schema.cookEvents.cookId, id))),
    );

    const expansion = expand(loaded.library, loaded.root, { params: cook.params, choose: cook.choose });
    const next = replan(expansion, loaded.library, timeline, progressOf(timeline, cook.serveBy, at, events), {
      mode: cook.mode,
      equipment: { kitchen, registry },
      lexicon,
      ...(stored.stations === true ? { stations } : {}),
    });
    const planned = new Map(timeline.tasks.map((task) => [task.node, task]));
    const moved = next.tasks.flatMap((task) => {
      const before = planned.get(task.node);
      if (before === undefined || (before.start === task.start && before.end === task.end)) return [];
      return [{ node: task.node, start: task.start, end: task.end, wasStart: before.start, wasEnd: before.end }];
    });
    // The new serve time is the stored one moved by how much later the timeline now ends.
    const late = Math.max(0, ...next.tasks.map((task) => task.end));
    return c.json({
      serveBy: new Date(cook.serveBy.getTime() + late * 1000).toISOString(),
      tasks: next.tasks,
      moved,
      issues: next.issues,
    });
  });

  app.post("/api/v1/cooks/:id/events", async (c) => {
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
    const parsed = NewCookEventSchema.safeParse(body);
    if (!parsed.success) return problem(c, "validation-failed", { errors: toValidationErrors("json", parsed.error) });

    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) return problem(c, "not-found");
    const [cook] = await withNamespace(db, householdId, (tx) =>
      tx
        .select({ version: schema.cooks.version, timeline: schema.cooks.timeline })
        .from(schema.cooks)
        .where(and(eq(schema.cooks.namespaceId, householdId), eq(schema.cooks.id, id)))
        .limit(1),
    );
    if (cook === undefined) return problem(c, "not-found");

    const event = parsed.data;
    const version = await getVersion(db, householdId, cook.version);
    const nodes = eventNodes(CookTimelineSchema.parse(cook.timeline), version?.implementation);
    if (ON_A_NODE.has(event.type) && event.node === undefined) return invalidField(c, "node");
    if (event.node !== undefined && !nodes.has(event.node)) return invalidField(c, "node");
    if (WITH_TEXT.has(event.type) && (event.text === undefined || event.text.trim() === ""))
      return invalidField(c, "text");

    const storedAt = event.at === undefined ? new Date() : new Date(event.at);
    const eventId = await withNamespace(db, householdId, async (tx) => {
      const [row] = await tx
        .insert(schema.cookEvents)
        .values({
          namespaceId: householdId,
          cookId: id,
          type: event.type,
          node: event.node ?? null,
          text: event.text ?? null,
          at: storedAt,
        })
        .returning({ id: schema.cookEvents.id });
      if (row === undefined) throw new Error("cook event was not stored");
      return row.id;
    });
    return c.json({ id: eventId, at: storedAt.toISOString() }, 201);
  });
}
