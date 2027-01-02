import { dependencies, refOf } from "@honestonions/engines/core";
import type { Node } from "@honestonions/recipe-schema";
import type { Schemas } from "../api/client.ts";
import type { Review } from "../pages/edit.tsx";
import { actionOf, labelOf, productOf, type Finding } from "./draft.ts";
import { EditorAmount, type AmountFields } from "./editor-amount.tsx";
import { EditorStep, type EditorSteps } from "./editor-step.tsx";

type Match = Schemas["ProductMatch"];

/** One node's section of the editor: its boxes, actions, and findings. */
export function EditorNode(props: {
  readonly node: Node;
  readonly steps: EditorSteps;
  readonly names: Readonly<Record<string, string>>;
  readonly nodes: readonly Node[];
  readonly amount: AmountFields | undefined;
  readonly settled: number;
  readonly bad: boolean;
  readonly ticked: boolean;
  readonly matches: readonly Match[];
  readonly findings: readonly Finding[];
  readonly review: Review | undefined;
  readonly inlineDisabled: boolean;
  readonly onTiming: (index: number) => void;
  readonly onToggle: (id: string) => void;
  readonly onCommitStep: (node: Node, text: string) => void;
  readonly onCommitAmount: (node: Node, qty: string | undefined) => void;
  readonly onSearch: (id: string, q: string) => Promise<void>;
  readonly onPick: (node: Node, product: string) => void;
  readonly onConnect: (from: string, to: string) => void;
  readonly onDisconnect: (from: string, to: string) => void;
  readonly onDrop: (id: string) => void;
  readonly onInline: (node: string) => Promise<void>;
}) {
  const { node, nodes, settled, bad, ticked, matches, findings, review, inlineDisabled } = props;
  const steps = nodes.filter((other) => other.kind === "op");
  const nameOf = (id: string) => {
    const index = steps.findIndex((step) => step.id === id);
    const step = steps[index];
    if (!step) return id;
    const action = actionOf(step, props.steps.label(step));
    return `Step ${String(index + 1)}${action ? " (" + action + ")" : ""}`;
  };
  const name = nameOf(node.id);
  const amount = props.amount;
  const product = productOf(node);
  const sources = props.steps.raw ? [] : [...new Set(dependencies(node))];
  return (
    <section aria-label={name} className="editor-node">
      {review === undefined && !props.steps.raw ? (
        <label className="editor-select">
          <input
            type="checkbox"
            checked={ticked}
            onChange={() => {
              props.onToggle(node.id);
            }}
          />
          {`Select ${name}`}
        </label>
      ) : null}
      {review !== undefined ? (
        <button
          type="button"
          aria-pressed={review.selected === node.id}
          onClick={() => {
            review.onSelect(node.id);
          }}
        >
          {`Show source for ${name}`}
        </button>
      ) : null}
      {review !== undefined && node.provenance?.inferred === true ? (
        <p className="review-inferred">Added by the conversion</p>
      ) : null}
      {node.kind === "op" ? (
        <EditorStep key={settled} node={node} name={name} steps={props.steps} onCommit={props.onCommitStep} />
      ) : null}
      {node.kind === "op" && typeof node.time?.duration === "object" && node.time.duration["per"] && (
        <label>
          Measure time using
          <select
            value={node.in?.findIndex((i) => typeof i !== "string" && i.timing) ?? -1}
            onChange={(e) => {
              props.onTiming(Number(e.target.value));
            }}
          >
            <option disabled value={-1}>
              Choose a draw
            </option>
            {node.in?.map((i, index) => (
              <option key={index} value={index}>
                {index + 1}. {refOf(i)} {typeof i === "string" ? "" : i.qty}
              </option>
            ))}
          </select>
        </label>
      )}
      {product === undefined ? null : (
        <>
          <p className="editor-product">{labelOf(node, props.names, props.steps.label)}</p>
          {node.kind === "input" && node.per_batch ? <p>Amount per {node.per_batch} batch</p> : null}
          {amount === undefined ? null : (
            <EditorAmount
              key={settled}
              node={node}
              product={product}
              fields={amount}
              bad={bad}
              onCommit={(qty) => {
                props.onCommitAmount(node, qty);
              }}
            />
          )}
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
          disabled={props.steps.raw && nodes.length === 1}
          onClick={() => {
            props.onDrop(node.id);
          }}
        >
          {`Delete ${name}`}
        </button>
        {sources.map((from) => (
          <button
            key={from}
            type="button"
            onClick={() => {
              props.onDisconnect(from, node.id);
            }}
          >
            {`Remove ${nameOf(from)} from ${name}`}
          </button>
        ))}
      </div>
      {!props.steps.raw && (node.kind === "op" || node.kind === "discard") ? (
        <label>
          {`Add an input to ${name}`}
          <select
            value=""
            onChange={(event) => {
              props.onConnect(event.target.value, node.id);
            }}
          >
            <option value="">Choose a node</option>
            {nodes
              .filter((other) => other.id !== node.id && !sources.includes(other.id))
              .map((other) => (
                <option key={other.id} value={other.id}>
                  {labelOf(other, props.names, props.steps.label)}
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
