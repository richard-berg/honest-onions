// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildLibrary, lockFor } from "@honestonions/engines/core";
import {
  localReferenceId,
  Bundle,
  FORMAT,
  Implementation,
  canonicalJson,
  versionId,
  type Version,
} from "@honestonions/recipe-schema";
import { createApiClient } from "../src/api/client.ts";
import { ApiContext } from "../src/api/context.ts";
import { UpstreamPreview, type FollowedUpstream, type ResolvedVersion } from "../src/ui/upstream-preview.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

interface RecipeOptions {
  readonly id?: string;
  readonly stir?: string;
  readonly finish?: string;
  readonly removeStir?: boolean;
  readonly product?: string;
}

function recipe(options: RecipeOptions = {}): Version {
  const {
    id = "alice-sauce",
    stir = "Stir gently.",
    finish = "Mix until smooth.",
    removeStir = false,
    product = localReferenceId("p", "sauce"),
  } = options;

  const implementation = Implementation.parse({
    id,
    maturity: "L2",
    params: {},
    produces: [{ port: "main", product, qty: "100 g" }],
    nodes: [
      {
        id: "milk",
        kind: "use",
        product: localReferenceId("p", "milk"),
        qty: "100 g",
        measured: "after",
        select: { buy: {} },
      },
      ...(removeStir
        ? []
        : [
            {
              id: "stir",
              kind: "op",
              technique: localReferenceId("t", "stir"),
              text: stir,
              in: ["milk"],
            },
          ]),
      {
        id: "finish",
        kind: "op",
        technique: localReferenceId("t", "mix"),
        text: finish,
        in: [removeStir ? "milk" : "stir"],
      },
    ],
    outputs: { main: { from: "finish" } },
  });

  return { format: FORMAT, implementation, parents: [], lock: {} };
}

function resolved(version: Version): ResolvedVersion {
  const lib = buildLibrary([
    Bundle.parse({
      format: FORMAT,
      products: ["sauce", "broth", "milk"].map((slug) => ({ id: localReferenceId("p", slug), slug, name: slug })),
      implementations: [version.implementation],
    }),
  ]);

  expect(lib.issues).toEqual([]);
  return { version, lib };
}

function parent(child: Version, id = "lasagna"): Version {
  const implementation = Implementation.parse({
    id,
    maturity: "L2",
    params: {},
    produces: [{ port: "main", product: localReferenceId("p", "lasagna"), qty: "100 g" }],
    nodes: [
      {
        id: "sauce-layer",
        kind: "use",
        product: localReferenceId("p", "sauce"),
        qty: "100 g",
        measured: "after",
        select: { implementation: child.implementation.id },
      },
      {
        id: "assemble",
        kind: "op",
        technique: localReferenceId("t", "mix"),
        text: "Combine the layers.",
        in: ["sauce-layer"],
      },
    ],
    outputs: { main: { from: "assemble" } },
  });

  const locked = lockFor(implementation, new Map([[child.implementation.id, versionId(child)]]));
  expect(locked.issues).toEqual([]);

  return { format: FORMAT, implementation, parents: [], lock: locked.lock };
}

function followed(name: string, base: Version, upstream: Version): FollowedUpstream {
  return { name, review: { base, upstream: resolved(upstream) } };
}

function setup(local: Version, upstreams: readonly FollowedUpstream[], parents: readonly Version[] = []) {
  const versions = [
    local,
    ...parents,
    ...upstreams.flatMap(({ review }) => (review === undefined ? [] : [review.base, review.upstream.version])),
  ];
  const snapshot = canonicalJson(versions);
  const onDismiss = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);

  render(<UpstreamPreview local={resolved(local)} upstreams={upstreams} parents={parents} onDismiss={onDismiss} />);

  function expectUntouched() {
    expect(canonicalJson(versions)).toBe(snapshot);
    expect(fetch).not.toHaveBeenCalled();
  }

  expectUntouched();
  return { user: userEvent.setup(), onDismiss, expectUntouched };
}

const source = (name: string) => within(screen.getByRole("article", { name }));
const dismiss = () => screen.getByRole("button", { name: "Dismiss preview" });

