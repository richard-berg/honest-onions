// Two short availability windows force twelve minutes between cooking and finishing.
// Use the engine's real export so the oracle must distinguish quality from feasibility.
import { Implementation } from "../../packages/recipe-schema/src/index.ts";
import { buildLibrary, expand } from "../../packages/engines/src/core/index.ts";
import { scheduleProblem } from "../../packages/engines/src/schedule/index.ts";
import { equipmentId, productId, techniqueId } from "../../packages/engines/test/references.ts";
import { compare } from "./compare.mjs";

function forcedWait(max) {
  const impl = Implementation.parse({
    id: "hot-pan",
    produces: [{ port: "out", product: productId("sauce") }],
    params: {},
    equipment: { pan: { type: equipmentId("skillet") } },
    nodes: [
      {
        id: "cook",
        kind: "op",
        technique: techniqueId("saute"),
        text: "Cook the onions.",
        uses: ["pan"],
        time: { attention: "active", duration: "4 min" },
        ...(max ? { storage: [{ max }] } : {}),
      },
      {
        id: "finish",
        kind: "op",
        technique: techniqueId("mix"),
        text: "Finish the sauce.",
        in: ["cook"],
        uses: ["pan"],
        time: { attention: "active", duration: "1 min" },
      },
    ],
    outputs: { out: { from: "finish" } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  const exp = expand(lib, impl.id);
  const opts = {
    mode: "jit",
    available: [
      [-1020, -780],
      [-60, 0],
    ],
  };
  const problem = scheduleProblem(exp, lib, opts);
  const [edge] = problem.tasks.find(({ node }) => node === "cook").successors;
  return { edge, ...compare(problem, exp, lib, opts, process.argv[2]) };
}
console.log(JSON.stringify([forcedWait(), forcedWait("2 h"), forcedWait("10 min")]));
