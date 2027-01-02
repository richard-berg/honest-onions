import {
  type Implementation,
  type Node,
  type Rational,
  type Term,
  type UseOption,
  ZERO,
  add,
  cmp,
  convertQuantity,
  displayQuantity,
  isCanonicalQuantity,
  mul,
  parseQuantity,
  rat,
} from "@honestonions/recipe-schema";
import {
  type Expansion,
  type Library,
  branchOwners,
  conversionsOf,
  nearestOps,
  nodeOfRef,
  refOf,
  slotTypes,
  sourcesOf,
} from "../core/index.ts";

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
 * Each rule checks one Implementation deterministically. The library supplies Product facts.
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
  /** Choices required to reach this draw, from the outermost to the innermost. */
  readonly path?: readonly { choice: string; key: string }[];
  /** An Implementation output: what is left over, which may be nothing. */
  readonly output?: boolean;
  /** A discard's draw: what is thrown away, which may be nothing. */
  readonly discard?: boolean;
}

function draws(impl: Implementation): Draw[] {
  const out: Draw[] = [];
  const owners = branchOwners(impl);
  function path(id: string, option?: string) {
    const steps = option === undefined ? [] : [{ choice: id, key: option }];
    let owner = owners.get(id);
    while (owner && steps.length <= owners.size) {
      steps.push({ choice: owner.choice.id, key: owner.key });
      owner = owners.get(owner.choice.id);
    }
    return steps.reverse();
  }
  const addBindings = (by: string, bind: UseOption["bind"], option?: string) => {
    for (const b of Object.values(bind ?? {})) {
      if (!b.from) continue;
      out.push({
        ref: b.from,
        ...(b.qty !== undefined ? { qty: b.qty } : {}),
        by,
        path: path(by, option),
      });
    }
  };
  for (const n of impl.nodes) {
    if ("in" in n) {
      for (const i of n.in ?? []) {
        const obj = typeof i === "string" ? undefined : i;
        out.push({
          ref: refOf(i),
          ...(obj?.qty !== undefined ? { qty: obj.qty } : {}),
          ...(obj?.as_needed ? { asNeeded: true } : {}),
          ...(n.kind === "discard" ? { discard: true } : {}),
          by: n.id,
          path: path(n.id),
        });
      }
    }
    if (n.kind === "use") addBindings(n.id, n.bind);
    if (n.kind === "choice") {
      for (const [key, option] of Object.entries(n.options)) if ("bind" in option) addBindings(n.id, option.bind, key);
    }
  }
  // An output alongside measured draws is what's left (the menu's leftover pie).
  for (const [port, o] of Object.entries(impl.outputs))
    out.push({ ref: o.from, qty: "remainder", by: `output ${port}`, output: true });
  return out;
}

const takesAll = (d: Draw) => d.qty === undefined && !d.asNeeded;
const takesRest = (d: Draw) => d.qty === undefined || d.qty === "remainder";
const list = (ds: readonly Draw[]) => ds.map((d) => d.by).join(", ");

