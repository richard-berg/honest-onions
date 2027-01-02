import { useState } from "react";
import { nodeOfRef, refOf, graphIssues } from "@honestonions/engines/core";
import type { Version, Node } from "@honestonions/recipe-schema";
import { nextId, withNode } from "./draft.ts";

/** One decision for a selection. Never infer the bypass from draw order. */
export function EditorChoice({
  draft,
  ticked,
  commit,
}: {
  draft: Version;
  ticked: ReadonlySet<string>;
  commit: (v: Version) => void;
}) {
  const [result, setResult] = useState("");
  const [fallback, setFallback] = useState("");
  const { nodes, outputs } = draft.implementation;
  const members = nodes.filter((n) => ticked.has(n.id));
  if (!members.length) return null;
  const refs = (n: Node) =>
    n.kind === "discard"
      ? []
      : [n.id, ...(n.kind === "op" ? Object.keys(n.out ?? {}).map((port) => n.id + "." + port) : [])];
  const results = members.flatMap(refs);
  const inputs = [
    ...new Set(
      members.flatMap((n) => ("in" in n ? (n.in ?? []).map(refOf) : [])).filter((ref) => !ticked.has(nodeOfRef(ref))),
    ),
  ];
  const id = nextId(draft, "choice");
  const control = fallback === "after";
  const absent = fallback === "absent";
  const update = (n: Node): Node => {
    if (ticked.has(n.id)) return n;
    if (control && n.kind === "op" && n.after?.includes(result))
      return { ...n, after: n.after.map((a) => (a === result ? id : a)) };
    if (control || !("in" in n) || !n.in) return n;
    const draws = n.in.map((i) => {
      if (refOf(i) !== result) return i;
      return { ...(typeof i === "string" ? {} : i), from: id, ...(absent ? { accepts_absence: true as const } : {}) };
    });
    return { ...n, in: draws };
  };
  const candidate = withNode(
    {
      ...draft,
      implementation: {
        ...draft.implementation,
        nodes: nodes.map(update),
        outputs: Object.fromEntries(
          Object.entries(outputs).map(([key, o]) => [key, o.from === result ? { ...o, from: id } : o]),
        ),
      },
    },
    {
      id,
      kind: "choice",
      default: "omit",
      options: {
        include: { inline: members.map((n) => n.id), result: control ? { after: result } : result },
        omit: { inline: [], result: absent || control ? { absent: true } : fallback.slice(1) },
      },
    },
  );
  const valid =
    results.includes(result) &&
    (absent || control || inputs.includes(fallback.slice(1))) &&
    !graphIssues(candidate.implementation).length;
  return (
    <fieldset>
      <legend>Optional work</legend>
      <label>
        When included
        <select
          value={result}
          onChange={(e) => {
            setResult(e.target.value);
          }}
        >
          <option value="">Choose a result</option>
          {results.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      <label>
        When omitted
        <select
          value={fallback}
          onChange={(e) => {
            setFallback(e.target.value);
          }}
        >
          <option value="">Choose what continues</option>
          {inputs.map((r) => (
            <option value={"=" + r} key={r}>
              {r}
            </option>
          ))}
          <option value="absent">Leave out this contribution</option>
          <option value="after">Skip equipment work</option>
        </select>
      </label>
      <button
        type="button"
        disabled={!valid}
        onClick={() => {
          commit(candidate);
        }}
      >
        Make selection optional
      </button>
    </fieldset>
  );
}
