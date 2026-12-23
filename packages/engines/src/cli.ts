// CLI for fixtures; the only engines file that does I/O.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentTypes,
  Implementation,
  bundleJsonSchema,
  canonicalProblems,
  FORMAT,
  implementationId,
  parseStrictJson,
  StorageConditions,
  Version,
} from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import {
  type Preferences,
  type Recipe,
  allergens,
  buildEquipmentRegistry,
  buildLibrary,
  dependents,
  diff,
  equipmentIssues,
  expand,
  graphIssues,
  productName,
  renderDiff,
  resolveEquipment,
  storageAttentionIssues,
  techniqueIssues,
} from "./core/index.ts";
import { criticalPath, renderTimeline, schedule, stationDataOf } from "./schedule/index.ts";
import { shoppingList, trimBatches } from "./scale/index.ts";
import { renderExpansion, renderImplementation, renderReview, renderShopping, renderTrim } from "./render/index.ts";
import { formatSuggestion, lintImplementation, renderLint, renderMetrics, structureMetrics } from "./lint/index.ts";

const USAGE = `usage: pnpm hon <command> [options]
  check                        validate every fixture (strict JSON, schema, canonical rules, graph, lint rules)
                               and the reference data (equipment types, sample kitchens)
  show <impl>                  one recipe as a card
  diff <a.json> <b.json>       what changed between two Versions or recipes (a Version document, a recipe, or
                               <fixture.json>#<impl> for one recipe of a fixture)
  expand <impl> [opts]         inline sub-recipes, scaled, plus a shopping list
  review <impl> [opts]         expand, plus allergens per course and reverse deps of shared sub-recipes (menus)
  lint [impl]                  recipe lint findings for every recipe, or one, grouped by recipe (never fails on them)
  metrics [impl]               critical path, branch, step, and ingredient counts, and Peterson's complexity score,
                               for every structured recipe (not L0) at its defaults, or one [opts]
  schema                       write the JSON Schema to packages/recipe-schema/schema/recipe-graph-1.schema.json
                               ('pnpm schema' also formats it)
  trim <impl> [opts]           suggest sub-recipe batch sizes that waste the least (advisory)
  deps <product>               recipes that depend on a Product (directly or through pinned sub-recipes) [first pin]
  schedule <impl> [opts]       a timeline backward from the deadline, for one cook in a kitchen
options:
  --fixtures <dir>             default: fixtures/recipes
  --reference <dir>            default: packages/reference-data
  --serve-by HH:MM             schedule: the deadline (default 18:00)
  --serve-by port=HH:MM        schedule: one output's serve-by; repeatable (latest time given is the deadline)
  --start HH:MM                schedule: the cook is free from then (the day before if after --serve-by)
  --mode jit|relaxed           schedule: just in time (default) or relaxed (70% of the cook per 20 min)
  --equipment <file.json>      schedule: the kitchen (default <reference>/kitchens/typical-us-apartment.json)
  --set k=v                    root param (state value or canonical quantity, e.g. servings="16 {serving}")
  --select product=impl        what-if: replace the pin (authoring); impl "buy" pins a purchase
  --choose path=option         the cook's pick for a choice ("include"/"omit" for an optional node;
                               "together"/"separate" for a shared batch, e.g. batch:<impl>=separate)
  --prefs <file.json>          saved preferences: { "choices": { "impl/node": option }, "pins": { product: pin } }
  --optional                   include optional items`;

/** A Version, or a bare recipe with an empty Lock, from `file` or `file#implementation`. */
function readRecipe(arg: string): Recipe {
  const [file = "", id] = arg.split("#");
  const raw = parseStrictJson(readFileSync(file, "utf8"));
  if (id !== undefined) {
    const found = Bundle.parse(raw).implementations.find((i) => i.id === id);
    if (!found) throw new Error(`${file} has no recipe ${id}`);
    return { implementation: found, lock: {} };
  }
  const version = Version.safeParse(raw);
  return version.success ? version.data : { implementation: Implementation.parse(raw), lock: {} };
}

