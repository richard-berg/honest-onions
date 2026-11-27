import canonicalize from "canonicalize";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export class CanonicalError extends Error {}

/** Problems that would make the canonical form ambiguous (technical-design ADR-002). */
export function canonicalProblems(value: unknown, path = ""): string[] {
  const out: string[] = [];
  const walk = (v: unknown, p: string) => {
    if (v === null) out.push(`null at ${p || "/"}`);
    else if (typeof v === "number") {
      if (!Number.isSafeInteger(v)) out.push(`non-integer or unsafe number at ${p}`);
    } else if (typeof v === "string") {
      if (!v.isWellFormed()) out.push(`lone surrogate at ${p}`);
      else if (v.normalize("NFC") !== v) out.push(`string not NFC at ${p}`);
    } else if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) walk(x, `${p}[${i}]`);
    } else if (typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (k.normalize("NFC") !== k) out.push(`key not NFC at ${p}/${k}`);
        walk(x, `${p}/${k}`);
      }
    } else if (typeof v !== "boolean") out.push(`unsupported ${typeof v} at ${p}`);
  };
  walk(value, path);
  return out;
}

/** RFC 8785 (JCS) text, after checking our extra rules. */
export function canonicalJson(value: unknown): string {
  const problems = canonicalProblems(value);
  if (problems.length) throw new CanonicalError(problems.join("; "));
  const s = canonicalize(value);
  if (s === undefined) throw new CanonicalError("value has no JSON form");
  return s;
}

/** Content address of a JSON object: "sha-256:<64 hex>" (ADR-003). */
export function contentId(value: unknown): string {
  return "sha-256:" + bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));
}
