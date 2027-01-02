import { useCallback, useLayoutEffect, useRef, useState, type SubmitEvent } from "react";
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { recipePath } from "../recipe-path.ts";
import { Convert } from "../ui/convert.tsx";
import { HouseholdKitchen } from "../ui/household-kitchen.tsx";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";
import { RecipeGraph } from "../ui/recipe-graph.tsx";
import { RecipeFork } from "../ui/recipe-fork.tsx";
import { RecipeNutrition } from "../ui/recipe-nutrition.tsx";
import { readServeTime } from "../ui/serve-time.tsx";
import { useWrite } from "../ui/useWrite.ts";

type View = Schemas["RecipeView"];
type Param = View["params"][number];

/** The words for a recipe that can't be shown; anything else keeps `Loaded`'s default. */
function failureOf(status: number): string | undefined {
  if (status === 404) return "We couldn't find that recipe.";
  if (status === 422) return "That amount isn't one we understand.";
  return undefined;
}

function selectionOf(ref: string, searchParams: URLSearchParams) {
  /** The address's `name=value` entries under one key, split at the first `=`, as the API reads them. */
  const entriesOf = (key: string): Record<string, string> =>
    Object.fromEntries(
      searchParams.getAll(key).map((entry) => {
        const at = entry.indexOf("=");
        return at < 0 ? [entry, ""] : [entry.slice(0, at), entry.slice(at + 1)];
      }),
    );

  return { ref, params: entriesOf("param"), choose: entriesOf("choose") };
}

/** Update can reorder the address without changing the submitted params or choices. */
function sameEntries(left: Record<string, string>, right: Record<string, string>): boolean {
  return (
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([name, value]) => right[name] === value)
  );
}

type Selection = ReturnType<typeof selectionOf>;

function sameSelection(left: Selection, right: Selection): boolean {
  return left.ref === right.ref && sameEntries(left.params, right.params) && sameEntries(left.choose, right.choose);
}

