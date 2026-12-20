# R3 conversion spike

Working notes for [#49](https://github.com/richard-berg/honest-onions/issues/49). The full write-up is [#55](https://github.com/richard-berg/honest-onions/issues/55).

## Gold graphs from r-FG (*Proposed*, #51)

The English Recipe Flow Graph corpus (Yamakata, Mori, Carroll, LREC 2020; see [academic-prior-art](../academic-prior-art.md#flow-graph-lineage-kyoto-university--university-of-tokyo)) tags words in each step and links them with labeled edges. `flowGraph()` in `packages/corpora` projects each recipe onto the part of our recipe graph the two can be compared on. The corpus stays on the local machine (ADR-016).

### Nodes

| r-FG tag | Ours | Notes |
|---|---|---|
| `Ac` | op node | |
| `Ac2` (second part of a discontinuous action) | the same op node as its `Ac` | |
| `F` (food) used with no antecedent | input node | A food mention that refers back to something isn't a node |
| `T` (tool) | *unmapped* (equipment slot) | Except a tool that stands for its contents: see `t-eq` |
| `Af` (action by food), `At` (action by tool) | *unmapped* | Ours states these as a step's endpoint |
| `D`, `Q`, `Sf`, `St` | *unmapped* (node attributes) | Duration, quantity, and states: scored as quantities and times, not as edges |

### Edges

| r-FG label | Ours | Scored as |
|---|---|---|
| `t` (target), `d` (destination), `f-comp`, `t-comp` | `in` edge into the op | data |
| `f-eq`, `t-eq` (same food or tool again) | the mention resolves to its antecedent | data, coreference `eq` |
| `f-part-of`, `t-part-of` | the same | data, coreference `part` (our splits) |
| `f-set` (a name for several foods) | the same, one edge per member | data, coreference `set` |
| `a-eq` (same action again) | the two ops merge | (no edge) |
| `v-tm` from an action ("when it boils, add") | `after` or `control` | after |
| `v-tm` from a food or state ("until golden") | *unmapped* (`time.endpoint`) | |
| `o` (other modifier), `a` (agent), `v`, `s`, `-` | *unmapped* | |

- A data edge that exists only through coreference carries `via`, so the scorer reports it apart from direct edges (ADR-006). A direct annotation of the same edge wins.
- A tool mention passes data only when an action's result is what it refers to ("return the pan to the heat").

### What the projection gives

Over all 300 recipes: 5752 direct data edges, 1395 that need coreference (934 `eq`, 444 `part`, 17 `set`), and 31 `after` edges. So about one data edge in five depends on coreference, the case where published baselines are weakest (edge recall 12–36% with gold entities).

### Limits

- Ops are the corpus's verbs, finer than our steps sometimes are. The scorer must align ops (by source step and words) before it compares edges, and compare against partial orders.
- Ingredient quantities and Products aren't gold: r-FG has no ingredient list and no registry.
- The importer is in `packages/corpora` (AGPL, private). ADR-013 names an r-FG converter as a public MIT surface; it can move to `packages/converters` when that package exists (#68).
