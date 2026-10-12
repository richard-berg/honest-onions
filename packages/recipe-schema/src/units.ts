import { type Rational, rat, div } from "./rational.ts";

export type Dimension = "volume" | "mass" | "time" | "temperature" | "ratio" | "count" | "length";

export interface UnitDef {
  /** UCUM code, referenced unmodified. */
  readonly code: string;
  readonly dimension: Dimension;
  /** Size in the dimension's base unit (mL, g, s, mm). Absent for affine scales (temperature). */
  readonly toBase?: Rational;
  readonly singular: string;
  readonly plural: string;
}

// Factors are NIST definitions (Handbook 44 / SP 811), exact: US gallon = 231 in^3 = 3785.411784 mL; lb = 453.59237 g.
const GAL_US = rat(3785411784n, 1000000n);
const LB_AV = rat(45359237n, 100000n);

const defs: UnitDef[] = [
  { code: "mL", dimension: "volume", toBase: rat(1), singular: "ml", plural: "ml" },
  { code: "cL", dimension: "volume", toBase: rat(10), singular: "cl", plural: "cl" },
  { code: "dL", dimension: "volume", toBase: rat(100), singular: "dl", plural: "dl" },
  { code: "L", dimension: "volume", toBase: rat(1000), singular: "l", plural: "l" },
  { code: "[gal_us]", dimension: "volume", toBase: GAL_US, singular: "gal", plural: "gal" },
  { code: "[qt_us]", dimension: "volume", toBase: div(GAL_US, rat(4)), singular: "qt", plural: "qt" },
  { code: "[pt_us]", dimension: "volume", toBase: div(GAL_US, rat(8)), singular: "pt", plural: "pt" },
  { code: "[cup_us]", dimension: "volume", toBase: div(GAL_US, rat(16)), singular: "cup", plural: "cups" },
  { code: "[foz_us]", dimension: "volume", toBase: div(GAL_US, rat(128)), singular: "fl oz", plural: "fl oz" },
  { code: "[tbs_us]", dimension: "volume", toBase: div(GAL_US, rat(256)), singular: "tbsp", plural: "tbsp" },
  { code: "[tsp_us]", dimension: "volume", toBase: div(GAL_US, rat(768)), singular: "tsp", plural: "tsp" },
  { code: "[cup_m]", dimension: "volume", toBase: rat(240), singular: "cup (metric)", plural: "cups (metric)" },
  { code: "[tbs_m]", dimension: "volume", toBase: rat(15), singular: "tbsp (metric)", plural: "tbsp (metric)" },
  { code: "[tsp_m]", dimension: "volume", toBase: rat(5), singular: "tsp (metric)", plural: "tsp (metric)" },
  { code: "mg", dimension: "mass", toBase: rat(1, 1000), singular: "mg", plural: "mg" },
  { code: "g", dimension: "mass", toBase: rat(1), singular: "g", plural: "g" },
  { code: "kg", dimension: "mass", toBase: rat(1000), singular: "kg", plural: "kg" },
  { code: "[lb_av]", dimension: "mass", toBase: LB_AV, singular: "lb", plural: "lb" },
  { code: "[oz_av]", dimension: "mass", toBase: div(LB_AV, rat(16)), singular: "oz", plural: "oz" },
  { code: "s", dimension: "time", toBase: rat(1), singular: "sec", plural: "sec" },
  { code: "min", dimension: "time", toBase: rat(60), singular: "min", plural: "min" },
  { code: "h", dimension: "time", toBase: rat(3600), singular: "hr", plural: "hr" },
  { code: "d", dimension: "time", toBase: rat(86400), singular: "day", plural: "days" },
  // UCUM mean Julian month: 30.4375 d.
  { code: "mo", dimension: "time", toBase: rat(2629800), singular: "month", plural: "months" },
  { code: "mm", dimension: "length", toBase: rat(1), singular: "mm", plural: "mm" },
  { code: "cm", dimension: "length", toBase: rat(10), singular: "cm", plural: "cm" },
  { code: "[in_i]", dimension: "length", toBase: rat(254, 10), singular: "inch", plural: "inches" },
  { code: "[degF]", dimension: "temperature", singular: "°F", plural: "°F" },
  { code: "Cel", dimension: "temperature", singular: "°C", plural: "°C" },
  { code: "%", dimension: "ratio", toBase: rat(1, 100), singular: "%", plural: "%" },
];

export const UNITS: ReadonlyMap<string, UnitDef> = new Map(defs.map((u) => [u.code, u]));

/** A Product-scoped named unit, written as a UCUM annotation: "{clove}". */
export const isNamedUnit = (code: string) => /^\{[a-z][a-z0-9-]*\}$/.test(code);

export function unitDef(code: string): UnitDef | undefined {
  return UNITS.get(code);
}
