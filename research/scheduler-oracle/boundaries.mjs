// Optional integration cases for rounding and availability boundaries.
import { Implementation, localReferenceId } from "../../packages/recipe-schema/src/index.ts";
import { buildLibrary, expand } from "../../packages/engines/src/core/index.ts";
import { scheduleProblem } from "../../packages/engines/src/schedule/index.ts";
import { loadLexicon } from "../../packages/techniques/src/index.ts";
import { compare } from "./compare.mjs";

function singleTask(time, max, options, step = "boil", role) {
  const impl = Implementation.parse({
    id: step + "-water",
    produces: [{ port: "out", product: localReferenceId("p", "water") }],
    params: {},
    nodes: [
      {
        id: step,
        kind: "op",
        technique: localReferenceId("t", step),
        text: step,
        time,
        ...(role ? { role } : {}),
        storage: [{ max }],
      },
    ],
    outputs: { out: { from: step } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  const exp = expand(lib, impl.id);
  const opts = { lexicon: loadLexicon(), ...options };
  const problem = scheduleProblem(exp, lib, opts);
  return (adjust) => {
    const input = structuredClone(problem);
    adjust?.(input);
    return compare(input, exp, lib, opts, process.argv[2]);
  };
}

const overload = singleTask(
  {
    duration: "1275 s",
    attention: { class: "intermittent", poll_cost: "86 s", poll_every: "100 s" },
  },
  "0 s",
  { mode: "relaxed", serveBy: { out: -6 } },
);
const freshness = singleTask({ duration: "1 s", attention: "active" }, "7200 s", {
  mode: "jit",
  available: [[-3619, -3618]],
});
const chill = (available) =>
  singleTask({ duration: "10-50 s", attention: "passive" }, "0 s", { mode: "jit", available }, "chill")();
const serve = singleTask(
  { duration: "30 s", attention: "active" },
  "0 s",
  {
    mode: "jit",
    service: {
      people: {
        assigned: new Map([["serve", "Ben"]]),
        roles: new Map([["Ben", ["guest"]]]),
        available: new Map([["Ben", []]]),
      },
    },
  },
  "serve",
  "guest",
);
console.log(
  JSON.stringify([
    overload(),
    freshness(),
    freshness((problem) => {
      problem.forcedWaitsAvailable = false;
    }),
    chill([
      [-40, -40],
      [0, 0],
    ]),
    chill([[-10, 0]]),
    serve(),
    // Simulate stale exports to keep testing the mismatch guard independently of rounding.
    overload((problem) => {
      problem.tasks[0].additions.push({ from: "extra", at: 300, cost: 5, load: 14 });
    }),
    freshness((problem) => {
      problem.tasks[0].deadline.max = 14400;
    }),
  ]),
);
