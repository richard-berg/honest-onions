# Honest Onions

A free, open-source recipe app that treats **recipes as code**:
- **versioned:** history, forks, change requests, and pinned or floating sub-recipes;
- **composable:** a meal is a recipe, and any step can become a reusable sub-recipe;
- **structured as a dependency graph:** that graph drives accurate timelines, a one-step-at-a-time focus mode, smart mise en place, and equipment-aware scheduling.

Most users never see the graph. They just cook more calmly.

The goal is a "Lichess model": one free, donation-funded hosted instance, with self-hosting also possible.

## Status

Design and research, plus pure-engine prototypes: the recipe-graph schema with content hashing (`packages/recipe-schema`), engines for expansion, scaling and shopping lists (`packages/engines`), and golden fixtures (`fixtures/recipes`). The backlog is in the [Honest Onions Project](https://github.com/users/richard-berg/projects/2); phases and decisions are in [docs/roadmap.md](docs/roadmap.md).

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

[AGPL-3.0](LICENSE) for the app and servers. Planned licenses for the other parts:
- recipe format spec, schema, and converters: MIT;
- engines: MPL-2.0;
- public recipe data and reference data (Products, conversion facts, equipment types): CC0;
- technique lexicon: CC BY 4.0.

See [technical-design ADR-008](docs/technical-design.md).
