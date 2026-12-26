# Honest Onions — technical design (v0, 2026-10-11)

**Statuses:**
- **Settled:** decided in the interview; stands unless the user reopens it.
- **Proposed:** a recommendation awaiting the user's review.
- **Open:** needs a spike or research.

Prices and limits are order-of-magnitude figures as of 2026-10. Verify them before relying on them.

## Guiding constraints
- **One operator, side project, heavy AI delegation.** Since roadmap D7 (2026-12-19), M0 is built now, in parallel with Tactus, by an autonomous agent loop.
- **Optimize for AI fluency and verifiability:**
  - strict types;
  - schema-first contracts;
  - **pure, deterministic engines** with golden tests.
- **AGPL self-hosting.** Every vendor (LLM, OCR, storage, email) sits behind an adapter with an open default.
- **The free host's costs** scale with media, LLM tokens, and the commons' public read traffic.
- **Households first**, offline-capable. The public commons comes later.

---

## ADR-001 Inherit Tactus defaults (Settled)
- **Default to the Tactus ADRs (`docs/technical-design.md` in the Tactus repository).** Diverge only with a reason recorded here.
- **The defaults:**
  - TypeScript strict everywhere, including production imports ([ADR-006](#adr-006-import-and-conversion-pipeline-settled-2026-10-11-revised-2026-12-25));
  - a pnpm and Turborepo monorepo on GitHub;
  - Hono with zod-openapi, API-first;
  - Postgres with Drizzle;
  - graphile-worker;
  - Better Auth;
  - Expo for native;
  - OpenTofu.
- **Known divergences:** listed in ADR-004, ADR-005, ADR-010, ADR-011, ADR-013 (public packages under non-AGPL licenses), and ADR-017 (the agent harness).
  - Tactus is an org-tenant SaaS (`org_id` leads every key). Honest Onions instead has **namespaces** (user, household, org, canonical) plus a **public commons**.
  - Treat a household namespace like a Tactus tenant: RLS plus app checks. Commons reads are public.
  - **The M0 scaffold** (*Proposed* by the driver, #145, #192): a trimmed copy of Tactus's, with no command layer, clock, redacting logger, or Swagger UI. Tests get Postgres from `embedded-postgres` (MIT, dev-only), not Testcontainers, so neither the devcontainer nor CI needs Docker: one server per test file, and a fresh database per test cloned from a migrated template. `namespace_id` is a `uuid`. Two database roles: `hon_app`, subject to RLS, which enqueues jobs only through `hon_enqueue_job()`, and `hon_migrator`, which owns the schema and runs the worker. Turborepo runs `build` only.

## ADR-002 Canonical format: our own JSON format with an MIT schema (Settled; revised 2026-10-11 after R4a)
- **Adopt nothing wholesale** (R4a, [schema-adoption](research/schema-adoption.md)).
  - No existing representation models Products/Implementations, choices, hold windows, or versions.
  - The most expressive candidate (Ashoka's Action-Graph) has no spec or code, and its paper is CC BY-NC-ND.
  - We borrow ideas from Action-Graph (Process/Transfer, interjections) and MILK (`separate`, `set`, `leave`, `chefcheck`), and map to the others through converters.
- **Package:** `packages/recipe-schema`. It holds Zod schemas → a published JSON Schema → generated types, plus canonicalization and hashing (ADR-004).
- **Licenses.** The [specification text](spec/recipe-graph-1.md) uses CC BY 4.0. The schema and conformance data use MIT.
- **Serialization: JSON only** (*Settled* 2026-10-11).
  - **Canonical form,** used for hashing: RFC 8785 JCS, plus these rules:
    - NFC-normalize all strings (writers normalize; the hasher refuses a string that isn't NFC, *Proposed*, #16);
    - no non-integer JSON numbers (quantities are grammar strings, integers stay below 2^53);
    - reject duplicate keys before parsing;
    - sort set-like arrays (`tags`, `after`, `uses`, `control`, `storage`, `conversions`, `is_a`, `aliases`, `allergens`, `purchase_units`, a choice option's `inputs`, `provenance.spans` and `authored`, and the value lists in a `state` or `when` requirement) by each element's canonical JSON, compared by UTF-16 code units; a duplicate element is an error. Arrays whose order an engine reads stay as authored: `nodes`, `in`, `produces`, a Product's `state` `values`, `raw_ingredients`, and `notes`. Arrays inside loose records stay as authored;
    - omit defaults: `false` for `optional`, `utility`, `open`, `as_needed`, and `progressive`; `scaling: "linear"`; empty optional arrays and records; an empty `provenance`. An `in` item with only `from` is written as the string where a string form allows it, and an `attention` with only `class` as the class;
    - an Implementation is hashed inside an envelope, `{ "format": …, "implementation": … }`, so the format's major version is part of its id (`recipe-graph/1`);
    - a Version's id (*Proposed*, #18) is the hash of its canonical form, with `format` cut to its major version: its Implementation canonical, an empty `meta` omitted, and `parents` in authored order;
    - publish golden vectors (document → canonical bytes → digest) in the conformance suite (`conformance/canonical/`);
    - library: `canonicalize` (Apache-2.0; keep its NOTICE).
  - **Pretty-printed JSON** for fixtures and the GitHub mirror.
  - **Humans author through the WYSIWYG editor.** No YAML, KDL, or text DSL.
- **Linked data:** publish a versioned, `@protected` **JSON-LD context as a projection only**.
  - It maps to schema.org, PROV-O, and QUDT, using `@list` wherever order matters.
  - It is never hashed through RDF canonicalization.
  - Provenance fields use PROV-O names (`wasDerivedFrom`, `wasRevisionOf`, `hadPrimarySource`, `wasAttributedTo`).
- **Interop:**
  - import and export **Cooklang**, which is lossy on export: the DAG flattens to sections and step-output references (`@&(~1)…`);
  - import **schema.org/Recipe** JSON-LD;
  - export schema.org on public pages;
  - **import r-FG** flow graphs, for evaluation only.
- **Rejected:**
  - extending Cooklang as the canonical form. Cooklang is built around prose and linear steps, with markup attached to the text. Explicit edges, multi-output ports, and stable node IDs would be awkward add-ons. Interop is enough.
  - IPLD DAG-JSON or DAG-CBOR: DAG-JSON isn't JCS-compatible, and its specs are ecosystem-governed.
  - YAML authoring (implicit typing pitfalls; a second serialization to maintain).

## ADR-003 Versioning: content-addressed objects in our own DB; GitHub as a mirror (Settled; ID format revised 2026-10-11 after R4a)
- **Objects:**
  - Versions are immutable and hashed: SHA-256 over canonical JSON (ADR-002).
  - **ID format:** `sha-256:<64 lowercase hex>`, using algorithm names from the RFC 6920 IANA registry. Like SWHID (ISO/IEC 18670), the algorithm is part of the ID, so it can change later. Short forms truncate like git hashes.
  - Conversions to `ni:///sha-256;<b64url>` (RFC 6920) and to CIDv1 are defined but **non-normative**. Freeze the CID codec once multicodec `json-jcs` is permanent.
  - Stored in Postgres as an `objects` table plus a `refs` table.
  - Moving a ref uses compare-and-swap.
  - The **same model runs on devices** (ADR-005).
- **Why not GitHub as the source of truth:**
  - every user would need a GitHub account;
  - API rate limits apply per user or installation;
  - search, reverse-dependency queries, and offline use need a database anyway;
  - git line-merges of structured data produce semantic conflicts;
  - repo size norms rule out a monorepo of millions of recipes;
  - the in-app PR UI has to be built either way.
- **GitHub's role:**
  - an **optional mirror and export** (one-way first, then two-way for power users);
  - the home of the code, issues, and the format spec;
  - an OAuth login option.
- **Format of the mirror:** one pretty-printed JSON file per Implementation, with the Version hash and parent hashes as fields.

## ADR-004 Engines are pure TS, in one package per license (Settled 2026-10-11)
- **Packages (one per license tier, ADR-008):**
  - `packages/recipe-schema` (MIT): Zod schemas, JSON Schema, generated types, **canonicalization and hashing** (anyone computing a content address needs it, so it must not sit in the MPL tier);
  - `packages/converters` (MIT): schema.org, Cooklang, Paprika, RecipeSage, r-FG;
  - `packages/reference-data` (CC0, added 2026-11-01 with #63): shared reference data as JSON with no code: equipment types and sample kitchens now; storage conditions ([#62](https://github.com/richard-berg/honest-onions/issues/62)) and the allergen vocabulary ([#118](https://github.com/richard-berg/honest-onions/issues/118)) may join it. Its schemas live in `recipe-schema`; engines take the data as arguments and never import it (only the CLI and tests read it);
  - `packages/engines` (MPL-2.0), with one folder per engine, each a subpath export (`@…/engines/schedule`):
    - `core`: graph model, validation, invariants, interface diff, **semantic diff and merge**;
    - `units`: dimensions, Product conversion facts, practical rounding (*not built for now*, #23: see "Built" below);
    - `scale`: the demand-driven scaling solver;
    - `schedule`: resource-constrained list scheduling, working backward from the deadline, with live replanning;
    - `lint`: maturity levels and refactor suggestions;
    - `render`: graph → flat printable recipe, focus-mode steps, mise-en-place grouping.
- **Folder boundaries are lint-enforced** (e.g. dependency-cruiser): allowed edges are `core ← units ← scale`, and `core ← schedule|lint|render` (as built: `core ← scale ← render`, with no `units`). This keeps a later split into separate packages cheap.
  - **Built (2026-11-27, ADR-017):** a Vitest import scan, `scripts/boundaries.test.ts`, rather than dependency-cruiser. It also checks the license tiers (no MIT package imports MPL or AGPL code), that only the CLI and tests read `reference-data`, and engine purity (no Node built-ins, `Date`, `Math.random`, `process`, `console`, `fetch`, or timers outside `cli.ts`). Since 2026-11-28 it parses each file with TypeScript instead of scanning it with regexes, which missed computed `import()` specifiers, `./../` paths, code after a string holding `/*`, and chained or aliased test modifiers. Purity also bans `Intl` and locale-dependent methods such as `localeCompare()`, so sorts use `compareCodeUnits()`. `render` may also import `scale`: `renderExpansion()` prints the shopping list (*Settled* by the operator 2026-11-27, #23). **No `units` folder for now** (#23): units, the quantity grammar, and kitchen rounding stay in `@honestonions/recipe-schema`, because anyone reading the format needs them, and conversion through Product facts is `conversionsOf()` in `core` with `convertQuantity()` in the schema. Revisit when practical rounding (#41) adds engine-side rounding rules. **Engine exports are marked `@experimental`** until v1.0 (ADR-013 #6; `packages/engines/test/experimental.test.ts`).
- **Why not one package per engine:** they share a license, a release cadence, and consumers. Separate packages would add config and coordinated releases with no benefit before v1.0.
- **Rules:**
  - no I/O in engines;
  - deterministic;
  - golden tests and property-based tests (fast-check).
- **Why:** offline-first needs them on the device, and pure engines are the best target for unsupervised AI agents.
- **Golden corpus:** `fixtures/recipes/`, hand-authored hard cases (see the R4 close-out epic, [#1](https://github.com/richard-berg/honest-onions/issues/1)).

## ADR-005 Two sync models (recipes Settled by use, 2026-12-20; household state Proposed, spike in R6)
1. **Recipes and history:**
   - git-like sync of immutable objects: have/want negotiation, then a CAS on refs;
   - a concurrent offline ref move becomes an auto-created branch that the user merges;
   - no CRDT is needed (*Settled*: no live co-editing);
   - **Built** (#154): `POST /api/v1/sync/fetch` and `/push`, specified in [sync-protocol.md](sync-protocol.md). The client makes the branch on a conflict.
2. **Mutable household state** (grocery list, pantry, meal plan, Cook progress later):
   - needs near-real-time multi-device sync with field-level merge (G4);
   - **Options:**
     - a hosted local-first sync engine on Postgres (PowerSync, ElectricSQL, Zero);
     - a CRDT library (Automerge, Yjs, Loro);
     - hand-rolled LWW-per-field with server ordering;
   - **Open:** pick one after the spike ([#105](https://github.com/richard-berg/honest-onions/issues/105)). The choice must be self-hostable under the AGPL.
   - **Desk evaluation** (*Proposed*, #344, [household-sync](research/household-sync.md)): prototype PowerSync and hand-rolled LWW-per-field. Engines that use logical replication keep the Neon compute awake.
- **Storage:**
  - device: SQLite (expo-sqlite);
  - web: SQLite-WASM on OPFS.
  - **M0 (*Settled* 2026-10-11, D1):** the web client is online-only. Offline storage arrives with the Expo apps in v1.0. A web PWA with offline support is reconsidered after v1.0.
  - **M0 household state (*Settled* 2026-10-11):** plain server state (Postgres plus refetch or push). The R6 spike happens before v1.0 offline work.

## ADR-006 Import and conversion pipeline (Settled 2026-10-11, revised 2026-12-25)
- **Runtime** ([#56](https://github.com/richard-berg/honest-onions/issues/56)). Production imports stay in TypeScript, with no Python sidecar or new in-house port.
- **Stages:**
  1. **Fetch.**
  2. **Extract.** Keep extraction deterministic for structured formats such as schema.org and Paprika.
     - schema.org JSON-LD/microdata first (borrow ideas from MIT-licensed `recipe-scrapers` for site quirks);
     - fall back to an LLM over readable HTML;
     - `.paprikarecipes` (a zip of gzipped JSON);
     - photo or PDF through a vision LLM.
  3. **L0 recipe graph.** Preserve the original ingredient lines as unparsed `raw_ingredients` alongside the ordered steps.
  4. **Structured ingredients (L1).** The LLM uses the ingredient lines and directions together to resolve quantities, units and Products during refinement.
  5. **LLM conversion to L2,** in the stages Kumbhakern et al. 2025 proposed (see [academic-prior-art](academic-prior-art.md)):
     1. **simplify** into atomic steps and resolve coreference;
     2. **standardize** against the Product registry and the Technique lexicon;
     3. **build the recipe graph** as structured output validated against the Zod schema, with a repair loop on validation errors;
     4. **recover implicit steps** (preheat, a missing transfer, cleaning). These are marked `inferred` in provenance.
  6. **Lint.**
  7. **The user reviews the diff.**
     - The review UI **highlights identity edges**: "is 'the batter' the output of step 2?" and splits.
     - The flow-graph literature shows these are the least reliable to extract (12–37% recall).
- **Rules:**
  - Every LLM-produced node carries **source-span provenance**.
  - Narrative prose is dropped at extraction; instructional asides are kept as notes to fold in later.
- **Eval harness (required before shipping a conversion prompt):**
  - a gold set made of the operator's Paprika library (dogfood) plus hand-converted fixtures;
  - the **English Recipe Flow Graph corpus** (300 recipes; label mapping in [academic-prior-art](academic-prior-art.md)). It is for **local eval only**: the license is unstated and the source text is Allrecipes', so never commit it;
  - metrics:
    - edge precision and recall, **per label**, with identity and coreference edges reported separately;
    - quantity and unit accuracy;
    - Product resolution;
    - time-model plausibility.
  - Published edge F1 baselines are 71.1 with gold entities and 43.3 end-to-end (Yamakata 2020).
  - Evaluate against **partial orders, not one gold sequence**. Nevens et al. 2024 show that a single gold plan penalizes valid alternative orderings.
- **Parser-assisted refinement** (evaluation only). [#162](https://github.com/richard-berg/honest-onions/issues/162) will evaluate [ingredient-parser-typescript](https://github.com/vnekhai-personal/ingredient-parser-typescript), an existing port of the Python project [ingredient-parser](https://github.com/strangetom/ingredient-parser). The port is not a production dependency. The [R3 conversion spike](research/conversion-spike.md) had no ingredient lines, so it could not show whether parser suggestions help.
  - Use current LLM refinement as the baseline on the reviewed gold set. Repeat it on the same recipes, adding only the parser's suggestions for quantity, unit, preparation and measurement order (before or after preparation).
  - In both runs, let the model use the whole recipe and retain source-span provenance. Flag meaningful disagreements between the parser and the model for review against the original line.
  - Adopt the dependency only if it demonstrably improves refinement on the reviewed gold set. If results are inconclusive, keep the current path.
  - Before adoption, verify the candidate release, model provenance and redistribution terms for the code, model and bundled data. Apply [ADR-016](#adr-016-one-way-borrowing-policy-settled-2026-10-11) to every shipped asset.
  - Prefer contributing maintenance fixes upstream. Get separate approval before publishing patches or spending funds.
- **Cost:**
  - order of $0.001–0.01 per recipe with a small model;
  - charged against the per-user quota; patrons get higher quotas (*Settled*).
- **Self-host:** an LLM adapter with an OpenAI-compatible default, so an open-weight model can be pointed at it.

## ADR-007 Crawl index (Proposed; blocked on legal review G2)
- **Crawler:**
  - polite: robots.txt, per-host rate limits, an honest UA with a contact URL, and an opt-out registry;
  - stores only facts and pointers (see the domain model's crawl index section);
  - no instruction prose and no images.
- **Search:** Postgres full-text search first, as in Tactus ADR-008, which leaves room to move to a dedicated search engine later.
- **Scope:** start small, with the sites the operator's family actually imports from.

## ADR-008 Licensing mechanics (Settled 2026-10-11; roadmap D2, D5)
- **App and server code** uses AGPL-3.0-only. See the [directory license map](../README.md#license) for reusable packages and data.
- **Schema and SDK:** MIT.
- **Commons data:** CC0 (recipes and reference data). The Technique lexicon is CC BY 4.0.
- **Data contributor terms:** a CC0 dedication on publish, plus a **relicense clause** that lets the operator relicense contributions under any other free and open license (the OSM contributor-terms model).
- **Contributor terms (D2):**
  1. an AGPL §7 additional permission for app-store distribution (adopted 2026-12-22: [`LICENSE.app-store`](../LICENSE.app-store), [rationale](legal/app-store-permission.md));
  2. a **CLA**: a lightweight, Apache-style individual agreement through CLA-assistant, which keeps relicensing or sale possible.
- Tactus should adopt the same.
- **License for each public surface** (D5; see ADR-013):

  | Surface | License | Why |
  |---|---|---|
  | Specification text | CC BY 4.0 | Credit the authors of the written specification |
  | JSON Schema, conformance fixtures | MIT | Maximum adoption; this is how the format becomes the standard |
  | Converters (schema.org, Cooklang, Paprika, RecipeSage, r-FG) | MIT | Other apps adopt our format through these |
  | Engines (`packages/engines`: `core`, `units`, `scale`, `schedule`, `lint`, `render`) | **MPL-2.0** | File-level copyleft: improvements to the engines come back, while closed apps and app stores can still embed them. The moat is the commons, not the engines |
  | Product registry, conversion facts, Equipment types | **CC0** | Maximum adoption; data can flow both ways with Wikidata (CC0 only). Facts carry little copyright anyway |
  | Technique lexicon | CC BY 4.0 | Co-developed with academics (R10), who expect credit |
  | Public recipe commons | **CC0** | The Lichess model (its game database is CC0 ✅ 2026-10-11). Attribution is a platform norm, shown through provenance |
  | Linked datasets from sources that require attribution or share-alike (Open Food Facts: ODbL; CIQUAL: Etalab) | The source's license, kept separate | Joined to Products by ID, never merged into the CC0 layers (ADR-011) |
  | App, API server, sync server | AGPL-3.0-only | Lichess model |

- **Precedent:** RecipeSage uses a CLA plus a separate commercial license (see ADR-014). Its "AGPL for non-commercial use only" wording conflicts with AGPL's own terms; avoid that ambiguity.

## ADR-009 Media (Settled 2026-10-11)
- **Storage:** R2-style object storage with presigned direct upload and download, as in Tactus.
- **Images:** server-side resizing; per-household quotas.
- **Licensing of published media (photos and video links)** (*Settled* 2026-10-11):
  - each file carries its own license, author, and source in its metadata;
  - **CC0 by default** for the user's own uploads on publish;
  - third-party CC BY or CC BY-SA files (e.g. Wikimedia Commons) are allowed, with attribution shown next to the media;
  - NC, ND, and unlicensed media are never published.
- **Video per step:** deferred to v1.x (D1).
  - If kept: links to external hosts (YouTube or the user's own) rather than our own storage.
  - Hosted video only for patrons.

## ADR-010 Public commons web: SSR (Proposed, later phase)
- **Divergence from Tactus's SPA:**
  - Public recipe pages need server rendering, structured data (schema.org), and edge caching for SEO.
  - SEO is how recipe sites acquire users.
- The household app can stay an SPA/PWA.
- **Open:** the SSR framework (React Router framework mode vs Next vs Astro islands). Not needed for M0 ([#113](https://github.com/richard-berg/honest-onions/issues/113)).

## ADR-011 Nutrition and food data (Settled 2026-10-11)
- **Rule:** the CC0 reference data takes in only CC0 and public-domain sources. Any source that requires attribution or share-alike stays in a **separate, linked dataset** under its own license, joined to Products by ID and shown with its attribution.
- **Sources:**
  - **USDA FoodData Central** (public domain ✅): nutrients and portion weights; seeds Product conversion facts. Merged.
  - **Wikidata** (CC0 ✅): Product seeds and multilingual labels. Merged.
  - **CIQUAL** (France; Etalab Open Licence 2.0 ⚠️, attribution required): non-US generic foods. **Deferred to v1.x+**, when EU demand appears.
    - Why: it has no household measures (per 100 g only ⚠️), it overlaps heavily with FDC for generic ingredients, and M0 users are in the US.
    - When added, it becomes a **linked dataset**, not merged. Verify the license then.
    - FDC is the only nutrition source through v1.0.
  - Other national tables (e.g. UK CoFID, Canada CNF): merged only if public domain or CC0; otherwise linked. Check each one.
  - **Open Food Facts:** branded, barcoded products (pantry and barcode features, v1.0). A **linked ODbL dataset**, never merged into the CC0 layers.
    - ✅ verified 2026-10-11 on its terms page: the database is ODbL, individual contents are DbCL, and images are CC BY-SA 3.0. Attribution must link to OFF or the product page.
    - ODbL §4.5 should allow it inside a Collective Database next to our independent CC0 databases without share-alike spreading to them ⚠️ (to verify in the legal brief, [#88](https://github.com/richard-berg/honest-onions/issues/88)).
- **Exposure:** in the data model from L1. The UI follows the scope decision (G1).

## ADR-012 Telemetry privacy (Settled posture)
- Timing samples are opt-in and private to the household by default.
- Anything aggregated into the commons is anonymized and thresholded (k-anonymity on implementation × node).
- No third-party analytics SDKs in the apps.

## ADR-013 Public surfaces and extension points, early (Settled 2026-10-11)
**Distribution (2026-12-24, [#501](https://github.com/richard-berg/honest-onions/issues/501)).** Maintain each reusable component in its own directory in this public workspace. Keep format versions independent of app releases. The app uses the same package exports as other consumers. ADR-015 defines the release requirements.

**Principle:** publish early anything other projects would need to depend on, especially anything whose **identifiers or encodings become impossible to change later**. Our own apps consume exactly the same surfaces (API-first, as in Tactus ADR-003).

| # | Surface | Hard to change because… | When |
|---|---|---|---|
| 1 | **Format spec**, versioned independently (semver) from the app: JSON Schema plus a **conformance suite** (golden fixtures and expected engine outputs) | Other tools and papers encode against it | R4 (schema v0) |
| 2 | **Canonicalization and hashing** of Versions | Changing it breaks every content address, lock, and mirror | R4; frozen per format major version |
| 3 | **Stable IDs for shared reference data:** Products, Techniques, EquipmentTypes.<br>*Settled* 2026-10-11:<ul><li>**opaque IDs** in the Wikidata style (e.g. `P-7Q3K…`)</li><li>mutable human slugs and aliases that redirect</li><li>resolvable IRIs (e.g. `https://honestonions.org/p/…`)</li><li>an ID is never reused</li></ul> | External datasets, the lexicon co-authors, and other apps will link to them | R7 and R10 |
| 4 | **Converters** (import and export): schema.org, Cooklang, Paprika, RecipeSage JSON-LD, r-FG flow graphs | They are the on-ramp for other apps and for academic evaluation | R3 and R4 |
| 5 | **Object sync protocol** (have/want of objects plus CAS on refs; ADR-005) as a documented API | CLIs, an Obsidian plugin, the GitHub mirror, and self-hosted instances all speak it; it also makes later federation cheap | M0 |
| 6 | **Engine APIs** (`scale`, `schedule`, `lint`, `render`), published as subpath exports of `packages/engines` (ADR-004) | Third parties embed them. Mark them `@experimental` until v1.0 | R5 |
| 7 | **Lint-rule plugin interface:** pure functions over the AST that return suggestions or patches (ESLint-style) | Community refactoring rules are the long tail of maturity work | After R5 |
| 8 | **Importer interface:** declarative site extractors (data, not code) plus a sandboxed escape hatch | Untrusted community code must never run in-process on the server | M0 |
| 9 | **Timing-telemetry export schema:** anonymized and keyed by stable node IDs | Research partners (NAIST) need a stable shape | v1.0 |

- **Not extension points (yet):** UI plugins, scheduler-strategy plugins, appliance integrations. They're expensive to stabilize and nobody is asking.
- **Federation (ActivityPub or object-level):** not committed. Content-addressed objects plus surface #5 keep it possible.

## ADR-014 No code-level coupling with RecipeSage; interoperate through data (Settled 2026-10-11)
**What RecipeSage is, verified 2026-10-11:**
- **License:** dual. It describes itself as "AGPL-3.0 for non-commercial usage", with commercial use only under a paid license.
- **CLA:** contributors irrevocably grant RecipeSage *all rights*.
- **No AI-assisted code or PRs.**
- **Stack:**
  - an nx + pnpm monorepo;
  - Angular/Ionic PWA;
  - an Express backend migrating to **tRPC + Prisma**;
  - Postgres;
  - Vitest;
  - an Astro landing site;
  - its own `@recipesage/unitz-ts` units package and the RecipeClipper import service.

**Decision:** don't vendor, fork, or share code with RecipeSage, and don't contribute upstream.

**Why:**
1. **License:**
   - The non-commercial restriction is ambiguous next to AGPL's terms.
   - It would cloud our own non-donation revenue (app-store sales are commercial).
   - Untangling it would need a lawyer.
2. **No AI-assisted code:** our dev model is mostly AI-delegated, so upstream contributions are ruled out by their policy.
3. **The CLA** would assign our work to a single other owner.
4. **Stack mismatch:**
   - Angular vs React/Expo;
   - tRPC vs OpenAPI;
   - Prisma vs Drizzle.

   Sharing UI or server code would cost more than writing it.
5. **Model mismatch:** RecipeSage stores flat recipes and we store graphs, so shared backend code would bend one product to fit the other.

**Do instead:**
- **Interoperate through data:**
  - a RecipeSage export importer (JSON-LD);
  - a schema.org export from us;
  - optional MPL-2.0 engines and MIT converters they could choose to adopt.
- **Talk to the maintainer** about hosting and donation economics (R12).
- **Revisit only if** one of the D4 triggers fires ([roadmap](roadmap.md#decision-log); checked in [#95](https://github.com/richard-berg/honest-onions/issues/95)).

## ADR-015 Harvestable by design (Settled 2026-10-11, D4)
**Risk:** the most common outcome for a solo DIY project is abandonware, with none of its ideas reaching the wider ecosystem.

**Mitigation:** every phase leaves behind something useful on its own.
- **One public repository (2026-12-24, [#501](https://github.com/richard-berg/honest-onions/issues/501)).** Keep the vendor-neutral recipe-graph format, schema, conformance cases, converters, engines and data in separate directories alongside the app. See the [license map](../README.md#license).
  - CI runs [workspace import and dependency checks](../scripts/boundaries.test.ts) and [license map checks](../scripts/license-map.test.ts). It checks local license texts against reviewed copies and compares the root README with the workspace manifests.
  - Keep dependencies one-way. App code can use the reusable packages. Keep app code out of those packages, and engine code out of MIT packages. Review the complete dependency tree and generated files before release.
  - Each directory must carry the applicable license and retain third-party notices. The root README, package metadata and shipped files must agree. Keep the CC BY specification text separate from the MIT schema and conformance data.
  - Before publishing, inspect the actual archive against an explicit file list. Verify its notices and dependencies and test it in isolation. Exclude private recipes, development fixtures and app code. Block release on any discrepancy. Contributor terms require separate approval.
- **A design essay** after R4: "Recipes as code: Products, Implementations, and versioned recipe graphs." The ideas survive even if the code doesn't.
- **Start from Tactus, not from zero:** when M0 starts, copy and paste the scaffold from Tactus (monorepo, auth, API skeleton, jobs, Expo shell, CI, deploy, agent instructions). No shared packages between the two projects.
- **Sunset protocol** written up front ([product-requirements](product-requirements.md#sunset-protocol)).
- **Ordering rule:** when there's a choice, build the harvestable piece (format, lexicon, engine, converter) before the app-only piece.

## ADR-016 One-way borrowing policy (Settled 2026-10-11)
**Principle:** start from prior art wherever the license allows.
- Borrow one way: no need to send changes upstream, no need to coordinate, no meetings across time zones.
- Credit everything we borrow.
- Where we borrow decides what we can publish. A borrowed file inherits its license, so the license **tier** of the destination package limits what it may take in.

| Destination | May borrow from | Never |
|---|---|---|
| MIT packages (spec, schema, converters) | MIT, BSD, ISC, Apache-2.0 (keep NOTICE), CC0, public domain | Any copyleft |
| MPL-2.0 engines | All of the above, plus MPL-2.0 | GPL/AGPL |
| AGPL app tier | All of the above, plus GPL-3.0/AGPL-3.0 | NC, ND, or unlicensed code |
| CC0 reference data and recipe commons | CC0, public domain; uncopyrightable facts (verify database rights) | Anything that requires attribution or share-alike (CC BY, CC BY-SA, Etalab, ODbL): keep it in a linked dataset. NC, ND |
| CC BY Technique lexicon | CC0, public domain, CC BY, Etalab Open Licence | Share-alike (CC BY-SA, ODbL), NC, ND |
| Linked datasets (ADR-011) | The source's own license, kept as is | Merging into the CC0 layers |
| Published media (ADR-009) | CC0, public domain, CC BY, CC BY-SA, licensed per file with attribution | NC, ND, unlicensed |
| Evaluation only (local, never committed) | Anything we may lawfully access, including NC/ND and unlicensed research data | — |

- **Always excluded:** RecipeSage code (ADR-014).
- **AGPL-sourced code limits relicensing:** our CLA can't relicense borrowed AGPL code. Prefer permissive sources even in the app tier, and keep any AGPL-derived code (e.g. importers ported from Mealie) in **separable modules**.
- **Porting counts as copying:** a Python → TypeScript port is still a derivative work and keeps the source's license.
- **Provenance for borrowed code and data:**
  - each package keeps a `THIRD_PARTY.md` listing the source URL, commit or version, and license;
  - every ported file carries a one-line header naming its source.
- **Ideas are free:** schemas, tag sets, algorithms, and UX patterns from papers and apps aren't copyrightable. Cite them; don't copy their text.
- **Candidates** (⚠️ = verify the license before copying):

  | Need | Source | License | Tier |
  |---|---|---|---|
  | URL import quirks | `recipe-scrapers` | MIT ✅ | converters (site quirks, see ADR-006) |
  | Ingredient-line parsing | `ingredient-parser-typescript` (port of `ingredient-parser`) | Python code MIT ✅. Port, model and training data ⚠️ | Evaluation only ([#162](https://github.com/richard-berg/honest-onions/issues/162)) |
  | Cooklang interop | the official Cooklang parser ⚠️ | ⚠️ | converters |
  | Paprika and other app importers | Mealie importers; Tandoor for ideas only | Mealie: AGPL-3.0 ✅. Tandoor: AGPL-3.0 **plus the Commons Clause** ✅ (2026-12-23), a restriction our AGPL tier can't carry | app tier, separable module; copy no Tandoor code (*Proposed*) |
  | Product registry seed | Wikidata food items | CC0 ✅ | reference data |
  | Conversion facts, nutrition | USDA FoodData Central | public domain ✅ | reference data |
  | Food and process ontology (for G13) | FoodOn ⚠️ | ⚠️ | lexicon if CC BY; ideas only for CC0 reference data |
  | Ingredient taxonomy | Open Food Facts taxonomies ⚠️ | ODbL / ⚠️ | ideas only, or a linked dataset |
  | Branded product nutrition | Open Food Facts products | ODbL (DB) / DbCL (items) ✅ | linked ODbL dataset (ADR-011) |
  | Non-US generic nutrition | CIQUAL ⚠️ | Etalab Open Licence 2.0 ⚠️ | linked dataset, v1.x+ (ADR-011) |
  | Synonyms and multilingual names | Wiktionary, ConceptNet | CC BY-SA ✅ | ideas only; use Wikidata labels (CC0) instead |
  | Seed recipes | Wikibooks Cookbook | CC BY-SA 4.0 ✅ | never in the commons or fixtures; private import only |
  | Technique lexicon seed | flow-graph Ac verbs; UQAC vocabulary ⚠️ | ideas / ⚠️ | lexicon |
  | Graph view and layout | React Flow ⚠️, dagre ⚠️, ELK.js (EPL-2.0 ⚠️) | ⚠️ | app tier |
  | Rich-text prose | ProseMirror or TipTap ⚠️ | ⚠️ | app tier |
  | Scheduler oracle (R5) | Google OR-tools CP-SAT | Apache-2.0 | dev and test only |

---

## ADR-017 Cheap-model builders and the agent harness (Settled 2026-11-27)
Adopts Tactus ADR-020's "Cheap-model builders" (2026-11-27), adapted. Routine engine and schema coding moves to inexpensive models (DeepSeek through OpenRouter, driven from Pi), whose builds land as PRs that the operator merges in batches (revised 2026-11-28; until then, the operator approved each push to `main`). Strong models (Claude) harden specs and review builds, and do the judgment work.
- **Scope** (operator, 2026-11-27; widened 2026-12-19, roadmap D8): cheap builders take any `type:task` or `type:bug` whose behavior an Agent brief's tests can pin down, in the engines, the schema, the converters, the API, the database, and the web client, and only with an Agent brief. Fixture authoring, decisions, research, writing, cloud and credentials, and copying from another repository stay with strong models and the operator; a brief carries any fixture it needs as exact text.
- **The Agent brief.** `.claude/skills/harden-spec` verifies every contract against `main`, makes every decision, writes the acceptance tests to `specs/<n>/` (outside every test glob and `hon check`), proves them red against a stub of the brief's contracts, and appends the brief to the issue with the `agent-brief` label. Briefs come in two tiers (2026-11-28): **Light**, the default (the goal, the files, the canonical functions to call, the signatures the tests import, and acceptance tests run once on `main`; no steps and no fix text), and **Full** (format changes, canonical form, hashing, the quantity grammar, fixtures, licensing), whose tests are also proven against a stub of its contracts. Builders take only what `scripts/agent-queue.ps1 -Briefed` lists. Unattended is the default: `pnpm pi:runs <n> <m> …` builds each issue in a worktree of its own, retries once if the build fails, and pushes a commit that passes `pnpm verify --all` as branch `pi/<n>` with a PR (`.pi/prompts/build.md`; best of three until roadmap D10). `/issue <n>` (`.pi/prompts/issue.md`) pairs on one: plan → build → self-review → push `pi/<n>` and open a PR, stopping only when the brief left something unclear. The operator merges green PRs with `pnpm agent:merge` (`scripts/agent-merge.ts`), which first checks each against its brief (`scripts/review-check.ts`) and holds any that don't match.
- **Who builds** (roadmap D10, D11). `pnpm drive --driver claude --agent claude` builds Agent issues with Claude Code subagents (`.claude/agents/builder.md`, `build-reviewer.md`) and no brief; `--agent pi`, the default, uses Pi as above. `--driver pi` runs the loop in Pi and queues reviews for Claude (`.pi/prompts/drive.md`, `scripts/drive-queue.ts`). `pnpm bakeoff` (`scripts/bakeoff.ts`) compares two models on either harness: both build the same issues, replayed from the commit before each landed, in repositories without the later history, and a third model reviews each pair without knowing which is which. `scripts/builder.ts` runs and judges a build the same way in both.
- **Velocity per dollar** (operator, 2026-11-28). The strong model doesn't build what the cheap one will build again: an Opus reference build plus a DeepSeek build costs more than Opus building alone (hardening #133, #134, #39, and #17 with reference builds cost about $3.60 an issue in Opus, against cents per DeepSeek build; `pnpm claude:usage` and `pnpm pi:usage`). So Opus spends its time on decisions, contracts, tests, and red-teaming, and cheaper models do the reading: a Sonnet agent gathers a brief's facts (`.claude/agents/spec-scout.md`), a Haiku agent lists a build log's stumbles (`.claude/agents/build-log-reader.md`), and scripts do the mechanical checks (`scripts/review-check.ts`). A test bug that reaches the builder comes back as a SPEC QUESTION block, answered by `/fix-spec` (Sonnet), which is cheaper than proving every brief by building it.
- **Golden files** (operator, 2026-11-27): fixtures, `packages/reference-data/`, and existing tests change only where the brief names each one and says why. The Pi guard asks the operator before every such edit, unless the edit's text is exactly a fenced block of the brief, which the operator already approved (`.pi/extensions/guard/brief.ts`; never for the harness, the gates, dependencies, or the format). `pnpm verify` lists every changed golden file first.
- **Harness.** `AGENTS.md` is short and dateless, so the cached prompt prefix stays identical; status lives in `README.md`. Recipes and the domain vocabulary live in `.agents/skills/`. Pi puts only each skill's *description* in the system prompt, and models don't always open the skill itself, so the `/issue` prompt and every brief name the exact skill files to read; never rely on discovery. `pnpm verify` is the single check; the repo is small, so it always runs every check (only formatting is scoped to the changed files). Sessions run in `.devcontainer/`, in the container's own clone.
- **Mechanical gates replace prose where they can:** CI (`.github/workflows/ci.yml`, actions pinned to commit SHAs); ESLint `strictTypeChecked`, with inline disables ignored; Prettier; `scripts/boundaries.test.ts` (ADR-004's folders, license tiers, purity, no switched-off tests); and `scripts/harness.test.ts`. A rule a cheap model keeps getting wrong should become one of these, not more prose.
- **Divergences from Tactus ADR-020:**
  - No CODEOWNERS or PR template: only agent builds go through PRs, and `pnpm agent:merge` checks them against their briefs. The guard's path list is checked against `AGENTS.md` instead (`scripts/harness.test.ts`).
  - ESLint runs from `tooling/eslint` with its own TypeScript 6, because typescript-eslint doesn't support TypeScript 7 yet; `tsc` stays on TypeScript 7. Older code's non-null assertions are grandfathered in `eslint-suppressions.json` (new ones fail); only the operator changes that file.
  - No Docker in the devcontainer; Node 24.
  - **Review cadence** (operator, 2026-11-28, replacing review after every build): the builder has earned more trust (#136–#138 built correctly with no questions), and the gates catch the rules that matter mechanically, so a strong model reviews a sample: a batch of about 10 builds (`agent:merge` counts them since the last review's `Reviewed-through:` trailer), any build that failed or was held, and a red-team of every control a milestone added before it closes (`.claude/skills/review-build`). Findings are filed only when they affect M0 (roadmap D1) or the format; the rest go to one post-M0 hardening issue. The harness is frozen: it changes only for a failed build or a stumble seen in 3 or more builds.

## Hard rules (draft)
- Recipe content is only mutated by creating new Versions; refs move by CAS.
- Version canonicalization and hashing are frozen within a format major version (ADR-013 #2).
- Shared reference IDs (Products, Techniques, EquipmentTypes) are never reused or repurposed. Deprecate them and redirect instead.
- Engines are pure; all I/O goes through adapters.
- Every LLM call is behind the `Llm` adapter, has a schema-validated output, and is logged with token cost against a quota.
- Verbatim third-party prose never leaves a private or household namespace.
- No cross-request cache without namespace and viewer in the key (inherited from Tactus ADR-006).

## Open items (in phase order)
Tracked in the [Honest Onions Project](https://github.com/users/richard-berg/projects/2):
1. Evaluate parser-assisted refinement on the reviewed gold set ([#162](https://github.com/richard-berg/honest-onions/issues/162)) following the [R3 conversion spike](research/conversion-spike.md) ([#49](https://github.com/richard-berg/honest-onions/issues/49)).
2. Golden fixtures and schema v0, R4 ([#1](https://github.com/richard-berg/honest-onions/issues/1)); format spec and conformance ([#14](https://github.com/richard-berg/honest-onions/issues/14)).
3. Prototype engines: scale and schedule, R5 ([#22](https://github.com/richard-berg/honest-onions/issues/22)).
4. Sync spike for mutable household state, R6, deferred until before v1.0 offline ([#105](https://github.com/richard-berg/honest-onions/issues/105)).
5. Legal consult, G2 ([#88](https://github.com/richard-berg/honest-onions/issues/88), [#89](https://github.com/richard-berg/honest-onions/issues/89)); licensing mechanics, G3 ([#77](https://github.com/richard-berg/honest-onions/issues/77), [#78](https://github.com/richard-berg/honest-onions/issues/78)).
6. Choosing an SSR framework for the commons, later ([#113](https://github.com/richard-berg/honest-onions/issues/113)).