/** The published JSON Schema for format 1, checked in (#17). */
const SCHEMA_FILE = "packages/recipe-schema/schema/recipe-graph-1.schema.json";

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  const opts = {
    dir: "fixtures/recipes",
    reference: "packages/reference-data",
    serveBy: [] as string[],
    start: undefined as string | undefined,
    mode: "jit" as string,
    equipment: undefined as string | undefined,
    set: {} as Record<string, string>,
    select: {} as Record<string, string>,
    choose: {} as Record<string, string>,
    prefs: undefined as Preferences | undefined,
    optional: false,
    args: [] as string[],
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const kv = () => {
      const [k, ...v] = rest[++i]!.split("=");
      return [k!, v.join("=")] as const;
    };
    if (a === "--fixtures") opts.dir = rest[++i]!;
    else if (a === "--reference") opts.reference = rest[++i]!;
    else if (a === "--serve-by") opts.serveBy.push(rest[++i]!);
    else if (a === "--start") opts.start = rest[++i]!;
    else if (a === "--mode") opts.mode = rest[++i] ?? "";
    else if (a === "--equipment") opts.equipment = rest[++i]!;
    else if (a === "--set") {
      const [k, v] = kv();
      opts.set[k] = v;
    } else if (a === "--select") {
      const [k, v] = kv();
      opts.select[k] = v;
    } else if (a === "--choose") {
      const [k, v] = kv();
      opts.choose[k] = v;
    } else if (a === "--prefs") opts.prefs = parseStrictJson(readFileSync(rest[++i]!, "utf8")) as Preferences;
    else if (a === "--optional") opts.optional = true;
    else opts.args.push(a);
  }
  if (!cmd || cmd === "help" || cmd === "--help") return (console.log(USAGE), cmd ? 0 : 1);
  if (cmd === "schema") {
    mkdirSync(dirname(SCHEMA_FILE), { recursive: true });
    writeFileSync(SCHEMA_FILE, JSON.stringify(bundleJsonSchema(), null, 2) + "\n");
    console.log(`wrote ${SCHEMA_FILE}`);
    return 0;
  }

  if (cmd === "diff") {
    const [a, b] = opts.args;
    if (a === undefined || b === undefined) return (console.error("diff takes two files"), 1);
    const text = renderDiff(diff(readRecipe(a), readRecipe(b)));
    console.log(text || "no differences");
    return 0;
  }

  const dir = resolve(opts.dir);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const problems: string[] = [];
  const bundles: Bundle[] = [];
  for (const f of files) {
    try {
      const raw = parseStrictJson(readFileSync(join(dir, f), "utf8"));
      problems.push(...canonicalProblems(raw).map((p) => `${f}: ${p}`));
      const parsed = Bundle.safeParse(raw);
      if (!parsed.success) {
        for (const iss of parsed.error.issues) problems.push(`${f}: ${iss.path.join("/")}: ${iss.message}`);
        continue;
      }
      bundles.push(parsed.data);
    } catch (e) {
      problems.push(`${f}: ${(e as Error).message}`);
    }
  }
  const lib = buildLibrary(bundles);
  problems.push(...lib.issues);
  for (const impl of lib.implementations.values()) problems.push(...graphIssues(impl));
  problems.push(...techniqueIssues(lib, loadLexicon().techniques));
  const ref = loadReference(resolve(opts.reference), problems);
  for (const impl of lib.implementations.values()) problems.push(...equipmentIssues(impl, ref.registry));
  // Lint findings fail the check unless a fixture records them in expect.lint as intended.
  const expected = new Set(
    bundles.flatMap((b) =>
      ((b.expect?.["lint"] ?? []) as Array<{ rule?: string; at?: string }>).map((e) => `${e.rule} ${e.at}`),
    ),
  );
  const lintOf = (impl: Implementation) =>
    lintImplementation(impl, lib).map((s) => ({ ...s, expected: expected.has(`${s.rule} ${s.at}`) }));
  for (const impl of lib.implementations.values()) {
    for (const s of lintOf(impl)) if (!s.expected) problems.push(`${s.at}: [${s.severity} ${s.rule}] ${s.message}`);
  }
  /** show/expand/review print lint findings as warnings; only `check` fails on them. */
  const lintSection = (ids: Iterable<string>) => {
    const found = [...new Set(ids)].flatMap((id) => {
      const impl = lib.implementations.get(id);
      return impl ? lintOf(impl) : [];
    });
    return found.length ? "\n\nlint:\n" + found.map((s) => `  ${formatSuggestion(s, s.expected)}`).join("\n") : "";
  };

  switch (cmd) {
    case "check": {
      for (const impl of lib.implementations.values())
        console.log(`${implementationId(lib.formats.get(impl.id) ?? FORMAT, impl)}  ${impl.id}`);
      if (problems.length) {
        console.error(`\n${problems.length} problem(s):\n` + problems.map((p) => `  ${p}`).join("\n"));
        return 1;
      }
      console.log(
        `\n${files.length} fixture file(s), ${lib.implementations.size} implementations, ${ref.registry.types.size} equipment types, ${ref.kitchens} kitchen(s): OK`,
      );
      return 0;
    }
    case "show": {
      const impl = lib.implementations.get(opts.args[0] ?? "");
      if (!impl) return (console.error(`unknown implementation ${opts.args[0]}`), 1);
      console.log(renderImplementation(impl, lib, ref.conditions) + lintSection([impl.id]));
      return 0;
    }
    case "expand":
    case "review": {
      const exp = expand(lib, opts.args[0] ?? "", {
        params: opts.set,
        select: opts.select,
        choose: opts.choose,
        includeOptional: opts.optional,
        ...(opts.prefs ? { prefs: opts.prefs } : {}),
      });
      const lints = lintSection([exp.root, ...exp.selections.flatMap((s) => (s.impl ? [s.impl] : []))]);
      if (cmd === "review") {
        console.log(renderReview(exp, lib) + lints);
        return exp.issues.length ? 1 : 0;
      }
      const contains = [...allergens(exp, lib)].map(
        ([a, ps]) => `${a} (${ps.map((p) => productName(lib, p)).join(", ")})`,
      );
      console.log(
        renderExpansion(exp, lib) +
          "\n\n" +
          renderShopping(shoppingList(exp, lib), lib) +
          `\n\ncontains: ${contains.join("; ") || "no listed allergens"}` +
          lints,
      );
      return exp.issues.length ? 1 : 0;
    }
    case "trim": {
      const id = opts.args[0] ?? "";
      if (!lib.implementations.has(id)) return (console.error(`unknown implementation ${id}`), 1);
      const result = trimBatches(lib, id, {
        params: opts.set,
        select: opts.select,
        choose: opts.choose,
        includeOptional: opts.optional,
        ...(opts.prefs ? { prefs: opts.prefs } : {}),
      });
      console.log(renderTrim(result, lib));
      return result.issues.length ? 1 : 0;
    }
    case "lint": {
      const one = opts.args[0];
      if (one !== undefined && !lib.implementations.has(one))
        return (console.error(`unknown implementation ${one}`), 1);
      const ids = one === undefined ? [...lib.implementations.keys()].sort() : [one];
      const groups = ids.flatMap((id) => {
        const impl = lib.implementations.get(id);
        return impl ? [{ impl: id, found: lintImplementation(impl, lib) }] : [];
      });
      console.log(renderLint(groups, expected));
      return 0;
    }
    case "metrics": {
      const one = opts.args[0];
      if (one !== undefined && !lib.implementations.has(one))
        return (console.error(`unknown implementation ${one}`), 1);
      const ids =
        one === undefined
          ? [...lib.implementations.values()]
              .filter((i) => i.maturity !== "L0")
              .map((i) => i.id)
              .sort()
          : [one];
      const groups = ids.map((id) => {
        const exp = expand(lib, id, {
          params: opts.set,
          select: opts.select,
          choose: opts.choose,
          includeOptional: opts.optional,
          ...(opts.prefs ? { prefs: opts.prefs } : {}),
        });
        const notes: string[] = [];
        const critical = criticalPath(exp, lib, notes);
        return { impl: id, structure: structureMetrics(exp), critical, issues: exp.issues, notes };
      });
      // Expansion issues make the counts wrong, so they fail the command as `expand` does; timeline notes don't.
      console.log(
        groups
          .map(
            (g) =>
              renderMetrics([g]) +
              g.issues.map((i) => `\n  issue: ${i}`).join("") +
              g.notes.map((n) => `\n  note: ${n}`).join(""),
          )
          .join("\n\n"),
      );
      return groups.some((g) => g.issues.length) ? 1 : 0;
      return 0;
    }
    case "deps": {
      const product = opts.args[0] ?? "";
      console.log(`depends on ${productName(lib, product)}:`);
      for (const d of dependents(lib, product))
        console.log(`  ${d.impl}  [${d.pin}]${d.via.length > 1 ? `  (via ${d.via.slice(1).join(" → ")})` : ""}`);
      return 0;
    }
    case "schedule": {
      const minutes = (hhmm: string) => {
        const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
        if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`bad time ${hhmm}; use HH:MM`);
        return Number(m[1]) * 60 + Number(m[2]);
      };
      const mode = opts.mode;
      if (mode !== "jit" && mode !== "relaxed") return (console.error(`unknown mode ${mode}`), 1);
      let plain: number | undefined;
      const named = new Map<string, number>();
      for (const text of opts.serveBy) {
        const eq = text.indexOf("=");
        if (eq < 0) plain = minutes(text);
        else named.set(text.slice(0, eq), minutes(text.slice(eq + 1)));
      }
      const given = [...named.values(), ...(plain === undefined ? [] : [plain])];
      const serveBy = given.length ? Math.max(...given) : 18 * 60;
      const kitchenProblems: string[] = [];
      const file = opts.equipment ?? join(resolve(opts.reference), "kitchens", "typical-us-apartment.json");
      const snapshot = EquipmentSnapshot.safeParse(readJson(file, file, kitchenProblems));
      if (!snapshot.success || kitchenProblems.length)
        return (
          console.error(
            [
              ...kitchenProblems,
              ...(snapshot.error?.issues.map((i) => `${file}: ${i.path.join("/")}: ${i.message}`) ?? []),
            ].join("\n"),
          ),
          1
        );
      const kitchen = resolveEquipment(snapshot.data, ref.registry);
      const stations = stationDataOf(
        parseStrictJson(readFileSync(join(resolve(opts.reference), "stations.json"), "utf8")),
      );
      const exp = expand(lib, opts.args[0] ?? "", {
        params: opts.set,
        select: opts.select,
        choose: opts.choose,
        includeOptional: opts.optional,
        ...(opts.prefs ? { prefs: opts.prefs } : {}),
      });
      const outputServeBy: Record<string, number> = {};
      for (const [port, at] of named) outputServeBy[port] = (at - serveBy) * 60;
      if (plain !== undefined)
        for (const port of Object.keys(exp.outputs)) if (!named.has(port)) outputServeBy[port] = (plain - serveBy) * 60;
      // The cook's window opens at --start; a start after the deadline's clock time means the day before.
      const start =
        opts.start === undefined
          ? undefined
          : (() => {
              const s = minutes(opts.start) - serveBy;
              return (s > 0 ? s - 1440 : s) * 60;
            })();
      const tl = schedule(exp, lib, {
        mode,
        equipment: { kitchen, registry: ref.registry },
        lexicon: loadLexicon(),
        stations,
        serveBy: outputServeBy,
        ...(start !== undefined ? { available: [[start, 0]] } : {}),
      });
      const extra = [...exp.issues, ...kitchen.issues];
      console.log(renderTimeline({ ...tl, issues: [...extra, ...tl.issues] }, exp, serveBy));
      return 0;
    }
    default:
      console.error(USAGE);
      return 1;
  }
}