/** A recipe's card, its expansion at the chosen scale and choices, its shopping list, and its problems. */
export function RecipePage() {
  const api = useApi();
  const ref = useParams().recipeId ?? "";
  const [searchParams, setSearchParams] = useSearchParams();
  // Only the scale and choices change what the view asks for: a `conversion` entry in the address must not.
  const query = new URLSearchParams(
    [...searchParams].filter(([key]) => key === "param" || key === "choose"),
  ).toString();
  const navigate = useNavigate();
  const [serveAt, setServeAt] = useState("");
  const { saving: starting, message: startMessage, write } = useWrite();

  // The address holds the params and choices, as `name=value` entries the API reads as they are.
  const load = useCallback(
    (signal: AbortSignal) => {
      const sent = new URLSearchParams(query);
      return api.GET("/api/v1/recipes/{ref}/view", {
        params: { path: { ref }, query: { param: sent.getAll("param"), choose: sent.getAll("choose") } },
        signal,
      });
    },
    [api, ref, query],
  );
  const view = useLoad(load);
  const current = view.state === "ready" ? view.data : undefined;

  const selection = selectionOf(ref, searchParams);

  // Keep the submitted selection through a reordered address. Leaving or editing a draft ends this attempt.
  const activeStart = useRef<Selection | undefined>(undefined);
  const [showStartMessage, setShowStartMessage] = useState(false);
  const invalidateStart = () => {
    activeStart.current = undefined;
    setShowStartMessage(false);
  };
  // Observe each navigation, even if React renders only the last one. Never block it.
  useBlocker(({ currentLocation, nextLocation }) => {
    const submitted = activeStart.current;
    if (
      submitted &&
      (currentLocation.pathname !== nextLocation.pathname ||
        !sameSelection(submitted, selectionOf(submitted.ref, new URLSearchParams(nextLocation.search))))
    ) {
      invalidateStart();
    }
    return false;
  });
  useLayoutEffect(() => {
    return () => {
      activeStart.current = undefined;
    };
  }, []);

  const [grocery, setGrocery] = useState<{
    readonly selection: Selection;
    readonly status: "adding" | "added" | "empty" | "failed";
  }>();
  // Only the submitted selection gets the result, but a pending add disables the button for all selections.
  const groceryStatus = grocery && sameSelection(grocery.selection, selection) ? grocery.status : undefined;

  /** Keeps existing overrides and adds edits so the engine can scale untouched quantities. */
  const updateScale = (event: SubmitEvent<HTMLFormElement>, params: readonly Param[]) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const overrides = selection.params;
    const next = new URLSearchParams(searchParams);
    next.delete("param");
    for (const param of params) {
      const asked = form.get(param.name);
      const value = typeof asked === "string" ? asked : param.value;
      if (value !== param.value || Object.hasOwn(overrides, param.name)) next.append("param", `${param.name}=${value}`);
    }
    setSearchParams(next);
  };

  /**
   * Starts a Cook of this recipe at the address's scale and choices for the time chosen, then opens focus
   * mode on it.
   */
  const start = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // An empty field can't be read as a time, so there is nothing to start yet.
    if (serveAt === "") return;
    activeStart.current = selection;
    setShowStartMessage(true);
    const failed = "Couldn't start cooking. Try again.";
    await write(async () => {
      const date = readServeTime(serveAt);
      if (typeof date === "string") return date;
      const { data, response } = await api.POST("/api/v1/cooks", {
        body: { ...selection, serveBy: date.toISOString() },
      });
      if (activeStart.current !== selection) return undefined;
      if (!response.ok || data === undefined) return failed;
      void navigate(`/cooks/${data.id}`);
      return undefined;
    }, failed);
  };

  /** Adds this recipe's shopping list, at the address's scale and choices, to the household's grocery list. */
  const addToGrocery = async () => {
    setGrocery({ selection, status: "adding" });
    try {
      const { data, response } = await api.POST("/api/v1/grocery/from-recipe", { body: selection });
      if (response.ok && data !== undefined) setGrocery({ selection, status: data.ids.length ? "added" : "empty" });
      else setGrocery({ selection, status: "failed" });
    } catch {
      setGrocery({ selection, status: "failed" });
    }
  };

  const pick = (paths: string[], option: string) => {
    const next = new URLSearchParams(searchParams);
    // A new branch can reuse a child path with a different set of options.
    const kept = searchParams
      .getAll("choose")
      .filter((entry) => !paths.some((path) => entry.startsWith(`${path}=`) || entry.startsWith(`${path}/`)));
    next.delete("choose");
    for (const entry of kept) next.append("choose", entry);
    for (const path of paths) next.append("choose", `${path}=${option}`);
    setSearchParams(next);
  };

  return (
    <Page title={current?.title ?? "Recipe"}>
      <p>
        <Link to={`${recipePath(ref)}/edit`}>Edit</Link>
      </p>
      <section onChangeCapture={invalidateStart}>
        {current && (
          <>
            <p>
              Recipe ID <code>{current.ref}</code>
            </p>
            {current.maturity !== "L0" && !current.ref.startsWith("draft/") && (
              <RecipeFork key={current.ref + ":" + current.target} name={current.ref} target={current.target} />
            )}
            <h2>Cook</h2>
          </>
        )}
        {/* Keep the draft mounted while changes to the recipe's scale or choices reload the view. */}
        <HouseholdKitchen
          key={ref}
          requirements={current?.equipment ?? []}
          starting={starting}
          ready={current !== undefined}
        >
          <form
            onSubmit={(event) => {
              void start(event);
            }}
          >
            <label>
              Serve at
              <input
                type="datetime-local"
                required
                value={serveAt}
                onChange={(event) => {
                  setServeAt(event.target.value);
                }}
              />
            </label>
            <button type="submit" disabled={starting}>
              Start cooking
            </button>
          </form>
        </HouseholdKitchen>
        {current && showStartMessage && startMessage !== undefined && <p role="alert">{startMessage}</p>}
      </section>
      <Loaded load={view} failure={failureOf}>
        {(data) => (
          <>
            {data.maturity === "L0" ? (
              <>
                <p>Imported, not yet converted.</p>
                <Convert ref={ref} />
              </>
            ) : (
              <section>
                <h2>Groceries</h2>
                <button
                  type="button"
                  disabled={grocery?.status === "adding"}
                  onClick={() => {
                    void addToGrocery();
                  }}
                >
                  Add to grocery list
                </button>
                {groceryStatus === "failed" ? <p role="alert">Couldn't add to your grocery list. Try again.</p> : null}
                {groceryStatus === "empty" ? <p role="status">No items were added to your grocery list.</p> : null}
                {groceryStatus === "added" ? <p>Added to your grocery list.</p> : null}
              </section>
            )}
            {data.expanded === null ? null : (
              <section onChangeCapture={invalidateStart}>
                <h2>At this scale</h2>
                {data.params.length === 0 ? null : (
                  <form
                    onSubmit={(event) => {
                      updateScale(event, data.params);
                    }}
                  >
                    {data.params.map((param) => (
                      <label key={param.name}>
                        {param.name}
                        <input name={param.name} defaultValue={param.value} />
                      </label>
                    ))}
                    <button type="submit">Update</button>
                  </form>
                )}
                {data.choices.map((choice) => (
                  <label key={choice.path}>
                    {choice.path}
                    <select
                      disabled={choice.by === "parent"}
                      value={choice.option}
                      onChange={(event) => {
                        pick([choice.path], event.target.value);
                      }}
                    >
                      {choice.options.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <pre>{data.expanded}</pre>
              </section>
            )}
            {data.nutrition ? <RecipeNutrition estimate={data.nutrition} hasIssues={data.issues.length > 0} /> : null}
            {data.graph ? <RecipeGraph graph={data.graph} /> : null}
            <section>
              <h2>As written</h2>
              <pre>{data.card}</pre>
            </section>
            {data.shopping.length === 0 ? null : (
              <section>
                <h2>Shopping list</h2>
                <ul>
                  {data.shopping.map((line) => (
                    <li key={line.product}>{`${line.name}: ${[...line.totals, ...line.unquantified].join(" + ")}`}</li>
                  ))}
                </ul>
              </section>
            )}
            {data.issues.length === 0 ? null : (
              <section>
                <h2>Problems</h2>
                <ul>
                  {data.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </Loaded>
      {view.state === "failed" && view.status === 422 ? (
        <p>
          <Link to={recipePath(ref)}>Reset</Link>
        </p>
      ) : null}
    </Page>
  );
}
