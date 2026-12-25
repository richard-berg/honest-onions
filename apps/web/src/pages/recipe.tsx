import { useCallback, useState, type SubmitEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { recipePath } from "../recipe-path.ts";
import { Convert } from "../ui/convert.tsx";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";
import { RecipeGraph } from "../ui/recipe-graph.tsx";
import { useWrite } from "../ui/useWrite.ts";

type View = Schemas["RecipeView"];
type Param = View["params"][number];

/** The words for a recipe that can't be shown; anything else keeps `Loaded`'s default. */
function failureOf(status: number): string | undefined {
  if (status === 404) return "We couldn't find that recipe.";
  if (status === 422) return "That amount isn't one we understand.";
  return undefined;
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
  const [addingToGrocery, setAddingToGrocery] = useState(false);
  const [grocery, setGrocery] = useState<{ readonly text: string; readonly failed: boolean }>();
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
  const title = view.state === "ready" ? view.data.title : "Recipe";

  /** Keeps existing overrides and adds edits so the engine can scale untouched quantities. */
  const updateScale = (event: SubmitEvent<HTMLFormElement>, params: readonly Param[]) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const overrides = entriesOf("param");
    const next = new URLSearchParams(searchParams);
    next.delete("param");
    for (const param of params) {
      const asked = form.get(param.name);
      const value = typeof asked === "string" ? asked : param.value;
      if (value !== param.value || Object.hasOwn(overrides, param.name)) next.append("param", `${param.name}=${value}`);
    }
    setSearchParams(next);
  };

  /** The address's `name=value` entries under one key, split at the first `=`, as the API reads them. */
  const entriesOf = (key: string): Record<string, string> =>
    Object.fromEntries(
      searchParams.getAll(key).map((entry) => {
        const at = entry.indexOf("=");
        return at < 0 ? [entry, ""] : [entry.slice(0, at), entry.slice(at + 1)];
      }),
    );

  /**
   * Starts a Cook of this recipe at the address's scale and choices for the time chosen, then opens focus
   * mode on it.
   */
  const start = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // An empty field can't be read as a time, so there is nothing to start yet.
    if (serveAt === "") return;
    await write(async () => {
      const { data, response } = await api.POST("/api/v1/cooks", {
        body: {
          ref,
          serveBy: new Date(serveAt).toISOString(),
          params: entriesOf("param"),
          choose: entriesOf("choose"),
        },
      });
      if (response.ok && data !== undefined) {
        void navigate(`/cooks/${data.id}`);
        return undefined;
      }
      return "Couldn't start cooking. Try again.";
    }, "Couldn't start cooking. Try again.");
  };

  /** Adds this recipe's shopping list, at the address's scale and choices, to the household's grocery list. */
  const addToGrocery = async () => {
    setAddingToGrocery(true);
    setGrocery(undefined);
    try {
      const { response } = await api.POST("/api/v1/grocery/from-recipe", {
        body: { ref, params: entriesOf("param"), choose: entriesOf("choose") },
      });
      setGrocery(
        response.ok
          ? { text: "Added to your grocery list.", failed: false }
          : { text: "Couldn't add to your grocery list. Try again.", failed: true },
      );
    } catch {
      setGrocery({ text: "Couldn't add to your grocery list. Try again.", failed: true });
    } finally {
      setAddingToGrocery(false);
    }
  };

  /** Puts one choice's pick into the address, keeping the scale and the other choices. */
  const pick = (path: string, option: string) => {
    const next = new URLSearchParams(searchParams);
    const kept = searchParams.getAll("choose").filter((entry) => !entry.startsWith(`${path}=`));
    next.delete("choose");
    for (const entry of kept) next.append("choose", entry);
    next.append("choose", `${path}=${option}`);
    setSearchParams(next);
  };

  return (
    <Page title={title}>
      <p>
        <Link to={`${recipePath(ref)}/edit`}>Edit</Link>
      </p>
      <Loaded load={view} failure={failureOf}>
        {(data) => (
          <>
            <section>
              <h2>Cook</h2>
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
              {startMessage === undefined ? null : <p role="alert">{startMessage}</p>}
            </section>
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
                  disabled={addingToGrocery}
                  onClick={() => {
                    void addToGrocery();
                  }}
                >
                  Add to grocery list
                </button>
                {grocery === undefined ? null : grocery.failed ? (
                  <p role="alert">{grocery.text}</p>
                ) : (
                  <p>{grocery.text}</p>
                )}
              </section>
            )}
            {data.expanded === null ? null : (
              <section>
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
                      value={choice.option}
                      onChange={(event) => {
                        pick(choice.path, event.target.value);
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
