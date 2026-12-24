// The eval's results table: one column per (model, prompt version), so that a prompt change can be compared.
import { total, type Count, type Score } from "./eval.ts";

/** One cached conversion's record, with its score when it passed the checks and has a gold graph. */
export interface EvalRecord {
  readonly valid: boolean;
  /** Passed with no repair. */
  readonly firstTry: boolean;
  readonly calls: number;
  readonly costUsd: number;
  readonly seconds?: number | undefined;
  readonly score?: Score | undefined;
}

export interface EvalRun {
  readonly name: string;
  readonly records: readonly EvalRecord[];
}

function percent({ hit, total: all }: Count): string {
  return all === 0 ? "n/a" : `${((100 * hit) / all).toFixed(1)}%`;
}

/** F1 from a precision and a recall count. */
export function f1(precision: Count, recall: Count): string {
  if (precision.total === 0 || recall.total === 0) return "n/a";
  const p = precision.hit / precision.total;
  const r = recall.hit / recall.total;
  return p + r === 0 ? "0.0" : ((200 * p * r) / (p + r)).toFixed(1);
}

function mean(values: readonly number[]): number | undefined {
  return values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0) / values.length;
}

/** A markdown table of the runs, a column each. Edge metrics cover the valid conversions that have gold. */
export function resultsTable(runs: readonly EvalRun[]): string {
  const rows: [string, (run: EvalRun) => string][] = [
    ["Recipes", (run) => String(run.records.length)],
    ["Valid", (run) => percent({ hit: run.records.filter((r) => r.valid).length, total: run.records.length })],
    [
      "Valid on the first try",
      (run) => percent({ hit: run.records.filter((r) => r.firstTry).length, total: run.records.length }),
    ],
    ["Model calls per recipe", (run) => mean(run.records.map((r) => r.calls))?.toFixed(1) ?? "n/a"],
    ["Cost per recipe (USD)", (run) => mean(run.records.map((r) => r.costUsd))?.toFixed(4) ?? "n/a"],
    [
      "Seconds per recipe",
      (run) => mean(run.records.flatMap((r) => (r.seconds === undefined ? [] : [r.seconds])))?.toFixed(0) ?? "n/a",
    ],
  ];
  const scored: [string, (s: Score) => string][] = [
    ["Gold steps matched", (s) => percent(s.ops)],
    ["Gold ingredients matched", (s) => percent(s.ingredients)],
    ["Data edge precision", (s) => percent(s.dataPrecision)],
    ["Data edge recall", (s) => percent(s.dataRecall)],
    ["Data edge F1", (s) => f1(s.dataPrecision, s.dataRecall)],
    ["Recall: direct", (s) => percent(s.directRecall)],
    ["Recall: identity (eq)", (s) => percent(s.eqRecall)],
    ["Recall: part of", (s) => percent(s.partRecall)],
    ["Recall: set", (s) => percent(s.setRecall)],
    ["Recall: ingredient to step", (s) => percent(s.ingredientEdgeRecall)],
    ["Recall: step to step", (s) => percent(s.stepEdgeRecall)],
    ["After edge precision / recall", (s) => `${percent(s.afterPrecision)} / ${percent(s.afterRecall)}`],
    ["Order (partial) precision", (s) => percent(s.orderPrecision)],
    ["Order (partial) recall", (s) => percent(s.orderRecall)],
    ["Gold edges inside one step", (s) => String(s.merged)],
    ["Quantity accuracy", (s) => percent(s.quantity)],
    ["Unit accuracy", (s) => percent(s.unit)],
    ["Product resolution", (s) => percent(s.product)],
    ["Optional precision / recall", (s) => `${percent(s.optionalPrecision)} / ${percent(s.optionalRecall)}`],
    ["Plausible step times", (s) => percent(s.time)],
  ];
  for (const [label, value] of scored) {
    rows.push([
      label,
      (run) => {
        const sum = total(run.records.flatMap((r) => (r.score === undefined ? [] : [r.score])));
        return sum === undefined ? "n/a" : value(sum);
      },
    ]);
  }
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return [
    line(["Metric", ...runs.map((run) => run.name)]),
    line(["---", ...runs.map(() => "---")]),
    ...rows.map(([label, value]) => line([label, ...runs.map(value)])),
  ].join("\n");
}
