import { expect, test } from "vitest";
import { commitIdentity, DEFAULT_PI_MODEL, modelFor, modelLabel } from "./identity.ts";

test("model labels omit provider, thinking tag, versions, dates, and -latest", () => {
  expect(modelLabel("deepseek-flash-latest")).toBe("deepseek-flash");
  expect(modelLabel("openrouter/deepseek/deepseek-v4.1-flash-1017")).toBe("deepseek-flash");
  expect(modelLabel("openrouter/z-ai/glm-5.3")).toBe("glm");
  expect(modelLabel("claude-opus-4-5")).toBe("opus");
  expect(modelLabel("sonnet:high")).toBe("sonnet");
  expect(modelLabel("")).toBe("");
});

test("identities name the harness, model, and role; the defaults are Pi deepseek and Claude sonnet", () => {
  expect(modelFor("pi", undefined)).toBe(DEFAULT_PI_MODEL);
  expect(modelFor("claude", undefined)).toBe("sonnet");
  expect(modelFor("pi", "x/y")).toBe("x/y");
  expect(commitIdentity("pi", undefined, "agent")).toEqual({
    name: "Honest Onions agent (Pi, deepseek-flash)",
    email: "pi-deepseek-flash@honestonions.org",
  });
  expect(commitIdentity("claude", "opus", "driver")).toEqual({
    name: "Honest Onions driver (Claude, opus)",
    email: "claude-opus@honestonions.org",
  });
});
