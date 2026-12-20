import { Version, type Node } from "@honestonions/recipe-schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import {
  amountOf,
  draftOn,
  findingAt,
  productOf,
  takesAmount,
  withAmount,
  withProduct,
  withStep,
} from "../ui/draft.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";

type Checked = Schemas["CheckedDraft"];
type Match = Schemas["ProductMatch"];
type Recipe = Schemas["Recipe"];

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
function Editor(props: { readonly head: Version; readonly target: string; readonly recipeRef: string }) {
  const { head, target, recipeRef } = props;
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
  const anyBad = Object.values(bad).some((flag) => flag);
  const findingsOf = (id: string) => findings.filter((finding) => findingAt(finding, impl.id, id));
  const busy = saving || working;
  const extractDisabled = ticked.size === 0 || newName.trim() === "" || past.length > 0 || busy;

  return (
    <>
      <div className="editor-actions">
        <button type="button" disabled={past.length === 0} onClick={undo}>
          Undo
        </button>
        <button
          type="button"
          disabled={past.length === 0 || anyBad || saving}
          onClick={() => {
            void save();
          }}
        >
          Save
        </button>
      </div>
      {message === undefined ? null : <p role="alert">{message}</p>}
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
      {nodes.map((node) => {
        const amount = amountOf(node);
        const product = productOf(node);
        return (
          <section key={node.id} aria-label={node.id} className="editor-node">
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
            {node.kind === "use" && "implementation" in node.select ? (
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
            {findingsOf(node.id).map((finding) => (
              <p key={`${finding.rule}:${finding.at}:${finding.message}`} className="editor-finding">
                {finding.message}
              </p>
            ))}
          </section>
        );
      })}
      {issues.length === 0 && otherFindings.length === 0 ? null : (
        <section aria-label="Problems">
          <h2>Problems</h2>
          <ul>
            {issues.map((issue) => (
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
