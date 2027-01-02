# Third-party material

| What | Where | Source | License |
|---|---|---|---|
| Unit IRIs (identifiers only, matched by `qudt:ucumCode`, rechecked 2026-12-29) | `context/recipe-graph-2.jsonld` | [QUDT units vocabulary v3.5.5](https://github.com/qudt/qudt-public-repo/blob/d7fcec0b03d5ffa613ede46436afe8a64d9398d3/src/main/rdf/vocab/unit/VOCAB_QUDT-UNITS-ALL.ttl), QUDT.org | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

The context maps 27 unit codes to QUDT identifiers. The mapping uses the
identifiers only. It does not redistribute the vocabulary or definitions.
The upstream vocabulary also lists [separate UCUM terms](https://ucum.org/license).
The three metric kitchen measures use local identifiers.

## Separate dependency

`src/canonical.ts` imports [canonicalize](https://github.com/erdtman/canonicalize) by Samuel Erdtman
and Anders Rundgren. The workspace lockfile selects version 5.1.0 (Apache-2.0).
The dependency is installed separately. Its npm package at this version ships
its own `LICENSE` and no separate `NOTICE` file.
