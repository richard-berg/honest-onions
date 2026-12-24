import { describe, expect, it } from "vitest";
import { stationDataOf } from "../src/schedule/index.ts";

const stove = { id: "stove", equipment: ["skillet", "burner"] };
const counter = { id: "counter", equipment: ["chef-knife", "bowl"] };
const valid = {
  stations: [stove, counter],
  move: "10 s",
  wash: "20 s",
  raw_products: ["fish", "egg"],
  tethered_techniques: ["temper", "caramelize"],
};

describe("stationDataOf", () => {
  it("preserves station and equipment order and maps raw Products and tethered techniques", () => {
    expect(stationDataOf(valid)).toEqual({
      stations: [
        { id: "stove", equipment: ["skillet", "burner"] },
        { id: "counter", equipment: ["chef-knife", "bowl"] },
      ],
      move: "10 s",
      wash: "20 s",
      rawProducts: ["fish", "egg"],
      tetheredTechniques: ["temper", "caramelize"],
    });
  });

  it.each([
    {
      field: "second station",
      change: { stations: [stove, null] },
      error: /^stations: each station must be an object$/,
    },
    {
      field: "second station id",
      change: { stations: [stove, { ...counter, id: 7 }] },
      error: /^stations: id must be a string$/,
    },
    {
      field: "second equipment item at the second station",
      change: { stations: [stove, { ...counter, equipment: ["chef-knife", 7] }] },
      error: /^stations: station equipment must be a list of strings$/,
    },
    {
      field: "second raw Product",
      change: { raw_products: ["fish", 7] },
      error: /^stations: raw_products must be a list of strings$/,
    },
    {
      field: "second tethered technique",
      change: { tethered_techniques: ["temper", 7] },
      error: /^stations: tethered_techniques must be a list of strings$/,
    },
    { field: "move time", change: { move: 10 }, error: /^stations: move must be a string$/ },
    { field: "wash time", change: { wash: 20 }, error: /^stations: wash must be a string$/ },
  ])("rejects an invalid $field", ({ change, error }) => {
    expect(() => stationDataOf({ ...valid, ...change })).toThrow(error);
  });
});
