import {
  type Interjection,
  type Quantity,
  add,
  div,
  mul,
  rat,
  ONE,
  parseQuantity,
  termToBase,
  toNumber,
} from "@honestonions/recipe-schema";
import type { XNode } from "./expand.ts";
import { nodeOfRef } from "./graph.ts";
import { additionalDuration, durationSpan } from "./amounts.ts";
import { declaredPortQuantity } from "./scaling.ts";

/**
 * Typical duration in seconds, or zero for a non-time quantity.
 * @experimental
 */
export const durationSeconds = (q: string) => durationSpan(q)?.typ ?? 0;

/** Seconds for this amount, counting only the additional time after a shared batch splits.
 * @experimental
 */
export function remainingDuration(
  x: XNode,
  d: string | Record<string, string>,
  byPath: ReadonlyMap<string, XNode>,
  issues?: string[],
) {
  if (typeof d === "string") return durationSpan(d);
  const by = d["by"];
  let text: string | undefined = d["batch"];
  if (by !== undefined) {
    const keys = Object.keys(d).filter((k) => k !== "by" && k !== "per" && k !== "batch" && k !== "overhead");
    const pick = x.state[by];
    text = pick !== undefined ? d[pick] : undefined;
    if (text === undefined) {
      issues?.push(`${x.path}: no duration for ${by}=${pick ?? "(unset)"}; using ${keys[0]}`);
      text = keys[0] === undefined ? undefined : d[keys[0]];
    }
  }
  if (text === undefined) return undefined;
  const read = (row: string) => durationOf(x, d, row, byPath, issues);
  const whole = read(text);
  return additionalDuration(d, x.reached, whole, read) ?? whole;
}

/** Seconds: typical (the middle of a range), min, and max (undefined when open-ended). */
function durationOf(
  x: XNode,
  d: Record<string, string>,
  row: string,
  byPath: ReadonlyMap<string, XNode>,
  issues?: string[],
) {
  const base = durationSpan(row);
  const per = d["per"];
  if (!base || per === undefined) return base;
  const amount = amountIn(x, parseQuantity(per), byPath);
  if (amount === undefined) {
    issues?.push(`${x.path}: timing input has no usable measure against ${per}`);
    return undefined;
  }
  // Batched ("per" capacity with a "batch" time): whole batches, each with any "overhead" (unloading, reheating
  // the pan). Linear ("per" amount): proportional. Pipelining is applied after the ops are built.
  const batched = d["batch"] !== undefined;
  const k = batched ? Math.max(1, Math.ceil(amount - 1e-9)) : amount;
  const extra = (batched && d["overhead"] !== undefined && durationSpan(d["overhead"])) || { min: 0, typ: 0, max: 0 };
  return {
    min: Math.round((base.min + extra.min) * k),
    typ: Math.round((base.typ + extra.typ) * k),
    max: base.max === undefined || extra.max === undefined ? undefined : Math.round((base.max + extra.max) * k),
  };
}

/** How many units of the duration's capacity the marked draw supplies.
 * @experimental
 */
export function amountIn(x: XNode, per: Quantity, byPath: ReadonlyMap<string, XNode>): number | undefined {
  const unit = per.terms[0] && termToBase(per.terms[0]);
  if (!unit) return undefined;
  const marked = x.inputs.filter((i) => i.timing);
  const basis = marked[0]?.timingBasis;
  const e = basis?.draw ?? marked[0];
  if (!e || marked.length !== 1 || e.uncertainQty || e.qty === "remainder") return undefined;
  const source = byPath.get(nodeOfRef(e.from));
  if (!source) return undefined;
  let q = e.qty;
  let factor = ONE;
  if (!q) {
    if (source.uncertainQty) return undefined;
    if (source.node.kind === "op") {
      const port = e.from.slice(source.path.length + 1);
      if (!port) return undefined;
      q = declaredPortQuantity(source.node, port);
      factor = source.factor;
    } else q = source.qty;
  }
  const midpoint = (value: Quantity | undefined) => {
    const term = value?.terms[0];
    if (!term || value.terms.length !== 1 || term.bound) return undefined;
    const b = termToBase(term);
    return b?.key === unit.key ? div(add(b.lo, b.hi ?? b.lo), rat(2)) : undefined;
  };
  const amount = midpoint(q);
  const capacity = midpoint(per);
  return amount && capacity && capacity.n > 0n
    ? toNumber(div(mul(mul(amount, factor), basis?.fraction ?? ONE), capacity))
    : undefined;
}

/** Seconds after an op's start at which the input enters, when the op takes `actual` seconds (`typical` as planned).
 * @experimental
 */
export function interjectionOffsets(interject: Interjection, typical: number, actual: number): number[] {
  const clamp = (s: number) => Math.min(actual, Math.max(0, Math.round(s)));
  if ("for" in interject) return [clamp(actual - durationSeconds(interject.for))];
  if ("every" in interject) {
    const every = durationSeconds(interject.every);
    if (every <= 0) return [];
    return Array.from({ length: Math.floor(typical / every) }, (_, i) => clamp((i + 1) * every));
  }
  const terms = parseQuantity(interject.at).terms;
  const share = terms.every((t) => t.unit === "%");
  const [term] = terms;
  if (share && term) return [clamp((typical * (toNumber(term.lo) + toNumber(term.hi ?? term.lo))) / 200)];
  return [clamp(durationSeconds(interject.at))];
}

const ADDITION_COST = 15;

/**
 * The food draw offset and the cook's scheduled start for every addition. Work due at
 * the very end still fits inside the step, even when the food enters at the end.
 * @experimental
 */
export function additionTimes(interject: Interjection, typical: number, start: number, end: number) {
  const cost = interject.cost === undefined ? ADDITION_COST : durationSeconds(interject.cost);
  return interjectionOffsets(interject, typical, end - start).map((point) => ({
    point,
    at: Math.max(start, Math.min(start + point, end - cost)),
    cost,
  }));
}