/** Reads a strict-JSON file, recording canonical-form problems. */
function readJson(path: string, label: string, problems: string[]): unknown {
  try {
    const raw = parseStrictJson(readFileSync(path, "utf8"));
    problems.push(...canonicalProblems(raw).map((p) => `${label}: ${p}`));
    return raw;
  } catch (e) {
    problems.push(`${label}: ${(e as Error).message}`);
    return undefined;
  }
}

/** The equipment registry, plus every sample kitchen resolved against it. */
function loadReference(dir: string, problems: string[]) {
  const parsed = EquipmentTypes.safeParse(
    readJson(join(dir, "equipment-types.json"), "equipment-types.json", problems),
  );
  if (!parsed.success)
    for (const iss of parsed.error.issues) problems.push(`equipment-types.json: ${iss.path.join("/")}: ${iss.message}`);
  const registry = buildEquipmentRegistry(parsed.success ? parsed.data.equipment_types : []);
  problems.push(...registry.issues);
  const kitchenDir = join(dir, "kitchens");
  const kitchenFiles = readdirSync(kitchenDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  for (const f of kitchenFiles) {
    const k = EquipmentSnapshot.safeParse(readJson(join(kitchenDir, f), `kitchens/${f}`, problems));
    if (!k.success)
      for (const iss of k.error.issues) problems.push(`kitchens/${f}: ${iss.path.join("/")}: ${iss.message}`);
    else problems.push(...resolveEquipment(k.data, registry).issues.map((p) => `kitchens/${f}: ${p}`));
  }
  const lexicon = StorageConditions.safeParse(
    readJson(join(dir, "storage-conditions.json"), "storage-conditions.json", problems),
  );
  if (!lexicon.success)
    for (const iss of lexicon.error.issues)
      problems.push(`storage-conditions.json: ${iss.path.join("/")}: ${iss.message}`);
  const conditions = lexicon.success ? lexicon.data.storage_conditions : [];
  problems.push(...storageAttentionIssues(conditions).map((m) => `storage-conditions.json: ${m}`));
  return { registry, conditions, kitchens: kitchenFiles.length };
}

process.exitCode = main(process.argv.slice(2));
