import { expect, test } from "vitest";
import { addReview, parseQueue, resolveReview } from "./drive-queue.ts";

test("a queued review keeps its first timestamp, and duplicate scopes are ignored", () => {
  const first = addReview([], "the builds since abc123", "2026-01-01T00:00:00.000Z");
  expect(first).toEqual([{ at: "2026-01-01T00:00:00.000Z", scope: "the builds since abc123" }]);
  const again = addReview(first, "the builds since abc123", "2026-01-02T00:00:00.000Z");
  expect(again).toEqual(first);
  expect(addReview(first, "the failed builds of #41", "2026-01-02T00:00:00.000Z")).toHaveLength(2);
  expect(addReview(first, "  ", "2026-01-02T00:00:00.000Z")).toEqual(first);
  expect(resolveReview(first, "the builds since abc123")).toEqual([]);
  expect(resolveReview(again, "other")).toEqual(first);
});

test("parsing drops malformed entries instead of breaking the driver loop", () => {
  expect(parseQueue("not json")).toEqual([]);
  expect(
    parseQueue(JSON.stringify([{ at: "a", scope: "s" }, { at: 1, scope: "s" }, { at: "b", scope: "" }, null])),
  ).toEqual([{ at: "a", scope: "s" }]);
  expect(parseQueue("{}")).toEqual([]);
});
