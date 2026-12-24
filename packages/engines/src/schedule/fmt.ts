import { displayQuantity, parseQuantity } from "@honestonions/recipe-schema";

/**
 * An equipment setting for people: "375 °F"; a word ("broil") as is.
 * @experimental
 */
export function setting(s: string): string {
  try {
    return displayQuantity(parseQuantity(s));
  } catch {
    return s;
  }
}

/**
 * A duration for people: "4 h 35 min", "45 min", "30 s".
 * @experimental
 */
export function fmt(sec: number): string {
  const s = Math.round(Math.abs(sec));
  const [h, m, r] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  const parts = [h ? `${h} h` : "", m ? `${m} min` : "", s < 600 && r ? `${r} s` : !h && !m ? `${r} s` : ""].filter(
    Boolean,
  );
  return (sec < 0 ? "-" : "") + parts.join(" ");
}
