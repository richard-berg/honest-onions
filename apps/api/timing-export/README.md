# Synthetic timing export v1

This local experiment implements the aggregate shape for [ADR-013, surface 9](../../../docs/technical-design.md#adr-013-public-surfaces-and-extension-points-early).
It uses synthetic observations only. It has no route, storage, connection to
household samples or personal estimates, or external delivery.

## Read the example

From the repository root, validate the [synthetic example](example.json)
with a minimum of three contributors per row.

```sh
pnpm exec tsx -e '
  import { readFileSync } from "node:fs";
  import { parseTimingExport } from "./apps/api/src/timing-export.ts";
  const text = readFileSync("apps/api/timing-export/example.json", "utf8");
  console.log(parseTimingExport(text, 3).rows);
'
```

The first row groups four observations of `demo-a` / `mix`. Three contributors
each supplied 12 seconds and one of them also supplied 22 seconds. The mean is
58 / 4 = 29/2 seconds. To preserve precision in another language, split
`meanSeconds` at `/` and read both parts as arbitrary-precision integers.
Use denominator one when the slash is absent. A reader requiring four
contributors rejects the example. A producer applying that threshold emits
`{"version":1,"rows":[]}`.

## Wire contract

Read UTF-8 JSON. Reject duplicate members, decimal or exponent number tokens,
unsafe integers, missing members and extra members anywhere. The envelope has
exactly `version` (integer `1`) and `rows` (an array, possibly empty).
Reject unknown versions. The export version is independent of recipe Versions
and app releases. Changing the fields or their meaning requires a new export version.

| Required row field | Meaning |
|---|---|
| `implementationId` | Public Implementation ID |
| `nodeId` | Stable node ID within that Implementation, shared across Versions |
| `contributorCount` | Number of distinct eligible contributors for the pair |
| `meanSeconds` | Arithmetic mean of all eligible observations, in seconds, as an exact string |

Both IDs match `^[a-z0-9][a-z0-9_-]*$`. Each pair occurs at most once.
Order rows by `implementationId`, then by `nodeId`, both in ascending ASCII order.
Write the mean as `"0"`, a positive integer string or a reduced positive
fraction with denominator greater than one. Use decimal digits without leading
zeros. The mean cannot exceed the largest input duration, 9007199254740991
seconds. Its numerator can exceed that value.

The [draft 2020-12 JSON Schema](timing-export-1.schema.json) checks the shape
and the minimum count of two. A reader also checks strict JSON tokens, row order
and uniqueness, fraction reduction, the mean's range and the caller's threshold.
Reject the entire document if any row fails.

## Privacy checks

Both reader and producer require an explicit integer threshold from 2 through
9007199254740991. The document cannot supply or override it. The example's
threshold is for testing only.

The [producer](../src/timing-export.ts) includes only observations with their
own boolean `consent: true` and `publicRecipe: true`. It validates nonnegative
safe integer durations, trims contributor IDs and rejects blank IDs. Repeated
observations count once per contributor toward the threshold and individually
toward the mean. Suppress each pair below the threshold independently, with
no marker for the omitted group.

A document alone cannot verify consent, public visibility or distinct people.
Comparing successive aggregates could reveal individual changes.
[ADR-012](../../../docs/technical-design.md#adr-012-telemetry-privacy)
keeps samples private by default. Any real export or outreach requires
separate approval.

## Check the contract

The [tests](../test/timing-export.test.ts) reproduce the example, check the
schema against its generator and exercise the additional reader checks.
Regenerate the local schema after changing the contract and run the tests
from the repository root.

```sh
pnpm exec tsx -e 'import { timingExportJsonSchema } from "./apps/api/src/timing-export.ts"; console.log(JSON.stringify(timingExportJsonSchema()))' | pnpm exec prettier --parser json > apps/api/timing-export/timing-export-1.schema.json
pnpm exec vitest run apps/api/test/timing-export.test.ts --maxWorkers=2
```
