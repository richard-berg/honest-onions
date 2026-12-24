// Shared checks for the converters' untrusted JSON input.
import { cleanText } from "./text.ts";

/** A plain JSON object (not an array, not null). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A field's text when the source wrote a non-blank string, else "". */
export function textField(value: unknown): string {
  return typeof value === "string" ? cleanText(value) : "";
}
