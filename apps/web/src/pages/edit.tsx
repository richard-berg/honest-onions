import { graphIssues } from "@honestonions/engines/core";
import { Version, type Node } from "@honestonions/recipe-schema";
import { useCallback, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import {
  amountOf,
  draftOn,
  findingAt,
  labelOf,
  nextId,
  productOf,
  takesAmount,
  withAmount,
  withEdge,
  withNode,
  withProduct,
  withStep,
  withTiming,
  withoutEdge,
  withoutNode,
} from "../ui/draft.ts";
import { editorAmounts } from "../ui/editor-amount.tsx";
import { edgesOf } from "../ui/editor-edges.ts";
import { EditorChoice } from "../ui/editor-choice.tsx";
import { EditorNode } from "../ui/editor-node.tsx";
import { EditorAdd, EditorExtract, EditorProblems } from "../ui/editor-panels.tsx";
import { editorSteps } from "../ui/editor-step.tsx";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";
import { DraftGraph } from "../ui/recipe-graph.tsx";
import { useEditorWrite } from "../ui/useEditorWrite.ts";
import { useWrite } from "../ui/useWrite.ts";

type Match = Schemas["ProductMatch"];
type Recipe = Schemas["Recipe"];

const COMBINE = "t-5kn45nn247e";

/** The search key for the new ingredient's Product; no node id has a space. */
const NEW_INGREDIENT = "new ingredient";

/** What a draft that can't be rejected says, whether the request failed or no response came. */
const REJECT_FAILED = "Couldn't reject the draft. Try again.";

/** The draft opened for review and the node whose source lines are highlighted. */
export interface Review {
  readonly draftId: string;
  readonly selected: string | undefined;
  readonly onSelect: (id: string) => void;
}

/** The words for a recipe that can't be opened; anything else keeps `Loaded`'s default. */
function failureOf(status: number): string | undefined {
  if (status === 404) return "We couldn't find that recipe.";
  return undefined;
}

/** Save's words for a request that failed: a stale head, or anything else. */
function failedMessage(status: number): string {
  return status === 409
    ? "This recipe changed since you opened it. Reload to edit the new version."
    : "Couldn't save. Try again.";
}

/** The editor for a recipe's head: its steps' words, its ingredients' amounts and Products, undo, and save. */
export function EditPage() {
  const api = useApi();
  const ref = useParams().recipeId ?? "";
  const load = useCallback(
    (signal: AbortSignal) => api.GET("/api/v1/recipes/{ref}", { params: { path: { ref } }, signal }),
    [api, ref],
  );
  const recipe = useLoad(load);
  return (
    <Page title="Edit recipe">
      <Loaded load={recipe} failure={failureOf}>
        {(head: Recipe) => {
          const version = Version.safeParse(head.version);
          if (!version.success) return <p role="alert">Something went wrong. Try reloading the page.</p>;
          return <Editor head={version.data} target={head.target} recipeRef={ref} />;
        }}
      </Loaded>
    </Page>
  );
}

/**
 * One recipe's draft, its check, and its save. Boxes are uncontrolled, so a half-typed amount stays in its
 * box: an edit commits when the box loses focus, and `settled` remounts every box from the draft on undo.
 */
export function Editor(props: {
  readonly head: Version;
  readonly target: string;
  readonly recipeRef: string;
  readonly review?: Review | undefined;
}) {
  const { head, target, recipeRef, review } = props;
  const api = useApi();
  const [draft, setDraft] = useState(() => draftOn(head, target));
  const [past, setPast] = useState<readonly Version[]>([]);
  const [settled, setSettled] = useState(0);
  const [bad, setBad] = useState<Readonly<Record<string, boolean>>>({});
  const [knownNames, setKnownNames] = useState<Readonly<Record<string, string>>>({});
  const [matches, setMatches] = useState<Readonly<Record<string, readonly Match[]>>>({});
  const request = useWrite();
  const { saving, message } = request;
  const { writeAndReturn, edited, locked, stale } = useEditorWrite(recipeRef, request);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [newName, setNewName] = useState("");
  // Each node's latest search, so a response that arrives after a newer one is dropped.
  const asked = useRef<Readonly<Record<string, number>>>({});
  // The graph problems the head already had: the draft only blocks a save with ones of its own.
  const [headIssues] = useState(() => new Set(graphIssues(head.implementation)));

  // Undo can restore the same draft object. Each change needs its own check before showing diagnostics.
  const checkDraft = useCallback(
    (signal: AbortSignal) =>
      api.POST("/api/v1/recipes/{ref}/check", { params: { path: { ref: recipeRef } }, body: draft, signal }),
    [api, draft, recipeRef],
  );
  const check = useLoad(checkDraft);
  const checked = check.state === "ready" ? check.data : undefined;

  const names = useMemo(() => ({ ...knownNames, ...checked?.productNames }), [knownNames, checked]);

  const changeDraft = (next: Version) => {
    edited();
    if (checked?.productNames) setKnownNames((previous) => ({ ...previous, ...checked.productNames }));
    setDraft(next);
  };

  const commit = (next: Version) => {
    setPast([...past, draft]);
    changeDraft(next);
  };

  const undo = () => {
    const previous = past.at(-1);
    if (previous === undefined) return;
    setPast(past.slice(0, -1));
    changeDraft(previous);
    setBad({});
    setSettled(settled + 1);
  };

  const commitStep = (node: Node, text: string) => {
    if (node.kind !== "op" || text === node.text) return;
    commit(withStep(draft, node.id, text));
  };

  /** Commits an ingredient's amount once its box is left; an amount the format refuses stays in its box. */
  const commitAmount = (node: Node, qty: string | undefined) => {
    const good = qty !== undefined && takesAmount(node, qty);
    setBad((flags) => ({ ...flags, [node.id]: !good }));
    if (!good || qty === amountOf(node)) return;
    commit(withAmount(draft, node.id, qty));
  };

  /** Puts a picked Product on an ingredient, as one undo step, and clears the search's results. */
  const pick = (node: Node, product: string) => {
    setMatches((results) => ({ ...results, [node.id]: [] }));
    if (product === productOf(node)) return;
    commit(withProduct(draft, node.id, product));
  };

  /** Asks the household's Products for what matches `q`, keeping only the latest answer for that node. */
  const search = async (id: string, q: string) => {
    const seq = (asked.current[id] ?? 0) + 1;
    asked.current = { ...asked.current, [id]: seq };
    if (q === "") {
      setMatches((results) => ({ ...results, [id]: [] }));
      return;
    }
    try {
      const { data, response } = await api.GET("/api/v1/products", { params: { query: { q } } });
      if (asked.current[id] !== seq || !response.ok || data === undefined) return;
      setKnownNames((previous) => ({
        ...previous,
        ...Object.fromEntries(data.products.map((product) => [product.id, product.name])),
      }));
      setMatches((results) => ({ ...results, [id]: data.products }));
    } catch {
      // A search that fails shows nothing; typing once more asks again.
    }
  };

  /** Adds a step with the first free `step` id, continuing the ordered chain on an L0 import. */
  const addStep = () => {
    const step: Node = { id: nextId(draft, "step"), kind: "op", technique: COMBINE, text: "New step" };
    const previous = impl.maturity === "L0" ? nodes.at(-1) : undefined;
    commit(withNode(draft, previous === undefined ? step : { ...step, after: [previous.id] }));
  };

  /** Adds an ingredient for a Product from the search, using the slug for its local node id, as one undo step. */
  const addIngredient = (product: Match) => {
    setMatches((results) => ({ ...results, [NEW_INGREDIENT]: [] }));
    commit(withNode(draft, { id: nextId(draft, product.slug), kind: "input", product: product.id, qty: "1" }));
  };

  /** Feeds one node into another when the format allows it, as one undo step. */
  const connect = (from: string, to: string) => {
    // The disabled fieldset stops form controls, but the recipe graph also accepts SVG drags.
    if (locked) return;
    const next = withEdge(draft, from, to);
    if (next !== draft) commit(next);
  };

  /** Drops the edge from one node into another, as one undo step. */
  const disconnect = (from: string, to: string) => {
    commit(withoutEdge(draft, from, to));
  };

  /** Takes a node out of the draft, and every edge, bind, and lock entry that named it, as one undo step. */
  const drop = (id: string) => {
    // A new ingredient can reuse this id, but its amount starts valid.
    setBad(({ [id]: _removed, ...remaining }) => remaining);
    commit(withoutNode(draft, id));
  };

  /** Stores the draft as a new Version on top of the head, then shows the recipe it became. */
  const save = () =>
    writeAndReturn("draft", async () => {
      const { response } = await api.POST("/api/v1/recipes/{ref}/versions", {
        params: { path: { ref: recipeRef } },
        body: draft,
      });
      if (response.status === 201) return undefined;
      return failedMessage(response.status);
    });

  /** Discards the draft the review was opened on, then shows the recipe it left. */
  const reject = (expected: string) =>
    writeAndReturn(
      "draft",
      async () => {
        const { response } = await api.DELETE("/api/v1/recipes/{ref}/draft", {
          params: { path: { ref: recipeRef }, query: { expected } },
        });
        if (response.status === 204) return undefined;
        if (response.status === 404 || response.status === 409)
          return "This draft is out of date. Reload to check for a new draft.";
        return REJECT_FAILED;
      },
      REJECT_FAILED,
    );

  const toggle = (id: string) => {
    const next = new Set(ticked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setTicked(next);
  };

  const extract = () =>
    writeAndReturn("refactor", async () => {
      const { response } = await api.POST("/api/v1/recipes/{ref}/extract", {
        params: { path: { ref: recipeRef } },
        body: {
          expected: target,
          nodes: nodes.filter((node) => ticked.has(node.id)).map((node) => node.id),
          product: newName,
        },
      });
      if (response.status === 201) return undefined;
      return response.status === 422
        ? "Those steps can't become a recipe of their own."
        : failedMessage(response.status);
    });

  /** Puts one pinned sub-recipe's nodes in place of its use. */
  const inline = (node: string) =>
    writeAndReturn("refactor", async () => {
      const { response } = await api.POST("/api/v1/recipes/{ref}/inline", {
        params: { path: { ref: recipeRef } },
        body: { expected: target, node },
      });
      if (response.status === 201) return undefined;
      return response.status === 422 ? "That sub-recipe can't be inlined." : failedMessage(response.status);
    });

  const impl = draft.implementation;
  const nodes = impl.nodes;
  const amounts = useMemo(() => editorAmounts(impl), [impl]);
  const steps = useMemo(() => editorSteps(impl, names), [impl, names]);
  const findings = checked?.findings ?? [];
  const otherFindings = findings.filter((finding) => !nodes.some((node) => findingAt(finding, impl.id, node.id)));
  const issues = checked?.issues ?? [];
  // The graph is checked here too, so a change to it shows its problems before the server answers.
  const live = graphIssues(impl);
  const problems = [...new Set([...issues, ...live])];
  const blocking = live.some((issue) => !headIssues.has(issue));
  const anyBad = nodes.some((node) => bad[node.id] === true);
  const findingsOf = (id: string) => findings.filter((finding) => findingAt(finding, impl.id, id));
  const refactorDisabled = stale || anyBad || past.length > 0 || saving;
  const extractDisabled = refactorDisabled || ticked.size === 0 || newName.trim() === "";
  // A review accepts the draft as it stands, so no edits of the reviewer's own are needed to save it.
  const saveDisabled = stale || anyBad || saving || blocking || (review === undefined && past.length === 0);

  return (
    <fieldset className="editor-draft" disabled={locked} onInputCapture={edited} aria-label="Recipe draft">
      <div className="editor-actions">
        <button type="button" disabled={past.length === 0} onClick={undo}>
          Undo
        </button>
        <button
          type="button"
          disabled={saveDisabled}
          onClick={() => {
            void save();
          }}
        >
          {review === undefined ? "Save" : "Accept"}
        </button>
        {review === undefined ? null : (
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              void reject(review.draftId);
            }}
          >
            Reject
          </button>
        )}
      </div>
      {message === undefined ? null : <p role="alert">{message}</p>}
      <EditorAdd
        rawIngredients={steps.raw ? impl.raw_ingredients : undefined}
        matches={matches[NEW_INGREDIENT] ?? []}
        onAddStep={addStep}
        onSearch={(q) => {
          void search(NEW_INGREDIENT, q);
        }}
        onAddIngredient={addIngredient}
      />
      {review === undefined && !steps.raw ? (
        <EditorExtract
          name={newName}
          disabled={extractDisabled}
          onName={setNewName}
          onExtract={() => {
            void extract();
          }}
        />
      ) : null}
      {!review && !steps.raw && (
        <EditorChoice
          draft={draft}
          ticked={ticked}
          commit={(next) => {
            commit(next);
            setTicked(new Set());
          }}
        />
      )}
      <DraftGraph
        nodes={nodes.map((node) => ({ id: node.id, label: labelOf(node, names, steps.label) }))}
        edges={edgesOf(nodes, review !== undefined)}
        onConnect={connect}
      />
      {nodes.map((node) => (
        <EditorNode
          key={node.id}
          node={node}
          steps={steps}
          names={names}
          nodes={nodes}
          amount={amounts.get(node)}
          settled={settled}
          bad={bad[node.id] === true}
          ticked={ticked.has(node.id)}
          matches={matches[node.id] ?? []}
          findings={findingsOf(node.id)}
          review={review}
          inlineDisabled={refactorDisabled}
          onToggle={toggle}
          onTiming={(index) => {
            commit(withTiming(draft, node.id, index));
          }}
          onCommitStep={commitStep}
          onCommitAmount={commitAmount}
          onSearch={search}
          onPick={pick}
          onConnect={connect}
          onDisconnect={disconnect}
          onDrop={drop}
          onInline={inline}
        />
      ))}
      <EditorProblems problems={problems} findings={otherFindings} />
    </fieldset>
  );
}
