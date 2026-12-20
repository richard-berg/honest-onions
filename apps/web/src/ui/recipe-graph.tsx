import { Graph, layout, type EdgeLabel, type GraphLabel, type NodeLabel } from "@dagrejs/dagre";
import { useRef, useState, type KeyboardEvent } from "react";
import type { Schemas } from "../api/client.ts";

type GraphView = NonNullable<Schemas["RecipeView"]["graph"]>;
type ViewNode = GraphView["nodes"][number];
type ViewEdge = GraphView["edges"][number];

const NODE_WIDTH = 168;
const NODE_HEIGHT = 40;
const NODE_SEPARATION = 24;
const RANK_SEPARATION = 48;
const MARGIN = 16;

/** A sub-recipe: the first path segment its nodes share, and that Implementation's name. */
interface Group {
  readonly path: string;
  readonly name: string;
}

/** A node as the graph draws it: a collapsed group's node takes the group's path and name. */
interface DrawnNode {
  readonly path: string;
  readonly label: string;
}

/** One node as the editor draws the draft: its id, and the words a person reads for it. */
export interface DraftNode {
  readonly id: string;
  readonly label: string;
}

/**
 * One dependency as the editor draws the draft: the node it comes from, the node it feeds, and, in review, whether
 * it carries the same food on or shares it.
 */
export interface DraftEdge {
  readonly from: string;
  readonly to: string;
  readonly identity?: boolean;
}

/** Where dagre puts each node, and the curve it draws between two. */
interface Placement {
  readonly width: number;
  readonly height: number;
  readonly at: (id: string) => { readonly x?: number; readonly y?: number };
  readonly pathOf: (from: string, to: string) => string;
}

/** The node a path belongs to once `collapsed` groups are folded: the group's path when inside one. */
function ownerOf(path: string, collapsed: ReadonlySet<string>): string {
  for (const group of collapsed) if (path === group || path.startsWith(`${group}/`)) return group;
  return path;
}

/** Every sub-recipe's group, in the order its first node appears. */
function groupsOf(nodes: readonly ViewNode[]): Group[] {
  const groups = new Map<string, Group>();
  for (const node of nodes)
    if (node.group !== null && !groups.has(node.group.path)) groups.set(node.group.path, node.group);
  return [...groups.values()];
}

/** The nodes and edges drawn: each collapsed group is one node, and the edges go to it without duplicates or self-edges. */
function drawnOf(
  nodes: readonly ViewNode[],
  edges: readonly ViewEdge[],
  groups: readonly Group[],
  collapsed: ReadonlySet<string>,
): { nodes: DrawnNode[]; edges: ViewEdge[] } {
  const drawn: DrawnNode[] = nodes
    .filter((node) => ownerOf(node.path, collapsed) === node.path)
    .map((node) => ({ path: node.path, label: node.label }));
  for (const group of groups) if (collapsed.has(group.path)) drawn.push({ path: group.path, label: group.name });
  const seen = new Set<string>();
  const kept: ViewEdge[] = [];
  for (const edge of edges) {
    const from = ownerOf(edge.from, collapsed);
    const to = ownerOf(edge.to, collapsed);
    const key = `${from} ${to}`;
    if (from === to || seen.has(key)) continue;
    seen.add(key);
    kept.push({ from, to });
  }
  return { nodes: drawn, edges: kept };
}

