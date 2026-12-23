// Target: apps/web/test/grocery-stale.test.tsx
// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const flour = { id: "f", product: null, text: "flour", totals: [], unquantified: [], recipes: [] };

/** A grocery API whose GETs after the first wait to be answered by hand. */
function heldApi() {
  const held: ((response: Response) => void)[] = [];
  let gets = 0;
  const fake: FakeApi = {
    "GET /api/v1/grocery": () => {
      gets += 1;
      if (gets === 1) return json({ items: [{ ...flour, checked: false }] });
      return new Promise<Response>((resolve) => held.push(resolve));
    },
  };
  const answer = async (index: number, checked: boolean) => {
    await act(async () => {
      held[index]?.(json({ items: [{ ...flour, checked }] }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };
  return { fake, held, answer };
}

const box = () => screen.findByRole<HTMLInputElement>("checkbox", { name: /flour/ });
const focus = () => {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
};

describe("rereading the grocery list", () => {
  test("drops an answer that is older than the one on screen", async () => {
    const api = heldApi();
    renderAt("/grocery", api.fake);
    expect((await box()).checked).toBe(false);
    focus();
    focus();
    await waitFor(() => {
      expect(api.held).toHaveLength(2);
    });
    await api.answer(1, true);
    expect((await box()).checked).toBe(true);
    await api.answer(0, false);
    expect((await box()).checked).toBe(true);
  });

  test("shows an earlier answer that arrives in order, then the later one", async () => {
    const api = heldApi();
    renderAt("/grocery", api.fake);
    await box();
    focus();
    focus();
    await waitFor(() => {
      expect(api.held).toHaveLength(2);
    });
    await api.answer(0, true);
    expect((await box()).checked).toBe(true);
    await api.answer(1, false);
    expect((await box()).checked).toBe(false);
  });
});
