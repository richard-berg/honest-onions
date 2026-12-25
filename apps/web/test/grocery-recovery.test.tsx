// @vitest-environment jsdom
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { json, renderAt } from "./render.tsx";

const flour = { id: "f", product: null, text: "flour", checked: false, totals: [], unquantified: [], recipes: [] };
const failed = "Something went wrong. Try reloading the page.";

afterEach(() => {
  vi.useRealTimers();
});

describe("recovering the grocery list", () => {
  test("focus recovers from a network error and a slower refresh cannot replace the list", async () => {
    const get = vi.fn<() => Response | Promise<Response>>().mockRejectedValue(new TypeError("offline"));
    renderAt("/grocery", { "GET /api/v1/grocery": get });
    expect((await screen.findByRole("alert")).textContent).toBe(failed);

    const older = Promise.withResolvers<Response>();
    get.mockReturnValueOnce(older.promise).mockImplementation(() => json({ items: [flour] }));
    fireEvent(window, new Event("focus"));
    fireEvent(window, new Event("focus"));
    expect(await screen.findByRole("checkbox", { name: "flour" })).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();

    await act(async () => {
      older.resolve(json({ items: [] }));
      await older.promise;
    });
    expect(screen.getByRole("checkbox", { name: "flour" })).toBeDefined();
  });

  test("the timer keeps the first error until an empty list arrives and keeps that list on later failures", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const get = vi.fn<() => Response | Promise<Response>>(() => json({ status: 500 }, 500));
    renderAt("/grocery", { "GET /api/v1/grocery": get });
    expect((await screen.findByRole("alert")).textContent).toBe(failed);

    const missing = vi.fn(() => json({ status: 404 }, 404));
    get.mockImplementation(missing);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(missing).toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(failed);

    get.mockImplementation(() => json({ items: [] }));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Your list is empty.")).toBeDefined();

    const offline = vi.fn(() => Promise.reject(new TypeError("offline")));
    get.mockImplementation(offline);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(offline).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Your list is empty.")).toBeDefined();
  });
});
