import {
  type Implementation,
  type Node,
  convertQuantity,
  displayQuantity,
  parseQuantity,
} from "@honestonions/recipe-schema";
import { type Library, conversionsOf, nodeOfRef, refOf } from "../core/index.ts";

/**
 * A rule's finding. Errors make a recipe wrong; warnings ask the author to decide (fix, or record it in `expect.lint`).
 * @experimental
 */
export interface Suggestion {
  readonly rule: string;
  readonly severity: "error" | "warning";
  /** `impl/node` or `impl/node.port`, the same form fixtures use in `expect.lint`. */
  readonly at: string;
  readonly message: string;
}

type Finding = Omit<Suggestion, "rule" | "severity">;

/**
 * A deterministic rule over one Implementation, with the library for Product facts (the future plugin interface, #38).
 * @experimental
 */
export interface Rule {
  readonly id: string;
  readonly severity: Suggestion["severity"];
  readonly check: (impl: Implementation, lib: Library) => Finding[];
}

/** Every place a node's output is taken: an op's or discard's `in`, a use's `bind`, or an Implementation output. */
interface Draw {
  /** "node" (all of it) or "node.port". */
  readonly ref: string;
  /** Undefined takes all of it; "remainder" takes the rest. */
  readonly qty?: string;
  /** "As needed" is anything from 0 to the rest (domain model), so it never competes for the rest. */
  readonly asNeeded?: boolean;
  readonly by: string;
}

function draws(impl: Implementation): Draw[] {
  const out: Draw[] = [];
  const binds = (n: Node) =>
    n.kind === "use"
      ? [n.bind]
      : n.kind === "choice"
        ? Object.values(n.options).map((o) => ("bind" in o ? o.bind : undefined))
        : [];
  for (const n of impl.nodes) {
    if ("in" in n) {
      for (const i of n.in ?? []) {
        const obj = typeof i === "string" ? undefined : i;
        out.push({
          ref: refOf(i),
          ...(obj?.qty !== undefined ? { qty: obj.qty } : {}),
          ...(obj?.as_needed ? { asNeeded: true } : {}),
          by: n.id,
        });
      }
    }
    for (const b of binds(n).flatMap((x) => Object.values(x ?? {}))) {
      if (b.from) out.push({ ref: b.from, ...(b.qty !== undefined ? { qty: b.qty } : {}), by: n.id });
    }
  }
  // An output alongside measured draws is what's left (the menu's leftover pie).
  for (const [port, o] of Object.entries(impl.outputs))
    out.push({ ref: o.from, qty: "remainder", by: `output ${port}` });
  return out;
}

const takesAll = (d: Draw) => d.qty === undefined && !d.asNeeded;
const takesRest = (d: Draw) => d.qty === undefined || d.qty === "remainder";
const list = (ds: readonly Draw[]) => ds.map((d) => d.by).join(", ");

/** Something taken whole can't also be taken by anyone else; "the rest" can only go one place. */
const doubleUse: Rule = {
  id: "double-use",
  severity: "error",
  check(impl) {
    const found: Array<Omit<Suggestion, "rule" | "severity">> = [];
    const byNode = Map.groupBy(draws(impl), (d) => nodeOfRef(d.ref));
    const node = new Map(impl.nodes.map((n) => [n.id, n]));
    for (const [id, ds] of byNode) {
      // An unquantified input is an as-needed pool (bench flour), drawn on wherever it's needed.
      const n = node.get(id);
      if (n?.kind === "input" && n.qty === undefined) continue;
      // A use's "node.port" is another of its sub-recipe's outputs (a byproduct), not part of the asked-for one.
      const mine = n?.kind === "use" ? ds.filter((d) => d.ref === id) : ds;
      const whole = mine.filter((d) => d.ref === id && takesAll(d));
      if (whole.length > 1) {
        found.push({ at: `${impl.id}/${id}`, message: `taken whole by more than one step: ${list(whole)}` });
        continue;
      }
      if (whole.length && mine.length > 1) {
        found.push({
          at: `${impl.id}/${id}`,
          message: `taken whole by ${list(whole)}, but also drawn by ${list(mine.filter((d) => !whole.includes(d)))}; split it with quantities and "remainder"`,
        });
        continue;
      }
      for (const [ref, same] of Map.groupBy(ds, (d) => d.ref)) {
        const rest = same.filter((d) => takesRest(d) && !d.asNeeded);
        if (rest.length > 1)
          found.push({ at: `${impl.id}/${ref}`, message: `the rest goes to more than one place: ${list(rest)}` });
        else if (same.some(takesAll) && same.length > 1)
          found.push({
            at: `${impl.id}/${ref}`,
            message: `taken whole by ${list(same.filter(takesAll))} and partly by ${list(same.filter((d) => !takesAll(d)))}; the whole draw should be "remainder"`,
          });
      }
    }
    return found;
  },
};

