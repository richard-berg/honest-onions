import { dependencies } from "@honestonions/engines/core";
import type { Node } from "@honestonions/recipe-schema";
import type { Schemas } from "../api/client.ts";
import type { Review } from "../pages/edit.tsx";
import { amountOf, labelOf, productOf, type Finding } from "./draft.ts";

type Match = Schemas["ProductMatch"];

/** One node's section of the editor: its boxes, actions, and findings. */
export function EditorNode(props: {
  readonly node: Node;
  readonly nodes: readonly Node[];
  readonly settled: number;
  readonly bad: boolean;
  readonly ticked: boolean;
  readonly matches: readonly Match[];
  readonly findings: readonly Finding[];
  readonly review: Review | undefined;
  readonly inlineDisabled: boolean;
  readonly onToggle: (id: string) => void;
  readonly onCommitStep: (node: Node, text: string) => void;
  readonly onCommitAmount: (node: Node, qty: string) => void;
  readonly onSearch: (id: string, q: string) => Promise<void>;
  readonly onPick: (node: Node, product: string) => void;
  readonly onConnect: (from: string, to: string) => void;
  readonly onDisconnect: (from: string, to: string) => void;
  readonly onDrop: (id: string) => void;
  readonly onInline: (node: string) => Promise<void>;
}) {
  const { node, nodes, settled, bad, ticked, matches, findings, review, inlineDisabled } = props;
  const amount = amountOf(node);
  const product = productOf(node);
  return (
    <section aria-label={node.id} className="editor-node">
      {review === undefined ? (
        <label className="editor-select">
          <input
            type="checkbox"
            checked={ticked}
            onChange={() => {
              props.onToggle(node.id);
            }}
          />
          {`Select ${node.id}`}
        </label>
      ) : (
        <button
          type="button"
          aria-pressed={review.selected === node.id}
          onClick={() => {
            review.onSelect(node.id);
          }}
        >
          {`Show source for ${node.id}`}
        </button>
      )}
      {review !== undefined && node.provenance?.inferred === true ? (
        <p className="review-inferred">Added by the conversion</p>
      ) : null}
      {node.kind === "op" ? (
        <label>
          {`Step ${node.id}`}
          <textarea
            key={settled}
            defaultValue={node.text}
            onBlur={(event) => {
              props.onCommitStep(node, event.currentTarget.value);
            }}
          />
        </label>
      ) : null}
      {product === undefined ? null : (
        <>
          <p className="editor-product">{product}</p>
          {amount === undefined ? null : (
            <label>
              {`Amount of ${node.id}`}
              <input
                key={settled}
                type="text"
                defaultValue={amount}
                onBlur={(event) => {
                  props.onCommitAmount(node, event.currentTarget.value);
                }}
              />
            </label>
          )}
          {bad ? <p role="alert">That isn't a quantity we understand.</p> : null}
          <label>
            {`Search products for ${node.id}`}
            <input
              type="text"
              onChange={(event) => {
                void props.onSearch(node.id, event.target.value);
              }}
            />
          </label>
          {matches.map((match) => (
            <button
              key={match.id}
              type="button"
              onClick={() => {
                props.onPick(node, match.id);
              }}
            >
              {match.name}
            </button>
          ))}
        </>
      )}
      {review === undefined && node.kind === "use" && "implementation" in node.select ? (
        <button
          type="button"
          disabled={inlineDisabled}
          onClick={() => {
            void props.onInline(node.id);
          }}
        >
          {`Inline ${node.id}`}
        </button>
      ) : null}
      <div className="editor-node-actions">
        <button
          type="button"
          onClick={() => {
            props.onDrop(node.id);
          }}
        >
          {`Delete ${node.id}`}
        </button>
        {[...new Set(dependencies(node))].map((from) => (
          <button
            key={from}
            type="button"
            onClick={() => {
              props.onDisconnect(from, node.id);
            }}
          >
            {`Remove ${from} from ${node.id}`}
          </button>
        ))}
      </div>
      {node.kind === "op" || node.kind === "discard" ? (
        <label>
          {`Add an input to ${node.id}`}
          <select
            value=""
            onChange={(event) => {
              props.onConnect(event.target.value, node.id);
            }}
          >
            <option value="">Choose a node</option>
            {nodes
              .filter((other) => other.id !== node.id && !dependencies(node).includes(other.id))
              .map((other) => (
                <option key={other.id} value={other.id}>
                  {labelOf(other)}
                </option>
              ))}
          </select>
        </label>
      ) : null}
      {findings.map((finding) => (
        <p key={`${finding.rule}:${finding.at}:${finding.message}`} className="editor-finding">
          {finding.message}
        </p>
      ))}
    </section>
  );
}
