# R4a: schema adoption and serialization review (2026-10-11)

**Question:** before drafting more fixtures, should Honest Onions adopt an existing recipe representation (wholesale, or as a profile plus extensions), and which serializations should it use?

**Method:**
- I checked primary sources on 2026-10-11. ✅ = verified at the linked URL; ⚠️ = unverified or secondary.
- Candidates are scored 2/1/0 (explicit/implicit/missing) on 17 features taken from the two draft fixtures (`fixtures/recipes/whipped-cream.yaml`, `carbonara.yaml`). The draft fixtures serve as requirements probes.
- This is our own rubric, in the spirit of Kumbhakern et al.'s 29-item rubric. Their rubric text is CC BY-NC-ND, so it is cited, not copied. Their 29 items aren't published either (see *The 29-item rubric* below), so this 17-feature table is the one we can score ourselves on.
- **Done later:** the FODA feature diagram from R4, and a look at CWL and PDDL for ideas, are in [feature-diagram.md](feature-diagram.md) ([#12](https://github.com/richard-berg/honest-onions/issues/12)).

## TL;DR
1. **Adopt nothing wholesale.**
   - The most expressive candidate, Ashoka's Action-Graph DSL (20/34), has **no machine-readable spec and no code**, and its paper is CC BY-NC-ND.
   - The best-maintained candidate, Cooklang (MIT, active), is linear text with no graph edges, vessels, endpoints, or choices.
   - **No candidate models abstract Products with interchangeable Implementations, choices, remainder or "as needed" edges, attention class, hold windows, or content-addressed versions.**
2. **Profile-plus-extend doesn't fit either.**
   - Building on Cooklang would mean replacing its core semantics (steps as paragraphs, references by file path) rather than extending them.
   - r-FG and MILK are annotation schemes over source text, not authoring or execution formats.
3. **Build our own format, with explicit mappings:**
   - converters to and from Cooklang and schema.org;
   - import-only from r-FG, for evaluation;
   - Action-Graph concepts mapped in the spec, with an offer to co-develop the spec with Ashoka (R11);
   - MILK primitives borrowed as ideas.
4. **Serialization:**
   - **Canonical form:** keep JCS (RFC 8785), with stricter rules: NFC strings, no non-integer numbers, quantities as grammar strings (consistent with the Q5 answer).
   - **IDs:** `sha-256:<hex>`, using RFC 6920 algorithm names, with defined conversions to `ni:` URIs and CIDs. **Don't adopt IPLD:** DAG-JSON ≠ JCS, and the multihash Internet-Draft has expired.
   - **JSON-LD:** publish a JSON-LD context as a *projection*, never hashed.
   - **Authoring:** keep YAML 1.2 under a restricted profile; KDL v2 is the runner-up.
   - **Units and quantities:** our own quantity grammar, plus a CC0 unit lexicon mapped to UCUM and QUDT codes.

## 1. Recipe representations

| Candidate | Purpose | Machine-readable spec | Code | License | Score /34 |
|---|---|---|---|---|---|
| **Kyoto/Tokyo flow graph (r-FG)**, LREC 2014/2020 ✅ | NLP annotation of recipe text | File format plus tag tables; [yamakata/recipe_dataset](https://github.com/yamakata/recipe_dataset), last push 2020-03 | Third-party parsers only | Data: none stated (lab asks for email); paper CC BY-NC; text is Allrecipes' | 11 |
| **Ashoka Action-Graph DSL**, [arXiv 2509.04159](https://arxiv.org/html/2509.04159v1) ✅ | Execution-oriented DSL compiling to a DAG | **Prose only** | **None found** | **CC BY-NC-ND 4.0** | 20 |
| **MILK / SOUR CREAM**, [Tasse & Smith 2008](https://homes.cs.washington.edu/~nasmith/papers/tasse+smith.tr08.pdf) ✅ | First-order meaning representation for semantic parsing | Typed signatures in a tech report | None found | None stated | 14 |
| **Corel**, [Roorda 2021](https://fse.studenttheses.ub.rug.nl/25731/) ✅ | Authoring DSL (Rascal) | Grammar listings in the thesis | No repo | None stated | 5 ⚠️ |
| **Peterson 2025** ⚠️ | DAG JSON for comparing recipes | Not public | Not public | ⚠️ | 4 ⚠️ |
| **Bagler grammar**, [arXiv 2211.09059](https://arxiv.org/abs/2211.09059) ✅ | Descriptive phrase-structure grammar | Paper | None | arXiv non-exclusive | 4 |
| **Cooklang** + cooklang-rs extensions ✅ | Plain-text authoring markup | [EBNF + tests](https://github.com/cooklang/spec), active | MIT parsers, CLI, apps | MIT | 11 |
| **schema.org/Recipe** v30.1 ✅ | Web markup for SEO and interchange | RDFS / JSON-LD | Ubiquitous | CC BY-SA 3.0 | 7 |
| **RecipeMD** v2.4.0 ✅ | Markdown recipes | Spec + JSON Schema | Python reference | LGPL-3.0 | 3 |
| **Honest Onions `recipe-graph/0.1`** ✅ (self-scored 2026-12-21) | Versioned, composable, typed recipe DAGs | [Normative spec](../spec/recipe-graph-0.1.md) + JSON Schema + [conformance suite](../../conformance/README.md) | TypeScript schema and engines | MIT schema, MPL-2.0 engines | 33 |
| **UQAC action graphs** (2026) ⚠️ | Gesture-transition graphs for activity recognition | ⚠️ | ⚠️ | Paper CC BY-NC | 1 |

**Per-feature scores** (2 explicit, 1 implicit, 0 missing).

Column key: Q quantities+units · Sc scaling · Eq equipment · Ve vessel/transfer · Ti time model · En endpoints · Ho hold/make-ahead · MO multi-output · Sp split/partial edges · Ct control edges · In interjections · Ch choices · Op optional · Co composition/reuse · Vr versioning · Pv provenance · ID stable IDs.

| Candidate | Q | Sc | Eq | Ve | Ti | En | Ho | MO | Sp | Ct | In | Ch | Op | Co | Vr | Pv | ID |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| r-FG | 1 | 0 | 2 | 1 | 1 | 1 | 0 | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 1 |
| Action-Graph | 2 | 0 | 2 | 2 | 2 | 2 | 1 | 1 | 0 | 2 | 2 | 0 | 0 | 2 | 1 | 0 | 1 |
| MILK | 1 | 0 | 2 | 2 | 1 | 2 | 1 | 2 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 1 |
| Cooklang | 2 | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 2 | 2 | 0 | 1 | 0 |
| schema.org | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 1 | 1 |
| **Honest Onions 0.1** | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 1 |

**Read the last row with care** ([#11](https://github.com/richard-berg/honest-onions/issues/11)):

- We scored ourselves, on a rubric we wrote from our own requirements, so it favors us by construction.
- It scores what the **format** can record, not what an engine does with it yet (make-ahead scheduling and vessel cleaning are [#30](https://github.com/richard-berg/honest-onions/issues/30) and [#27](https://github.com/richard-berg/honest-onions/issues/27)).

### Evidence for the Honest Onions row

Fixture paths are `file › implementation › node or field` under `fixtures/recipes/`.

| Feature | Score | Notation | Evidence |
|---|---|---|---|
| Quantities and units | 2 | Canonical quantity strings, exact rationals, conversion facts | `buttermilk` › product `buttermilk` › `conversions` |
| Scaling | 2 | `params` (scale, quantity, state), rates, `step`, `applies`, duration tables | `jollof` › `jollof-spice-mix` › `params.batch`; `marinade` › `chili-con-carne-batched` › `sear_beef.time.duration` |
| Equipment | 2 | Named slots with type, count, attributes, alternatives | `whipped-cream` › `whipped-cream-electric-mixer` › `equipment.mixer` |
| Vessel and transfer | 2 | `vessel` on outputs, the `transfer` Technique, `discard` with `frees` | `marinade` › `thai-flank-steak-herb-salad` › `discard_marinade`; `buttermilk` › `cornbread-brown-butter` › `fill` |
| Time model | 2 | Attention class (with polling), duration ranges and approximations, actor | `baking` › `devils-food-cake-bravetart` › `melt.time` |
| Endpoints | 2 | `sensory`, `measurable`, `overshoot`, `undershoot` | `complex` › `fries-thin-cut-sous-vide` › `heat_oil.time.endpoint` |
| Hold and make-ahead | 2 | `storage` per condition with `max` and `enter`/`exit` steps; a `use`'s `hold` | `pie-dough` › `pie-dough-old-fashioned` › `outputs.out.storage`; `whipped-cream` › `chocolate-pots-de-creme` › `cream.hold` |
| Multi-output | 2 | Named `out` ports, `node.port` references | `buttermilk` › `pancakes-light-fluffy` › `separate` |
| Split and partial edges | 2 | Edge `qty`, `remainder`, `as_needed` | `buttermilk` › `biscuits-flaky-buttermilk` › `melt` |
| Control edges | 2 | `after`, `start-when`, `finish-together` | `jollof` › `jollof-chicken-thighs` › `roast_chicken.control` |
| Interjections | 2 | An `in` item's `interject`: `before` the end, `at`, or `every` | `pasta` › `spaghetti-carbonara-bacon` › `brown_bacon` (the only fixture use; `at` and `every` are covered by `packages/engines/test/interjections.test.ts`) |
| Choices | 2 | `choice` nodes with a default; a parent's `choose` | `jollof` › `jollof-chicken-thighs` › `chile`; `menu` › `menu-fall-dinner` › `soup.choose` |
| Optional | 2 | `optional` on any node | `baking` › `devils-food-cake-bravetart` › `crumbs` |
| Composition and reuse | 2 | `use` of an abstract Product, `select` pin, `bind` | `buttermilk` › `pancakes-light-fluffy` › `mix` |
| Versioning | 2 | Immutable content-addressed Versions with parents and a Lock; Refs | `packages/recipe-schema/test/version.test.ts` (no recipe fixture has a history; lineage waits for 0.2, [#327](https://github.com/richard-berg/honest-onions/issues/327)) |
| Provenance | 2 | `provenance` on recipes, nodes, facts: source spans, what we authored or inferred | every fixture |
| Stable IDs | 1 | Node ids are stable keys and Versions are content-addressed, but Product and Technique ids are still renameable slugs | [#59](https://github.com/richard-berg/honest-onions/issues/59) |

No feature scores 0, so there is no new gap to file. The one point lost is [#59](https://github.com/richard-berg/honest-onions/issues/59).

### The 29-item rubric

The paper ([arXiv 2509.04159v1](https://arxiv.org/abs/2509.04159), read 2026-12-21 ✅) publishes only the **totals**: the count of items each system covers explicitly, implicitly, or not at all, out of 58 points. Action-Graph scores 42 (72.4%), MILK 27 (46.6%), Bagler 25 (43.1%), and Corel 18 (31.0%). It names five groups of items (entities and metadata, actions, time and temperature, graph and control, validation and tooling) but doesn't list the items or each system's score on them. So **we can't score ourselves on it**, and a list of our own wouldn't be comparable with those percentages. Asking the authors for the checklist belongs in the outreach email ([#81](https://github.com/richard-berg/honest-onions/issues/81)).

It does name four behaviors it probes. Unscored, since the paper doesn't score them one by one:

| Behavior (paraphrased) | What we record |
|---|---|
| Keeping food warm through its surroundings | A storage condition such as `warm water bath`, or a `use`'s `hold` |
| Reusing a pan, including what stays behind in it | Residue as an output port, `discard` with `frees`, `vessel` on outputs. Geometry (tilting a pan) isn't modeled: deliberately out of scope |
| Ending a step on an observed outcome | Typed endpoints |
| Adding food partway through a step | `interject` |

### Notes per candidate
- **r-FG:**
  - Node IDs are word positions, so they change on any edit.
  - Quantities, durations, and states are raw text spans.
  - It remains the **evaluation baseline** (R3), and its edge labels already shaped our control edges (`V-tm`).
  - Newer work builds on it:
    - Visual Recipe Flow ([MIT annotations](https://github.com/kskshr/Visual-Recipe-Flow), 2022);
    - a Chinese r-FG (2026, no license).
- **Action-Graph:**
  - Strengths:
    - Process/Transfer;
    - unnamed intermediates (PPCs);
    - environment lineage (pan occupancy);
    - breaking and repeating interjections;
    - outcome-based termination.
  - Gaps the authors admit: partial or proportional transfers, residue, and transfer mode are underspecified.
  - Single final output is an axiom.
  - No scaling, choice, or optional.
  - A sub-recipe is a concrete recipe, not an abstract Product.
  - **We already borrow its ideas.** Co-developing a spec is the R11 offer.
- **MILK:**
  - Primitives worth borrowing as ideas:
    - `separate(in, out1, out2)` (multi-output);
    - `set(tool, setting)` (equipment state);
    - `leave(ing)` (passive op);
    - `chefcheck(ing, condition)` (sensory endpoint).
  - Strictly sequential; unmaintained.
- **Cooklang:**
  - Active (cooklang-rs pushed 2026-10-03), MIT.
  - Has accepted proposals for:
    - sections;
    - recipe references (`@./sauces/Hollandaise{150%g}`);
    - optional (`@?`);
    - fixed scaling `{=…}`.
  - cooklang-rs extensions add:
    - step-output references (`@&(~1)dough{}`);
    - ranges.
  - A yield-based reference-scaling proposal is awaiting review.
  - No DAG or multi-output proposals found ⚠️ (some proposals and Discussions not checked).
  - **Our Cooklang converter should target these features**, and our R12 proposal should build on its step-output references.
- **FoodOn** ([CC BY 4.0](https://github.com/FoodOntology/foodon), active) isn't a recipe format. It's a source of ingredient IDs for the CC BY lexicon tier, and of ideas only for the CC0 reference data (ADR-016).

## 2. Content addressing

| | **A. JCS + SHA-256 + own prefix** | B. JCS bytes as CIDv1 | C. IPLD DAG-JSON + CID | D. DAG-CBOR + CID |
|---|---|---|---|---|
| Effort for Python/Swift/Kotlin implementers | **Lowest** | Adds varint and multibase; Swift/Kotlin libraries thin ⚠️ | DAG-JSON codec plus reserved `/` key | Strict deterministic CBOR; libraries vary |
| Readability | JSON; `sha-256:9f86…` truncates like git | JSON; IDs share a constant `bagaaiera` prefix | JSON with `{"/":…}` links | Binary |
| Standard stability | RFC 8785 (frozen) + FIPS 180-4 + RFC 6920 (standards track) | Multihash I-D **expired** 2024 ✅; CID spec governed by IPFS IPIPs; `json-jcs` codec still **draft** ✅ | "Descriptive – Final", governed by the ecosystem | "Descriptive – Draft" |
| Hash-stability risk | Low with the rules below | Same as A, plus the choice of codec | int vs float, sorted by UTF-8 bytes; **DAG-JSON ≠ JCS** ✅ | JS int/float ambiguity; lenient decoders ✅ |

**Recommendation: A, with conversions defined.**
- The ID is `sha-256:<64 lowercase hex>`, using algorithm names from the RFC 6920 IANA registry. Like SWHID (ISO/IEC 18670:2025 ✅), the algorithm is part of the ID; git learned this the hard way ✅.
- Conversions to `ni:///sha-256;<b64url>` and to a CIDv1 are defined but non-normative. Freeze the CID codec once `json-jcs` (0xb601) is marked permanent.
- **Canonicalization rules** on top of JCS:
  - NFC-normalize all strings (dCBOR requires NFC too ✅; JCS itself doesn't normalize ✅);
  - no non-integer JSON numbers; quantities are grammar strings and integers stay below 2^53;
  - reject duplicate keys before parsing (`JSON.parse` silently keeps the last one ✅);
  - sort set-like arrays (nodes, edges) by a key the spec defines;
  - fixed omit-if-default rules;
  - put the format version inside the hashed document.
- **Library:** [`canonicalize`](https://www.npmjs.com/package/canonicalize) v5.1 (Apache-2.0, ~4.5M downloads a week ✅). Apache-2.0 may be borrowed into MIT packages under ADR-016, keeping its NOTICE.
- Publish **golden vectors** (document → canonical bytes → digest), in the style of JCS Appendix B, as part of the conformance suite.

## 3. Linked data
- **JSON-LD 1.1 context: yes, as a projection only.**
  - A JSON-LD document stays plain JSON for consumers who ignore `@context` ✅, and a context can be supplied with a Link header without changing the document ✅.
  - Publish a versioned, immutable, `@protected` context mapping to schema.org, PROV-O, and QUDT.
  - Use `@list` wherever order matters: JSON-LD arrays are unordered by default ✅, and unmapped keys are silently dropped ✅.
- **Never hash with RDF canonicalization (RDFC-1.0).** It hashes the RDF graph, not our document, needs defenses against "poisoned" inputs that make canonicalization blow up, and loses unmapped keys ✅. At most, offer it as an optional second digest.
- **PROV-O:** mirror its names in our provenance fields:

  | Honest Onions | PROV-O |
  |---|---|
  | Version | `prov:Entity` / `prov:Plan` |
  | Cook | `prov:Activity` with `hadPlan` → the Version |
  | Parent version | `wasRevisionOf` |
  | Source | `hadPrimarySource` |
  | Author | `wasAttributedTo` |
  | Fork / adaptation | `wasDerivedFrom` |

  PROV-O's own examples use baking ✅. Per-node provenance needs node IRIs (`<version-IRI>#<node-id>`).
- **schema.org/Recipe:** import and export only; don't adopt its field names.

## 4. Authoring and mirror format

| Format | Verdict |
|---|---|
| **YAML 1.2** via [`yaml`](https://eemeli.org/yaml/) (eemeli) | **Keep, under a restricted profile.** Defaults to the YAML 1.2 core schema ✅, so `No` stays a string. Has a comment-preserving document API (trailing comments not fully stable ✅). The `compat: 'yaml-1.1'` emit option keeps third-party PyYAML readers safe ✅ (PyYAML is YAML 1.1: `no`→False, `1:30`→90 ⚠️). |
| KDL v2 | Runner-up. The spec is final ✅, it has explicit `#true`/`#null`, and a comment-preserving TS library. It is node-based, so it needs a mapping layer, and has fewer tools and readers. |
| JSON5 | Rejected for authoring: accepts `Infinity`/`NaN`, and isn't nicer to hand-write than YAML. |
| TOML | Rejected: deep DAG nesting is awkward. |
| Cooklang, Corel | Converters and references only. A text DSL for hand authoring is deferred; the WYSIWYG editor is the main authoring surface. |

**Restricted YAML profile:**
- no anchors, aliases, tags, or merge keys;
- unique keys;
- strings that look like other types must be quoted;
- validated with Zod.

**Lesson from the drafts:** a comma inside a flow mapping silently created a null key (fixed in `carbonara.yaml`). Zod validation plus a "no null values" rule catches this.

## 5. Quantities and units
- **Canonical form (Q5, compact strings everywhere):** `[~]<n>[/<d>][-<n>[/<d>]] <unit-id>`.
  - Numbers are exact rationals, reduced. No decimals and no mixed numbers appear in the canonical form.
  - So `½ cup`, `1/2 cup`, and `0.5 cup` all canonicalize to `1/2 cup`, and `2 1/4 lb` becomes `9/4 lb`.
  - **Parsing:** map Unicode vulgar fractions explicitly. NFKC is wrong here, because it produces U+2044, not `/` ✅. Read decimals as exact (`0.33` → 33/100; never guess 1/3).
  - The renderer turns `9/4 lb` back into "2¼ lb" for display.
  - **Compound quantities** like "1 cup plus 2 tbsp" need a `+` form, or a list. R4b adopted the ` + ` form (*Provisional*; ratification in [#7](https://github.com/richard-berg/honest-onions/issues/7)).
- **Unit lexicon (our own, CC0):**
  - lowercase singular IDs (`cup`, `tbsp`, `g`, `pinch`, `clove`, `slice`, `stick`);
  - explicit regional variants (`cup-us`, `cup-metric`, `cup-au`) so "match the source units" stays unambiguous;
  - optional `ucum` and `qudt` mappings.
  - Count units (clove, stick, slice) convert only through Product facts.
- **UCUM caution ✅** ([license](https://ucum.org/license)):
  - It is no-charge but **revocable**.
  - It forbids derivative works and using it "to develop a different standard for identifying units".
  - It has no pinch, clove, or stick, and annotations like `{clove}` are discarded and treated as the unit `1`.
  - **Reference UCUM codes only, never ship UCUM content.** Added to the legal brief ([#88](https://github.com/richard-berg/honest-onions/issues/88)): does a lexicon mapping to UCUM codes count as "a different standard"? ⚠️
- **QUDT** (CC BY 4.0 ✅) unit IRIs are the safer target for the JSON-LD context.

## Decisions (operator, 2026-10-11)
1. **Own format with mappings.** Adopt nothing wholesale. ✅
2. **Canonical form:** JCS plus the canonicalization rules in §2. ✅
3. **IDs:** `sha-256:<hex>` with RFC 6920 algorithm names; `ni:` and CID conversions non-normative. ✅
4. **JSON-LD context** as a projection; PROV-O names in provenance fields. ✅
5. **Authoring: JSON only**, with the WYSIWYG editor for humans. This overrides the YAML recommendation in §4: fixtures and the mirror are pretty-printed JSON. ✅
6. **Units:** measurement units are **UCUM codes referenced unmodified** (`1/2 [cup_us]`). Clove, stick, pinch, and slice are Product-scoped named units. Conversion factors come from NIST. No UCUM files are vendored.
   - The UCUM license §1.3 and §2 allow software that interoperates with an unmodified UCUM ✅ ([license](https://ucum.org/license)). ucumvert uses the same reading ✅ ([ucumvert](https://github.com/dalito/ucumvert)).
   - This avoids §3(a)'s "different standard" restriction, which our own unit lexicon might have triggered. ✅
   - The same rule applies to edges: written inline on the consuming node, with no separate edge list. ✅
   - The YAML probes moved to `fixtures/probes-yaml/` as historical; conformance fixtures start fresh in JSON. ✅
7. **Outreach** stays after R4 (R11/R12). ✅
