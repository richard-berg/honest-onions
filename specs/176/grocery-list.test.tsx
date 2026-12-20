// Target: apps/web/test/grocery-list.test.tsx
// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const item = (id: string, text: string, extra: Partial<Item> = {}): Item => ({
  id,
  product: null,
  text,
  checked: false,
  totals: [],
  unquantified: [],
  recipes: [],
  ...extra,
});
interface Item {
  id: string;
  product: string | null;
  text: string;
  checked: boolean;
  totals: string[];
  unquantified: string[];
  recipes: string[];
}

/** A grocery API over a mutable list, recording each write. */
function groceryApi(start: Item[], status = 201) {
  const state = { items: start };
  const writes: unknown[] = [];
  const failed = () => json({ status: 500 }, 500);
  const fake: FakeApi = {
    "GET /api/v1/grocery": () => json({ items: state.items }),
    "POST /api/v1/grocery": async (request) => {
      const body = (await request.json()) as { text: string };
      writes.push(body);
      if (status >= 400) return failed();
      state.items = [...state.items, item("new", body.text)];
      return json({ id: "new" }, 201);
    },
    "PATCH /api/v1/grocery/f": async (request) => {
      const body = (await request.json()) as { checked: boolean };
      writes.push(body);
      if (status >= 400) return failed();
      state.items = state.items.map((one) => (one.id === "f" ? { ...one, checked: body.checked } : one));
      return new Response(null, { status: 204 });
    },
    "POST /api/v1/grocery/clear-checked": () => {
      writes.push("clear-checked");
      if (status >= 400) return failed();
      state.items = state.items.filter((one) => !one.checked);
      return new Response(null, { status: 204 });
    },
  };
  return { fake, writes, state };
}

const flour = item("f", "flour", { product: "flour", totals: ["500 g", "1 cup"] });
const salt = item("s", "salt", { product: "salt", unquantified: ["to taste"] });
const apples = item("a", "apples");

const list = () => screen.findByRole("region", { name: "Items" });
const rows = async () =>
  within(await list())
    .getAllByRole("listitem")
    .map((li) => li.textContent.trim());
const box = (name: RegExp) => screen.findByRole<HTMLInputElement>("checkbox", { name });

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("the grocery list", () => {
  test("lists items alphabetically with their amounts", async () => {
    renderAt("/grocery", groceryApi([salt, flour, apples]).fake);
    expect(await rows()).toEqual(["apples", "flour: 500 g, 1 cup", "salt: to taste"]);
  });

  test("says when the list is empty", async () => {
    renderAt("/grocery", groceryApi([]).fake);
    expect(await screen.findByText("Your list is empty.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Clear checked" })).toBeNull();
  });

  test("ticking an item off and back on saves it", async () => {
    const api = groceryApi([flour]);
    const { user } = renderAt("/grocery", api.fake);
    await user.click(await box(/^flour/));
    await waitFor(async () => {
      expect((await box(/^flour/)).checked).toBe(true);
    });
    await user.click(await box(/^flour/));
    await waitFor(async () => {
      expect((await box(/^flour/)).checked).toBe(false);
    });
    expect(api.writes).toEqual([{ checked: true }, { checked: false }]);
  });

  test("a tick that doesn't save stays unticked and says so", async () => {
    const { user } = renderAt("/grocery", groceryApi([flour], 500).fake);
    await user.click(await box(/^flour/));
    expect((await screen.findByRole("alert")).textContent).toBe("That didn't save. Try again.");
    expect((await box(/^flour/)).checked).toBe(false);
  });

  test("adds a manual item and empties the box", async () => {
    const api = groceryApi([flour]);
    const { user } = renderAt("/grocery", api.fake);
    const input = await screen.findByLabelText<HTMLInputElement>("Add an item");
    await user.type(input, "paper towels{Enter}");
    await waitFor(async () => {
      expect(await rows()).toEqual(["flour: 500 g, 1 cup", "paper towels"]);
    });
    expect(input.value).toBe("");
    expect(api.writes).toEqual([{ text: "paper towels" }]);
  });

  test("a blank item isn't sent", async () => {
    const api = groceryApi([flour]);
    const { user } = renderAt("/grocery", api.fake);
    await user.type(await screen.findByLabelText("Add an item"), "   ");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(api.writes).toEqual([]);
  });

  test("an item that doesn't save keeps its words and says so", async () => {
    const { user } = renderAt("/grocery", groceryApi([], 500).fake);
    const input = await screen.findByLabelText<HTMLInputElement>("Add an item");
    await user.type(input, "eggs{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("That didn't save. Try again.");
    expect(input.value).toBe("eggs");
  });

  test("clears the checked items", async () => {
    const api = groceryApi([{ ...flour, checked: true }, salt]);
    const { user } = renderAt("/grocery", api.fake);
    await user.click(await screen.findByRole("button", { name: "Clear checked" }));
    await waitFor(async () => {
      expect(await rows()).toEqual(["salt: to taste"]);
    });
    expect(api.writes).toEqual(["clear-checked"]);
    expect(screen.queryByRole("button", { name: "Clear checked" })).toBeNull();
  });

  test("refetches every 30 seconds without blanking the list", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = groceryApi([flour]);
    renderAt("/grocery", api.fake);
    await list();
    api.state.items = [flour, salt];
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(await rows()).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(async () => {
      expect(await rows()).toHaveLength(2);
    });
  });

  test("refetches when the window gets focus or the page comes back into view", async () => {
    let visibility = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    const api = groceryApi([flour]);
    renderAt("/grocery", api.fake);
    await list();
    api.state.items = [flour, salt];
    fireEvent(window, new Event("focus"));
    await waitFor(async () => {
      expect(await rows()).toHaveLength(2);
    });
    api.state.items = [flour, salt, apples];
    visibility = "hidden";
    fireEvent(document, new Event("visibilitychange"));
    visibility = "visible";
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(async () => {
      expect(await rows()).toHaveLength(3);
    });
  });

  test("a failed refetch keeps the list on screen", async () => {
    const api = groceryApi([flour]);
    let calls = 0;
    const fake: FakeApi = {
      ...api.fake,
      "GET /api/v1/grocery": () => (calls++ === 0 ? json({ items: [flour] }) : json({ status: 500 }, 500)),
    };
    const { requests } = renderAt("/grocery", fake);
    await list();
    fireEvent(window, new Event("focus"));
    await waitFor(() => {
      expect(requests.filter((one) => one === "GET /api/v1/grocery")).toHaveLength(2);
    });
    expect(await rows()).toEqual(["flour: 500 g, 1 cup"]);
  });

  test("says when there's no household", async () => {
    renderAt("/grocery", { "GET /api/v1/grocery": () => json({ status: 404 }, 404) });
    expect((await screen.findByRole("alert")).textContent).toBe("You're not in a household yet.");
  });
});

