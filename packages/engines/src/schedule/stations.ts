import type { StationData } from "./index.ts";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function stringField(doc: Record<string, unknown>, field: string): string {
  const value = doc[field];
  if (typeof value !== "string") throw new Error(`stations: ${field} must be a string`);
  return value;
}

function stringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) throw new Error(`stations: ${field} must be a list of strings`);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error(`stations: ${field} must be a list of strings`);
    out.push(item);
  }
  return out;
}

/**
 * The scheduler's station data from the reference file's JSON.
 * @experimental
 */
export function stationDataOf(doc: unknown): StationData {
  if (!isRecord(doc)) throw new Error("stations: document must be an object");
  const rawStations = doc["stations"];
  if (!Array.isArray(rawStations)) throw new Error("stations: stations must be a list");
  const stations = rawStations.map((entry) => {
    if (!isRecord(entry)) throw new Error("stations: each station must be an object");
    const id = stringField(entry, "id");
    const equipment = stringList(entry["equipment"], "station equipment");
    return { id, equipment };
  });
  return {
    stations,
    move: stringField(doc, "move"),
    wash: stringField(doc, "wash"),
    rawProducts: stringList(doc["raw_products"], "raw_products"),
    tetheredTechniques: stringList(doc["tethered_techniques"], "tethered_techniques"),
  };
}