/** Keep draws that can occur together for a whole or remainder check. */
function competing(ds: Draw[], takes: (d: Draw) => boolean) {
  // Each choice contributes one option. Keep the one with the most takers,
  // then the most other draws, so a whole draw and a partial one still conflict.
  function together(group: Draw[], depth: number): Draw[] {
    const result: Draw[] = [];
    for (const [choice, draws] of Map.groupBy(group, (d) => d.path?.[depth]?.choice)) {
      if (choice === undefined) {
        result.push(...draws);
        continue;
      }
      let chosen: Draw[] = [];
      let most = 0;
      for (const option of Map.groupBy(draws, (d) => d.path?.[depth]?.key).values()) {
        const active = together(option, depth + 1);
        const count = active.filter(takes).length;
        if (count > most || (count === most && active.length > chosen.length)) {
          chosen = active;
          most = count;
        }
      }
      result.push(...chosen);
    }
    return result;
  }
  if (ds.some((d) => d.path?.length)) ds = together(ds, 0);
  return { takers: ds.filter(takes), others: ds.filter((d) => !takes(d)) };
}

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
      const { takers: whole, others } = competing(mine, (d) => d.ref === id && takesAll(d));
      if (whole.length > 1) {
        found.push({ at: `${impl.id}/${id}`, message: `taken whole by more than one step: ${list(whole)}` });
        continue;
      }
      if (whole.length && others.length) {
        found.push({
          at: `${impl.id}/${id}`,
          message: `taken whole by ${list(whole)}, but also drawn by ${list(others)}; split it with quantities and "remainder"`,
        });
        continue;
      }
      for (const [ref, same] of Map.groupBy(ds, (d) => d.ref)) {
        const { takers: all, others: partial } = competing(same, takesAll);
        if (all.length > 1) {
          found.push({ at: `${impl.id}/${ref}`, message: `taken whole by more than one step: ${list(all)}` });
          continue;
        }
        const { takers: rest } = competing(same, (d) => takesRest(d) && !d.asNeeded);
        if (rest.length > 1) {
          found.push({ at: `${impl.id}/${ref}`, message: `the rest goes to more than one place: ${list(rest)}` });
          continue;
        }
        if (all.length && partial.length)
          found.push({
            at: `${impl.id}/${ref}`,
            message: `taken whole by ${list(all)} and partly by ${list(partial)}; the whole draw should be "remainder"`,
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
    for (const node of impl.nodes)
      if (node.kind === "choice")
        for (const option of Object.values(node.options))
          if ("inline" in option) {
            const result = option.result;
            if (typeof result === "string" || "after" in result)
              ds.push({ by: node.id, ref: typeof result === "string" ? result : result.after });
          }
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

/**
 * Warn when an op's output has only measured draws and nothing takes the rest.
 * The split rules check stated totals on inputs and uses separately.
 */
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
      if (n.kind !== "input" || !n.equivalent || typeof n.qty !== "string" || !isCanonicalQuantity(n.qty)) continue;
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
          message: `the source says ${displayQuantity(stated)} is ${displayQuantity(said)}; the ${lib.products.get(n.product)?.slug ?? n.product} facts give ${displayQuantity(predicted!)} (the source is ${pct > 0 ? "+" : ""}${pct}%)`,
        });
      }
    }
    return found;
  },
};

/** An input or use with one exact stated amount, its measured draws converted to its unit, and who takes the rest. */
interface Split {
  readonly node: Node;
  readonly total: Term;
  readonly measured: readonly Draw[];
  /** Every draw that takes the rest (or all of it): `partly-consumed` is quiet while there is one. */
  readonly restTakers: readonly Draw[];
  /** The rest takers that need something left: not as-needed draws, Implementation outputs, or discards, which may get nothing. */
  readonly waiting: readonly Draw[];
  readonly takenLo: Rational;
  readonly takenHi: Rational;
}

/** The ways a stated amount is split, in node order; a node whose amounts don't compare exactly is skipped. */
function splits(impl: Implementation, lib: Library): Split[] {
  const ds = draws(impl);
  const out: Split[] = [];
  for (const n of impl.nodes) {
    if (n.kind !== "input" && n.kind !== "use") continue;
    const qty = n.qty;
    // Rates ($param amounts) and unquantified inputs aren't split arithmetic.
    if (typeof qty !== "string" || !isCanonicalQuantity(qty)) continue;
    const stated = parseQuantity(qty);
    const total = stated.terms.length === 1 ? stated.terms[0] : undefined;
    if (!total || total.approx || total.bound) continue;
    const mine = ds.filter((d) => d.ref === n.id);
    const measured = mine.filter((d) => d.qty !== undefined && d.qty !== "remainder" && !d.asNeeded);
    if (!measured.length) continue;
    const terms: Term[] = [];
    for (const d of measured) {
      const dq = d.qty;
      if (dq === undefined || !isCanonicalQuantity(dq)) break;
      const parsed = parseQuantity(dq);
      const one = parsed.terms.length === 1 ? parsed.terms[0] : undefined;
      // Across dimensions this goes through the Product's facts, which only approximate: not comparable exactly.
      const converted = one ? convertQuantity({ terms: [one] }, stated, conversionsOf(lib, n.product)) : undefined;
      const t = converted?.terms.length === 1 ? converted.terms[0] : undefined;
      if (!t || t.approx || t.bound) break;
      terms.push(t);
    }
    if (terms.length !== measured.length) continue;
    let takenLo = ZERO;
    let takenHi = ZERO;
    for (const t of terms) {
      takenLo = add(takenLo, t.lo);
      takenHi = add(takenHi, t.hi ?? t.lo);
    }
    const restTakers = mine.filter(takesRest);
    out.push({
      node: n,
      total,
      measured,
      restTakers,
      waiting: restTakers.filter((d) => !d.asNeeded && !d.output && !d.discard),
      takenLo,
      takenHi,
    });
  }
  return out;
}

