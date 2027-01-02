// The same ingredients and edges can describe different measurements (#162).
import {
  Bundle,
  FORMAT,
  localReferenceId,
  type InItem,
  type InputNode,
  type Node,
  type OpNode,
} from "@honestonions/recipe-schema";
import { expect, test } from "vitest";
import { bundleGraph, score, total } from "../src/eval.ts";
import { resultsTable } from "../src/report.ts";

const nuts: InputNode = {
  id: "nuts",
  kind: "input",
  product: localReferenceId("p", "nuts"),
  qty: "1 [cup_us]",
  measured: "before",
  equivalent: { qty: "120 g", measured: "after" },
  provenance: { spans: ["src-bowl ingredient 1"] },
};

function mix(id: string, step: number, ...items: InItem[]): OpNode {
  return {
    id,
    kind: "op",
    technique: localReferenceId("t", "mix"),
    text: "Mix.",
    in: items,
    provenance: { spans: [`src-bowl step ${String(step)}`] },
  };
}

function bowl(...nodes: Node[]): Bundle {
  return Bundle.parse({
    format: FORMAT,
    implementations: [
      {
        id: "bowl",
        params: { guests: { kind: "quantity", default: "2 {guest}" } },
        produces: [{ port: "out", product: localReferenceId("p", "bowl") }],
        nodes,
        outputs: { out: { from: nodes.at(-1)?.id } },
      },
    ],
  });
}

const draw = (qty: string, from = "nuts") => ({ from, qty });
const first = draw("1/4 [cup_us]");
const last = draw("3/4 [cup_us]");
const split = bowl(nuts, mix("stir", 1, first), mix("finish", 2, "stir", last));
const gold = bundleGraph(split);

test("self-scoring counts both measurements and each destination of a divided input", () => {
  const same = score(gold, split);
  expect(same.measurementOrder).toEqual({ hit: 2, total: 2 });
  expect(same.dividedAmount).toEqual({ hit: 2, total: 2 });
});

test("swapping both labels and portions loses credit even with identical totals and edges", () => {
  const swapped = score(
    gold,
    bowl(
      { ...nuts, measured: "after", equivalent: { qty: "120 g", measured: "before" } },
      mix("stir", 1, last),
      mix("finish", 2, "stir", first),
    ),
  );
  expect(swapped.dataRecall).toEqual({ hit: 3, total: 3 });
  expect(swapped.dataPrecision).toEqual(swapped.dataRecall);
  expect(swapped.quantity).toEqual({ hit: 1, total: 1 });
  expect(swapped.unit).toEqual(swapped.quantity);
  expect(swapped.measurementOrder).toEqual({ hit: 0, total: 2 });
  expect(swapped.dividedAmount).toEqual({ hit: 0, total: 2 });
});

test("only explicit labels count and omitted predictions miss", () => {
  const partial = bowl({ ...nuts, measured: undefined }, mix("stir", 1, first));
  expect(score(gold, partial).measurementOrder).toEqual({ hit: 1, total: 2 });
  expect(score(gold, partial).dividedAmount).toEqual({ hit: 1, total: 2 });
  expect(score(bundleGraph(partial), split).measurementOrder).toEqual({ hit: 1, total: 1 });
  expect(score(bundleGraph(partial), split).dividedAmount).toEqual({ hit: 0, total: 0 });
  const absent = bowl(mix("finish", 2));
  expect(score(gold, absent).measurementOrder).toEqual({ hit: 0, total: 2 });
  expect(score(gold, absent).dividedAmount).toEqual({ hit: 0, total: 2 });
});

test("a sub-recipe's demand and an unquantified input don't specify preparation order", () => {
  const unlabelled = bowl(
    { ...nuts, qty: undefined, equivalent: undefined },
    {
      kind: "use",
      id: "sauce",
      product: localReferenceId("p", "sauce"),
      measured: "after",
      qty: "1 g",
      select: { buy: {} },
    },
    mix("finish", 2, "sauce", "nuts"),
  );
  expect(score(bundleGraph(unlabelled), unlabelled).measurementOrder).toEqual({ hit: 0, total: 0 });
});

test("compares exact amounts in compatible units at aligned steps, independent of node ids and order", () => {
  const renamed = bowl(
    { ...nuts, id: "raw-nuts" },
    mix("end", 2, "begin", draw("12 [tbs_us]", "raw-nuts")),
    mix("begin", 1, draw("4 [tbs_us]", "raw-nuts")),
  );
  expect(score(gold, renamed).dividedAmount).toEqual({ hit: 2, total: 2 });
  const close = bowl(
    nuts,
    mix("stir", 1, draw("25000000000000001/100000000000000000 [cup_us]")),
    mix("finish", 2, last),
  );
  expect(score(gold, close).dividedAmount).toEqual({ hit: 1, total: 2 });
});

test("a numeric draw beside a remainder has one gold amount and a percentage stays a share", () => {
  const share = bowl(nuts, mix("stir", 1, draw("25 %")), mix("finish", 2, "stir", draw("remainder")));
  expect(score(bundleGraph(share), share).dividedAmount).toEqual({ hit: 1, total: 1 });
  expect(score(bundleGraph(share), split).dividedAmount).toEqual({ hit: 0, total: 1 });
});

test("draw rates follow the recipe's default yield and unresolved rates are missing", () => {
  const rate = (unit: string) =>
    bowl(nuts, mix("stir", 1, draw(`1/8 [cup_us] per ${unit}`)), mix("finish", 2, "stir", last));
  expect(score(gold, rate("{guest}")).dividedAmount).toEqual({ hit: 2, total: 2 });
  expect(score(gold, rate("{slice}")).dividedAmount).toEqual({ hit: 1, total: 2 });
  expect(score(bundleGraph(rate("{slice}")), split).dividedAmount).toEqual({ hit: 1, total: 1 });
});

