# Reusable package checks

Run these checks from the repository root with Node 24, the pinned pnpm, installed
workspace dependencies and tar.

## Check licenses and notices

Run `pnpm exec vitest run scripts/license-map.test.ts scripts/boundaries.test.ts`.
The tests check workspace license boundaries and use `pnpm licenses list` to
inventory the installed external production dependencies of the five reusable
packages, including transitive dependencies. Review new dependencies, license
text changes and new notice files under [ADR-016](technical-design.md#adr-016-one-way-borrowing-policy-settled-2026-10-11)
before updating the expected inventory. Check each installed version against
the notices in the candidate distribution.

The [schema notice](../packages/recipe-schema/THIRD_PARTY.md) records the
installed `canonicalize` attribution and the source of the QUDT unit identifiers.
For the QUDT v3.5.5 recheck, all 27 `qunit:` mappings matched the vocabulary.
To repeat it, download the linked Turtle file and check its SHA-256 digest
(`2dfbdb63b42f6fe9b4345231113c11dc3e2e0288b7cd786319daa106a9feaae9`).
For each `qunit:X` value in the JSON-LD unit context, find subject `unit:X`
and compare its case-sensitive `qudt:ucumCode` with the context key.
Check the vocabulary's attribution and separate UCUM notice before release.
The license test pins the reviewed mapping. Repeat the comparison before updating its fingerprint.

## Inspect the archives

Run `pnpm exec vitest run scripts/package-files.test.ts`. For each of the five
reusable packages the test checks the paths, contents and manifest of the
original pnpm archive. It verifies the explicit file list against the source
modules, reviewed data and notices, and checks that pnpm resolves workspace
dependencies to the matching package versions. Each reviewed JSON and JSON-LD
file must resolve by package name at its path inside the archive.

The test repeats those checks on a local consumer archive. It permits one
JavaScript file and one declaration file per TypeScript module and compares
both with a fresh compile from the workspace, byte for byte. Only the file
list and code export targets change in the packed manifest.

## Install in a clean consumer

Run `sh scripts/check-package-consumer.sh` with a populated offline cache and a
temporary directory outside the checkout. With no argument the script builds
and checks five disposable archives. It creates a fresh project, installs the
checked archives with production dependencies and lifecycle
scripts disabled, then checks all code and data exports. Local overrides supply
the unpublished recipe-schema and reference-data archives to their dependents.
The runtime import check can read only the consumer directory.

The consumer imports the generated JSON Schema from
`@honestonions/recipe-schema/schema/recipe-graph-2.schema.json` and compares it
with `bundleJsonSchema()`. It also validates
`@honestonions/reference-data/storage-conditions.json` with `StorageConditions`.
Both imports use Node's `with { type: 'json' }` attribute.

The script uses the workspace TypeScript 7 compiler to check a strict NodeNext
consumer targeting ES2024. It checks library declarations and leaves
`allowImportingTsExtensions` disabled. The compiler's file list must include
each code export's declaration and exclude the packaged TypeScript sources.

Node 24 rejects TypeScript under `node_modules` with
`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. For local checks,
`scripts/pack-consumer.ts` stages the files listed in each packed manifest plus
its license. The compiler resolves installed dependencies for type inference
and emits ES modules alongside the sources, rewriting relative imports to
JavaScript. It emits declarations in a separate `types/` directory so their
relative imports resolve to other declarations. Each staged code export points
`types` to its declaration and `default` to its JavaScript file.

Staging leaves the workspace manifests and original `pnpm pack` archives
intact.

## Check local candidates and record their SHA-256 digests

Pass a directory containing exactly five regular files named `converters.tgz`,
`engines.tgz`, `recipe-schema.tgz`, `reference-data.tgz` and `techniques.tgz` to
`sh scripts/check-package-consumer.sh "$candidates"`. Use the reviewed workspace
revision, dependency versions and toolchain that produced them. To rehearse with
local samples in a fresh directory, run the following from the repository root.

```sh
candidates=$(mktemp -d)
node scripts/pack-consumer.ts "$candidates"
sh scripts/check-package-consumer.sh "$candidates"
```

The checker rebuilds each archive and applies the same inventory, manifest and
compiler checks as the package tests. It reads the supplied files as bytes.
Each must match the entire checked archive, including compression and tar
metadata. Even a repack with unchanged contents fails if its bytes differ.
Only after all five match does pnpm install the verified copies in the private
consumer. The originals stay in place.

On success, the last five lines give SHA-256 digests of the exact files tested
in `sha256sum` format. Save them outside the candidate directory with the
reviewed revision and check results. Verify them again against those files
before relying on the results. Any mismatch or failed check blocks release.
These commands neither sign nor publish packages. Issue #79 stays open pending
separate release approval and evidence for the released versions.
