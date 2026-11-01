// CLI for fixtures; the only engines file that does I/O.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Bundle, EquipmentSnapshot, EquipmentTypes, type Implementation, canonicalProblems, contentId, parseStrictJson } from "@honestonions/recipe-schema";
import { type Preferences, allergens, buildEquipmentRegistry, buildLibrary, dependents, equipmentIssues, expand, graphIssues, productName, resolveEquipment } from "./core/index.ts";
import { shoppingList } from "./scale/index.ts";
import { renderExpansion, renderImplementation, renderReview, renderShopping } from "./render/index.ts";
import { lintImplementation } from "./lint/index.ts";

const USAGE = `usage: pnpm hon <command> [options]
  check                        validate every fixture (strict JSON, schema, canonical rules, graph, lint rules)
                               and the reference data (equipment types, sample kitchens)
  show <impl>                  one recipe as a card
  expand <impl> [opts]         inline sub-recipes, scaled, plus a shopping list
  review <impl> [opts]         expand, plus allergens per course and reverse deps of shared sub-recipes (menus)
  deps <product>               recipes that depend on a Product (directly or through pinned sub-recipes) [first pin]
options:
  --fixtures <dir>             default: fixtures/recipes
  --reference <dir>            default: packages/reference-data
  --set k=v                    root param (state value or canonical quantity, e.g. servings="16 {serving}")
  --select product=impl        what-if: replace the pin (authoring); impl "buy" pins a purchase
  --choose path=option         the cook's pick for a choice ("include"/"omit" for an optional node;
                               "together"/"separate" for a shared batch, e.g. batch:<impl>=separate)
  --prefs <file.json>          saved preferences: { "choices": { "impl/node": option }, "pins": { product: pin } }
  --optional                   include optional items`;

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  const opts = { dir: "fixtures/recipes", reference: "packages/reference-data", set: {} as Record<string, string>, select: {} as Record<string, string>, choose: {} as Record<string, string>, prefs: undefined as Preferences | undefined, optional: false, args: [] as string[] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const kv = () => {
      const [k, ...v] = rest[++i]!.split("=");
      return [k!, v.join("=")] as const;
    };
    if (a === "--fixtures") opts.dir = rest[++i]!;
    else if (a === "--reference") opts.reference = rest[++i]!;
    else if (a === "--set") { const [k, v] = kv(); opts.set[k] = v; }
    else if (a === "--select") { const [k, v] = kv(); opts.select[k] = v; }
    else if (a === "--choose") { const [k, v] = kv(); opts.choose[k] = v; }
    else if (a === "--prefs") opts.prefs = parseStrictJson(readFileSync(rest[++i]!, "utf8")) as Preferences;
    else if (a === "--optional") opts.optional = true;
    else opts.args.push(a);
  }
  if (!cmd || cmd === "help" || cmd === "--help") return console.log(USAGE), cmd ? 0 : 1;

  const dir = resolve(opts.dir);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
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
  const ref = loadReference(resolve(opts.reference), problems);
  for (const impl of lib.implementations.values()) problems.push(...equipmentIssues(impl, ref.registry));
  // Lint findings fail the check unless a fixture records them in expect.lint as intended.
  const expected = new Set(bundles.flatMap((b) => ((b.expect?.["lint"] ?? []) as Array<{ rule?: string; at?: string }>).map((e) => `${e.rule} ${e.at}`)));
  const lintOf = (impl: Implementation) => lintImplementation(impl, lib).map((s) => ({ ...s, expected: expected.has(`${s.rule} ${s.at}`) }));
  for (const impl of lib.implementations.values()) {
    for (const s of lintOf(impl)) if (!s.expected) problems.push(`${s.at}: [${s.severity} ${s.rule}] ${s.message}`);
  }
  /** show/expand/review print lint findings as warnings; only `check` fails on them. */
  const lintSection = (ids: Iterable<string>) => {
    const found = [...new Set(ids)].flatMap((id) => { const impl = lib.implementations.get(id); return impl ? lintOf(impl) : []; });
    return found.length ? "\n\nlint:\n" + found.map((s) => `  ${s.severity} ${s.rule} ${s.at}: ${s.message}${s.expected ? " (expected: recorded in expect.lint)" : ""}`).join("\n") : "";
  };

  switch (cmd) {
    case "check": {
      for (const impl of lib.implementations.values()) console.log(`${contentId(impl)}  ${impl.id}`);
      if (problems.length) {
        console.error(`\n${problems.length} problem(s):\n` + problems.map((p) => `  ${p}`).join("\n"));
        return 1;
      }
      console.log(`\n${files.length} fixture file(s), ${lib.implementations.size} implementations, ${ref.registry.types.size} equipment types, ${ref.kitchens} kitchen(s): OK`);
      return 0;
    }
    case "show": {
      const impl = lib.implementations.get(opts.args[0] ?? "");
      if (!impl) return console.error(`unknown implementation ${opts.args[0]}`), 1;
      console.log(renderImplementation(impl, lib) + lintSection([impl.id]));
      return 0;
    }
    case "expand":
    case "review": {
      const exp = expand(lib, opts.args[0] ?? "", { params: opts.set, select: opts.select, choose: opts.choose, includeOptional: opts.optional, ...(opts.prefs ? { prefs: opts.prefs } : {}) });
      const lints = lintSection([exp.root, ...exp.selections.flatMap((s) => (s.impl ? [s.impl] : []))]);
      if (cmd === "review") {
        console.log(renderReview(exp, lib) + lints);
        return exp.issues.length ? 1 : 0;
      }
      const contains = [...allergens(exp, lib)].map(([a, ps]) => `${a} (${ps.map((p) => productName(lib, p)).join(", ")})`);
      console.log(renderExpansion(exp, lib) + "\n\n" + renderShopping(shoppingList(exp, lib), lib) + `\n\ncontains: ${contains.join("; ") || "no listed allergens"}` + lints);
      return exp.issues.length ? 1 : 0;
    }
    case "deps": {
      const product = opts.args[0] ?? "";
      console.log(`depends on ${productName(lib, product)}:`);
      for (const d of dependents(lib, product)) console.log(`  ${d.impl}  [${d.pin}]${d.via.length > 1 ? `  (via ${d.via.slice(1).join(" → ")})` : ""}`);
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
  const parsed = EquipmentTypes.safeParse(readJson(join(dir, "equipment-types.json"), "equipment-types.json", problems));
  if (!parsed.success) for (const iss of parsed.error.issues) problems.push(`equipment-types.json: ${iss.path.join("/")}: ${iss.message}`);
  const registry = buildEquipmentRegistry(parsed.success ? parsed.data.equipment_types : []);
  problems.push(...registry.issues);
  const kitchenDir = join(dir, "kitchens");
  const kitchenFiles = readdirSync(kitchenDir).filter((f) => f.endsWith(".json")).sort();
  for (const f of kitchenFiles) {
    const k = EquipmentSnapshot.safeParse(readJson(join(kitchenDir, f), `kitchens/${f}`, problems));
    if (!k.success) for (const iss of k.error.issues) problems.push(`kitchens/${f}: ${iss.path.join("/")}: ${iss.message}`);
    else problems.push(...resolveEquipment(k.data, registry).issues.map((p) => `kitchens/${f}: ${p}`));
  }
  return { registry, kitchens: kitchenFiles.length };
}

process.exitCode = main(process.argv.slice(2));
