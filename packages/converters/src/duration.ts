// schema.org durations are ISO 8601 (schema.org/Recipe `prepTime`, `cookTime`, `totalTime`).
// They become canonical quantity strings; nothing here reads a clock.
import {
  ONE,
  ZERO,
  eq,
  formatQuantity,
  mul,
  parseLooseNumber,
  rat,
  type Rational,
  type Term,
} from "@honestonions/recipe-schema";

/** P[n]W, or P[n]D with an optional T[n]H[n]M[n]S; years and months are refused (their length isn't fixed). */
const ISO_DURATION =
  /^P(?:(\d+(?:\.\d+)?)W|(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?)$/;

/** An ISO 8601 duration as a canonical quantity ("1 h + 30 min"), or undefined when it names no usable duration. */
export function isoDurationToQuantity(iso: string): string | undefined {
  const match = ISO_DURATION.exec(iso);
  if (!match) return undefined;
  const [, weeks, days, hours, minutes, seconds] = match;
  if (iso.includes("T") && hours === undefined && minutes === undefined && seconds === undefined) return undefined;
  const terms: Term[] = [];
  const push = (text: string | undefined, unit: string, factor: Rational = ONE) => {
    if (text === undefined) return;
    const value = mul(parseLooseNumber(text), factor);
    if (!eq(value, ZERO)) terms.push({ approx: false, lo: value, unit });
  };
  push(weeks, "d", rat(7));
  push(days, "d");
  push(hours, "h");
  push(minutes, "min");
  push(seconds, "s");
  return terms.length === 0 ? undefined : formatQuantity({ terms });
}