test.each([true, false])(
  "an intermediate step cannot overwrite a direct draw's rate (direct first: %s)",
  (directFirst) => {
    function toastedBowl(qty: string) {
      const direct = draw(qty);
      const toasted = draw("2 g", "toast");
      const bundle = bowl(
        { ...nuts, qty: "12 g", equivalent: undefined },
        mix("toast", 1, draw("4 g")),
        mix("stir", 2, ...(directFirst ? [direct, toasted] : [toasted, direct])),
        mix("finish", 3, "stir", draw("remainder"), draw("remainder", "toast")),
      );

      return Bundle.parse(bundle);
    }

    // Only the direct one is 3 g per guest.
    const rate = toastedBowl("3 g per {guest}");
    expect(score(bundleGraph(rate), rate).dividedAmount).toEqual({ hit: 3, total: 3 });
    expect(score(bundleGraph(toastedBowl("2 g")), rate).dividedAmount).toEqual({ hit: 2, total: 3 });
    expect(score(bundleGraph(rate), toastedBowl("6 g")).dividedAmount).toEqual({ hit: 3, total: 3 });
  },
);

test("a removed input leaves the surviving draws' positions uncertain", () => {
  const open: InputNode = { kind: "input", id: "open", product: nuts.product, open: true };
  const side: InputNode = { kind: "input", id: "side", product: nuts.product, qty: "2 g" };
  const withOpen = (qty: string) =>
    bowl(
      open,
      nuts,
      side,
      mix("stir", 1, "open", draw(qty), draw("2 g", "side")),
      mix("finish", 2, "stir", draw("remainder")),
    );
  // Removing the unbound input moves the 2 g side into the rate's original position.
  const rate = withOpen("3 g per {guest}");
  const literal = withOpen("2 g");
  expect(score(bundleGraph(literal), rate).dividedAmount).toEqual({ hit: 0, total: 1 });
  expect(score(bundleGraph(rate), literal).dividedAmount).toEqual({ hit: 0, total: 0 });
});

test("ambiguous or implicit draws never supply a gold amount or a lucky match", () => {
  const repeated = bowl(
    nuts,
    mix("stir", 1, draw("3/8 [cup_us] per {guest}"), draw("1/8 [cup_us] per {guest}")),
    mix("finish", 2, "stir", last),
  );
  expect(
    bundleGraph(repeated)
      .draws?.filter((d) => d.to === "stir")
      .map((d) => d.qty),
  ).toEqual([last.qty, first.qty]);
  expect(score(gold, repeated).dividedAmount).toEqual({ hit: 1, total: 2 });
  expect(score(bundleGraph(repeated), split).dividedAmount).toEqual({ hit: 1, total: 1 });
  const unclear = bowl(nuts, mix("stir", 1, { ...first, as_needed: true }), mix("finish", 2, draw("3/4-1 [cup_us]")));
  expect(score(bundleGraph(unclear), split).dividedAmount).toEqual({ hit: 0, total: 0 });
  expect(score(gold, unclear).dividedAmount).toEqual({ hit: 0, total: 2 });
});

test("different ports and paths through inferred steps are not labelled splits", () => {
  const ports = bowl(
    nuts,
    mix("prep", 1, "nuts"),
    mix("stir", 2, draw("1 g", "prep.a")),
    mix("finish", 3, "stir", draw("2 g", "prep.b")),
  );
  const hidden = bowl(
    nuts,
    { ...mix("take", 1, first), provenance: { inferred: true } },
    mix("stir", 1, "take"),
    mix("finish", 2, "stir", last),
  );
  for (const bundle of [ports, hidden]) {
    expect(score(bundleGraph(bundle), bundle).dividedAmount).toEqual({ hit: 0, total: 0 });
  }
});

test("a merged step cannot identify which portion it received", () => {
  const merged = bowl(nuts, {
    ...mix("both", 1, first),
    provenance: { spans: ["src-bowl step 1", "src-bowl step 2"] },
  });
  expect(score(gold, merged).dividedAmount).toEqual({ hit: 0, total: 2 });
  const rest = bowl(nuts, mix("stir", 1, first), mix("finish", 2, "stir", draw("remainder")));
  expect(score(bundleGraph(rest), merged).dividedAmount).toEqual({ hit: 0, total: 1 });
});

test("reports pooled hits and denominators, with n/a where gold has no labels", () => {
  const one = score(gold, split);
  const missed = score(
    bundleGraph(bowl({ ...nuts, equivalent: undefined }, mix("stir", 1, first), mix("finish", 2, draw("remainder")))),
    bowl(mix("finish", 2)),
  );
  const corpus = score({ ingredients: [], ops: [], edges: [] }, split);
  expect(total([one, missed, corpus])?.measurementOrder).toEqual({ hit: 2, total: 3 });
  expect(total([one, missed, corpus])?.dividedAmount).toEqual({ hit: 2, total: 3 });
  const record = (s: typeof one) => ({ valid: true, firstTry: true, calls: 3, costUsd: 0, score: s });
  const table = resultsTable([
    { name: "hand", records: [record(one), record(missed)] },
    { name: "corpus", records: [record(corpus)] },
  ]);
  expect(table).toContain("| Measurement order accuracy | 66.7% (2/3) | n/a |");
  expect(table).toContain("| Divided amount accuracy | 66.7% (2/3) | n/a |");
});
