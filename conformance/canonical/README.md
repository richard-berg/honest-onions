# Canonicalization vectors

These pin the canonical form of recipe-graph (technical-design ADR-002), so that another implementation reproduces our content ids byte for byte. MIT, like `@honestonions/recipe-schema`.

Each `*.json` file is one vector:

| Field | Meaning |
|---|---|
| `description` | The rule it pins |
| `kind` | How to read `input`: `value` (any JSON), `implementation`, `product`, or `version` |
| `input` | The document as **JSON text** in a string, so duplicate keys, escapes, and unnormalized strings survive. Parse the vector, then parse this. |
| `canonical` | The exact canonical text. Its UTF-8 bytes are what is hashed. |
| `id` | `sha-256:` and the 64 hex digits of the SHA-256 of those bytes |
| `reject` | In place of `canonical` and `id`: why the input must be refused |

## Using them

For each vector, parse `input` strictly and canonicalize it by its `kind`:

- `value`: RFC 8785 (JCS), after the strictness rules below.
- `implementation`: the recipe's canonical form (sorted sets, omitted defaults), inside the envelope `{"format":<format>,"implementation":…}`, with the major version only (`recipe-graph/2`).
- `product`: the document's canonical form, with no added envelope.
- `version`: the Version's canonical form, with its `format` cut to the major version (`recipe-graph/2`).

Then compare your text with `canonical` and your digest with `id`. For a rejection vector, fail if you accept the input. The `reject` values are `duplicate-key`, `non-integer-number` (any fraction or exponent), `unsafe-integer` (beyond ±(2^53−1)), `nesting-depth` (more than 256 nested arrays and objects combined), `null`, `lone-surrogate`, `not-nfc` (refused, never normalized: a writer normalizes before hashing), and `duplicate-set-element`.

## Checking ours

`pnpm verify` runs `packages/recipe-schema/test/conformance-canonical.test.ts` over every vector. `python3 research/conformance/check_canonical.py` cross-checks the digests, and the `value` vectors from their inputs, with code of its own.

A vector changes only with a format change (ADR-013): ids already published must stay reproducible.
