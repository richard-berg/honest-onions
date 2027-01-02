# R3 conversion spike

The write-up for [#49](https://github.com/richard-berg/honest-onions/issues/49) and [#55](https://github.com/richard-berg/honest-onions/issues/55), as of 2026-12-22. Findings and recommendations are *Proposed*.

## Summary

- A cheap model (DeepSeek V4.1 Flash) in the three stages of ADR-006 turns a recipe's directions into a valid L2 recipe graph for under a cent: all 264 cached conversions are valid after at most 2 repairs per stage.
- Against r-FG's flow graphs, data edge F1 is 81.5. Splits and repeated mentions are still the weakest kind of edge.
- The largest gaps for the scheduler are in the time model, not the graph: 26% of steps have no `time`, and none has a hold window.
- Total spend: **$2.94** of the $50 warning (conversions, reruns, and the Product naming pass).

## Method

- **Pipeline** (`packages/conversion`, prompt version 1): analyze (atomic steps, coreference, Products), build (the graph, validated, with repairs), infer (steps the source leaves out).
- **Corpus:** 264 of the 300 r-FG recipes, directions only, with no ingredient lines. The other 36 were never converted: the runs hit OpenRouter's credit limit or got empty replies, and weren't retried. No result here counts them.
- **Scoring:** see [Eval harness](#eval-harness-53).

## Results

| Metric (264 recipes, pooled) | Value |
| --- | --- |
| Valid | 264 / 264 |
| Valid on the first try | 209 / 264 (79.2%) |
| Model calls per recipe | 3.2 |
| Cost per recipe (USD), r-100 / r-200 | 0.0097 / 0.0079 |
| Gold steps / ingredients matched | 99.6% / 93.3% |
| Data edge precision / recall / F1 | 81.7% / 81.4% / 81.5 |
| Order (partial) precision / recall | 78.3% / 95.4% |
| Plausible step times | 73.8% |

The published baselines (edge F1 71.1 with gold entities, 43.3 end to end; Yamakata 2020) aren't like for like: they score word-level r-FG edges over all labels. There is **no ingredient-parser baseline**, and quantity, unit, and Product accuracy are unmeasured: the corpus has no ingredient lines, and ingredient-parser is Python. [#162](https://github.com/richard-berg/honest-onions/issues/162) measures them on the hand-converted gold set.

## Failure taxonomy

Counts are over the 264 conversions. Edge errors are counted by label, not read one by one. Examples are paraphrased.

| Failure | Count | Example | Stage that should fix it |
| --- | --- | --- | --- |
| Missed direct edge | 743 of 4264 (17%) | A step doesn't take a food its source step names | build |
| Missed identity edge (same food again) | 166 of 711 (23%) | "The mixture" isn't tied to the step that made it | analyze, plus review UI highlighting |
| Missed part-of edge (splits) | 77 of 315 (24%) | "The rest of the flour" isn't tied to the flour | analyze |
| Data edge that gold lacks | 946 of 5156 (18%) | Counted as an extra edge; causes not examined | build |
| Ingredient not matched | 171 of 2541 (7%) | A food named only in passing has no input node | analyze |
| Step with no `time` | 815 of 3195 steps, in 89 recipes (16 have none at all) | "Add", "stir", "mix", and "place" steps mostly; also 34 preheats | build: the validator should require it |
| Wait step with no hold window | 162 of 162, in 115 recipes | "Chill" with no longest safe wait | build: the prompt never mentions `hold` |
| Heat step with no `settings` | 408 of 669 | A simmer with no heat level | build |
| Drain or strain with no output ports | 71 of 78 | The cooking water disappears instead of being kept or discarded | build |
| `params` left out (repaired) | 40 recipes, 38 for that alone | The whole `params` object is missing | pipeline: stamp it, with no model call |
| Other schema or graph errors (repaired) | the rest of the 55 repaired recipes | An unknown node or span id, a cycle, a food taken whole twice | the repair loop already does |

- **Implicit steps.** Stage 3 and stage 2 marked 198 nodes `inferred`, in 143 recipes: mostly transfers (26), cleaning (18), taking something out of the oven (17), and draining (14). Only one oven recipe ended without a preheat. No gold says whether the inferred steps are right.
- **Multi-output steps** are the split-port row above: the graph has ports, but drains rarely use them.
- **Missing equipment** is rare: 2 recipes have none, and 7 of 669 heat steps name none.
- **`after` edges** can't be compared: gold has 8 and the conversions have 232, none shared. Conversions use them for preheats and cleaning.

## Recommendations (*Proposed*)

**Prompt stages.** Keep the three. Before the model eval ([#162](https://github.com/richard-berg/honest-onions/issues/162)), make prompt version 2:

1. The pipeline sets `params` itself. That alone would take first-try validity from 79% to about 94%.
2. The validator requires `time` on every op, so the repair loop fills it.
3. The build prompt asks for hold windows on wait steps, settings on heat steps, and ports on drains.

Whether stage 3 earns its call is open: compare with and without it on the gold set.

**Python ([#56](https://github.com/richard-berg/honest-onions/issues/56)): no sidecar for M0.** JSON-LD and Paprika extraction are already TypeScript (`packages/converters`), and the model reads ingredient lines in stage 1. Revisit with a TS port of the needed parts if #162 shows quantity or unit errors that a parser would catch. This rests on no measurement of ingredient lines yet.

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

## Running it

For the [private Paprika gold set](../../CONTRIBUTING.md#reviewing-the-private-gold-set), use `prepare-gold` and the separate `--gold-run` workflow. The corpus workflow below keeps everything in `research/data/`, which git ignores, and a second run skips what's already there.

1. `pnpm --filter @honestonions/corpora start` downloads r-100 and r-200 and prints the stats. If there's a Paprika export (`.paprikarecipes`) in `~/private/paprika/`, it reads that too and fetches about 300 of its source pages.
2. `OPENROUTER_API_KEY=… pnpm --filter @honestonions/conversion start --model <id>` converts recipes to draft L2.
3. `pnpm --filter @honestonions/conversion eval` scores them (next section).
4. `OPENROUTER_API_KEY=… pnpm --filter @honestonions/conversion intermediates --model <id> --conversions <model folder>` names their intermediate Products, and writes `candidates.csv` and `coverage.svg` to `research/products/`.

| Option | For | Default | |
|---|---|---|---|
| `--model <id>` | `start`, `intermediates` | required | An OpenRouter model id. |
| `--corpus <name>` | `start`, `eval` | `yamakata-r-100` | A file in `research/data/normalized/`, without `.json`. |
| `--limit <n>` | `start`, `intermediates` | 1 for `start`, else all | Only the first `n` recipes. With `intermediates` it's a smoke test: it writes no results. |
| `--concurrency <n>` | `start`, `intermediates` | 1 | Recipes at once. |
| `--retry-failed` | `start` | off | Tries again the recipes whose conversion failed. |
| `--conversions <folder>` | `intermediates` | required | The model's folder in `research/data/conversions/`. |
| `--gold <dir>` | `eval` | the corpus's flow graphs | Hand-converted bundles to score against. |

Every model call is added to `research/data/spend.jsonl`. The commands warn when the total passes $50 and stop at $80.

## Eval harness (#53)

`pnpm --filter @honestonions/conversion eval` reads the local cache in `research/data/` without calling a model. It prints aggregate results for directories matching `conversions/<model-slug>/prompt-<positive integer>`, including empty runs. Gold is the corpus's flow graphs, or with `--gold <dir>` a set of hand-converted bundles, which also scores quantities, units, and Products (r-FG has none of those). Scoring is in `packages/conversion/src/eval.ts`.

Check coverage before comparing columns. Each gold recipe counts once. A hand-converted bundle needs one Implementation whose id matches the source title's slug. Ambiguous matches stop the eval.

- **Missing conversions** have no file for the current source. The evaluator uses the same corpus id, recipe id and source hash as `start`. It ignores older source revisions. A gold recipe absent from the normalized corpus also counts as missing.
- **Unusable cache files** match the current source but cannot be read, validated or scored, or contain a bundle for a different Implementation. The evaluator counts each such file and continues with the others. If it cannot load the normalized corpus or gold set, it stops with a diagnostic that omits paths and recipe text.
- The evaluator checks the failure stages, problem lists and minimum call count for the three-stage pipeline. A failed build leaves no bundle. Failed inference keeps the built draft. Older records may omit elapsed time.
- **Recipes** counts usable records, including failed conversions. This is the denominator for validity and the means for calls and cost. Only records with elapsed time contribute to **Seconds per recipe**. Only valid conversions contribute to the scores.
- A model and prompt with no directory has no column. Check the expected runs separately.

How graphs are compared (*Proposed*):

- **Alignment.** Each gold step goes to a converted step that cites the same source step, by its verb, else by its place there. Several gold steps may share one converted step (ours are coarser), and edges inside one are counted apart, as neither hit nor miss. Ingredients align by shared words.
- **Inferred steps** (`provenance.inferred`, no spans) are bypassed: no gold graph can have them.
- Discards have no aligned step. Edges to or from a `discard` are excluded on both sides before bypassing inferred steps.
- Ingredient rates and references to quantity parameters use the recipe's default yield, using the default choices. The comparison uses the amount before rounding to whole counts. An unresolved amount counts as missing, including a rate range whose endpoints coincide after scaling. The accuracy denominator covers gold ingredients with a resolved amount.
- If an inactive branch excludes an ingredient from the default expansion, its rate or parameter reference cannot be resolved. A literal quantity remains available from the authored recipe.
- Quantity accuracy compares the lower endpoint of each range. A point amount equal to that endpoint can score a match even when the upper endpoint is missing.
- **Measurement order accuracy** counts each explicit `before` or `after` label on a resolved gold input amount and its equivalent separately. The aligned ingredient must have the same label on the corresponding measure (`qty` or `equivalent.qty`). Quantity and unit accuracy still accept either amount. A `use` specifies sub-recipe demand and supplies no preparation label.
- **Divided amount accuracy** counts individual portions drawn directly from one node or port by at least two distinct cited steps. Each labelled destination must take exactly one draw from that source. Compare the amount at the aligned source and destination in exact base units, keeping the port name. Percentages compare as shares. A remainder can establish a split, but supplies no numeric label. Whole, as-needed and unresolved draws, bounds and ranges also supply no numeric label.
- Draw rates use the default yield. The evaluator matches expanded amounts to their original positions in the consuming step. If expansion removes the step or any of its inputs, its draw rates remain unresolved. Literal amounts stay available.
- Both rows show the percentage and hits over gold labels summed across scored recipes. A missing prediction counts as a miss. Repeated predictions for the same draw or portions merged into the same draw cannot earn credit. A zero label count gives `n/a`, including for r-FG.
- **Partial orders.** "Order" compares the pairs "this step comes before that one" that each graph implies, so a different but compatible sequence isn't penalized (Nevens et al. 2024).
- Edge precision, recall and F1 use counts summed across the scored recipes. They cover `data` and `after` separately, and split `data` by whether the source is an ingredient or a step. A zero denominator gives `n/a`.
- Direct and coreference recall use the gold annotations. Only r-FG distinguishes identity (`eq`), part and set. Converted bundles carry no such labels, so these groups have no precision or F1.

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
