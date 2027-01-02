import type { Decision, Expansion, XControlEdge, XNode } from "../core/index.ts";

/**
 * One Cook of a plan (meal prep, #413): what it makes, and when each output is served.
 * Times are integer seconds relative to the plan's deadline T = 0, as in `ScheduleOptions.serveBy`.
 * @experimental
 */
export interface PlannedCook {
  /** Prefixes the Cook's node paths and output ports ("monday/risotto"): lowercase letters, digits, "-", and "_". */
  readonly name: string;
  readonly expansion: Expansion;
  /** When the Cook's outputs are served; T when absent. */
  readonly serveAt?: number;
  /** Outputs served at another time than `serveAt`, by output port. */
  readonly serveBy?: Readonly<Record<string, number>>;
}

const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * Several Cooks as one expansion and its serve-by times, for `schedule`, `replan`, and `validateTimeline`:
 * one cook and one kitchen across all of them. A sub-recipe two Cooks use is made once for each.
 * The combined `root` and `factor` are the first Cook's.
 * @experimental
 */
export function combineCooks(cooks: readonly PlannedCook[]): {
  readonly expansion: Expansion;
  readonly serveBy: Readonly<Record<string, number>>;
} {
  const [first] = cooks;
  if (!first) throw new Error("combineCooks: no cooks");
  const names = new Set<string>();
  for (const { name } of cooks) {
    if (!NAME.test(name)) throw new Error(`combineCooks: bad name "${name}"`);
    if (names.has(name)) throw new Error(`combineCooks: two cooks named "${name}"`);
    names.add(name);
  }
  const parts = cooks.map((cook) => prefixed(cook.expansion, cook.name));
  const serveBy = Object.fromEntries(
    cooks.flatMap(({ name, expansion, serveAt, serveBy = {} }) => [
      ...(serveAt === undefined ? [] : Object.keys(expansion.outputs).map((port) => [`${name}/${port}`, serveAt])),
      // Later entries win; an unknown port stays in, so `schedule` reports it.
      ...Object.entries(serveBy).map(([port, at]) => [`${name}/${port}`, at]),
    ]),
  ) as Record<string, number>;
  return {
    expansion: {
      root: first.expansion.root,
      factor: first.expansion.factor,
      nodes: parts.flatMap((p) => p.nodes),
      selections: parts.flatMap((p) => p.selections),
      decisions: parts.flatMap((p) => p.decisions),
      batches: parts.flatMap((p) => p.batches),
      dropped: parts.flatMap((p) => p.dropped),
      issues: parts.flatMap((p) => p.issues),
      warnings: parts.flatMap((p) => p.warnings),
      outputs: Object.assign({}, ...parts.map((p) => p.outputs)) as Record<string, string>,
    },
    serveBy,
  };
}

/** The expansion with every node path, ref, and output port under `name/`. */
function prefixed(exp: Expansion, name: string): Expansion {
  const at = (path: string) => `${name}/${path}`;
  const control = (edge: XControlEdge): XControlEdge =>
    edge.type === "start-when" ? { ...edge, from: at(edge.from) } : { ...edge, with: at(edge.with) };
  const decision = (d: Decision): Decision => ({
    ...d,
    path: at(d.path),
    ...(d.members ? { members: d.members.map(decision) } : {}),
  });
  const node = (x: XNode): XNode => ({
    ...x,
    path: at(x.path),
    ...(x.equipmentFrom && { equipmentFrom: at(x.equipmentFrom) }),
    inputs: x.inputs.map((e) => ({
      ...e,
      from: at(e.from),
      ...(e.timingBasis
        ? { timingBasis: { ...e.timingBasis, draw: { ...e.timingBasis.draw, from: at(e.timingBasis.draw.from) } } }
        : {}),
    })),
    after: x.after.map(at),
    ...(x.inputDraws && {
      inputDraws: new Map(
        [...x.inputDraws].map(([index, draws]) => [
          index,
          draws.map((draw) => (typeof draw === "string" ? draw : { ...draw, at: at(draw.at) })),
        ]),
      ),
    }),
    ...(x.control ? { control: x.control.map(control) } : {}),
    ...(x.boundFrom === undefined ? {} : { boundFrom: at(x.boundFrom) }),
    ...(x.batch === undefined ? {} : { batch: at(x.batch) }),
  });
  return {
    ...exp,
    nodes: exp.nodes.map(node),
    selections: exp.selections.map((s) => ({
      ...s,
      at: at(s.at),
      ...(s.batch === undefined ? {} : { batch: at(s.batch) }),
    })),
    decisions: exp.decisions.map(decision),
    batches: exp.batches.map((b) => ({
      ...b,
      path: at(b.path),
      ...(b.continuing && { continuing: at(b.continuing) }),
      members: b.members.map((m) => ({ ...m, path: at(m.path) })),
    })),
    dropped: exp.dropped.map((d) => ({ ...d, path: at(d.path) })),
    issues: exp.issues.map((i) => `${name}: ${i}`),
    warnings: exp.warnings.map((w) => `${name}: ${w}`),
    outputs: Object.fromEntries(Object.entries(exp.outputs).map(([port, ref]) => [at(port), at(ref)])),
  };
}
