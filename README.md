# Honest Onions

A free, open-source recipe app that treats **recipes as code**:
- **versioned:** history, forks, change requests, and pinned or floating sub-recipes;
- **composable:** a meal is a recipe, and any step can become a reusable sub-recipe;
- **structured as a dependency graph:** that graph drives accurate timelines, a one-step-at-a-time focus mode, smart mise en place, and equipment-aware scheduling.

Most users never see the graph. They just cook more calmly.

The goal is a "Lichess model": one free, donation-funded hosted instance, with self-hosting also possible.

## Status

- **M0 is being built now** ([roadmap](docs/roadmap.md) D7, 2026-12-19), in parallel with Tactus, by an autonomous agent loop; Phase R research and engine work continue alongside. Households come first (replacing the operator's family's Paprika); a public commons grows later.
- **Built so far:** the recipe-graph schema with content hashing (`packages/recipe-schema`), engines for expansion, scaling, shopping lists, lint, rendering, and scheduling (`packages/engines`), recipe-format converters (`packages/converters`), the Technique lexicon (`packages/techniques`), LLM conversion (`packages/conversion`), the database (`packages/db`), the API and web client (`apps/`), reference data (`packages/reference-data`), and golden fixtures (`fixtures/recipes`).
- **Done:** the concept interview, domain model v0, technical design v0, competitor landscape, and academic prior-art review (2026-10-11); the agent harness for cheap-model builders (2026-11-27, [ADR-017](docs/technical-design.md)).
- **Backlog:** every task, operator action, and open decision is an issue in the [Honest Onions Project](https://github.com/users/richard-berg/projects/2).

**Names:** Honest Onions is the product; honestonions.org the canonical domain; `hon` the code and CLI short form; `@honestonions/*` the npm scope. Fixtures use the vendor-neutral format id `recipe-graph/<version>`. The former codename `grapheaty` still appears in git history and older notes.

Not accepting code contributions yet. When we do, contributors will sign a CLA.

## Developing

A pnpm workspace on Node 24. Run `pnpm install` first, and again after a package rename, to refresh the workspace links. Agent instructions are in [AGENTS.md](AGENTS.md). This is every command, run from the repo root; the ones with more to them link to their guide.

**Check and build**

| Command | What it does |
|---|---|
| `pnpm verify` | Formats your changed files, then runs every check and prints only failures. `--all` runs exactly what CI does and writes nothing. `VERIFY_BASE` changes the ref it compares with (default `origin/main`). |
| `pnpm test` | The tests alone. Takes Vitest's arguments: `pnpm test <file> -t "<name>"`. |
| `pnpm typecheck` | TypeScript, package by package. |
| `pnpm lint` | ESLint; any warning fails. |
| `pnpm format` | Formats the whole repo with Prettier. |
| `pnpm format:check` | Checks the formatting without writing. |
| `pnpm check:action-pins` | Fails if a workflow uses a third-party action that isn't pinned to a commit SHA. |
| `pnpm build` | Builds the apps through Turborepo. |

**Recipes**

| Command | What it does |
|---|---|
| `pnpm hon <command>` | Inspects recipe files: `check`, `show`, `diff`, `expand`, `review`, `lint`, `metrics`, `deps`, `schedule`, and `schema`. `pnpm hon help` lists every option. For example: `pnpm hon schedule <impl> --serve-by 18:30`. |
| `pnpm schema` | Regenerates and formats the published JSON Schema (`packages/recipe-schema/schema/`) after a format change. |

**The app**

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
| `LLM_CONVERSION_MODEL` | `<provider>:<model>` for converting recipes, with `anthropic` or `openrouter` as the provider. Without it, conversion is off. |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` | The key for that provider. |
| `LLM_MONTHLY_CAP_USD` | Required with a conversion model: each household's monthly spending cap. |
| `LLM_PRICES` | Required with an Anthropic model: JSON such as `{"<model>": {"inputMicroUsdPerMTok": 2000000, "outputMicroUsdPerMTok": 10000000}}`. |

**Research**

| Command | What it does |
|---|---|
| `pnpm --filter @honestonions/corpora start` | Downloads the recipe corpora into `research/data/` (never committed) and prints their stats ([guide](docs/research/conversion-spike.md#running-it)). |
| `pnpm --filter @honestonions/corpora fdc` | Proposes Product conversion facts from USDA data, in `research/fdc/report.md`. Edits no fixture. |
| `pnpm --filter @honestonions/conversion start` | Converts a corpus with a model. **Spends money** ([guide](docs/research/conversion-spike.md#running-it)). |
| `pnpm --filter @honestonions/conversion eval` | Scores the conversions, with no model calls ([guide](docs/research/conversion-spike.md#eval-harness-53)). |
| `pnpm --filter @honestonions/conversion intermediates` | Names the conversions' intermediate Products. **Spends money** ([guide](docs/research/conversion-spike.md#running-it)). |

**The agents** (run them in the devcontainer, except as noted; the [devcontainer guide](.devcontainer/README.md) has every option)

| Command | What it does |
|---|---|
| `pnpm drive` | The autonomous driver: works through the backlog until you stop it. `--driver claude\|pi` picks the driver harness (default `claude`); `--agent pi\|claude` picks who builds Agent issues (default `pi`); `--parallel <n>` sets how many build at once. A Pi driver queues reviews for Claude and needs `--allow-pi-specs` to edit specs or briefs ([guide](.devcontainer/README.md#driving-m0-roadmap-d7), [watching it](.devcontainer/driving.md)). |
| `pnpm bakeoff <model A> <model B>` | Has two models build the same issues, or brief them (`--harden`), and says which did better ([guide](.devcontainer/README.md#bakeoffs-roadmap-d10)). |
| `pnpm pi:runs <issue> …` | Builds briefed issues with Pi, unattended, and opens a PR for each ([guide](.devcontainer/README.md#unattended-runs)). |
| `pnpm agent:merge` | On the host or in the container: merges the green agent PRs that match their briefs. `--dry-run` looks first ([guide](.devcontainer/README.md#merging)). |
| `pnpm pi:usage` | What Pi's builds cost, per issue, model, and day ([guide](.devcontainer/README.md#usage)). |
| `pnpm claude:usage` | What each Claude Code session used ([guide](.devcontainer/README.md#usage)). |

## Docs

- [Product requirements](docs/product-requirements.md)
- [Domain model](docs/domain-model.md)
- [Technical design](docs/technical-design.md)
- [Competitor landscape and prior art](docs/competitor-landscape.md)
- [Academic prior art](docs/academic-prior-art.md)
- [Roadmap](docs/roadmap.md) (phases and decisions; tasks are in the [Project](https://github.com/users/richard-berg/projects/2))
- [Fixture authoring guide](docs/fixture-authoring.md)

## License

[AGPL-3.0](LICENSE) for the app and servers. The app (`apps/`) and the other AGPL-3.0 packages carry an [additional permission for app store distribution](LICENSE.app-store) under AGPL §7.

Other parts have their own licenses:
- recipe format spec, schema, and converters: MIT;
- engines: MPL-2.0;
- public recipe data and reference data (Products, conversion facts, equipment types): CC0;
- technique lexicon: CC BY 4.0.

The public recipe data isn't published yet.

See [technical-design ADR-008](docs/technical-design.md).