/** How much is taken, as a cook reads it. */
const displayTaken = (s: Split): string =>
  displayQuantity({
    terms: [
      {
        approx: false,
        lo: s.takenLo,
        ...(cmp(s.takenHi, s.takenLo) > 0 ? { hi: s.takenHi } : {}),
        ...(s.total.unit !== undefined ? { unit: s.total.unit } : {}),
      },
    ],
  });

/** Measured draws take more than a stated amount, or all of it while a step still waits for the rest. */
const splitOverdraw: Rule = {
  id: "split-overdraw",
  severity: "warning",
  check(impl, lib) {
    const found: Finding[] = [];
    for (const s of splits(impl, lib)) {
      const total = displayQuantity({ terms: [s.total] });
      if (cmp(s.takenLo, s.total.hi ?? s.total.lo) > 0)
        found.push({
          at: `${impl.id}/${s.node.id}`,
          message: `measured draws take ${displayTaken(s)} (${list(s.measured)}), more than its ${total}`,
        });
      else if (cmp(s.takenLo, s.total.hi ?? s.total.lo) === 0 && s.waiting.length)
        found.push({
          at: `${impl.id}/${s.node.id}`,
          message: `measured draws take all of its ${total} (${list(s.measured)}), leaving nothing for ${list(s.waiting)}`,
        });
    }
    return found;
  },
};

/** Measured draws take less than a stated amount, and nothing takes the rest. */
const partlyConsumed: Rule = {
  id: "partly-consumed",
  severity: "warning",
  check(impl, lib) {
    const found: Finding[] = [];
    for (const s of splits(impl, lib)) {
      if (s.restTakers.length || cmp(s.takenHi, s.total.lo) >= 0) continue;
      found.push({
        at: `${impl.id}/${s.node.id}`,
        message: `measured draws take only ${displayTaken(s)} of its ${displayQuantity({ terms: [s.total] })} (${list(s.measured)}), and nothing takes the rest: draw it with "remainder", discard it, or keep it as an output`,
      });
    }
    return found;
  },
};

// Equipment types have stable identities even when a recipe names the slot differently.
const OVEN = "e-jpjd4fvmnj6";

/** Each oven slot in use needs a setting or a preheat effect on that slot. */
const ovenTemperatureMissing: Rule = {
  id: "oven-temperature-missing",
  severity: "warning",
  check(impl) {
    const ops = impl.nodes.filter((n) => n.kind === "op");
    const unset = new Set(
      Object.entries(impl.equipment ?? {}).flatMap(([slot, spec]) => (slotTypes(spec).includes(OVEN) ? [slot] : [])),
    );
    for (const op of ops) {
      for (const slot of Object.keys(op.settings ?? {})) unset.delete(slot);
      for (const slot of Object.keys(op.effects ?? {})) unset.delete(slot);
    }
    const findings: Finding[] = [];
    for (const op of ops) {
      for (const slot of op.uses ?? []) {
        if (unset.delete(slot))
          findings.push({
            at: `${impl.id}/${op.id}`,
            message: `uses the oven "${slot}", but no step sets its temperature`,
          });
      }
    }
    return findings;
  },
};

/** @experimental */
export const RULES: readonly Rule[] = [
  doubleUse,
  impossibleControl,
  unconsumedPort,
  unconsumedRest,
  equivalentMismatch,
  splitOverdraw,
  partlyConsumed,
  ovenTemperatureMissing,
];

/** @experimental */
export function lintImplementation(impl: Implementation, lib: Library, rules: readonly Rule[] = RULES): Suggestion[] {
  return rules.flatMap((r) => r.check(impl, lib).map((s) => ({ rule: r.id, severity: r.severity, ...s })));
}

/**
 * One finding as a line of text: "warning split-overdraw soup/oil: …", marked when a fixture records it in `expect.lint`.
 * @experimental
 */
export function formatSuggestion(s: Suggestion, expected = false): string {
  return `${s.severity} ${s.rule} ${s.at}: ${s.message}${expected ? " (expected: recorded in expect.lint)" : ""}`;
}

