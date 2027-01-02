# Shared reference IDs

This is the reference ID contract for [recipe-graph/2.0](recipe-graph-2.md#4-identifiers) and the Technique lexicon ([ADR-013 §3](../technical-design.md#adr-013-public-surfaces-and-extension-points-early-settled-2026-10-11), [#59](https://github.com/honest-onions/honest-onions/issues/59)). Examples are illustrative.

## Spelling

Use 13 ASCII characters. A lowercase kind letter and hyphen precede ten payload symbols and one check symbol. Lowercase fits the [existing grammar](recipe-graph-2.md#4-identifiers).

| Kind | Slug | Example ID | IRI path |
|---|---|---|---|
| Product | `stock-chicken` | `p-7q3k5rh2nu9` | `/p/p-7q3k5rh2nu9` |
| Technique | `transfer` | `t-42nz8uvsa7p` | `/t/t-42nz8uvsa7p` |
| EquipmentType | `bowl` | `e-6u5qxngz92b` | `/e/e-6u5qxngz92b` |

Number `23456789abcdefghjkmnpqrstuvwxyz` from 0 through 30. Start with the kind letter's index. For each payload symbol from left to right, set `n = (2 × n + index(symbol)) mod 31`. Append the symbol at index `n`. For `p` start at 20. After `7q3k5rh2nu` the result is 7, giving `9`. Reject `p-7q3k5rh2nu8` as a mistyped shared ID. Check the kind, length and alphabet before the checksum.

## Issuance and permanent reservations

An offline tool outside the schema and engines samples uniformly and retries collisions. In an append-only registry file, bind each shared ID to its first slug, e.g. `{"id":"p-7q3k5rh2nu9","slug":"stock-chicken"}`. Append another binding for each rename. Record each redirectable alias in the ledger when first assigned. Keep it reserved for that ID even after the alias is removed. Reserve all past names, legacy IDs and retired IDs. A candidate becomes issued only when its allocation lands on main. Validate against the latest main at integration, rejecting duplicate allocations, deleted or changed rows, reactivation of retired IDs and unallocated shared records. If two branches collide, regenerate the unissued candidate and its references. Deprecate separately and retain the original binding. Reject redirect cycles and cross-kind redirects.

Keep private Products usable locally without a public allocation. On explicit promotion, propose mapping the private ID to a shared ID inside the household. Keep private identifiers, aliases and recipe links out of the public ledger. Promotion leaves existing Versions and recipe visibility intact.

## Names and public URLs

Every record carries `id`, `slug` and optional `aliases`. Index exact slugs and aliases that match the [identifier grammar](recipe-graph-2.md#4-identifiers) per kind and registry. Reject competing claims and reserve the shared ID syntax against new slugs and aliases. Resolve ambiguous household and shared matches only with an explicit scope. Keep free-text Product aliases and Technique synonyms searchable.

For example, rename `stock-chicken` to `chicken-stock` and retain `aliases: ["chicken broth", "stock-chicken"]`. Both slugs resolve to `p-7q3k5rh2nu9` in the library. A Product edit changes its content ID. Recipes already using the opaque ID stay unchanged.

The permanent IRI uses the kind path and opaque ID. Machine references keep that ID across renames. The public HTML page at `https://honestonions.org/p/chicken-stock` returns HTTP 200 and declares itself canonical. Requests for either `/p/p-7q3k5rh2nu9` or `/p/stock-chicken` return HTTP 301 directly to the current slug. Resolve each name through its ID on every request. Never chain redirects or redirect the current slug back to the ID. Use the same rule under `/t/` and `/e/`.

## Prerelease migration

Under [D9](../decision-log.md) and the [version policy](recipe-graph-2.md#20-version-policy), these requirements apply to 1.0 immediately. Readers MUST reject old ID spellings. Do not translate them during parsing or hashing.

1. Allocate one checked ID per distinct record and bind the old spelling as its slug. The initial migration may use deterministic candidates checked for collisions before issuance. Persist IDs independently of names thereafter.
2. Migrate fixtures, reference data, conformance vectors and history in place by typed reference. Preserve local node, port and slot names, Implementation IDs and allergen codes.
3. Recompute affected content IDs, parents, pins and locks in dependency order. Preserve the history graph and check the expected expansion and scheduling behavior under the mapping. The canonicalization algorithm stays unchanged.
