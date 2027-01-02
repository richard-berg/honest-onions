# Developing Honest Onions

For developers running the project locally. Public code contributions are not open yet. See the [operator guide](docs/operator-guide.md) for project conventions.

Use Node 24 and pnpm. From the repository root, run `pnpm install` before the first build and after a package rename. Run the commands below from that same directory.

## Signing the individual CLA

Pull requests to `main` must pass the `license/cla` check. Read the [individual contributor license agreement](docs/legal/cla.md) and its [signing copy](https://gist.github.com/richard-berg/def5fa0d0118627659eaeba8c3771700).

If CLA assistant asks for a signature on your pull request, follow its link, sign in with the GitHub account associated with your commits and review the agreement. If you agree, sign through CLA assistant. It updates the check on the pull request. If a commit is missing from your GitHub profile, check that its author email is linked to your account.

The separate [data contributor terms](docs/legal/data-contributor-terms.md) remain inactive.

## Check and build

| Command | What it does |
|---|---|
| `pnpm verify` | Formats your changed files, then runs every check and prints only failures. `--all` skips source formatting and runs the workspace checks. CI also builds the Docker image. `VERIFY_BASE` changes the ref it compares with (default `origin/main`). |
| `pnpm test` | The tests alone. Takes Vitest's arguments: `pnpm test <file> -t "<name>"`. |
| `pnpm typecheck` | TypeScript, package by package. |
| `pnpm lint` | ESLint; any warning fails. |
| `pnpm format` | Formats the whole repo with Prettier. |
| `pnpm format:check` | Checks the formatting without writing. |
| `pnpm check:action-pins` | Fails if a workflow uses a third-party action that isn't pinned to a commit SHA. |
| `pnpm build` | Builds the apps through Turborepo. |

## Recipes

| Command | What it does |
|---|---|
| `pnpm hon <command>` | Use `pnpm hon help` for commands and options. Try `pnpm hon schedule spaghetti-carbonara-bacon --serve-by 18:30`. |
| `pnpm reference-id <kind> <slug>` | Propose a new [shared reference ID](registry/README.md) in the ledger. |
| `pnpm schema` | Regenerates and formats the published JSON Schema (`packages/recipe-schema/schema/`) after a format change. |

Use these `pnpm hon` commands to work with recipes.

- Validate fixtures with `check` or generate the JSON Schema with `schema`.
- Inspect recipes with `show`, `diff`, `lint`, `metrics` and `deps`.
- Follow pinned sub-recipes with `expand` and `review`. Use `trim` to suggest smaller batches without changing the recipe.
- Use `print` for grouped ingredients and numbered steps, `schedule` for a timeline or `focus` for guided steps with timers.

### Export a scheduling problem

Run `pnpm hon schedule menu-chefsteps-tasting --export-problem > problem.json` to inspect the initial constraints. The usual schedule options apply. The experimental `scheduleProblem()` function returns the same data before the scheduler chooses times or storage conditions.

- Times are integer seconds. Windows and deadlines are relative to the latest serving deadline (zero). Addition times are relative to the start of their task. An empty `windows` array allows any start. The cook has capacity 100. Each task's `load` is a percentage.
- Each task has a `node` path, typical `duration`, range, equipment `needs` and temperature requirements in `heat`. The `resources` array gives capacities, including `"unlimited"`. Stateful lanes list the capacity of each item in `items`.
- A task's `successors` name consumers. For the typical duration, the producer finishes by the consumer's start plus `lag.first`. The wait ends at the consumer's start plus `lag.last`. The storage limit is `max`. Validation uses `allowedWait` to account for forced waits. The freshness goal uses `freshnessMax`. An absent limit means no upper bound.
- If greedy grouping fails, `forcedWaitsAvailable` is false. Bounded edges retain their original `max` and report `allowedWait: "unavailable"`. The equipment choices remain available to another solver.
- Each task's `control` edges name its start or finish partners. Output tasks have a `deadline.at`. The export includes inferred cleanings, storage options and transition times. Preheats, moves, washes and storage steps that depend on placement have no assigned times.
- Check `issues` and `warnings` before comparing schedules. Missing equipment and untimed steps can relax the problem. Export alone cannot establish feasibility.

## The app

| Command | What it does |
|---|---|
| `pnpm --filter @honestonions/api start` | The API, on `PORT` (default 8080). Its environment is below. |
| `pnpm --filter @honestonions/web dev` | The web client's dev server. It sends `/api` to `localhost:8080`. |
| `pnpm --filter @honestonions/web build` | Builds only the web client, into `apps/web/dist`. |
| `pnpm --filter @honestonions/web preview` | Serves that build as is, to look at it. |
| `pnpm api:client` | Regenerates the web client's API types (`apps/web/src/api/schema.ts`) after a route or its schemas change. A test fails while they're stale. |
| `pnpm --filter @honestonions/db db:generate` | Writes a migration from `packages/db/src/schema`. Add `--custom` for an empty one to fill with SQL. |
| `pnpm db:seed` | Creates the first household and prints an owner invite, unless it has an owner ([runbook](docs/runbook.md#invite-the-first-owner)). Short for `pnpm --filter @honestonions/api seed`. |

The API reads these variables. It says so at startup when a required one is missing.

| Variable | |
|---|---|
| `DATABASE_URL` | Required. A Postgres database with the migrations applied (`pnpm exec tsx apps/api/src/migrate.ts`, which reads `WORKER_DATABASE_URL`). |
| `BETTER_AUTH_SECRET`, `BASE_URL` | Required. The session secret, and the origin people sign in at. |
| `WORKER_DATABASE_URL` | The migrator's login, for the job worker. Without it, imports and conversions queue and don't run. |
| `WEB_DIST` | The built web client's folder, to serve it too. |
| `FDC_NUTRITION_FILE` | Optional private JSON file of [reviewed FoodData Central links](#recipe-nutrition). Without it, nutrition estimates are off. |
| `LLM_CONVERSION_MODEL` | `<provider>:<model>` for converting recipes, with `anthropic` or `openrouter` as the provider. Without it, conversion is off. |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` | The key for that provider. |
| `LLM_MONTHLY_CAP_USD` | Required with a conversion model: each household's monthly spending cap. |
| `LLM_PRICES` | Required with an Anthropic model: JSON such as `{"<model>": {"inputMicroUsdPerMTok": 2000000, "outputMicroUsdPerMTok": 10000000}}`. |

## Review a locally captured cookbook page

The production server leaves cookbook capture disabled. To try it locally, pass a [`localPageExtractor`](apps/api/src/page-import.ts) to `createApp` with a throwaway household. The [API tests](apps/api/test/imports.test.ts) use synthetic bytes and a fake extractor. There is no live vision provider. Confirm access, quotas and cost before sending any material to one.

As a signed-in member, send the raw file to `POST /api/v1/imports/{id}/capture` with `Content-Type` set to `image/jpeg`, `image/png` or `application/pdf`. Send one photo or a PDF of up to eight pages, at most 5 MiB per request. Choose a fresh UUID per import. Reuse it for retries, even after a lost response. A successful retry returns the same id without replacing the original transcription. The server supplies the household and UTC retrieval date. Without the extractor, the route returns 409 for requests within the ordinary 1 MiB limit.

The API checks the file signature and stages only a validated transcription. The trusted local extractor must decode the whole file within resource limits, reject malformed or over-limit input, and keep the media in memory without logging or sending it. The [direct importer tests](apps/api/test/page-import.test.ts) also show how reviewed lines from multiple PDF pages reach conversion.

On **Import**, members of that household can open a pending recipe under **Cookbook pages to review**. The illustration uses the transcribed lines. For an unreadable amount, enter the ingredient text and exact quantity separately. **Cancel** discards the browser edits and leaves the capture pending. **Accept** adds a private L0 recipe and links to it. Conversion is a separate action on the recipe and uses only the corrected lines.

## Recipe nutrition

To enable estimates, set `FDC_NUTRITION_FILE` to the path of a private local JSON file outside the checkout and the served web directory. The API reads it at startup. It contains an array with one object per configured household. See the [synthetic example](apps/api/test/recipe-nutrition.test.ts).

- `householdId` is the household's UUID.
- `products` is an array of reviewed links. Each has a `product` ID and a numeric `fdcId`. Omit `state` for the bought form. For a specific form, supply a nonempty `state` object with one string value per dimension.
- `foods` contains the matching USDA SR Legacy records with `dataType`, `fdcId` and `foodNutrients`. Use the source amounts per 100 g.
- `nutrients` lists the requested numeric `nutrientId`, source `unit` and display `name` for each nutrient.

For example, these synthetic links review one food for the bought form and for raw rice, and a second food for cooked rice.

```json
[
  { "product": "p-mr23296dgd2", "fdcId": 11 },
  { "product": "p-mr23296dgd2", "state": { "doneness": "raw" }, "fdcId": 11 },
  { "product": "p-mr23296dgd2", "state": { "doneness": "cooked" }, "fdcId": 12 }
]
```

Existing files still load. Ingredients measured before preparation or without a state use the bought-form link. Other ingredients need an exact match for their [measured state](docs/domain-model.md#state-algebra), including every dimension. The Product must declare each value. For example, an ingredient measured cooked and steamed needs a link for both dimensions together. Previously these ingredients used the bought-form link. A missing match now leaves a visible gap, as does an absent or conflicting nutrient value.

Startup rejects malformed configuration, duplicate household, food or nutrient IDs, duplicate links for the same Product and state (in any key order), and links to absent records. Households without an entry see no estimate.

## Research

| Command | What it does |
|---|---|
| `pnpm --filter @honestonions/corpora start` | Downloads the recipe corpora into `research/data/` (never committed) and prints their stats ([guide](docs/research/conversion-spike.md#running-it)). |
| `pnpm --filter @honestonions/corpora fdc` | Proposes Product conversion facts from USDA data, in `research/fdc/report.md`. Edits no fixture. |
| `pnpm --filter @honestonions/conversion start` | Converts a corpus with a model. **Spends money** ([guide](docs/research/conversion-spike.md#running-it)). |
| `pnpm --filter @honestonions/conversion eval` | Scores the conversions, with no model calls ([guide](docs/research/conversion-spike.md#eval-harness-53)). |
| `pnpm --filter @honestonions/conversion experiment --demo <dir>` | Compares synthetic conversions and creates a [private review](#comparing-conversion-variants) offline. |
| `pnpm --filter @honestonions/conversion prepare-gold --gold <dir>` | Copies the [private gold sources](#reviewing-the-private-gold-set) to a fresh run outside the checkout. No model calls. |
| `pnpm --filter @honestonions/conversion review-gold --gold <dir>` | Checks the [private gold set](#reviewing-the-private-gold-set) and writes local reports with timelines. No model calls. |
| `pnpm --filter @honestonions/conversion intermediates` | Names the conversions' intermediate Products. **Spends money** ([guide](docs/research/conversion-spike.md#running-it)). |

### Reviewing the private gold set

To rebuild from old drafts, start offline from the repository root. Use an absolute directory outside the checkout. Keep sources, drafts, reference bundles and reports private.

```sh
pnpm --filter @honestonions/conversion prepare-gold --gold "$HOME/private/gold"
```

This reads only `sources/<id>.json` for each of the 20 [manifest](packages/conversion/gold-manifest.json) ids. Each [conversion source](packages/conversion/src/source.ts) needs the matching id, a title, optional URL, and arrays of ingredient and step strings. Each array entry is one already-split line. Running Paprika’s `textPieces` on those strings again could reinterpret escaped markup and shift citations. The saved id determines the Implementation and its `src-<id>` citations even when the title has a different slug.

The command creates a fresh sibling named `gold-run-*` with source copies and an empty conversion cache. It leaves the old directory untouched, including any `recipe-graph/0-draft` bundles. Set `run` to the absolute path of the new directory. To change a source, prepare another run. Both conversion and evaluation check the saved cache keys for source changes.

Only with separate operator approval for the model, sending private text and spending money, use `pnpm --filter @honestonions/conversion start --gold-run "$run" --model <approved-model> --limit 20`. This uses the existing API key requirement, shared spend ledger and limits. Each result goes under `$run/conversions/<model-slug>/prompt-<version>/`. A successful result’s `bundle` field is a draft. Inspect the warnings and failures, correct the draft against the source, and save one self-contained `recipe-graph/2.0` L2 bundle per `$run/<id>.json`. No command promotes a draft to gold.

Run the offline check on the rebuilt set. It also works with an existing directory of matching bundles and sources.

```sh
pnpm --filter @honestonions/conversion review-gold --gold "$run"
```

Open the new `review-*/index.md` under that directory. Each run leaves old reviews and inputs untouched. Missing, obsolete or invalid inputs get a repair report. Each valid bundle gets its numbered source lines, recipe graph with citations and the default `pnpm hon schedule` timeline (typical US apartment, just in time, serve by 18:00, default choices selected). The command exits nonzero for invalid inputs, warnings or scheduling issues. Read the reports for details.

Spot-check at least the five marked recipes against the source before using the set for evaluation. Check prep and optional ingredients, seasoning and split quantities, step boundaries, shared-pan order and oven temperatures. A successful run still needs the operator’s judgment.

After operator acceptance, `pnpm --filter @honestonions/conversion eval --gold-run "$run"` scores the private cache offline against those 20 separate bundles. The report includes any model that helped draft the references. Account for that when comparing models. Neither command accepts `--corpus` alongside `--gold-run`, and `eval` also rejects a separate `--gold` in this mode.

### Comparing conversion variants

For an offline demonstration, give the command an existing absolute directory outside the checkout. This creates a fresh synthetic run. The two scripted models use the same original example as the prompts. One build changes a quantity and inference corrects it. No API key or private recipe is needed.

```sh
demo=$(mktemp -d)
pnpm --silent --filter @honestonions/conversion experiment --demo "$demo"
```

For an operator-reviewed run, first follow [the private gold workflow](#reviewing-the-private-gold-set). Set `run` to that run's absolute path and supply the exact OpenRouter model IDs. This command prepares the comparison and scores existing results offline.

```sh
pnpm --silent --filter @honestonions/conversion experiment --gold-run "$run" \
  --model "$sonnet" --model "$haiku" --model "$deepseek"
```

Open the reported directory under `experiments/v1/`. Only `summary.md` is intended for sharing. Keep the plan, caches, HTML and `judgments.md` private. The latter maps numbered models to exact IDs and records the plan ID and separate reference revision. Use each recipe's page to compare the cited source, reference, build and final timeline. Record any consequential error, acceptable alternative, reference problem, alignment problem or unresolved judgment in the notes. Another run creates a new review and leaves earlier notes untouched.

**Paid execution is separate.** After #160 acceptance and explicit #945 approval for the provider, models, source disclosure and spend, the operator can repeat the planning command with `--execute <plan-id>` and the existing OpenRouter key. This sends recipe text and spends money. A mismatched plan ID stops execution. Run only one research writer at a time. Commands sharing `research/data/spend.jsonl` take an exclusive `.lock` directory while calls are in flight and reread spending when they regain the lock. The ledger warns at $50 and stops starting calls at $80. Leave room for replies in flight, especially with `--concurrency`, and for any tighter approved ceiling.

After an interruption or a recording failure, check the provider's charges against the ledger. Confirm all writers using that ledger have stopped and account for missing charges before removing a leftover `spend.jsonl.lock` directory. Separate checkouts with different ledgers do not coordinate.

Each model has a baseline and a variant that adds [parser suggestions](packages/conversion/THIRD_PARTY.md) to the first prompt. All subsequent stages use the original recipe and the model's own analysis. Three models and twenty recipes give up to 120 conversions, each with multiple calls. The validated build before inference supplies the comparison for stage 3. The inference breakdown reports only the extra work. Never add that cost to the total again.

- The private plan binds model, settings, prompt version, repair limit, Product context, source revisions and parser options. Reuse requires a matching record and validated evidence. Legacy `eval` remains available for older caches whose settings cannot be verified. The experiment excludes them.
- Rerunning with the same plan skips complete records, including failed conversions and inference fallbacks. Missing records run again. Inspect unreadable files before resuming. Interrupted requests may have cost money even when no complete record exists. Reconcile those against the ledger. Correcting a reference only requires offline rescoring.
- Compare matched rows before drawing conclusions from the overall averages. Failures count for validity and cost. Quality comparisons require both predictions to score. A missing metric contributes no win or loss. Paired averages include only recipes timed on both sides. Timings cover conversion and validation, excluding local parser preparation and offline scoring.
- The parser uses English, US customary volume, string units, upstream quirks and no foundation food matching. A partial parse can still supply suggestions. If a recipe has no suggestions, the runner skips the assisted conversion and counts the exclusion separately. Flags compare cited amounts, recognized units and explicit measurement order. Verify these and preparation against the whole recipe. An absent flag does not establish correctness.
