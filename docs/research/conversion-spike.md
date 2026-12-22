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

## Eval harness (#53)

`pnpm --filter @honestonions/conversion eval` scores every cached conversion in `research/data/` and prints a table with a column per model and prompt version. Gold is the corpus's flow graphs, or with `--gold <dir>` a set of hand-converted bundles, which also scores quantities, units, and Products (r-FG has none of those). Scoring is in `packages/conversion/src/eval.ts`.

How graphs are compared (*Proposed*):

- **Alignment.** Each gold step goes to a converted step that cites the same source step, by its verb, else by its place there. Several gold steps may share one converted step (ours are coarser), and edges inside one are counted apart, as neither hit nor miss. Ingredients align by shared words.
- **Inferred steps** (`provenance.inferred`, no spans) are bypassed: no gold graph can have them.
- **Partial orders.** "Order" compares the pairs "this step comes before that one" that each graph implies, so a different but compatible sequence isn't penalized (Nevens et al. 2024).
- Edge metrics are micro-averaged over the valid conversions; failures show in "Valid".

### First results

2026-12-20, the first 30 recipes of r-100 (directions only, no ingredient lines), DeepSeek V4.1 Flash through OpenRouter, prompt version 1. Total conversion spend so far: $0.27 of the $50 warning.

| Metric | DeepSeek V4.1 Flash, prompt 1 |
| --- | --- |
| Recipes | 30 |
| Valid (after up to 2 repairs per stage) | 100.0% |
| Valid on the first try | 76.7% |
| Model calls per recipe | 3.2 |
| Cost per recipe (USD) | 0.0084 |
| Seconds per recipe | 107 |
| Gold steps / ingredients matched | 99.6% / 91.7% |
| Data edge precision / recall / F1 | 79.9% / 78.1% / 79.0 |
| Recall: direct / identity (eq) / part of | 79.0% / 78.7% / 60.7% |
| Recall: ingredient to step / step to step | 82.9% / 73.8% |
| Order precision / recall | 83.1% / 92.7% |
| Plausible step times | 58.6% |

- The published baselines (edge F1 71.1 with gold entities, 43.3 end to end; Yamakata 2020) aren't like for like: they score word-level r-FG edges over all labels, and this scores the projection above, with merged steps left out.
- **Splits are the weak edge** ("part of": 60.7%), as coreference is in the literature.
- **Times are often missing.** Many converted steps have no `duration`, which the scheduler needs; a prompt fix for #162 to measure.
- `after` edges are too few in this sample to score.

## Intermediate Products and the Zipf test (G5, #54)

2026-12-22. 263 of the 300 public-corpus recipes, converted by DeepSeek V4.1 Flash (prompt 1), then named by the same model: one `base` plus `state` per intermediate, counted once per recipe. Rerun with `pnpm --filter @honestonions/conversion intermediates`; the ranked names used twice or more are in `research/products/candidates.csv`, and the curve in `research/products/coverage.svg`. Total conversion spend so far: $2.94.

| | base × state | base only |
| --- | --- | --- |
| Distinct names | 1506 | 749 |
| Names covering 50% / 80% / 95% of uses | 458 / 1087 / 1402 | 127 / 479 / 682 |
| Uses in unseen recipes already named (held out: every second recipe) | 31.8% | 48.9% |

- **The hypothesis (*Proposed*: not supported at this size).** A few hundred Products don't cover most intermediates here: 80% takes 1087 names, 83.3% of names occur once, and the distinct count grows almost in step with the corpus (432, 834, 1506 names at 65, 131, 263 recipes). The head is Zipf-like but flat (s = 0.50, r² = 0.95 over names used twice or more).
- **What that doesn't show.** The coverage numbers depend on the sample size, and 263 recipes of mixed cuisine are small. Some of the tail is naming noise from a cheap model on unreviewed conversions (near-synonyms such as two names for one mixture). A larger corpus with names merged by the Product taxonomy (#57) could still have a small head; this run can't say.
- **For #58.** Dropping the state halves the names and cuts the 80% set from 1087 to 479, so a registry should key on base foods and treat state as an algebra over them (G13), not register each pair. Recipe-specific mixtures ("salad", "soup", "marinade") are in the head but aren't useful shared Products.
