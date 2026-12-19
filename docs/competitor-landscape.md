# Honest Onions — competitor landscape and prior art (2026-10-11)

**Sources:**
- Items marked ✅ were checked against their websites on 2026-10-11, unless a section gives another date.
- Items marked ⚠️ come from prior knowledge and **need hands-on verification** (R2: [#92](https://github.com/richard-berg/honest-onions/issues/92), [#93](https://github.com/richard-berg/honest-onions/issues/93), [#94](https://github.com/richard-berg/honest-onions/issues/94)).

## Summary
The idea is ten years old, and in the meantime **every single pillar has been productized by someone**:
- versioning and forking;
- sub-recipe references with yield-based scaling;
- multi-dish scheduling across appliances, working backward from serve time;
- LLM import into overlap-aware plans;
- the FOSS donation-funded hosted model.

**Nobody combines them.** In particular, nobody offers:
- a DRY commons of Products and Implementations;
- typed multi-output DAG edges;
- conversion facts that live on Products;
- persistent, versioned, human-corrected graphs that improve every recipe using them.

Integration plus an open commons is the moat. The individual features are becoming table stakes, many of them built by solo developers working with AI, much as we are.

## Paprika-class recipe managers (the UX floor)

| Product | Model | Notes |
|---|---|---|
| **Paprika 3** ⚠️ | Paid once per platform, cloud sync | The family's current app. Clean UI, import, scaling, timers, grocery list, meal plan, pantry. Exports `.paprikarecipes`. |
| **RecipeSage** ✅ | **Free hosted instance plus self-host, donations. Dual license: "AGPL-3.0 for non-commercial usage" plus a paid commercial license; a CLA assigns contributors' rights to the project; no AI-assisted PRs accepted** (README, 2026-10-11) | **The closest Lichess-model precedent in recipes.** Covers:<ul><li>import from URL, photo, and PDF</li><li>offline</li><li>native apps on iOS, Android, and desktop</li><li>cook mode</li><li>scaling to a target yield or by a single ingredient's amount</li><li>meal plans and shopping lists</li><li>nutrition</li><li>bulk importers, including from Paprika</li></ul>**Stack:** nx/pnpm, Angular/Ionic PWA, Express → tRPC + Prisma, Postgres. No graph, versioning, or composition. **Its hosting and donation economics are worth studying.** Interoperate through data only ([technical-design](technical-design.md) ADR-014). |
| **Mealie** ✅ | FOSS self-hosted (FastAPI, Vue) | Groups and households, meal plans, shopping lists, AI providers, a REST API, and recipes used as ingredients of other recipes (since v3.5.0, 2025-11-14; checked 2026-12-19). The creator also runs a hosted product, "Recipinned". |
| **Tandoor** ✅ | FOSS self-hosted (Django) | Power-user search, merging ingredients and units, AI, and cookbooks. Its own docs say it is "not meant to be run as a public page". ⚠️ It supports recipes as steps of other recipes; verify how deep that goes. |
| Mela, Crouton, Pestle, AnyList, Plan to Eat, Copy Me That, ReciMe, Samsung Food (formerly Whisk) ⚠️ | Commercial | Polished iOS UX benchmarks (cook mode, timers, import from social video). Teardown candidates for R2. |

## Cookbook indexes and licensed cookbook text (checked 2026-11-01)

| Product | Model | Notes |
|---|---|---|
| **CookShelf (merged with Eat Your Books)** ✅ | Subscription index of the books you own, with iOS and Android apps. Merger reported by the operator 2026-11-01; Eat Your Books' blog now redirects to an archive on `cookshelf.app` ✅. Eat Your Books was about $40 a year ⚠️ (a user quote on its site) | A search engine for your shelf:<ul><li>add books by barcode or title</li><li>search recipes across them by ingredient or dish</li><li>"open to the page in your actual book"</li><li>bookmarks, meal planning, a cooked log, and friends' activity</li></ul>**It holds no recipe text**: it points to a book and page. That's essential for books without a usable table of contents (*The Fat Duck Cookbook* has none; operator). For us:<ul><li>a scan list for importing book recipes: the ISBN and page become each recipe's provenance</li><li>a model for our crawl index: pointers, not prose (ADR-007)</li></ul>Export or API ⚠️ unverified. |
| **ckbk** ✅ | Subscription ($4.99/month) to licensed full text | 175,000+ recipes from 1,000+ cookbooks, including culinary-school textbooks (Le Cordon Bleu, the French Culinary Institute, the CIA). The license is for reading in its app; moving recipes into another app is a terms-of-service question ⚠️ for the legal brief ([#88](https://github.com/richard-berg/honest-onions/issues/88)). More plausible as a future licensing partner than as a source. |

**Takeaway:** importing book recipes is the gap. Indexes know where a recipe is, and licensed apps hold the text inside their walls. The user's own page scans plus the vision-LLM import path (ADR-006) fill that gap, with the index's book and page as provenance.

## Multi-dish scheduling (a 2025–26 wave; new since the idea)

| Product | Notes |
|---|---|
| **KitchenCadence** ✅ (iOS 26, free) | The closest thing to our focus-mode vision:<ul><li>an "expeditor" framing</li><li>hands-on vs hands-free awareness</li><li>an oven temperature conflict ("share an oven only at the same temp")</li><li>"you're free for N min"</li><li>all timers on the Lock Screen and in the Dynamic Island</li><li>**no countdowns on hands-on steps**</li><li>replanning when you run late</li><li>LLM import of a URL into overlapping steps, asking for a missing oven temperature instead of guessing</li></ul>**This is the UX bar for our scheduler.** |
| **Time To Plate** ✅ (early access) | **Appliance-lane scheduling** working backward from serve time, with:<ul><li>capacity limits</li><li>automatic preheat, rest, and hold tasks</li><li>plain-English explanations of conflicts</li><li>a cook-mode "Now" view</li><li>guest allergen warnings</li><li>kitchen profiles</li><li>reusable meal templates</li></ul> |
| SimpleTime, KitchenClock, Dishi, multidishtimer, Cooking Time, TheCookingPlanner, ShopChopCook ✅ (search results only) | A crowded niche of "everything ready at once" apps. Some do conflict detection, and one builds a mise-en-place checklist from URLs. |

**Takeaways:**
- Timeline scheduling by itself is not a differentiator anymore.
- **Our edge is that schedules come from persistent, corrected, DRY graphs and real timing data**, not from a fresh LLM guess each time.
- Copy KitchenCadence's attention-aware UX principles.

## Versioning recipes like code

| Product | Notes |
|---|---|
| **Git Cookin'** ✅ (coming soon, iOS and Android) | "Recipes you can version like code": commits for every change, diffs, a cook log with photos and ratings, forking and publishing with credit flowing upstream. **The closest to pillar 1, and nothing more.** No composition or graph is visible. |
| Fleker/git-recipes, Recipo, Recipe-Fork ✅ (search results) | Hobby projects using git as a recipe store or site. They validate the nerd appetite. None is aimed at a general audience. |
| **Cooklang + git** ✅ | Cooklang's blog promotes git version control for `.cook` files. |

## Formats and DSLs

| Format | Notes |
|---|---|
| **Cooklang** ✅ | Plain-text markup over prose, covering:<ul><li>`@ingredient{qty%unit}`, `#cookware`, `~timer`</li><li>sections</li><li>shorthand preparations `(chopped)`</li><li>**recipe references** `@./sauces/Hollandaise{150%ml}` with **yield-based scaling**, where the referenced recipe declares `yield`</li><li>optional items</li><li>fixed quantities `{=1%tsp}`</li><li>`.menu`, shopping-list, and pantry conventions</li></ul>It also has a CLI, apps, an Obsidian plugin, and a "Cook Cloud" offering.<br><br>**Gaps for us:**<ul><li>linear steps</li><li>no explicit edges or multi-output ports</li><li>timers that don't scale</li><li>no stable node IDs</li><li>references are paths, not Products</li></ul>**Use it for interop (ADR-002); maybe propose extensions later.** |
| **schema.org/Recipe** ✅ (in wide use) | JSON-LD on most recipe sites (`recipeIngredient`, `HowToStep`, `HowToSection`). The import path and the SEO output. |
| RecipeML, Open Recipe Format, MealMaster ⚠️ | Legacy formats; low priority. |

## Academic prior art (recipe as a graph)
Covered in detail in [academic-prior-art.md](academic-prior-art.md), including:
- the Kyoto/Tokyo flow-graph corpora;
- NAIST's scheduling work;
- the Ashoka action-graph DSL;
- Corel;
- Peterson's recipe-DAG thesis;
- UQAC's action graphs;
- recipe alignment (ARA) and recipe landscape graphs;
- reusable code and data;
- possible collaborators.

Not yet covered there:
- ⚠️ **"Cooking for Engineers" tabular recipe cards** (Michael Chu). A classic visual DAG notation for recipes, and a strong inspiration for zoomed-out views.

## B2B: the "industry" that does exist
⚠️ The interview premise "no industry at all" holds for consumers, **not for professional kitchens**. Culinary-ops software has for years modeled:
- **nested prep recipes**;
- yield and trim loss;
- per-ingredient volume ↔ mass ↔ each conversion;
- costing.

Examples are **Meez**, **Galley**, **Apicbase**, and ChefTec. They are worth studying for the data model of units, yield, and nested recipes, not for UX or market. (Meez's site didn't load on 2026-10-11, so verify in [#94](https://github.com/richard-berg/honest-onions/issues/94).)

## Hosted and economic precedents
- **RecipeSage**: an AGPL hobby project, free hosted, with donations covering server and image costs. ✅ This is direct evidence that the model is viable at hobby scale in this domain.
- **Lichess** (chess): the model by name.
- **Wikipedia, OpenStreetMap, and Open Food Facts**: precedents for commons governance and data licensing. Open Food Facts uses ODbL for product data; ⚠️ look at its contributor tooling.

## Takeaways for design
1. **Study RecipeSage's economics and feature floor.** It is the same model in the same domain.
2. **Match KitchenCadence-quality focus-mode UX:**
   - no countdowns on hands-on steps;
   - an explicit "you're free";
   - replanning when late;
   - asking instead of guessing.
3. **Treat Cooklang as an ally.** Use it for interop and import/export. A future spec proposal (DAG extensions) could build goodwill with exactly the nerd base we want.
4. **Use the B2B data models** (Meez, Galley) to check units, yield, and nested recipes before freezing the schema.
5. **The defensible core is the DRY commons plus persistent corrected graphs plus timing data.** Invest there; reach parity elsewhere.