const view = {
  ref: "apple-pie",
  target: "sha-256:pie",
  title: "Apple Pie",
  maturity: "L3",
  params: [{ name: "pies", kind: "scale", default: "1 {pie}", value: "2 {pie}" }],
  choices: [{ path: "syrup", options: ["maple", "sorghum"], option: "sorghum", by: "cook" }],
  card: "## Apple Pie",
  expanded: "# Apple Pie",
  shopping: [],
  issues: [],
};

describe("adding a recipe to the grocery list", () => {
  const query = new URLSearchParams([
    ["param", "pies=2 {pie}"],
    ["choose", "syrup=sorghum"],
  ]);

  function recipeApi(answer: () => Response = () => json({ ids: ["f"] }, 201), maturity = "L3") {
    const posted: unknown[] = [];
    const fake: FakeApi = {
      "GET /api/v1/recipes/apple-pie/view": () => json({ ...view, maturity }),
      "POST /api/v1/grocery/from-recipe": async (request) => {
        posted.push(await request.json());
        return answer();
      },
    };
    return { fake, posted };
  }

  test("adds it at the address's scale and choices", async () => {
    const api = recipeApi();
    const { user } = renderAt(`/recipes/apple-pie?${query.toString()}`, api.fake);
    await user.click(await screen.findByRole("button", { name: "Add to grocery list" }));
    expect(await screen.findByText("Added to your grocery list.")).toBeDefined();
    expect(api.posted).toEqual([{ ref: "apple-pie", params: { pies: "2 {pie}" }, choose: { syrup: "sorghum" } }]);
  });

  test("says when it couldn't be added", async () => {
    const api = recipeApi(() => json({ status: 500 }, 500));
    const { user } = renderAt("/recipes/apple-pie", api.fake);
    await user.click(await screen.findByRole("button", { name: "Add to grocery list" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't add to your grocery list. Try again.");
  });

  test("isn't offered for an unconverted recipe", async () => {
    renderAt("/recipes/apple-pie", recipeApi(undefined, "L0").fake);
    await screen.findByText("Imported, not yet converted.");
    expect(screen.queryByRole("button", { name: "Add to grocery list" })).toBeNull();
  });
});
