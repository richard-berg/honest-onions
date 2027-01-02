# Honest Onions

For cooks and anyone considering Honest Onions.

A free, open-source recipe app that treats **recipes as code**:
- **versioned:** history, forks, change requests, and pinned or floating sub-recipes;
- **composable:** a meal is a recipe, and any step can become a reusable sub-recipe;
- **structured as a dependency graph:** that graph drives accurate timelines, a one-step-at-a-time focus mode, smart mise en place, and equipment-aware scheduling.

Most users never see the graph. They just cook more calmly.

The goal is a "Lichess model": one free, donation-funded hosted instance, with self-hosting also possible.

**Multiple licenses.** The app uses AGPL-3.0-only. The schema and converters use MIT and the engines use MPL-2.0. The specification text and Technique lexicon use CC BY 4.0. Reference data uses CC0-1.0. [Find the license for each directory](#license).

## Status

- **M0 is being built now** ([roadmap](docs/roadmap.md) D7, 2026-12-19), in parallel with Tactus. Phase R research and engine work continue alongside. Households come first (replacing the operator's family's Paprika); a public commons grows later.
- **Built so far:** the recipe-graph schema with content hashing (`packages/recipe-schema`), engines for expansion, scaling, shopping lists, lint, rendering, and scheduling (`packages/engines`), recipe-format converters (`packages/converters`), the Technique lexicon (`packages/techniques`), LLM conversion (`packages/conversion`), the database (`packages/db`), the API and web client (`apps/`), reference data (`packages/reference-data`), and golden fixtures (`fixtures/recipes`).
- **Done:** the concept interview, domain model v0, technical design v0, competitor landscape, and academic prior-art review (2026-10-11).
- **Backlog:** every task, operator action, and open decision is an issue in the [Honest Onions Project](https://github.com/users/richard-berg/projects/2).

**Names:** Honest Onions is the product; honestonions.org the canonical domain; `hon` the code and CLI short form; `@honestonions/*` the npm scope. Fixtures use the vendor-neutral format id `recipe-graph/<version>`. The former codename `grapheaty` still appears in git history and older notes.

Not accepting code contributions yet. When we do, contributors will sign a CLA.

## Developing

See [Contributing](CONTRIBUTING.md) for setup and usage, [the devcontainer guide](.devcontainer/README.md) for interactive Linux development and [the operator guide](docs/operator-guide.md) for project decisions and delivery.

| Command index | Scripts |
|---|---|
| [Checks and builds](CONTRIBUTING.md#check-and-build) | `pnpm verify`, `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format`, `pnpm format:check`, `pnpm check:action-pins`, `pnpm build` |
| [Recipes](CONTRIBUTING.md#recipes) | `pnpm hon`, `pnpm schema`, `pnpm reference-id` |
| [Mobile demo](apps/mobile/) | `pnpm --filter @honestonions/mobile start`, `pnpm --filter @honestonions/mobile typecheck` |
| [Application](CONTRIBUTING.md#the-app) | `pnpm --filter @honestonions/api start`, `pnpm --filter @honestonions/web dev`, `pnpm --filter @honestonions/web build`, `pnpm --filter @honestonions/web preview`, `pnpm api:client`, `pnpm --filter @honestonions/db db:generate`, `pnpm db:seed`, `pnpm --filter @honestonions/api seed` |
| [Research](CONTRIBUTING.md#research) | `pnpm --filter @honestonions/corpora start`, `pnpm --filter @honestonions/corpora fdc`, `pnpm --filter @honestonions/conversion start`, `pnpm --filter @honestonions/conversion eval`, `pnpm --filter @honestonions/conversion experiment`, `pnpm --filter @honestonions/conversion prepare-gold`, `pnpm --filter @honestonions/conversion review-gold`, `pnpm --filter @honestonions/conversion intermediates` |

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
| [apps/mobile](apps/mobile/) | [AGPL-3.0-only](apps/mobile/LICENSE) | Expo demo with a read-only recipe library and an editable grocery list using synthetic data |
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

For example, use [converters](packages/converters/) for MIT format adapters. The [conversion pipeline](packages/conversion/) uses AGPL-3.0-only. For the recipe graph format, distinguish the [written specification](docs/spec/recipe-graph-2.md) from the MIT schema and conformance cases.

Third-party material retains its own terms. See the notices above, including [QUDT identifiers in the schema context](packages/recipe-schema/THIRD_PARTY.md). Preserve attribution when redistributing those files.

The [development fixtures](fixtures/) are separate from the conformance suite. Keep them and private recipe collections out of package releases. The planned CC0 public recipe commons has no published dataset here.

See [ADR-008 and ADR-016](docs/technical-design.md) for the license policy and provenance rules.
