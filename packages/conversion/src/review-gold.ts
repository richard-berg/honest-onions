import {
  equipmentIssues,
  productName,
  type Library,
  referenceLabels,
  resolveEquipment,
  techniqueIssues,
  topoOrder,
} from "@honestonions/engines/core";
import { renderImplementation } from "@honestonions/engines/render";
import { renderTimeline, schedule, stationDataOf } from "@honestonions/engines/schedule";
import { Bundle, EquipmentSnapshot, FORMAT, canonicalProblems, type Implementation } from "@honestonions/recipe-schema";
import apartment from "@honestonions/reference-data/kitchens/typical-us-apartment.json" with { type: "json" };
import stationData from "@honestonions/reference-data/stations.json" with { type: "json" };
import * as z from "zod";
import { lexicon, registry } from "./references.ts";
import { renderSource, sourceLines, sourceRef, sourceSchema } from "./source.ts";
import { validateConversion } from "./validate.ts";

// The defaults of `hon schedule`. Check each conversion alone, even when two recipes define the same Product.
const kitchen = resolveEquipment(EquipmentSnapshot.parse(apartment), registry);
const labels = referenceLabels(lexicon, registry);
const stations = stationDataOf(stationData);

export interface GoldReview {
  /** Only the status may appear in the terminal. The report can contain private source text. */
  readonly status: "invalid" | "inspect findings" | "ready for review";
  readonly report: string;
  readonly sections?: ReadonlyMap<string, string>;
}

/** Keep even Markdown and embedded HTML in the source or validation messages inside a literal block. */
function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body.replaceAll(/\r\n?/g, "\n").replaceAll(/^/gm, "    ")}\n`;
}

export function invalid(...problems: string[]): GoldReview {
  return { status: "invalid", report: section("Repair before review", problems.join("\n")) };
}

/** The card describes the recipe. Keep the authored edges, including exact draw amounts, beside each citation. */
function nodes(impl: Implementation, library: Library, lines: ReadonlyMap<string, string>): string {
  const display = (key: string, value: unknown): string => {
    if (typeof value !== "string") return JSON.stringify(value);
    if (key === "product") return productName(library, value);
    if (key === "technique") return labels.get(value) ?? value;
    return value;
  };
  return topoOrder(impl.nodes)
    .map(({ id, kind, provenance, ...fields }) => {
      const citations = (provenance?.spans ?? []).map((span) => `${span} — ${lines.get(span) ?? ""}`);
      if (provenance?.inferred) citations.push("inferred");
      const details = Object.entries(fields).map(([key, value]) => `  ${key}: ${display(key, value)}`);
      if (provenance?.authored?.length) details.push(`  authored: ${provenance.authored.join(", ")}`);
      return [`${id} (${kind})  ${citations.join("\n  ")}`, ...details].join("\n");
    })
    .join("\n\n");
}

/** A saved gold bundle and the numbered lines it cites. No model reply extraction, stamping or repairs. */
export function reviewGold(id: string, sourceValue: unknown, raw: unknown): GoldReview {
  const source = sourceSchema.safeParse(sourceValue);
  if (!source.success)
    return invalid(`sources/${id}.json needs an id, title and arrays of ingredient and step strings.`);
  if (source.data.id !== id) return invalid(`sources/${id}.json must have id "${id}".`);
  if (!z.object({ format: Bundle.shape.format }).safeParse(raw).success)
    return invalid(`Rebuild ${id}.json in ${FORMAT}. A missing or legacy format cannot be reviewed.`);
  const canonical = canonicalProblems(raw);
  if (canonical.length) return invalid(...canonical);
  const result = validateConversion(raw, source.data);
  if (!result.ok) return invalid(...result.problems);
  const { bundle, warnings, impl, library, expansion: exp } = result;
  if (impl.id !== id || impl.maturity !== "L2")
    return invalid(`${id}.json must contain one L2 Implementation with id "${id}".`);
  const ref = sourceRef(source.data);
  if (!bundle.sources?.some((s) => s["id"] === ref)) return invalid(`${id}.json must list "${ref}" in sources.`);

  const issues = [
    ...registry.issues,
    ...equipmentIssues(impl, registry),
    ...techniqueIssues(library, lexicon.techniques),
  ];
  if (issues.length) return invalid(...issues);

  const timeline = schedule(exp, library, { equipment: { kitchen, registry }, lexicon, stations });
  const problems = [...exp.issues, ...kitchen.issues, ...timeline.issues];
  const findings = [...warnings, ...exp.warnings];
  const sections = new Map([
    ["Source", renderSource(source.data)],
    ["Recipe", renderImplementation(impl, library, [], labels)],
    ["Recipe graph and citations", nodes(impl, library, sourceLines(source.data))],
    ["Timeline", renderTimeline({ ...timeline, issues: problems }, exp, 18 * 60, labels)],
  ]);
  if (findings.length) sections.set("Warnings", findings.join("\n"));
  return {
    status: problems.length || findings.length ? "inspect findings" : "ready for review",
    sections,
    report: [...sections].map(([title, text]) => section(title, text)).join("\n"),
  };
}
