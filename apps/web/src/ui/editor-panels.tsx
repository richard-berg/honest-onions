import type { Schemas } from "../api/client.ts";
import type { Finding } from "./draft.ts";

type Match = Schemas["ProductMatch"];

/** The controls for adding a step, or searching Products for a new ingredient. */
export function EditorAdd(props: {
  readonly matches: readonly Match[];
  readonly onAddStep: () => void;
  readonly onSearch: (q: string) => void;
  readonly onAddIngredient: (match: Match) => void;
}) {
  const { matches, onAddStep, onSearch, onAddIngredient } = props;
  return (
    <div className="editor-add">
      <button type="button" onClick={onAddStep}>
        Add a step
      </button>
      <label>
        {"New ingredient"}
        <input
          type="text"
          onChange={(event) => {
            onSearch(event.target.value);
          }}
        />
      </label>
      {matches.map((match) => (
        <button
          key={match.id}
          type="button"
          onClick={() => {
            onAddIngredient(match);
          }}
        >
          {`Add ${match.name}`}
        </button>
      ))}
    </div>
  );
}

/** The name and button for moving the ticked nodes into a new recipe. */
export function EditorExtract(props: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onName: (name: string) => void;
  readonly onExtract: () => void;
}) {
  const { name, disabled, onName, onExtract } = props;
  return (
    <div className="editor-extract">
      <label>
        {"Name of the new recipe"}
        <input
          type="text"
          value={name}
          onChange={(event) => {
            onName(event.target.value);
          }}
        />
      </label>
      <button type="button" disabled={disabled} onClick={onExtract}>
        Extract
      </button>
    </div>
  );
}

/** The recipe's open issues and the findings that aren't about one node, or nothing when both are empty. */
export function EditorProblems(props: { readonly problems: readonly string[]; readonly findings: readonly Finding[] }) {
  const { problems, findings } = props;
  if (problems.length === 0 && findings.length === 0) return null;
  return (
    <section aria-label="Problems">
      <h2>Problems</h2>
      <ul>
        {problems.map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
        {findings.map((finding) => (
          <li key={`${finding.rule}:${finding.at}:${finding.message}`}>{finding.message}</li>
        ))}
      </ul>
    </section>
  );
}