/** finish-together links two ops that must end at the same moment; neither can wait for the other to finish. */
const impossibleControl: Rule = {
  id: "impossible-control",
  severity: "error",
  check(impl) {
    const byId = new Map(impl.nodes.map((n) => [n.id, n]));
    // Only finish-to-start edges (data and `after`); a start-when only orders starts, so its ops can still finish together.
    const finishDeps = (n: Node) => [
      ...("in" in n ? (n.in ?? []).map((i) => nodeOfRef(refOf(i))) : []),
      ...(n.kind === "op" ? (n.after ?? []) : []),
    ];
    const ancestors = (id: string): Set<string> => {
      const seen = new Set<string>();
      const stack = [...finishDeps(byId.get(id)!)];
      while (stack.length) {
        const d = stack.pop()!;
        if (seen.has(d) || !byId.has(d)) continue;
        seen.add(d);
        stack.push(...finishDeps(byId.get(d)!));
      }
      return seen;
    };
    const found: Array<Omit<Suggestion, "rule" | "severity">> = [];
    for (const n of impl.nodes) {
      if (n.kind !== "op") continue;
      for (const edge of n.control ?? []) {
        if (edge.type !== "finish-together" || !byId.has(edge.with)) continue;
        if (ancestors(n.id).has(edge.with))
          found.push({
            at: `${impl.id}/${n.id}`,
            message: `can't finish together with ${edge.with}: it waits for ${edge.with} to finish`,
          });
        else if (ancestors(edge.with).has(n.id))
          found.push({
            at: `${impl.id}/${n.id}`,
            message: `can't finish together with ${edge.with}: ${edge.with} waits for it to finish`,
          });
      }
    }
    return found;
  },
};

/** The ports an op's output is split into, or the node itself. */
const portsOf = (n: Node): string[] =>
  n.kind === "op" && n.out && Object.keys(n.out).length ? Object.keys(n.out).map((p) => `${n.id}.${p}`) : [n.id];

/** Something made or bought that nothing takes: discard it, keep it as a byproduct output, or use it. */
const unconsumedPort: Rule = {
  id: "unconsumed-port",
  severity: "warning",
  check(impl) {
    const ds = draws(impl);
    const ordered = new Set(
      impl.nodes.flatMap((n) =>
        n.kind === "op"
          ? [...(n.after ?? []), ...(n.control ?? []).map((e) => (e.type === "start-when" ? e.from : e.with))]
          : [],
      ),
    );
    const found: Array<Omit<Suggestion, "rule" | "severity">> = [];
    for (const n of impl.nodes) {
      if (n.kind === "discard" || ds.some((d) => d.ref === n.id)) continue;
      const ports = portsOf(n);
      if (ports.length === 1 && ports[0] === n.id && ordered.has(n.id)) continue;
      for (const p of ports)
        if (!ds.some((d) => d.ref === p)) found.push({ at: `${impl.id}/${p}`, message: "nothing takes it" });
    }
    return found;
  },
};

