// Target: packages/engines/test/fmt-seconds.test.ts
import { describe, expect, test } from "vitest";
import { clock, fmt } from "../src/schedule/index.ts";

describe("a short duration shows its seconds", () => {
  test("90 seconds and 60 seconds read differently", () => {
    expect([fmt(60), fmt(90), fmt(599)]).toEqual(["1 min", "1 min 30 s", "9 min 59 s"]);
  });

  test("a negative short duration keeps its sign", () => {
    expect(fmt(-90)).toBe("-1 min 30 s");
  });

  test("under a minute, and ten minutes or more, read as before", () => {
    expect([fmt(0), fmt(45), fmt(630), fmt(3600), fmt(3690)]).toEqual(["0 s", "45 s", "10 min", "1 h", "1 h 1 min"]);
  });
});

describe("a clock time that rounds past midnight shows the right day", () => {
  test("half a minute before serving at midnight is the same day", () => {
    expect(clock(-30, 0)).toBe("00:00");
  });

  test("a day and half a minute before is one day before", () => {
    expect(clock(-86430, 0)).toBe("00:00 (1 day before)");
  });

  test("other times read as before", () => {
    expect([clock(0, 1080), clock(-3600, 30)]).toEqual(["18:00", "23:30 (1 day before)"]);
  });
});
