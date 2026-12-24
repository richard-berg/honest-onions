import { dependencies, graphIssues, nodeOfRef, refOf } from "@honestonions/engines/core";
import { Version, type Node } from "@honestonions/recipe-schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import {
  amountOf,
  canConnect,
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
  withoutEdge,
  withoutNode,
} from "../ui/draft.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";
import { DraftGraph, type DraftEdge } from "../ui/recipe-graph.tsx";

type Checked = Schemas["CheckedDraft"];
type Match = Schemas["ProductMatch"];
type Recipe = Schemas["Recipe"];

/** The search key for the new ingredient's Product; no node id has a space. */
const NEW_INGREDIENT = "new ingredient";

/** What a draft that can't be rejected says, whether the request failed or no response came. */
const REJECT_FAILED = "Couldn't reject the draft. Try again.";

/** What the review screen adds to the editor: the node whose source lines show, and accept and reject in place of save. */
export interface Review {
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

/** The ids a node draws its data from: its `in`, not its `after` or control edges. */
function inputsOf(node: Node): string[] {
  return "in" in node && node.in !== undefined ? node.in.map((item) => nodeOfRef(refOf(item))) : [];
}

/**
 * The draft's edges: one per dependency it has a node for, in node order, without duplicates. In review, an edge
 * that carries the same food on or shares it is marked as identity: a data edge from a step, or from an ingredient
 * two or more nodes draw on.
 */
function edgesOf(nodes: readonly Node[], identity: boolean): DraftEdge[] {
  const known = new Map(nodes.map((node) => [node.id, node]));
  const drawnBy = new Map<string, number>();
  for (const node of nodes) for (const from of new Set(inputsOf(node))) drawnBy.set(from, (drawnBy.get(from) ?? 0) + 1);
  const seen = new Set<string>();
  const edges: DraftEdge[] = [];
  for (const node of nodes) {
    const data = new Set(inputsOf(node));
    for (const from of dependencies(node)) {
      const key = `${from} ${node.id}`;
      if (!known.has(from) || seen.has(key)) continue;
      seen.add(key);
      const same = data.has(from) && (known.get(from)?.kind === "op" || (drawnBy.get(from) ?? 0) >= 2);
      edges.push(identity && same ? { from, to: node.id, identity: true } : { from, to: node.id });
    }
  }
  return edges;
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
  const navigate = useNavigate();
  const [draft, setDraft] = useState(() => draftOn(head, target));
  const [past, setPast] = useState<readonly Version[]>([]);
  const [settled, setSettled] = useState(0);
  const [bad, setBad] = useState<Readonly<Record<string, boolean>>>({});
  const [checked, setChecked] = useState<Checked>();
  const [matches, setMatches] = useState<Readonly<Record<string, readonly Match[]>>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();
  // Extracting is its own request, with its own ticked nodes and name; inlining runs from each use's section.
  const [working, setWorking] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [newName, setNewName] = useState("");
  // Each node's latest search, so a response that arrives after a newer one is dropped.
  const asked = useRef<Readonly<Record<string, number>>>({});
  // The graph problems the head already had: the draft only blocks a save with ones of its own.
  const [headIssues] = useState(() => new Set(graphIssues(head.implementation)));

  // The check runs on the loaded draft and again after every change to it; only the latest answer lands.
  useEffect(() => {
    let live = true;
    const settle = (answer: Checked | undefined) => {
      if (live && answer !== undefined) setChecked(answer);
    };
    api.POST("/api/v1/recipes/{ref}/check", { params: { path: { ref: recipeRef } }, body: draft }).then(
      ({ data, response }) => {
        settle(response.ok ? data : undefined);
      },
      () => {
        settle(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [api, draft, recipeRef]);

  /** Makes `next` the draft, keeping the one it replaces as an undo step. */
  const commit = (next: Version) => {
    setPast([...past, draft]);
    setDraft(next);
  };

  /** Puts back the draft before the last change, and every box with it. */
  const undo = () => {
    const previous = past.at(-1);
    if (previous === undefined) return;
    setPast(past.slice(0, -1));
    setDraft(previous);
    setBad({});
    setSettled(settled + 1);
  };

  /** Commits a step's words once its box is left; the same words again are no undo step. */
  const commitStep = (node: Node, text: string) => {
    if (node.kind !== "op" || text === node.text) return;
    commit(withStep(draft, node.id, text));
  };

  /** Commits an ingredient's amount once its box is left; an amount the format refuses stays in its box. */
  const commitAmount = (node: Node, qty: string) => {
    const good = takesAmount(node, qty);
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
      setMatches((results) => ({ ...results, [id]: data.products }));
    } catch {
      // A search that fails shows nothing; typing once more asks again.
    }
  };

  /** Adds a step with the first free `step` id, as one undo step. */
  const addStep = () => {
    commit(withNode(draft, { id: nextId(draft, "step"), kind: "op", technique: "combine", text: "New step" }));
  };

  /** Adds an ingredient for a Product from the search, its id the Product's, as one undo step. */
  const addIngredient = (product: Match) => {
    setMatches((results) => ({ ...results, [NEW_INGREDIENT]: [] }));
    commit(withNode(draft, { id: nextId(draft, product.id), kind: "input", product: product.id, qty: "1" }));
  };

  /** Feeds one node into another when the format allows it, as one undo step. */
  const connect = (from: string, to: string) => {
    if (!canConnect(draft, from, to)) return;
    commit(withEdge(draft, from, to));
  };

  /** Drops the edge from one node into another, as one undo step. */
  const disconnect = (from: string, to: string) => {
    commit(withoutEdge(draft, from, to));
  };

  /** Takes a node out of the draft, and every edge, bind, and lock entry that named it, as one undo step. */
  const drop = (id: string) => {
    commit(withoutNode(draft, id));
  };

  /** Stores the draft as a new Version on top of the head, then shows the recipe it became. */
  const save = async () => {
    setSaving(true);
    setMessage(undefined);
    try {
      const { response } = await api.POST("/api/v1/recipes/{ref}/versions", {
        params: { path: { ref: recipeRef } },
        body: draft,
      });
      if (response.status === 201) {
        void navigate(`/recipes/${recipeRef}`);
        return;
      }
      setMessage(failedMessage(response.status));
    } catch {
      setMessage("Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  /** Discards the draft the review was opened on, then shows the recipe it left. */
  const reject = async () => {
    setSaving(true);
    setMessage(undefined);
    try {
      const { response } = await api.DELETE("/api/v1/recipes/{ref}/draft", {
        params: { path: { ref: recipeRef } },
      });
      if (response.status === 204) {
        void navigate(`/recipes/${recipeRef}`);
        return;
      }
      setMessage(REJECT_FAILED);
    } catch {
      setMessage(REJECT_FAILED);
    } finally {
      setSaving(false);
    }
  };

  /** Ticks or unticks one node to move into a new recipe. */
  const toggle = (id: string) => {
    const next = new Set(ticked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setTicked(next);
  };

  /** Moves the ticked nodes, in the recipe's order, into a new recipe that this one then uses. */
  const extract = async () => {
    setWorking(true);
    setMessage(undefined);
    try {
      const { response } = await api.POST("/api/v1/recipes/{ref}/extract", {
        params: { path: { ref: recipeRef } },
        body: {
          expected: target,
          nodes: nodes.filter((node) => ticked.has(node.id)).map((node) => node.id),
          product: newName,
        },
      });
      if (response.status === 201) {
        void navigate(`/recipes/${recipeRef}`);
        return;
      }
      setMessage(
        response.status === 422 ? "Those steps can't become a recipe of their own." : failedMessage(response.status),
      );
    } catch {
      setMessage("Couldn't save. Try again.");
    } finally {
      setWorking(false);
    }
  };

  /** Puts one pinned sub-recipe's nodes in place of its use. */
  const inline = async (node: string) => {
    setWorking(true);
    setMessage(undefined);
    try {
      const { response } = await api.POST("/api/v1/recipes/{ref}/inline", {
        params: { path: { ref: recipeRef } },
        body: { expected: target, node },
      });
      if (response.status === 201) {
        void navigate(`/recipes/${recipeRef}`);
        return;
      }
      setMessage(response.status === 422 ? "That sub-recipe can't be inlined." : failedMessage(response.status));
    } catch {
      setMessage("Couldn't save. Try again.");
    } finally {
      setWorking(false);
    }
  };

  const impl = draft.implementation;
  const nodes = impl.nodes;
  const findings = checked?.findings ?? [];
  const otherFindings = findings.filter((finding) => !nodes.some((node) => findingAt(finding, impl.id, node.id)));
  const issues = checked?.issues ?? [];
  // The graph is checked here too, so a change to it shows its problems before the server answers.
  const live = graphIssues(impl);
  const problems = [...new Set([...issues, ...live])];
  const blocking = live.some((issue) => !headIssues.has(issue));
  const anyBad = nodes.some((node) => bad[node.id] === true);
  const findingsOf = (id: string) => findings.filter((finding) => findingAt(finding, impl.id, id));
  const busy = saving || working;
  const extractDisabled = ticked.size === 0 || newName.trim() === "" || past.length > 0 || busy;
  // A review accepts the draft as it stands, so no edits of the reviewer's own are needed to save it.
  const saveDisabled = anyBad || saving || blocking || (review === undefined && past.length === 0);

  return (
    <>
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
              void reject();
            }}
          >
            Reject
          </button>
        )}
      </div>
      {message === undefined ? null : <p role="alert">{message}</p>}
      <div className="editor-add">
        <button type="button" onClick={addStep}>
          Add a step
        </button>
        <label>
          {"New ingredient"}
          <input
            type="text"
            onChange={(event) => {
              void search(NEW_INGREDIENT, event.target.value);
            }}
          />
        </label>
        {(matches[NEW_INGREDIENT] ?? []).map((match) => (
          <button
            key={match.id}
            type="button"
            onClick={() => {
              addIngredient(match);
            }}
          >
            {`Add ${match.name}`}
          </button>
        ))}
      </div>
      {review === undefined ? (
        <div className="editor-extract">
          <label>
            {"Name of the new recipe"}
            <input
              type="text"
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
              }}
            />
          </label>
          <button
            type="button"
            disabled={extractDisabled}
            onClick={() => {
              void extract();
            }}
          >
            Extract
          </button>
        </div>
      ) : null}
      <DraftGraph
        nodes={nodes.map((node) => ({ id: node.id, label: labelOf(node) }))}
        edges={edgesOf(nodes, review !== undefined)}
        onConnect={connect}
      />
      {nodes.map((node) => {
        const amount = amountOf(node);
        const product = productOf(node);
        return (
          <section key={node.id} aria-label={node.id} className="editor-node">
            {review === undefined ? (
              <label className="editor-select">
                <input
                  type="checkbox"
                  checked={ticked.has(node.id)}
                  onChange={() => {
                    toggle(node.id);
                  }}
                />
                {`Select ${node.id}`}
              </label>
            ) : (
              <button
                type="button"
                aria-pressed={review.selected === node.id}
                onClick={() => {
                  review.onSelect(node.id);
                }}
              >
                {`Show source for ${node.id}`}
              </button>
            )}
            {review !== undefined && node.provenance?.inferred === true ? (
              <p className="review-inferred">Added by the conversion</p>
            ) : null}
            {node.kind === "op" ? (
              <label>
                {`Step ${node.id}`}
                <textarea
                  key={settled}
                  defaultValue={node.text}
                  onBlur={(event) => {
                    commitStep(node, event.currentTarget.value);
                  }}
                />
              </label>
            ) : null}
            {product === undefined ? null : (
              <>
                <p className="editor-product">{product}</p>
                {amount === undefined ? null : (
                  <label>
                    {`Amount of ${node.id}`}
                    <input
                      key={settled}
                      type="text"
                      defaultValue={amount}
                      onBlur={(event) => {
                        commitAmount(node, event.currentTarget.value);
                      }}
                    />
                  </label>
                )}
                {bad[node.id] === true ? <p role="alert">That isn't a quantity we understand.</p> : null}
                <label>
                  {`Search products for ${node.id}`}
                  <input
                    type="text"
                    onChange={(event) => {
                      void search(node.id, event.target.value);
                    }}
                  />
                </label>
                {(matches[node.id] ?? []).map((match) => (
                  <button
                    key={match.id}
                    type="button"
                    onClick={() => {
                      pick(node, match.id);
                    }}
                  >
                    {match.name}
                  </button>
                ))}
              </>
            )}
            {review === undefined && node.kind === "use" && "implementation" in node.select ? (
              <button
                type="button"
                disabled={past.length > 0 || busy}
                onClick={() => {
                  void inline(node.id);
                }}
              >
                {`Inline ${node.id}`}
              </button>
            ) : null}
            <div className="editor-node-actions">
              <button
                type="button"
                onClick={() => {
                  drop(node.id);
                }}
              >
                {`Delete ${node.id}`}
              </button>
              {[...new Set(dependencies(node))].map((from) => (
                <button
                  key={from}
                  type="button"
                  onClick={() => {
                    disconnect(from, node.id);
                  }}
                >
                  {`Remove ${from} from ${node.id}`}
                </button>
              ))}
            </div>
            {node.kind === "op" || node.kind === "discard" ? (
              <label>
                {`Add an input to ${node.id}`}
                <select
                  value=""
                  onChange={(event) => {
                    connect(event.target.value, node.id);
                  }}
                >
                  <option value="">Choose a node</option>
                  {nodes
                    .filter((other) => other.id !== node.id && !dependencies(node).includes(other.id))
                    .map((other) => (
                      <option key={other.id} value={other.id}>
                        {labelOf(other)}
                      </option>
                    ))}
                </select>
              </label>
            ) : null}
            {findingsOf(node.id).map((finding) => (
              <p key={`${finding.rule}:${finding.at}:${finding.message}`} className="editor-finding">
                {finding.message}
              </p>
            ))}
          </section>
        );
      })}
      {problems.length === 0 && otherFindings.length === 0 ? null : (
        <section aria-label="Problems">
          <h2>Problems</h2>
          <ul>
            {problems.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
            {otherFindings.map((finding) => (
              <li key={`${finding.rule}:${finding.at}:${finding.message}`}>{finding.message}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
