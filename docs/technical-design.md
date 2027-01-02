# Honest Onions — technical design

For developers looking up architecture and implementation constraints.

Each architecture decision record (ADR) describes the target design. Decisions apply until the operator reopens them.
**Open** marks proposals and unresolved questions.
See the [decision log](decision-log.md#architecture-reviews) for rationale and the [roadmap](roadmap.md#phases) for release scope.

Prices and limits are estimates. Verify them before relying on them.

## Guiding constraints
- One operator runs [M0, the household release](roadmap.md#phases), alongside Tactus. See the [working mode](operator-guide.md#working-mode).
- **Optimize for AI fluency and verifiability:**
  - strict types;
  - schema-first contracts;
  - **pure, deterministic engines** with golden tests.
- **AGPL self-hosting.** Every vendor (LLM, OCR, storage, email) sits behind an adapter with an open default.
- **The free host's costs** scale with media, LLM tokens, and the commons' public read traffic.
- M0 serves one household online. Native apps add offline access. The public commons follows.

---

## ADR-001 Inherit Tactus defaults
- **Default to the Tactus ADRs (`docs/technical-design.md` in the Tactus repository).** Diverge only with a reason recorded here.
- **The defaults:**
  - TypeScript strict everywhere, including production imports ([ADR-006](#adr-006-import-and-conversion-pipeline));
  - a pnpm and Turborepo monorepo on GitHub;
  - Hono with zod-openapi, API-first;
  - Postgres with Drizzle;
  - graphile-worker;
  - Better Auth;
  - Expo for native;
  - OpenTofu.
- **Known divergences:** listed in ADR-004, ADR-005, ADR-010, ADR-011 and ADR-013 (public packages under non-AGPL licenses).
  - Tactus is an org-tenant SaaS (`org_id` leads every key). Honest Onions instead has **namespaces** (user, household, org, canonical) plus a **public commons**.
  - Treat a household namespace like a Tactus tenant: RLS plus app checks. Commons reads are public.
  - `namespace_id` is a UUID. `hon_app` is subject to row-level security and enqueues jobs only through `hon_enqueue_job()`. `hon_migrator` owns the schema and runs the worker.
  - Tests use `embedded-postgres` (MIT, development only). Each file gets a server and each test gets a database cloned from a migrated template. Turborepo runs builds.

## ADR-002 Canonical format: our own JSON format with an MIT schema
- The format models Products, Implementations, choices, hold windows and Versions. Converters handle interchange with other representations.
- **Package:** `packages/recipe-schema`. It holds Zod schemas → a published JSON Schema → generated types, plus canonicalization and hashing (ADR-004).
- **Licenses.** The [specification text](spec/recipe-graph-2.md) uses CC BY 4.0. The schema and conformance data use MIT.
- **Serialization.** Use JSON for every recipe. Follow the [canonical form](spec/recipe-graph-2.md#17-canonical-form-and-content-ids) for normalization, defaults, set ordering and hashing. Preserve authored order for ordered arrays.
  - Hash Implementations and Versions with the format major (`recipe-graph/2`). Verify canonical bytes and digests against the [conformance vectors](../conformance/canonical/).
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

## ADR-003 Versioning: content-addressed objects in our own DB; GitHub as a mirror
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

## ADR-004 Engines are pure TS, in one package per license
- **Packages (one per license tier, ADR-008):**
  - `packages/recipe-schema` (MIT): Zod schemas, JSON Schema, generated types, **canonicalization and hashing** (anyone computing a content address needs it, so it must not sit in the MPL tier);
  - `packages/converters` (MIT): schema.org, Cooklang, Paprika, RecipeSage, r-FG;
  - `packages/reference-data` (CC0) supplies equipment, stations, storage conditions and sample kitchens as JSON. Its schemas live in `recipe-schema`. Only the CLI and tests load these files in the engines package. Callers pass data to the engines. **Open** — The allergen vocabulary may join the shared data.
  - `packages/engines` (MPL-2.0), with one folder per engine, each a subpath export (`@…/engines/schedule`):
    - `core`: graph model, validation, invariants, interface diff, semantic diff and merge;
    - `scale`: the demand-driven scaling solver;
    - `schedule`: resource-constrained list scheduling, working backward from the deadline, with live replanning;
    - `lint`: maturity levels and refactor suggestions;
    - `render`: graph → flat printable recipe, focus-mode steps, mise-en-place grouping.
- [Boundary tests](../scripts/boundaries.test.ts) enforce purity, licenses and imports. `core` has no engine dependencies. `scale`, `schedule` and `lint` import only `core` within the engines. `render` may import `core` and `scale`.
- The MIT schema owns units, the quantity grammar, kitchen rounding and `convertQuantity()`. The engine supplies Product facts through `conversionsOf()`. Sort strings with `compareCodeUnits()` for deterministic results across locales.
- Engine exports remain `@experimental` until v1.0. The engines share a license and release cadence.
- **Rules:**
  - no I/O in engines;
  - deterministic;
  - golden tests and property-based tests (fast-check).
- **Why:** offline-first needs them on the device, and pure engines are the best target for unsupervised AI agents.
- The [golden recipe fixtures](../fixtures/recipes/) are hand-written examples of difficult cases.

## ADR-005 Two sync models

1. **Recipes and history:**
   - Use [fetch and push](sync-protocol.md) to exchange immutable objects. Negotiate missing objects first. Move refs with compare-and-swap.
   - Edit recipes on branches. There is no live co-editing.
   - On a concurrent offline ref move, the client creates a branch for the user to merge.
2. **Mutable household state** (grocery list, pantry, meal plan, Cook progress later):
   - Devices need near-real-time updates. Merge concurrent edits by field.
   - Use [server-ordered field updates](research/household-sync.md). Each device queues changes by field. Postgres serializes writes per household and applies each operation ID once. The last new write received for a field wins. Deletion takes precedence over edits to that row.
   - The AGPL implementation can run with the existing API and Postgres. It needs neither a replication subscriber nor a separate sync service. Keep M0 online-only. Revisit stale writes, deletes, duplicate items and durable client storage before shipping offline support.
- **Storage:**
  - The Expo apps use SQLite through `expo-sqlite` for offline storage in v1.0.
  - **Open** — Reconsider an offline web app after v1.0. The browser storage target is SQLite-WASM on OPFS.
  - Postgres holds M0 household state. The [grocery API](research/household-sync.md#grocery-storage-104) uses the household sync table and clock. The web client refetches the list.

## ADR-006 Import and conversion pipeline
- Production imports run in TypeScript. Keep Python out of the production pipeline and avoid a new in-house parser port.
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
- **Open** — The [conversion evaluation](https://github.com/richard-berg/honest-onions/issues/162) compares refinement with and without ingredient lines parsed by [ingredient-parser-typescript](https://github.com/vnekhai-personal/ingredient-parser-typescript). This port of [ingredient-parser](https://github.com/strangetom/ingredient-parser) is for evaluation only.
  - Use current LLM refinement as the baseline on the reviewed gold set. Repeat it on the same recipes, adding only the parser's suggestions for quantity, unit, preparation and measurement order (before or after preparation).
  - In both runs, let the model use the whole recipe and retain source-span provenance. Flag meaningful disagreements between the parser and the model for review against the original line.
  - Adopt the dependency only if it demonstrably improves refinement on the reviewed gold set. If results are inconclusive, keep the current path.
  - Before adoption, verify the candidate release, model provenance and redistribution terms for the code, model and bundled data. Apply [ADR-016](#adr-016-one-way-borrowing-policy) to every shipped asset.
  - Prefer contributing maintenance fixes upstream. Get separate approval before publishing patches or spending funds.
- **Cost:**
  - order of $0.001–0.01 per recipe with a small model;
  - charge the user's quota. Patrons have higher quotas.
- **Self-host:** an LLM adapter with an OpenAI-compatible default, so an open-weight model can be pointed at it.

## ADR-007 Crawl index (Open)

[Planning and offline tests](https://github.com/honest-onions/honest-onions/issues/114) can proceed independently of the [legal consultation](#open-items-in-phase-order).
A live crawl requires a separate decision.

- **Crawler:**
  - polite: robots.txt, per-host rate limits, an honest UA with a contact URL, and an opt-out registry;
  - stores only facts and pointers (see the domain model's crawl index section);
  - no instruction prose and no images.
- **Search:** Postgres full-text search first, as in Tactus ADR-008, which leaves room to move to a dedicated search engine later.
- **Scope:** start small, with the sites the operator's family actually imports from.

## ADR-008 Licensing mechanics
- **App and server code** uses AGPL-3.0-only. See the [directory license map](../README.md#license) for reusable packages and data.
- **Schema and SDK:** MIT.
- **Commons data:** CC0 (recipes and reference data). The Technique lexicon is CC BY 4.0.
- The [data contributor terms](legal/data-contributor-terms.md) are inactive. They specify a CC0 dedication on publication and let the operator relicense contributions under any other free and open license.
- The [AGPL §7 permission](../LICENSE.app-store) for app-store distribution is in force. See the [rationale](legal/app-store-permission.md).
- The [individual contributor license agreement](legal/cla.md) is active. [CLA assistant](../CONTRIBUTING.md#signing-the-individual-cla) checks pull requests to `main`. The agreement keeps relicensing or sale possible.
- **Licenses for the public interfaces in ADR-013**

  | Surface | License | Why |
  |---|---|---|
  | Specification text | CC BY 4.0 | Credit the authors of the written specification |
  | JSON Schema, conformance fixtures | MIT | Maximum adoption; this is how the format becomes the standard |
  | Converters (schema.org, Cooklang, Paprika, RecipeSage, r-FG) | MIT | Other apps adopt our format through these |
  | Engines (`packages/engines`: `core`, `scale`, `schedule`, `lint`, `render`) | **MPL-2.0** | File-level copyleft lets other applications embed the engines while keeping engine improvements open |
  | Product registry, conversion facts, Equipment types | **CC0** | Maximum adoption; data can flow both ways with Wikidata (CC0 only). Facts carry little copyright anyway |
  | Technique lexicon | CC BY 4.0 | Credit academic collaborators |
  | Public recipe commons | **CC0** | Show attribution through provenance as a platform norm |
  | Linked datasets from sources that require attribution or share-alike (Open Food Facts: ODbL; CIQUAL: Etalab) | The source's license, kept separate | Joined to Products by ID, never merged into the CC0 layers (ADR-011) |
  | App, API server, sync server | AGPL-3.0-only | Lichess model |

- **Precedent:** RecipeSage uses a CLA plus a separate commercial license (see ADR-014). Its "AGPL for non-commercial use only" wording conflicts with AGPL's own terms; avoid that ambiguity.

## ADR-009 Media
- **Storage:** R2-style object storage with presigned direct upload and download, as in Tactus.
- **Images:** server-side resizing; per-household quotas.
- **Licensing of published media (photos and video links)**
  - each file carries its own license, author, and source in its metadata;
  - **CC0 by default** for the user's own uploads on publish;
  - third-party CC BY or CC BY-SA files (e.g. Wikimedia Commons) are allowed, with attribution shown next to the media;
  - NC, ND, and unlicensed media are never published.
- **Video per step:** deferred to v1.x.
  - If kept: links to external hosts (YouTube or the user's own) rather than our own storage.
  - Hosted video only for patrons.

## ADR-010 Public commons web: SSR (Open)
- **Divergence from Tactus's SPA:**
  - Public recipe pages need server rendering, structured data (schema.org), and edge caching for SEO.
  - SEO is how recipe sites acquire users.
- The household app can stay an SPA/PWA.
- **Open** — Select a framework for [public pages](https://github.com/richard-berg/honest-onions/issues/113). Candidates include React Router framework mode, Next and Astro islands.

## ADR-011 Nutrition and food data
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
    - Under the [reviewed terms](decision-log.md#architecture-reviews), the database is ODbL, individual contents are DbCL, and images are CC BY-SA 3.0. Attribution must link to OFF or the product page.
    - **Open** — Does ODbL §4.5 allow a [Collective Database](legal-posture.md#6-open-food-facts-next-to-cc0-data) without extending share-alike to our CC0 data?
- **Exposure:** in the data model from L1. The UI follows the [release scope](roadmap.md#phases).

## ADR-012 Telemetry privacy
- Timing samples are opt-in and private to the household by default.
- Anything aggregated into the commons is anonymized and thresholded (k-anonymity on implementation × node).
- No third-party analytics SDKs in the apps.

## ADR-013 Public surfaces and extension points, early
**Distribution.** Maintain each reusable component in its own directory in this public workspace. Keep format versions independent of app releases. The app uses the same package exports as other consumers. ADR-015 defines the release requirements.

**Principle:** publish early anything other projects would need to depend on, especially anything whose **identifiers or encodings become impossible to change later**. Our own apps consume exactly the same surfaces (API-first, as in Tactus ADR-003).

| # | Surface | Hard to change because… | When |
|---|---|---|---|
| 1 | **Format specification** with its own semantic version, JSON Schema and [conformance suite](../conformance/README.md) | Other tools and papers encode against it | [recipe-graph 2.0 prerelease](spec/recipe-graph-2.md) |
| 2 | **Canonicalization and hashing** of Versions | Changing it breaks every content address, lock, and mirror | The [version policy](spec/recipe-graph-2.md#20-version-policy) freezes them per format major version from the first public release |
| 3 | **Stable IDs for shared reference data:** Products, Techniques, EquipmentTypes. [Never-reused opaque IDs](spec/reference-ids.md) have permanent IRIs. The ID and prior slugs redirect with HTTP 301 to the current canonical slug. | External datasets, the lexicon co-authors, and other apps will link to them | Product registry and Technique lexicon |
| 4 | **Converters** (import and export): schema.org, Cooklang, Paprika, RecipeSage JSON-LD, r-FG flow graphs | They are the on-ramp for other apps and for academic evaluation | Conversion and format work |
| 5 | **Object sync protocol** (have/want of objects plus CAS on refs; ADR-005) as a documented API | CLIs, an Obsidian plugin, the GitHub mirror, and self-hosted instances all speak it; it also makes later federation cheap | M0 |
| 6 | **Engine APIs** (`scale`, `schedule`, `lint`, `render`) | Third parties embed them | Available as [subpath exports](../packages/engines/package.json) marked `@experimental` until v1.0 |
| 7 | **Lint-rule plugin interface:** pure functions over the AST that return suggestions or patches (ESLint-style) | Community refactoring rules are the long tail of maturity work | After the scheduler |
| 8 | **Importer interface:** declarative site extractors (data, not code) plus a sandboxed escape hatch | Untrusted community code must never run in-process on the server | M0 |
| 9 | **Timing-telemetry export schema:** anonymized and keyed by stable node IDs | Research partners (NAIST) need a stable shape | v1.0 |

- **Not extension points (yet):** UI plugins, scheduler-strategy plugins, appliance integrations. They're expensive to stabilize and nobody is asking.
- **Open** — The object sync protocol allows future federation through ActivityPub or direct object exchange.

## ADR-014 No code-level coupling with RecipeSage; interoperate through data
Do not vendor, fork or share code with RecipeSage. Do not contribute upstream.
The [architecture review](decision-log.md#recipesage-integration) explains the licensing, contribution and engineering constraints.

- **Interoperate through data:**
  - a RecipeSage export importer (JSON-LD);
  - a schema.org export from us;
  - optional MPL-2.0 engines and MIT converters they could choose to adopt.
- **Talk to the maintainer** about hosting and donation economics through [outreach](https://github.com/richard-berg/honest-onions/issues/85).
- Revisit this decision only under the [strategy review criteria](decision-log.md) for reuse, interoperability and licensing.

## ADR-015 Harvestable by design
**Risk:** the most common outcome for a solo DIY project is abandonware, with none of its ideas reaching the wider ecosystem.

**Mitigation:** every phase leaves behind something useful on its own.
- **One public repository.** Keep the vendor-neutral recipe-graph format, schema, conformance cases, converters, engines and data in separate directories alongside the app. See the [license map](../README.md#license).
  - CI runs [workspace import and dependency checks](../scripts/boundaries.test.ts) and [license map checks](../scripts/license-map.test.ts). It checks local license texts against reviewed copies and compares the root README with the workspace manifests.
  - Keep dependencies one-way. App code can use the reusable packages. Keep app code out of those packages, and engine code out of MIT packages. Review the complete dependency tree and generated files before release.
  - Each directory must carry the applicable license and retain third-party notices. The root README, package metadata and shipped files must agree. Keep the CC BY specification text separate from the MIT schema and conformance data.
  - Before publishing, inspect the actual archive against an explicit file list. Verify its notices and dependencies and test it in isolation. Exclude private recipes, development fixtures and app code. Block release on any discrepancy. Contributor terms require separate approval.
- **A design essay** after the format work: "Recipes as code: Products, Implementations, and versioned recipe graphs." The ideas survive even if the code doesn't.
- Keep the Tactus and Honest Onions workspaces independent. They share no packages.
- **Sunset protocol** written up front ([product-requirements](product-requirements.md#sunset-protocol)).
- **Ordering rule:** when there's a choice, build the harvestable piece (format, lexicon, engine, converter) before the app-only piece.

## ADR-016 One-way borrowing policy
**Principle:** start from prior art wherever the license allows.
- Borrow one way: no need to send changes upstream, no need to coordinate, no meetings across time zones.
- Credit everything we borrow.
- Where we borrow decides what we can publish. A borrowed file inherits its license, so the license **tier** of the destination package limits what it may take in.

| Destination | May borrow from | Never |
|---|---|---|
| MIT packages (schema, conformance cases, converters) | MIT, BSD, ISC, Apache-2.0 (keep NOTICE), CC0, public domain | Any copyleft |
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
  | Ingredient-line parsing | `ingredient-parser-typescript` (port of `ingredient-parser`) | Python code MIT ✅. Port, model and training data ⚠️ | Evaluation only ([conversion evaluation](https://github.com/richard-berg/honest-onions/issues/162)) |
  | Cooklang interop | the official Cooklang parser ⚠️ | ⚠️ | converters |
  | Paprika and other app importers | Mealie importers; Tandoor for ideas only | Mealie: AGPL-3.0 ✅. Tandoor: AGPL-3.0 **plus the Commons Clause** ✅, a restriction our AGPL tier can't carry | app tier, separable module; copy no Tandoor code (**Open**) |
  | Product registry seed | Wikidata food items | CC0 ✅ | reference data |
  | Conversion facts, nutrition | USDA FoodData Central | public domain ✅ | reference data |
  | Food and process ontology for Product classification | FoodOn ⚠️ | ⚠️ | lexicon if CC BY; ideas only for CC0 reference data |
  | Ingredient taxonomy | Open Food Facts taxonomies ⚠️ | ODbL / ⚠️ | ideas only, or a linked dataset |
  | Branded product nutrition | Open Food Facts products | ODbL (DB) / DbCL (items) ✅ | linked ODbL dataset (ADR-011) |
  | Non-US generic nutrition | CIQUAL ⚠️ | Etalab Open Licence 2.0 ⚠️ | linked dataset, v1.x+ (ADR-011) |
  | Synonyms and multilingual names | Wiktionary, ConceptNet | CC BY-SA ✅ | ideas only; use Wikidata labels (CC0) instead |
  | Seed recipes | Wikibooks Cookbook | CC BY-SA 4.0 ✅ | never in the commons or fixtures; private import only |
  | Technique lexicon seed | flow-graph Ac verbs; UQAC vocabulary ⚠️ | ideas / ⚠️ | lexicon |
  | Graph view and layout | React Flow ⚠️, dagre ⚠️, ELK.js (EPL-2.0 ⚠️) | ⚠️ | app tier |
  | Rich-text prose | ProseMirror or TipTap ⚠️ | ⚠️ | app tier |
  | Scheduler oracle | Google OR-tools CP-SAT | Apache-2.0 | dev and test only |

---

See the [working mode](operator-guide.md#working-mode) for delivery and review. CI enforces architecture and license boundaries, deterministic engines, test coverage rules and pinned workflow actions.

## Hard rules (Open)
- Recipe content is only mutated by creating new Versions; refs move by CAS.
- Version canonicalization and hashing are frozen within a format major version from first public release (ADR-013, canonicalization and hashing).
- Shared reference IDs (Products, Techniques, EquipmentTypes) are never reused or repurposed. Deprecate them and redirect instead.
- Engines are pure; all I/O goes through adapters.
- Every LLM call is behind the `Llm` adapter, has a schema-validated output, and is logged with token cost against a quota.
- Verbatim third-party prose never leaves a private or household namespace.
- No cross-request cache without namespace and viewer in the key (inherited from Tactus ADR-006).

## Open items (in phase order)

The [project](https://github.com/users/richard-berg/projects/2) tracks this work by phase.
[Independent work can proceed across phases](decision-log.md).

1. **Recipe conversion.** The [private set of 20 Paprika recipes](../CONTRIBUTING.md#reviewing-the-private-gold-set) needs [operator review and acceptance](https://github.com/honest-onions/honest-onions/issues/160).
   After acceptance, [compare conversion models](https://github.com/honest-onions/honest-onions/issues/162) on the same recipes with and without parser suggestions.
   Get separate operator approval before sending private text to a provider or spending money. The operator chooses the default model.
2. **Offline groceries.** The [grocery API](research/household-sync.md#grocery-storage-104) uses the household sync table. The web client stays online-only.
   The [mobile tests](../apps/mobile/README.md#offline-grocery-tests) use SQLite under Node.
   Before [releasing offline support](https://github.com/honest-onions/honest-onions/issues/104), authenticate device writes and keep Product IDs and recipe sources under server control.
   [Check recovery and conflicts](research/household-sync.md#before-shipping-offline-support) on native devices.
3. **Public commons.** Use the [offline previews](domain-model.md#maturity-levels) to decide which recipes qualify for publication and [choose a framework for server-rendered pages](https://github.com/honest-onions/honest-onions/issues/113).
   Confirm consent, content rights and attribution before enabling public posts.

**Independent follow-up.** Once reviewers can try the app and explore a consumer-ready website, the operator updates the [legal brief](legal-posture.md) and [seeks legal advice](https://github.com/honest-onions/honest-onions/issues/89).