/**
 * Findings grouped by recipe, for `pnpm hon lint`: each Implementation id on a line of its own, then its
 * findings indented two spaces, groups in the order given, separated by a blank line; a recipe with no
 * findings is left out. `expected` holds `"<rule> <at>"` keys from the fixtures' `expect.lint`.
 * @experimental
 */
export function renderLint(
  groups: readonly { readonly impl: string; readonly found: readonly Suggestion[] }[],
  expected: ReadonlySet<string> = new Set(),
): string {
  const shown = groups.filter((g) => g.found.length);
  if (!shown.length) return "no lint findings";
  return shown
    .map((g) =>
      [g.impl, ...g.found.map((s) => `  ${formatSuggestion(s, expected.has(`${s.rule} ${s.at}`))}`)].join("\n"),
    )
    .join("\n\n");
}

export { type RefactorSuggestion, refactorSuggestions } from "./refactor.ts";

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

/**
 * Peterson's (2025) structural counts for an expansion, and his complexity score
 * `0.5·branches + 0.35·actions + 0.15·ingredients` (not validated against cooks; informational only).
 * @experimental
 */
export interface StructureMetrics {
  /** Steps: the expansion's op nodes. */
  readonly actions: number;
  /** Steps with no step before them: where parallel work starts (a linear recipe has 1). */
  readonly branches: number;
  /** Leaf ingredients: non-utility inputs the parent doesn't feed, bought uses, and each chosen option's products. */
  readonly ingredients: number;
  /** Exact; always a whole number of hundredths. */
  readonly complexity: Rational;
}

/**
 * Counts an expansion's steps, branches, and leaf ingredients, and scores them (Peterson 2025).
 * @experimental
 */
export function structureMetrics(exp: Expansion): StructureMetrics {
  const near = nearestOps(exp);
  let actions = 0;
  let branches = 0;
  let ingredients = 0;
  for (const x of exp.nodes) {
    if (x.node.kind === "op") {
      actions++;
      if (!sourcesOf(x).some((p) => near(p).length > 0)) branches++;
    } else if (x.node.kind === "input") {
      if (!x.node.utility && x.boundFrom === undefined) ingredients++;
    } else if (x.node.kind === "use") {
      if (x.bought || x.unresolved) ingredients++;
    } else if (x.node.kind === "choice" && x.option !== undefined) {
      const option = x.node.options[x.option];
      if (option === undefined || "select" in option || "inline" in option) continue;
      if (option.inputs) ingredients += option.inputs.filter((i) => !i.utility).length;
      else if (option.product !== undefined) ingredients++;
    }
  }
  const complexity = add(
    add(mul(rat(1, 2), rat(branches)), mul(rat(7, 20), rat(actions))),
    mul(rat(3, 20), rat(ingredients)),
  );
  return { actions, branches, ingredients, complexity };
}

/**
 * Metrics for `pnpm hon metrics`: each Implementation id on a line of its own, then three indented
 * lines (critical path, counts, complexity), groups in the order given, separated by a blank line.
 * The critical path comes from `criticalPath()` in `schedule`, which this folder can't import.
 * @experimental
 */
export function renderMetrics(
  groups: readonly {
    readonly impl: string;
    readonly structure: StructureMetrics;
    readonly critical: { readonly seconds: number; readonly steps: number; readonly untimed: number };
  }[],
): string {
  return groups
    .map((g) => {
      const { seconds, steps, untimed } = g.critical;
      const under = seconds < 3600;
      const path = displayQuantity({
        terms: [{ approx: false, lo: under ? rat(seconds, 60) : rat(seconds, 3600), unit: under ? "min" : "h" }],
      });
      const hundredths = (g.structure.complexity.n * 100n) / g.structure.complexity.d;
      return [
        g.impl,
        `  critical path: ${path} typical, ${steps} step${steps === 1 ? "" : "s"}${untimed > 0 ? ` (${untimed} without a time)` : ""}`,
        `  actions ${g.structure.actions}, branches ${g.structure.branches}, ingredients ${g.structure.ingredients}`,
        `  complexity ${hundredths / 100n}.${String(hundredths % 100n).padStart(2, "0")} (Peterson 2025: 0.5 × branches + 0.35 × actions + 0.15 × ingredients)`,
      ].join("\n");
    })
    .join("\n\n");
}
