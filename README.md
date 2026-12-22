# Honest Onions

A free, open-source recipe app that treats **recipes as code**:
- **versioned:** history, forks, change requests, and pinned or floating sub-recipes;
- **composable:** a meal is a recipe, and any step can become a reusable sub-recipe;
- **structured as a dependency graph:** that graph drives accurate timelines, a one-step-at-a-time focus mode, smart mise en place, and equipment-aware scheduling.

Most users never see the graph. They just cook more calmly.

The goal is a "Lichess model": one free, donation-funded hosted instance, with self-hosting also possible.

## Status

- **M0 is being built now** ([roadmap](docs/roadmap.md) D7, 2026-12-19), in parallel with Tactus, by an autonomous agent loop; Phase R research and engine work continue alongside. Households come first (replacing the operator's family's Paprika); a public commons grows later.
- **Built so far:** the recipe-graph schema with content hashing (`packages/recipe-schema`), engines for expansion, scaling, shopping lists, lint, rendering, and scheduling (`packages/engines`), reference data (`packages/reference-data`), and golden fixtures (`fixtures/recipes`).
- **Done:** the concept interview, domain model v0, technical design v0, competitor landscape, and academic prior-art review (2026-10-11); the agent harness for cheap-model builders (2026-11-27, [ADR-017](docs/technical-design.md)).
- **Backlog:** every task, operator action, and open decision is an issue in the [Honest Onions Project](https://github.com/users/richard-berg/projects/2).

**Names:** Honest Onions is the product; honestonions.org the canonical domain; `hon` the code and CLI short form; `@honestonions/*` the npm scope. Fixtures use the vendor-neutral format id `recipe-graph/<version>`. The former codename `grapheaty` still appears in git history and older notes.

**Developing:** a pnpm workspace on Node 24. `pnpm verify` runs every check; agent instructions are in [AGENTS.md](AGENTS.md). After a package rename, run `pnpm install` to refresh the workspace links.

Not accepting code contributions yet. When we do, contributors will sign a CLA.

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

Planned licenses for the other parts:
- recipe format spec, schema, and converters: MIT;
- engines: MPL-2.0;
- public recipe data and reference data (Products, conversion facts, equipment types): CC0;
- technique lexicon: CC BY 4.0.

See [technical-design ADR-008](docs/technical-design.md).
