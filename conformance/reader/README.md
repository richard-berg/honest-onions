# Reader cases

Documents a Reader must accept or refuse, as data. MIT, like `@honestonions/recipe-schema`, whose `ReaderCase` Zod schema defines the format. Inputs that only survive as JSON text (duplicate keys, numbers, unnormalized strings) are vectors in [`../canonical/`](../canonical/README.md) instead.

| Field | Meaning |
|---|---|
| `description` | The rule it pins |
| `kind` | `bundle`: check `bundle`. `version`: check `version`'s Lock, holding the Versions in `versions` |
| `reject` | Why the document must be refused; absent, it must be accepted |

The `reject` values are labels: an implementation words its own errors. Each rejected document breaks one rule of an otherwise valid one (`accept-bundle.json`, `accept-version.json`).

## Checking ours

`pnpm verify` runs `packages/engines/test/conformance-reader.test.ts` over every case.