/** An op's output drawn only by measured amounts: where does the rest go? (Inputs with a stated total are #38's split arithmetic.) */
const unconsumedRest: Rule = {
  id: "unconsumed-rest",
  severity: "warning",
  check(impl) {
    const ds = draws(impl);
    const found: Array<Omit<Suggestion, "rule" | "severity">> = [];
    for (const n of impl.nodes) {
      if (n.kind !== "op") continue;
      const whole = ds.filter((d) => d.ref === n.id);
      if (whole.some(takesRest)) continue;
      for (const p of portsOf(n)) {
        const mine = p === n.id ? whole : ds.filter((d) => d.ref === p).concat(whole);
        if (mine.length && !mine.some(takesRest))
          found.push({
            at: `${impl.id}/${p}`,
            message: `only measured amounts are taken (${list(mine)}); the rest has no consumer`,
          });
      }
    }
    return found;
  },
};

/**
 * A source's own estimate of an amount ("1 medium onion, minced (about 1 cup)") that the library's
 * Product facts (USDA FDC portions) put more than 25% away. Either the source rounds generously or
 * the fact doesn't fit this prep; the author decides which.
 */
const equivalentMismatch: Rule = {
  id: "equivalent-mismatch",
  severity: "warning",
  check(impl, lib) {
    const found: Finding[] = [];
    for (const n of impl.nodes) {
      if (n.kind !== "input" || !n.equivalent || typeof n.qty !== "string" || n.qty.startsWith("$")) continue;
      const [stated, said] = [parseQuantity(n.qty), parseQuantity(n.equivalent.qty)];
      const predicted = convertQuantity(stated, said, conversionsOf(lib, n.product));
      const [p, s] = [predicted?.terms[0], said.terms[0]];
      if (!p || !s || predicted!.terms.length !== 1 || said.terms.length !== 1) continue;
      // Compare midpoints of any ranges.
      const mid = (t: typeof p) =>
        t.hi
          ? (Number(t.lo.n) / Number(t.lo.d) + Number(t.hi.n) / Number(t.hi.d)) / 2
          : Number(t.lo.n) / Number(t.lo.d);
      const ratio = mid(s) / mid(p);
      if (ratio > 1.25 || ratio < 0.8) {
        const pct = Math.round((ratio - 1) * 100);
        found.push({
          at: `${impl.id}/${n.id}`,
          message: `the source says ${displayQuantity(stated)} is ${displayQuantity(said)}; the ${n.product} facts give ${displayQuantity(predicted!)} (the source is ${pct > 0 ? "+" : ""}${pct}%)`,
        });
      }
    }
    return found;
  },
};

/** @experimental */
export const RULES: readonly Rule[] = [
  doubleUse,
  impossibleControl,
  unconsumedPort,
  unconsumedRest,
  equivalentMismatch,
];

/** @experimental */
export function lintImplementation(impl: Implementation, lib: Library, rules: readonly Rule[] = RULES): Suggestion[] {
  return rules.flatMap((r) => r.check(impl, lib).map((s) => ({ rule: r.id, severity: r.severity, ...s })));
}

/** @experimental */
export interface MaturitySuggestion {
  readonly rule: "maturity-l1" | "maturity-l2";
  readonly at: string;
  readonly suggest: string;
}

/** @experimental */
export function maturitySuggestions(impl: Implementation): MaturitySuggestion[] {
  if (impl.maturity !== "L0") return [];
  const ingredientCount = impl.raw_ingredients?.length ?? 0;
  return [
    {
      rule: "maturity-l1",
      at: impl.id,
      suggest: `Parse the ${ingredientCount} raw ingredient lines into quantities, units, and resolved Products.`,
    },
    {
      rule: "maturity-l2",
      at: impl.id,
      suggest: "Add ingredient-to-operation edges, time models, and equipment.",
    },
  ];
}
