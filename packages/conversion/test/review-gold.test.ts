import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { localReferenceId } from "@honestonions/recipe-schema";
import manifest from "../gold-manifest.json" with { type: "json" };
import { EXAMPLE_BUNDLE, EXAMPLE_SOURCE } from "../src/example.ts";
import { registry } from "../src/references.ts";
import { reviewGold } from "../src/review-gold.ts";
import { validateDraft } from "../src/validate.ts";

// The project's own garlic toast example, even when exercising the manifest's ids.
function pair(id = EXAMPLE_SOURCE.id) {
  const source = { ...EXAMPLE_SOURCE, id };
  const draft = JSON.stringify(EXAMPLE_BUNDLE).replaceAll("src-garlic-toast ", `src-${id} `);
  const result = validateDraft(draft, source);
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return { id, source, bundle: result.bundle, impl: result.bundle.implementations[0]! };
}

describe("offline review of a saved conversion", () => {
  test("never repairs the saved format, source, maturity or id", () => {
    const { id, source, bundle, impl } = pair();
    expect(reviewGold(id, source, { ...bundle, format: "recipe-graph/0-draft" }).report).toContain(
      "Rebuild garlic-toast.json in recipe-graph/2.0",
    );
    expect(reviewGold(id, { ...source, id: "other" }, bundle).report).toContain("must have id");
    expect(reviewGold(id, source, { ...bundle, sources: [] }).report).toContain("must list");
    for (const change of [{ maturity: "L1" }, { id: "other" }]) {
      const review = reviewGold(id, source, { ...bundle, implementations: [{ ...impl, ...change }] });
      expect(review.status).toBe("invalid");
      expect(review.report).toContain("one L2 Implementation");
    }
  });

  test("checks the author's citations, canonical form and graph before scheduling", () => {
    const { id, source, bundle, impl } = pair();
    expect(reviewGold(id, { ...source, steps: [] }, bundle).report).toContain("unknown span");
    expect(reviewGold(id, source, { ...bundle, fixture: { data: null } }).report).toContain("null at /fixture/data");
    const first = impl.nodes[0]!;
    impl.nodes.push(first);
    expect(reviewGold(id, source, bundle).status).toBe("invalid");
  });

  test("shows optional prep in the authored recipe graph but omits it from the default timeline", () => {
    const { id, source, bundle, impl } = pair();
    for (const node of impl.nodes) {
      if (node.kind === "op" && node.id === "mix") {
        node.text = "Mix until smooth.";
        node.in = node.in?.map((e) => (e === "mince" ? { from: "garlic_prep", accepts_absence: true } : e));
      }
    }
    impl.nodes.push({
      id: "garlic_prep",
      kind: "choice",
      provenance: { spans: ["src-garlic-toast ingredient 3"] },
      default: "omit",
      options: {
        omit: { inline: [], result: { absent: true } },
        include: { inline: ["garlic", "mince"], result: "mince" },
      },
    });
    const review = reviewGold(id, source, bundle);
    expect(review.status, review.report).toBe("ready for review");
    expect(review.report).toContain("mince (op)");
    const timeline = review.report.split("## Timeline")[1];
    expect(timeline).toContain("mix (mix)");
    expect(timeline).not.toContain("mince");
  });

  test("surfaces lint warnings and unknown equipment references on stored bundles", () => {
    const { id, source, bundle, impl } = pair();
    for (const node of impl.nodes) {
      if (node.kind !== "op") continue;
      delete node.settings;
      delete node.effects;
    }
    const review = reviewGold(id, source, bundle);
    expect(review.status).toBe("inspect findings");
    expect(review.report).toContain("oven-temperature-missing");
    impl.equipment!["bowl"]!.type = localReferenceId("e", "unregistered-bowl");
    expect(reviewGold(id, source, bundle).report).toContain("unknown type");
  });

  test("keeps the timeline with its kitchen issues and flags the recipe", () => {
    const { id, source, bundle, impl } = pair();
    impl.equipment!["bowl"]!.type = registry.byName.get("stand-mixer")!.id;
    const review = reviewGold(id, source, bundle);
    expect(review.status).toBe("inspect findings");
    expect(review.report).toContain("the kitchen has no stand-mixer");
    expect(review.report).toContain("schedule (just in time): serve by 18:00");
  });
});

const root = join(import.meta.dirname, "../../..");
const tsx = join(root, "node_modules/.bin/tsx");
const run = (directory: string) =>
  spawnSync(tsx, ["packages/conversion/src/review-gold-cli.ts", "--gold", directory], { cwd: root, encoding: "utf8" });

test("reviews the entire manifest privately, matching hon schedule and preserving every previous report", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "hon-gold-"));
  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  mkdirSync(join(directory, "sources"));
  const marker = "Synthetic text for the local report only";
  const first = manifest.recipes[0]!.id;
  const read = (folder: string, id: string) => readFileSync(join(directory, folder, `${id}.md`), "utf8");
  const reviews = () => readdirSync(directory).filter((name) => name.startsWith("review-"));
  const save = (id: string) => {
    const { source, bundle } = pair(id);
    writeFileSync(join(directory, `${id}.json`), JSON.stringify(bundle));
    writeFileSync(
      join(directory, "sources", `${id}.json`),
      JSON.stringify({ ...source, steps: [...source.steps, `${marker}\n\n<img src="example">`] }),
    );
  };

  save(first);
  const timeline = execFileSync(tsx, ["packages/engines/src/cli.ts", "schedule", first, "--fixtures", directory], {
    cwd: root,
    encoding: "utf8",
  });
  const second = manifest.recipes[1]!.id;
  writeFileSync(join(directory, `${second}.json`), `{"${marker}":1,"${marker}":2}`);
  const partial = run(directory);
  expect(partial.status).toBe(1);
  expect(partial.stdout + partial.stderr).not.toContain(marker);
  const original = reviews()[0]!;
  const report = read(original, first);
  expect(report).toContain(marker);
  expect(report).toContain("\n    <img");
  expect(report).toContain(`mince (op)  src-${first} ingredient 3 — 1 clove garlic, minced`);
  expect(report).toContain('in: ["soften","mince"]');
  expect(report).toContain('after: ["preheat"]');
  expect(report.replaceAll(/^ {4}/gm, "")).toContain(timeline);
  expect(read(original, second)).toContain("duplicate key");
  const third = manifest.recipes[2]!.id;
  expect(read(original, third)).toContain(`Cannot read ${third}.json`);
  if (process.platform !== "win32") {
    expect(statSync(join(directory, original)).mode & 0o077).toBe(0);
    expect(statSync(join(directory, original, `${first}.md`)).mode & 0o077).toBe(0);
  }

  for (const { id } of manifest.recipes.slice(1)) save(id);
  const complete = run(directory);
  expect(complete.status).toBe(0);
  expect(complete.stdout + complete.stderr).not.toContain(marker);
  expect(reviews()).toHaveLength(2);
  expect(read(original, second)).toContain("duplicate key");
  const latest = reviews().find((folder) => folder !== original)!;
  expect(read(latest, first)).toBe(report);
  const index = read(latest, "index");
  for (const { id, spot_check } of manifest.recipes) {
    expect(index).toContain(`[${id}${spot_check ? " (spot check)" : ""}](${id}.md) — ready for review`);
  }
});
