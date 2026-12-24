# Honest Onions

A free, open-source recipe app that treats **recipes as code**:
- **versioned:** history, forks, change requests, and pinned or floating sub-recipes;
- **composable:** a meal is a recipe, and any step can become a reusable sub-recipe;
- **structured as a dependency graph:** that graph drives accurate timelines, a one-step-at-a-time focus mode, smart mise en place, and equipment-aware scheduling.

Most users never see the graph. They just cook more calmly.

The goal is a "Lichess model": one free, donation-funded hosted instance, with self-hosting also possible.

**Multiple licenses.** The app uses AGPL-3.0-only. The schema and converters use MIT and the engines use MPL-2.0. The specification text and Technique lexicon use CC BY 4.0. Reference data uses CC0-1.0. [Find the license for each directory](#license).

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

The [root license](LICENSE) covers the Honest Onions app and root project code (AGPL-3.0-only). This public repository also hosts independently reusable packages. Use the license linked for the directory you take. The [app store permission](LICENSE.app-store) applies only to covered AGPL work as described there.

| Directory | License | Contents |
|---|---|---|
| [apps/api](apps/api/) | [AGPL-3.0-only](apps/api/LICENSE) | API server |
| [apps/web](apps/web/) | [AGPL-3.0-only](apps/web/LICENSE) | Web client · [Notices](apps/web/THIRD_PARTY.md) |
| [packages/conversion](packages/conversion/) | [AGPL-3.0-only](packages/conversion/LICENSE) | Model-assisted conversion |
| [packages/corpora](packages/corpora/) | [AGPL-3.0-only](packages/corpora/LICENSE) | Corpus evaluation tools |
| [packages/db](packages/db/) | [AGPL-3.0-only](packages/db/LICENSE) | Database and migrations · [Notices](packages/db/THIRD_PARTY.md) |
| [packages/household-sync](packages/household-sync/) | [AGPL-3.0-only](packages/household-sync/LICENSE) | Household synchronization |
| [tooling/openapi](tooling/openapi/) | [AGPL-3.0-only](tooling/openapi/LICENSE) | API client generator |
| [packages/recipe-schema](packages/recipe-schema/) | [MIT](packages/recipe-schema/LICENSE) | Schema, canonical form and content IDs · [Notices](packages/recipe-schema/THIRD_PARTY.md) |
| [packages/converters](packages/converters/) | [MIT](packages/converters/LICENSE) | Recipe format import and export · [Notices](packages/converters/THIRD_PARTY.md) |
| [tooling/eslint](tooling/eslint/) | [MIT](tooling/eslint/LICENSE) | Lint configuration |
| [packages/engines](packages/engines/) | [MPL-2.0](packages/engines/LICENSE) | Expansion, scaling, scheduling, lint and rendering |
| [packages/reference-data](packages/reference-data/) | [CC0-1.0](packages/reference-data/LICENSE) | Equipment, stations and example kitchens · [Notices](packages/reference-data/THIRD_PARTY.md) |
| [packages/techniques](packages/techniques/) | [CC-BY-4.0](packages/techniques/LICENSE) | Technique lexicon · [Notices](packages/techniques/THIRD_PARTY.md) |
| [docs/spec](docs/spec/) | [CC-BY-4.0](docs/spec/LICENSE) | Format specification text |
| [conformance](conformance/) | [MIT](conformance/LICENSE) | Conformance cases and expected outputs |

For example, use [converters](packages/converters/) for MIT format adapters. The [conversion pipeline](packages/conversion/) uses AGPL-3.0-only. For the recipe graph format, distinguish the [written specification](docs/spec/recipe-graph-1.md) from the MIT schema and conformance cases.

Third-party material retains its own terms. See the notices above, including [QUDT identifiers in the schema context](packages/recipe-schema/THIRD_PARTY.md). Preserve attribution when redistributing those files.

The [development fixtures](fixtures/) are separate from the conformance suite. Keep them and private recipe collections out of package releases. The planned CC0 public recipe commons has no published dataset here.

See [ADR-008 and ADR-016](docs/technical-design.md) for the license policy and provenance rules.
