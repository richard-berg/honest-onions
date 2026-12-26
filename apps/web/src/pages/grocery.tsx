import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";
import { useWrite } from "../ui/useWrite.ts";

type Item = Schemas["GroceryItem"];

/** How often the list looks for what the rest of the household added while shopping. */
const REFRESH_MS = 30_000;

/** What a write that didn't save says; it is the same for every one. */
const FAILED_WRITE = "That didn't save. Try again.";

/** The words for a list that can't be shown; anything else keeps `Loaded`'s default. */
function failureOf(status: number): string | undefined {
  if (status === 404) return "You're not in a household yet.";
  return undefined;
}

/** One line: the item's own words, then the amounts its recipes call for, in the API's strings. */
function lineOf(item: Item): string {
  const amounts = [...item.totals, ...item.unquantified];
  return amounts.length === 0 ? item.text : `${item.text}: ${amounts.join(", ")}`;
}

/** The list itself: every item, the box for a new one, and the button that clears what's bought. */
function Items({ items, refresh }: { items: readonly Item[]; refresh: () => Promise<void> }) {
  const api = useApi();
  const [typed, setTyped] = useState("");
  // Retyping the same words can start another item.
  const edits = useRef(0);
  const { saving, message, write } = useWrite();

  // Aisle-like categories come from Products, which have none yet, so the list is alphabetical.
  const sorted = [...items].sort((a, b) => a.text.localeCompare(b.text));
  const clearable = items.some((item) => item.checked);

  /**
   * Runs one write and then rereads the list. A refused write says so and leaves the page as it was, which
   * is why nothing is drawn from the write itself.
   */
  const save = (send: () => Promise<Response>, saved?: () => void) =>
    write(async () => {
      const response = await send();
      if (!response.ok) return FAILED_WRITE;
      saved?.();
      await refresh();
      return undefined;
    }, FAILED_WRITE);

  const tick = (item: Item, checked: boolean) =>
    save(
      async () =>
        (await api.PATCH("/api/v1/grocery/{id}", { params: { path: { id: item.id } }, body: { checked } })).response,
    );

  const add = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = typed.trim();
    // A blank box has nothing to buy, so nothing is sent.
    if (text === "") return;
    const submittedEdit = edits.current;
    await save(
      async () => (await api.POST("/api/v1/grocery", { body: { text } })).response,
      () => {
        if (edits.current === submittedEdit) setTyped("");
      },
    );
  };

  const clear = () => save(async () => (await api.POST("/api/v1/grocery/clear-checked")).response);

  return (
    <>
      <section aria-label="Items">
        {sorted.length === 0 ? (
          <p>Your list is empty.</p>
        ) : (
          <ul className="grocery">
            {sorted.map((item) => (
              <li key={item.id}>
                <label className={item.checked ? "grocery-item checked" : "grocery-item"}>
                  <input
                    type="checkbox"
                    checked={item.checked}
                    onChange={(event) => {
                      void tick(item, event.target.checked);
                    }}
                  />
                  {lineOf(item)}
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>
      <form
        onSubmit={(event) => {
          void add(event);
        }}
      >
        <label>
          Add an item
          <input
            value={typed}
            onChange={(event) => {
              edits.current += 1;
              setTyped(event.target.value);
            }}
          />
        </label>
        <button type="submit" disabled={saving}>
          Add
        </button>
      </form>
      {clearable ? (
        <button
          type="button"
          disabled={saving}
          onClick={() => {
            void clear();
          }}
        >
          Clear checked
        </button>
      ) : null}
      {message === undefined ? null : <p role="alert">{message}</p>}
    </>
  );
}

/**
 * The household's grocery list. It rereads itself on a timer, on focus, and when the page comes back into
 * view, so two people shopping from two phones see one list; a refetch never blanks what's shown.
 */
export function GroceryPage() {
  const api = useApi();
  const first = useLoad(useCallback((signal: AbortSignal) => api.GET("/api/v1/grocery", { signal }), [api]));
  // Keep the initial loading or error message until a refresh succeeds.
  const [refreshed, setRefreshed] = useState<typeof first>();
  // Numbers the requests as they are sent, and remembers the last answer shown, so a slow older answer is dropped.
  const sent = useRef(0);
  const shown = useRef(0);

  const refresh = useCallback(async () => {
    sent.current += 1;
    const request = sent.current;
    try {
      const { data, response } = await api.GET("/api/v1/grocery");
      if (request < shown.current) return;
      if (response.ok && data !== undefined) {
        shown.current = request;
        setRefreshed({ state: "ready", data });
      }
    } catch {
      // A refetch that fails leaves the list on screen as it is.
    }
  }, [api]);

  useEffect(() => {
    const look = () => {
      void refresh();
    };
    // A page that comes back into view was away while the rest of the household shopped.
    const visible = () => {
      if (document.visibilityState === "visible") look();
    };
    const interval = setInterval(look, REFRESH_MS);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);

  return (
    <Page title="Grocery list">
      <Loaded load={refreshed ?? first} failure={failureOf}>
        {(loaded) => <Items items={loaded.items} refresh={refresh} />}
      </Loaded>
    </Page>
  );
}