function forkOrigin(base: Version, local: Version, upstream: Version) {
  return {
    base: versionId(base),
    fork: { name: "weekend/sauce", target: versionId(local) },
    upstream: { name: "sauce", target: versionId(upstream) },
  };
}

function forkPreview(base: Version, local: Version, upstream: Version, saved = false) {
  return (
    <UpstreamPreview
      name="Alice"
      fork={{
        ...(saved && { origin: forkOrigin(base, local, upstream) }),
        base,
        local,
        upstream,
        options: undefined,
        uses: [],
        compatibility: { compatibility: "compatible", reasons: [] },
      }}
    />
  );
}

const proposed = () => screen.queryByRole("region", { name: "Proposed edits to this fork" });

describe("trying resolutions in a household fork", () => {
  function withInputs(inputs: string[], options: RecipeOptions = {}) {
    const version = recipe(options);
    const salt = { id: "salt", kind: "input", product: localReferenceId("p", "salt"), qty: "1 g" };
    version.implementation = Implementation.parse({
      ...version.implementation,
      nodes: [
        ...(inputs.includes("salt") ? [salt] : []),
        ...version.implementation.nodes.map((node) => (node.id === "stir" ? { ...node, in: inputs } : node)),
      ],
    });
    return version;
  }

  test("shows the proposed input order by source when the upstream reorders a step", () => {
    const local = withInputs(["milk", "salt"]);
    render(forkPreview(local, local, withInputs(["salt", "milk"])));
    const trial = within(screen.getByRole("region", { name: "Proposed edits to this fork" }));
    expect(trial.getByText("milk, salt → salt, milk")).toBeTruthy();
  });

  test.each([
    { from: ["milk"], to: ["salt", "milk"], order: "milk → salt, milk" },
    { from: ["milk"], to: ["milk", "salt"], order: "milk → milk, salt" },
    { from: ["salt", "milk"], to: ["milk"], order: "salt, milk → milk" },
  ])("shows the input order of a step after a trial choice ($order)", async ({ from, to, order }) => {
    const base = withInputs(from);
    const local = withInputs(from, { stir: "Stir slowly." });
    const upstream = withInputs(to, { stir: "Stir briskly." });
    const saved = canonicalJson([base, local, upstream]);
    const user = userEvent.setup();
    render(forkPreview(base, local, upstream));
    expect(proposed()).toBeNull();
    await user.selectOptions(screen.getByRole("combobox", { name: /stir.*text/ }), "Keep local");
    const trial = within(screen.getByRole("region", { name: "Proposed edits to this fork" }));
    expect(trial.getByText("Order of inputs")).toBeTruthy();
    expect(trial.getByText(order)).toBeTruthy();
    expect(canonicalJson([base, local, upstream])).toBe(saved);
  });

  test("keeps choices independent, shows the combined edits against the fork and resets when a head moves", async () => {
    const base = recipe();
    const local = recipe({ stir: "Stir slowly.", finish: "Whisk." });
    const upstream = recipe({ stir: "Stir briskly.", finish: "Fold." });
    upstream.implementation.name = "A simple sauce";
    const saved = canonicalJson([base, local, upstream]);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    const { rerender } = render(forkPreview(base, local, upstream));

    expect(screen.getByRole("status").textContent).toContain("Merge conflicts (2)");
    await user.selectOptions(screen.getByRole("combobox", { name: /stir.*text/ }), "Keep local");
    expect(screen.getByRole("status").textContent).toContain("Merge conflicts (1)");
    expect(proposed()).toBeNull();
    await user.selectOptions(screen.getByRole("combobox", { name: /finish.*text/ }), "Try upstream");
    expect(screen.getByRole("status").textContent).toContain("still need validation");
    const trial = within(screen.getByRole("region", { name: "Proposed edits to this fork" }));
    expect(trial.getByText('"Whisk." → "Fold."')).toBeTruthy();
    expect(trial.getByText('(absent) → "A simple sauce"')).toBeTruthy();
    expect(trial.queryByText(/Stir/)).toBeNull();

    rerender(forkPreview(base, local, { ...upstream, meta: { message: "Revised" } }));
    expect(screen.getByRole("status").textContent).toContain("Merge conflicts (2)");
    expect(proposed()).toBeNull();
    expect(canonicalJson([base, local, upstream])).toBe(saved);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("changing either saved head invalidates the check even when the combined edits stay the same", async () => {
    const base = recipe();
    const upstream = recipe({ stir: "Stir slowly." });
    const pending = Promise.withResolvers<Response>();
    const signals: AbortSignal[] = [];
    const api = createApiClient((request) => {
      if (request.method === "GET") return Promise.resolve(Response.json(forkOrigin(base, base, upstream)));
      signals.push(request.signal);
      if (signals.length === 1) return Promise.resolve(Response.json({ issues: ["Missing milk."], findings: [] }));
      return pending.promise;
    });
    const preview = (local: Version, incoming: Version) => (
      <ApiContext.Provider value={api}>{forkPreview(base, local, incoming, true)}</ApiContext.Provider>
    );
    const user = userEvent.setup();
    const check = () => user.click(screen.getByRole("button", { name: "Check combined recipe" }));
    const { rerender } = render(preview(base, upstream));
    await check();
    await screen.findByText("Missing milk.");
    const next = { ...upstream, meta: { message: "New upstream head" } };
    rerender(preview(base, next));
    expect(screen.queryByText("Missing milk.")).toBeNull();
    await check();
    rerender(preview({ ...base, meta: { message: "New local head" } }, next));
    expect(signals[1]?.aborted).toBe(true);
    await act(async () => {
      pending.resolve(Response.json({ issues: ["Stale issue."], findings: [] }));
      await pending.promise;
    });
    expect(screen.queryByText("Stale issue.")).toBeNull();
    expect(screen.getByText(/still need validation/)).toBeTruthy();
    expect(signals).toHaveLength(2);
  });

  test("a new graph issue blocks the proposal and disappears when the choice changes", async () => {
    const measured = (qty: string, keepParam: boolean) => {
      const version = recipe();
      version.implementation = Implementation.parse({
        ...version.implementation,
        params: keepParam ? { amount: { kind: "quantity", default: "100 g" } } : {},
        nodes: version.implementation.nodes.map((node) => (node.kind === "use" ? { ...node, qty } : node)),
      });
      return version;
    };
    const user = userEvent.setup();
    render(forkPreview(measured("100 g", true), measured("110 g", false), measured("$amount", true)));
    const choice = screen.getByRole("combobox", { name: /milk.*qty/ });
    await user.selectOptions(choice, "Try upstream");
    expect(screen.getByText("invalid")).toBeTruthy();
    expect(screen.getByText(/unknown param \$amount/)).toBeTruthy();
    expect(proposed()).toBeNull();
    await user.selectOptions(choice, "Keep local");
    expect(screen.queryByText("invalid")).toBeNull();
    expect(screen.getByText("No recipe or Lock changes.")).toBeTruthy();
  });

  test("chooses the proposed pin together with its exact Lock and leaves both saved Locks alone", async () => {
    const base = parent(recipe());
    const ours = recipe({ id: "local-sauce" });
    const theirs = recipe({ id: "other-sauce" });
    const local = parent(ours);
    const upstream = parent(theirs);
    const user = userEvent.setup();
    render(forkPreview(base, local, upstream));
    await user.selectOptions(screen.getByRole("combobox", { name: /sauce-layer.*select/ }), "Try upstream");
    const trial = within(screen.getByRole("region", { name: "Proposed edits to this fork" }));
    const pin = (child: Version) =>
      canonicalJson({ pin: { implementation: child.implementation.id }, lock: versionId(child) });
    expect(trial.getByText(`${pin(ours)} → ${pin(theirs)}`)).toBeTruthy();
    expect(local.lock["sauce-layer"]).toBe(versionId(ours));
    expect(upstream.lock["sauce-layer"]).toBe(versionId(theirs));
  });

  test("summarizes trial choices separately from a Lock-only change and a no-op", async () => {
    const base = parent(recipe());
    const ours = recipe({ stir: "Stir slowly." });
    const theirs = recipe({ stir: "Stir briskly." });
    const local = parent(ours);
    const upstream = parent(theirs);
    local.implementation.name = "Local name";
    upstream.implementation.name = "Upstream name";
    const user = userEvent.setup();
    const fetch = vi.fn();
    render(
      <ApiContext.Provider value={createApiClient(fetch)}>
        {forkPreview(base, local, upstream, true)}
      </ApiContext.Provider>,
    );
    const name = screen.getByRole("combobox", { name: /implementation.*name/ });
    const pin = screen.getByRole("combobox", { name: /sauce-layer.*select/ });
    await user.selectOptions(name, "Keep local");
    expect(proposed()).toBeNull();
    await user.selectOptions(pin, "Try upstream");
    const trial = within(screen.getByRole("region", { name: "Proposed edits to this fork" }));
    const decisions = () => within(trial.getByRole("list", { name: "Your trial choices" }));
    expect(decisions().getByText(/implementation.*name.*Kept local/)).toBeTruthy();
    expect(decisions().getByText(/sauce-layer.*select.*Used upstream/)).toBeTruthy();
    expect(trial.getByText(/Only locked child Versions would change/)).toBeTruthy();
    expect(trial.getByText(new RegExp(versionId(ours) + ".*" + versionId(theirs)))).toBeTruthy();
    await user.selectOptions(pin, "Keep local");
    expect(decisions().getByText(/sauce-layer.*select.*Kept local/)).toBeTruthy();
    expect(trial.getByText("No recipe or Lock changes.")).toBeTruthy();
    expect(trial.queryByText(/Only locked child Versions/)).toBeNull();
    expect(trial.queryByText(new RegExp(versionId(theirs)))).toBeNull();
    await user.selectOptions(name, "Try upstream");
    expect(trial.getByText('"Local name" → "Upstream name"')).toBeTruthy();
    expect(trial.queryByText(/Only locked child Versions/)).toBeNull();
    await user.selectOptions(name, "Leave unresolved");
    expect(proposed()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("choosing a text field cannot resolve a separate step deletion or provenance conflict", async () => {
    const local = recipe({ stir: "Stir slowly.", finish: "Whisk." });
    const upstream = recipe({ removeStir: true, finish: "Fold." });
    local.implementation.provenance = { note: "Local" };
    upstream.implementation.provenance = { note: "Upstream" };
    const user = userEvent.setup();
    render(forkPreview(recipe(), local, upstream));
    await user.selectOptions(screen.getByRole("combobox"), "Try upstream");
    expect(screen.getByText("edit-delete")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Merge conflicts (2)");
    expect(proposed()).toBeNull();
  });
});

describe("read-only upstream preview", () => {
  test("unchanged Versions have a clean merge and no semantic changes", () => {
    const base = recipe();
    const { expectUntouched } = setup(recipe(), [followed("Alice", base, recipe())]);

    const alice = source("Alice");
    expect(alice.getByText("Clean merge")).toBeTruthy();
    expect(alice.getByText(/The combined recipe and its Lock still need validation/)).toBeTruthy();
    expect(alice.getByText("Compatible with the locked local Version.")).toBeTruthy();
    expect(alice.getByText("No recipe or Lock changes.")).toBeTruthy();
    expect(alice.queryByRole("table")).toBeNull();
    expectUntouched();
  });

  test("non-overlapping edits are grouped by named step, field and side", () => {
    const base = recipe();
    const local = recipe({ stir: "Stir slowly." });
    const upstream = recipe({ finish: "Mix until glossy." });

    const { expectUntouched } = setup(local, [followed("Alice", base, upstream)]);
    const alice = source("Alice");

    expect(alice.getByText("Clean merge")).toBeTruthy();

    const stir = within(alice.getByRole("table", { name: /^Step stir\b/ }));
    const finish = within(alice.getByRole("table", { name: /^Step finish\b/ }));

    expect(stir.getByRole("rowheader", { name: /text/ })).toBeTruthy();
    expect(stir.getByText(/Stir gently.*Stir slowly/)).toBeTruthy();
    expect(stir.getByText("Unchanged")).toBeTruthy();

    expect(finish.getByRole("rowheader", { name: /text/ })).toBeTruthy();
    expect(finish.getByText(/Mix until smooth.*Mix until glossy/)).toBeTruthy();
    expect(finish.getByText("Unchanged")).toBeTruthy();

    expect(alice.queryByRole("list", { name: "Unresolved conflicts" })).toBeNull();
    expectUntouched();
  });

  test("an edit versus deletion preserves the named step and identifies the missing side", () => {
    const base = recipe();
    const local = recipe({ stir: "Stir more slowly." });
    const upstream = recipe({ removeStir: true });

    const { expectUntouched } = setup(local, [followed("Alice", base, upstream)]);
    const alice = source("Alice");

    expect(alice.getByText("Merge conflicts")).toBeTruthy();
    expect(alice.queryByText("Clean merge")).toBeNull();

    const step = within(alice.getByRole("region", { name: /^Step stir\b/ }));
    const conflicts = within(step.getByRole("list", { name: "Unresolved conflicts" }));

    expect(step.getAllByText("Removed")).toHaveLength(2);
    expect(step.getByText("milk → (no inputs)")).toBeTruthy();
    expect(conflicts.getByText("edit-delete")).toBeTruthy();
    expect(conflicts.getByText(/Stir more slowly/)).toBeTruthy();
    expect(conflicts.getByText("(absent)")).toBeTruthy();
    expectUntouched();
  });

  test("competing edits to the same field expose both proposals and the base", () => {
    const base = recipe();
    const local = recipe({ stir: "Stir slowly." });
    const upstream = recipe({ stir: "Stir vigorously." });

    const { expectUntouched } = setup(local, [followed("Alice", base, upstream)]);
    const alice = source("Alice");
    const step = within(alice.getByRole("region", { name: /^Step stir\b/ }));
    const conflicts = within(step.getByRole("list", { name: "Unresolved conflicts" }));

    expect(conflicts.getByText("edit-edit")).toBeTruthy();
    expect(conflicts.getByText(/Stir gently/)).toBeTruthy();
    expect(conflicts.getByText(/Stir slowly/)).toBeTruthy();
    expect(conflicts.getByText(/Stir vigorously/)).toBeTruthy();
    expect(alice.queryByRole("combobox")).toBeNull();
    expect(proposed()).toBeNull();
    expectUntouched();
  });

  test("a clean merge can break the output required by an exact locked parent use", () => {
    const base = recipe();
    const local = recipe();
    const upstream = recipe({ product: localReferenceId("p", "broth") });
    const lasagna = parent(local);
    const olderChild = recipe({ stir: "Use the earlier method." });
    const olderParent = parent(olderChild, "earlier-lasagna");
    const otherFork = parent(recipe({ id: "bob-sauce" }), "other-lasagna");

    const { expectUntouched } = setup(local, [followed("Alice", base, upstream)], [lasagna, olderParent, otherFork]);

    const alice = source("Alice");
    expect(alice.getByText("Clean merge")).toBeTruthy();
    expect(alice.getByText("Breaking change")).toBeTruthy();
    expect(alice.getByText(/explicit acceptance required/)).toBeTruthy();
    expect(alice.getByText("products")).toBeTruthy();
    expect(alice.getByText(/port main now makes broth/)).toBeTruthy();

    const impacts = within(alice.getByRole("region", { name: "Parent uses to review" }));
    expect(impacts.getByText("lasagna/sauce-layer")).toBeTruthy();
    expect(impacts.getByText("sauce")).toBeTruthy();
    expect(impacts.getByText(versionId(local))).toBeTruthy();
    expect(impacts.getByText(/no matching output/)).toBeTruthy();
    expect(impacts.queryByText("earlier-lasagna/sauce-layer")).toBeNull();
    expect(impacts.queryByText("other-lasagna/sauce-layer")).toBeNull();
    expect(lasagna.lock["sauce-layer"]).toBe(versionId(local));
    expectUntouched();
  });

  test("a compatible followed fork remains a suggestion when the preferred source breaks", () => {
    const base = recipe();
    const local = recipe();
    const lasagna = parent(local);
    const alice = recipe({ product: localReferenceId("p", "broth") });
    const bob = recipe({ id: "bob-sauce", finish: "Mix until glossy." });

    const { expectUntouched } = setup(local, [followed("Alice", base, alice), followed("Bob", base, bob)], [lasagna]);

    const list = within(screen.getByRole("list", { name: "Followed upstreams in preference order" }));
    expect(list.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Alice", "Bob"]);

    expect(source("Alice").getByText("Preferred upstream")).toBeTruthy();
    expect(source("Alice").getByText("Breaking change")).toBeTruthy();
    expect(source("Bob").getByText("Suggestion only")).toBeTruthy();
    expect(source("Bob").getByText("Compatible with the locked local Version.")).toBeTruthy();
    expect(source("Bob").getByText(/Mix until smooth.*Mix until glossy/)).toBeTruthy();

    expect(screen.getAllByRole("button")).toEqual([dismiss()]);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(lasagna.lock["sauce-layer"]).toBe(versionId(local));
    expectUntouched();
  });

  test("an unavailable preferred source never promotes the next followed fork", () => {
    const local = recipe();
    const lasagna = parent(local);
    const bob = recipe({ id: "bob-sauce", stir: "Stir slowly." });

    const { expectUntouched } = setup(local, [{ name: "Alice" }, followed("Bob", recipe(), bob)], [lasagna]);

    expect(source("Alice").getByText("Preferred upstream")).toBeTruthy();
    expect(source("Alice").getByText(/Upstream unavailable/)).toBeTruthy();
    expect(source("Bob").getByText("Suggestion only")).toBeTruthy();
    expect(source("Bob").queryByText("Preferred upstream")).toBeNull();
    expect(source("Bob").getByText("Clean merge")).toBeTruthy();
    expect(lasagna.lock["sauce-layer"]).toBe(versionId(local));
    expectUntouched();
  });

  test("preference follows the supplied dependency order rather than alphabetical order", () => {
    const local = recipe();
    const { expectUntouched } = setup(local, [
      followed("Bob", recipe(), recipe({ id: "bob-sauce" })),
      followed("Alice", recipe(), recipe()),
    ]);

    expect(source("Bob").getByText("Preferred upstream")).toBeTruthy();
    expect(source("Alice").getByText("Suggestion only")).toBeTruthy();
    expectUntouched();
  });

  test.each(["{Enter}", "{Escape}"])(
    "keyboard dismissal with %s preserves every supplied Version and announces the result",
    async (key) => {
      const local = recipe({ stir: "Stir slowly." });
      const lasagna = parent(local);
      const { user, onDismiss, expectUntouched } = setup(
        local,
        [
          followed("Alice", recipe(), recipe({ removeStir: true })),
          followed("Bob", recipe(), recipe({ id: "bob-sauce", product: localReferenceId("p", "broth") })),
        ],
        [lasagna],
      );

      await user.tab();
      expect(document.activeElement).toBe(dismiss());
      await user.keyboard(key);

      expect(onDismiss).toHaveBeenCalledOnce();
      expect(screen.queryByRole("region", { name: "Upstream preview" })).toBeNull();
      const status = screen.getByRole("status");
      expect(status.textContent).toContain("No changes were applied.");
      expect(document.activeElement).toBe(status);
      expect(lasagna.lock["sauce-layer"]).toBe(versionId(local));
      expectUntouched();
    },
  );

  test("pointer dismissal also leaves the supplied Versions untouched", async () => {
    const local = recipe();
    const { user, onDismiss, expectUntouched } = setup(
      local,
      [followed("Alice", recipe(), recipe({ product: localReferenceId("p", "broth") }))],
      [parent(local)],
    );

    await user.click(dismiss());

    expect(onDismiss).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toContain("Preview dismissed.");
    expectUntouched();
  });
});