/** dagre's placement of these nodes and edges, top to bottom, with a curve for each edge. */
function layoutOf(
  nodes: readonly string[],
  edges: readonly { readonly from: string; readonly to: string }[],
): Placement {
  const laid = new Graph<GraphLabel, NodeLabel, EdgeLabel>();
  laid.setGraph({
    rankdir: "TB",
    nodesep: NODE_SEPARATION,
    ranksep: RANK_SEPARATION,
    marginx: MARGIN,
    marginy: MARGIN,
  });
  laid.setDefaultEdgeLabel(() => ({}));
  for (const id of nodes) laid.setNode(id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  for (const edge of edges) laid.setEdge(edge.from, edge.to);
  layout(laid);
  const width = laid.graph().width ?? 0;
  const height = laid.graph().height ?? 0;
  const at = (id: string) => laid.node(id);
  const pathOf = (from: string, to: string) => {
    const points = laid.edge(from, to).points;
    if (points !== undefined && points.length > 0)
      return `M${points.map((point) => `${point.x},${point.y}`).join(" L")}`;
    const a = at(from);
    const b = at(to);
    return `M${a.x ?? 0},${(a.y ?? 0) + NODE_HEIGHT / 2} L${b.x ?? 0},${(b.y ?? 0) - NODE_HEIGHT / 2}`;
  };
  return { width, height, at, pathOf };
}

/**
 * A recipe's recipe graph beside its steps: one selection in both, and each sub-recipe collapsed to one node
 * or expanded, laid out top to bottom by dagre.
 */
export function RecipeGraph({ graph }: { graph: GraphView }) {
  const [selected, setSelected] = useState<string>();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const groups = groupsOf(graph.nodes);
  const drawn = drawnOf(graph.nodes, graph.edges, groups, collapsed);
  const steps = graph.nodes.filter((node) => node.kind === "op");

  const toggle = (path: string) => {
    setCollapsed((old) => {
      const next = new Set(old);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const selectWhen = (event: KeyboardEvent<SVGGElement>, path: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    setSelected(path);
  };

  const placed = layoutOf(
    drawn.nodes.map((node) => node.path),
    drawn.edges,
  );
  const pressed = (path: string) =>
    selected === path || (collapsed.has(path) && selected !== undefined && selected.startsWith(`${path}/`));

  return (
    <>
      <section aria-label="Steps">
        <h2>Steps</h2>
        <ol>
          {steps.map((step) => (
            <li key={step.path}>
              <button
                type="button"
                aria-pressed={selected === step.path}
                onClick={() => {
                  setSelected(step.path);
                }}
              >
                {step.label}
              </button>
            </li>
          ))}
        </ol>
      </section>
      <section aria-label="Recipe graph">
        <h2>Recipe graph</h2>
        {groups.length === 0 ? null : (
          <div className="recipe-graph-controls">
            {groups.map((group) => (
              <button
                key={group.path}
                type="button"
                onClick={() => {
                  toggle(group.path);
                }}
              >
                {collapsed.has(group.path) ? `Expand ${group.name}` : `Collapse ${group.name}`}
              </button>
            ))}
          </div>
        )}
        <svg
          className="recipe-graph"
          viewBox={`0 0 ${placed.width} ${placed.height}`}
          width={placed.width}
          height={placed.height}
          role="group"
          aria-label="The expansion's graph"
        >
          {drawn.edges.map((edge) => (
            <path
              key={`${edge.from} ${edge.to}`}
              className="recipe-graph-edge"
              data-from={edge.from}
              data-to={edge.to}
              d={placed.pathOf(edge.from, edge.to)}
            />
          ))}
          {drawn.nodes.map((node) => {
            const at = placed.at(node.path);
            return (
              <g
                key={node.path}
                className="recipe-graph-node"
                role="button"
                tabIndex={0}
                aria-label={node.label}
                aria-pressed={pressed(node.path)}
                transform={`translate(${at.x ?? 0}, ${at.y ?? 0})`}
                onClick={() => {
                  setSelected(node.path);
                }}
                onKeyDown={(event) => {
                  selectWhen(event, node.path);
                }}
              >
                <rect x={-NODE_WIDTH / 2} y={-NODE_HEIGHT / 2} width={NODE_WIDTH} height={NODE_HEIGHT} rx={8} />
                <text textAnchor="middle" dominantBaseline="central">
                  {node.label}
                </text>
              </g>
            );
          })}
        </svg>
      </section>
    </>
  );
}

/**
 * The draft's recipe graph: a node for every part and an edge for every dependency, with no steps list and no
 * sub-recipes. A press on one node and a release on another hands them to `onConnect`; a press and release on
 * one node selects it.
 */
export function DraftGraph(props: {
  readonly nodes: readonly DraftNode[];
  readonly edges: readonly DraftEdge[];
  readonly onConnect: (from: string, to: string) => void;
}) {
  const { nodes, edges, onConnect } = props;
  const [selected, setSelected] = useState<string>();
  // The node the pointer went down on, so the one it comes up on knows where the drag began.
  const dragging = useRef<string | undefined>(undefined);
  const placed = layoutOf(
    nodes.map((node) => node.id),
    edges,
  );
  const selectWhen = (event: KeyboardEvent<SVGGElement>, id: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    setSelected(id);
  };

  return (
    <section aria-label="Recipe graph">
      <h2>Recipe graph</h2>
      <svg
        className="recipe-graph"
        viewBox={`0 0 ${placed.width} ${placed.height}`}
        width={placed.width}
        height={placed.height}
        role="group"
        aria-label="The draft's graph"
        onPointerDownCapture={() => {
          dragging.current = undefined;
        }}
        onPointerUp={() => {
          dragging.current = undefined;
        }}
      >
        {edges.map((edge) => (
          <path
            key={`${edge.from} ${edge.to}`}
            className={edge.identity === true ? "recipe-graph-edge recipe-graph-edge-identity" : "recipe-graph-edge"}
            data-from={edge.from}
            data-to={edge.to}
            data-identity={edge.identity === true ? "true" : undefined}
            d={placed.pathOf(edge.from, edge.to)}
          />
        ))}
        {nodes.map((node) => {
          const at = placed.at(node.id);
          return (
            <g
              key={node.id}
              className="recipe-graph-node"
              role="button"
              tabIndex={0}
              aria-label={node.label}
              aria-pressed={selected === node.id}
              transform={`translate(${at.x ?? 0}, ${at.y ?? 0})`}
              onClick={() => {
                setSelected(node.id);
              }}
              onKeyDown={(event) => {
                selectWhen(event, node.id);
              }}
              onPointerDown={(event) => {
                // A touch browser captures the pointer on the node it went down on; let it go, so the release
                // lands on the node under the finger.
                if (event.pointerType === "touch") event.currentTarget.releasePointerCapture(event.pointerId);
                dragging.current = node.id;
              }}
              onPointerUp={() => {
                const from = dragging.current;
                dragging.current = undefined;
                if (from === undefined || from === node.id) return;
                onConnect(from, node.id);
              }}
            >
              <rect x={-NODE_WIDTH / 2} y={-NODE_HEIGHT / 2} width={NODE_WIDTH} height={NODE_HEIGHT} rx={8} />
              <text textAnchor="middle" dominantBaseline="central">
                {node.label}
              </text>
            </g>
          );
        })}
      </svg>
    </section>
  );
}
