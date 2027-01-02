# Honest Onions — domain model (v0 sketch, 2026-10-11)

This is the conceptual model, not yet a schema. Names are provisional. Where the user settled something in the interview, it is marked *Settled*. Everything else is a proposal for review.

**Terminology.**
- There are two different graphs:
  - The **recipe graph** is the DAG of operations inside a recipe version.
  - The **history graph** is the version DAG of commits, branches, and merges.
- Never say just "the graph" in specs.

## Entity overview

```mermaid
erDiagram
  PRODUCT ||--o{ IMPLEMENTATION : "implemented by"
  IMPLEMENTATION ||--o{ VERSION : "has history"
  VERSION ||--o{ NODE : contains
  NODE ||--o{ EDGE : "from/to ports"
  VERSION ||--|| LOCK : "pins deps"
  NODE }o--o| PRODUCT : "uses (dependency)"
  NAMESPACE ||--o{ IMPLEMENTATION : owns
  HOUSEHOLD ||--|| NAMESPACE : "private library"
  HOUSEHOLD ||--o{ EQUIPMENT_ITEM : owns
  HOUSEHOLD ||--o{ COOK : plans
  COOK }o--|| VERSION : executes
  COOK ||--o{ COOK_EVENT : records
```

## Product (the "interface")

A **Product** describes a kind of food in a specific state.
A parent recipe asks for a Product. An [Implementation](#implementation-a-recipe) is a recipe that makes it.
For example, a parent can ask for whole raw onion, ¼-inch diced onion, sweated onion or dry-brined chicken breast.

The food's role, state and sensory properties [define its identity](decision-log.md#product-identity-and-pins).
Recipes with different ingredients can produce the same Product.
“Batter” alone gives too little information to identify a Product.
“Whipped cream, soft peaks” gives both the role and the endpoint.

The author decides which intermediate foods become Products.
Authoring tools can suggest an existing recipe. The engine and linter can suggest extracting a sub-recipe.
These tools never require extraction or reuse, and they never merge Products.

The [pie recipes](../fixtures/recipes/pie-dough.json) distinguish raw dough from a baked shell.

- `pie-dough` is raw dough ready to roll. One piece makes one crust. The unit is `{crust}`.
- `pie-shell-baked` is a fully baked shell in its plate, ready for a filling that needs no further baking.
  The unit is `{shell}`. Crumb crust recipes make this same Product.

The temperature for rolling dough depends on its gluten and fat.
The author can specify that temperature on the sub-recipe's output or on the parent's rolling step.

### Product registry and conversion facts

Households share a [global Product registry](decision-log.md#product-registry).
A household can create a private Product, use it immediately and propose it for promotion.
Promotion to the global registry requires explicit action.
Neither creation nor promotion publishes recipes. Each Implementation keeps its namespace and visibility.

A [Product record](spec/recipe-graph-2.md#13-products) has a [checked ID](spec/reference-ids.md), a slug and a name.
It can include aliases, a base Product, state descriptors, conversion facts, allergens and storage limits.
Storage limits specify how long the food keeps as made, in the fridge or in the freezer.
Where available, a separate nutrition link connects the base food to USDA FoodData Central (FDC).

The Product gives default conversions for the bought form.
FDC portion data supplies initial facts. The community can edit them.
Facts describe density in grams per milliliter, weight per item and named units such as `{stick}` or `{clove}`.
For onions, the weight per item can follow a distribution across small, medium and large sizes.

A conversion equates two amounts, as in `"conversions": [{ "qty": "1 [cup_us]", "equals": "245 g" }]`.
Yield and evaporation can change density. See [which conversion takes precedence](#state-specific-conversions).
Expansion uses these facts only when the parent measures the Product after preparation.
It marks converted amounts as approximate.

### States and subtypes

One recipe can reach different [states](#state-algebra), such as soft or stiff peaks.
A dimension can specify `progressive: true` if the food reaches each value on the way to the next.
For example, cream goes from pourable to soft peaks to stiff peaks.
The cook can take a portion from a [shared batch](#quantities-units-and-scaling) at each stage.

A **subtype** is a more specific Product. You buy it separately or make it with a different recipe.
Brown and white chicken stock are distinct Products. So are crunchy and creamy peanut butter.
A subtype lists its parent Product IDs in `is_a`.
For example, [low-sodium and brown chicken stock](../fixtures/recipes/stock.json) both specify `"is_a": ["p-7n6wmbej565"]` for chicken stock.
A subtype inherits conversion facts and storage limits unless it supplies its own.
Its allergens include those of all its parents.

### Pins and purchases

A cook can buy a Product, make it or have both options.
Each `use` [pins exactly one way](spec/recipe-graph-2.md#81-pins) to get the requested Product or a subtype.

- A recipe pin such as `{ "implementation": "id" }` selects an Implementation.
  It can include `"version": "sha-256:…"`. The library rejects a value that differs from the recipe's content hash.
- A purchase pin such as `{ "buy": {} }` requires `measured: "after"`.
  The purchase becomes a shopping-list leaf in the parent's units. It has no Implementation.
  The pin can name a stock-keeping unit (SKU), as in `{ "buy": { "sku": "…" } }`.

Substitution works in one direction.
Low-sodium stock can satisfy a request for stock. Ordinary stock cannot satisfy a request for low-sodium stock.
The parent author can explicitly offer homemade stock as a separate option.
A recipe that makes buttermilk from powder and water cannot supply a request for powder.

Suppose the cook folds sugar into bought whipped cream.
The parent recipe has two inputs and a folding operation.
The combination has no pin of its own. It becomes a sub-recipe only if the author extracts it.

### Package scans and pantry balances

Households share a [SKU registry](decision-log.md#package-scans) and can add private overrides.
Only reviewed changes to the repository can assign, edit or retire shared SKUs.
A SKU identifies one package within the shared registry or one household.
Each package specifies one Product and one exact positive quantity.
A change of barcode preserves the SKU. A different size or Product requires a different SKU.
Barcodes are exact aliases. For example, `001` and `1` differ.
One package can have several barcodes. One barcode can match several packages.

The server [stores overrides and reviewed Product links](../apps/api/sku-registry.md) separately for each household.
Only current members of that household can read or change these records.
Members must review changes before they save them. The server rejects changes based on an old revision.

Each shared Product needs a reviewed link to a household Product, even when the IDs match.
The household Product must be the requested Product or a subtype.
A private override takes precedence only for that household and its specified codes.
A stale or incompatible override blocks the match until the household corrects or removes it.

Every scan requires the shopper to confirm the barcode and package explicitly, even for a single match.
The lookup checks the current options again on confirmation. A changed result requires a new review.
A confirmed package can suggest an amount only for its own household Product.
The shopper decides how much is usable.
Only an explicit save records a [household pantry balance](../apps/web/src/ui/pantry-form.tsx) for that Product.
The shopper chooses which balances to apply to [purchases](#source-measurements-cook-rounding-and-purchases).
Shopping leaves saved balances unchanged.

Confirmation alone never saves an override, changes stock or matches a grocery item.
The lookup treats `buy.sku` as opaque and leaves recipe pins, locks and Version hashes unchanged.
External catalogs stay separate from household data and CC0 reference data.
The lookup accepts reviewed barcode links to existing shared SKUs. It imports no catalog records.
A catalog match keeps its attribution even if the household corrects the result or cannot resolve the scan.

**Open** — Live access to Open Food Facts still needs a [license review](legal-posture.md#6-open-food-facts-next-to-cc0-data) and approval.

### Nutrition estimates

The recipe view uses ingredient amounts from the selected expansion before purchase rounding.
It shows known totals and, when the yield gives a serving count, amounts per serving.
A reported zero counts as data. Coverage applies only to the requested nutrients.
The view identifies missing food matches, unreliable weights and missing nutrient values.

An expansion can leave surplus, discard a portion or include a recipe with multiple outputs.
In these cases, the totals cover all ingredients prepared.
The view omits amounts per serving because it cannot reliably allocate those ingredients.

The server ships without mappings. Estimates require [startup configuration](../CONTRIBUTING.md#recipe-nutrition).
The optional `nutrition` argument to `createApp` supplies [data for each household ID](../apps/api/src/nutrition.ts).

- Reviewed links from Products and states to FDC IDs use [`nutritionKey(product, state)`](../packages/engines/src/scale/nutrition.ts).
  Without a state, the key is the Product ID.
- Each FDC ID identifies a USDA SR Legacy food record.
- Each requested nutrient has an ID, a source unit and a label.

IDs and source units must match exactly. See the [synthetic example](../apps/api/test/recipe-nutrition.test.ts).

### Allergens

A Product's `allergens` describe its bought form. For example, bought buttermilk carries `dairy`.
For a made Product, the engine takes allergens from the leaves of the selected recipe expansion.
Tags record only what the food contains. Never tag a food as `x-free`.

Bought foods carry `mustard` and `celery` where applicable.
Wines, fortified wines and wine vinegars carry `sulfites`. Oats carry `gluten`.
The data omits tags that vary by brand, such as sulfites in dried fruit or celery in bought stock.

The library reports any ID outside the [allergen list](../packages/recipe-schema/src/allergens.ts).
It contains `beef`, `celery`, `crustacean`, `dairy`, `egg`, `fish`, `gluten`, `lupin`, `mollusk`, `mustard`, `peanut`, `pork`, `sesame`, `soy`, `sulfites`, `tree-nut` and `wheat`.
These IDs cover the EU's 14 allergens and the US's 9, plus beef and pork.
The ID `dairy` means milk and `soy` means soybeans.
Separate IDs for `wheat` and `gluten` distinguish wheat allergy from celiac disease.

The planned client-side “dairy-free” filter excludes recipes with dairy ingredients.
It leaves sub-recipe selections unchanged.

**Open** — The [proposal for a fixed allergen list](decision-log.md#nutrition-and-allergens) needs operator approval.

### State algebra

*Settled* by the operator 2026-12-25 (G13, [#58](https://github.com/richard-berg/honest-onions/issues/58)). See the [evaluation of R3’s top 100 intermediate names](research/product-states.md).

- **A base food** such as onion can take several forms. A parent asks for a Product and may constrain its **state**. The food made has at most one value per dimension. `onion, chopped and sweated` is `onion` with `{ "cut": "chopped", "doneness": "sweated" }`, not a Product of its own.
- **Four things an intermediate can be,** decided by its author:
  - **a state** of the same food: one recipe or prep step can be asked to reach it (chopped, melted, soft peaks);
  - **a subtype** (`is_a`): you would buy it, or make it from different ingredients (yellow onion, brown stock);
  - **another Product:** a part of a food (zest, juice, egg white), or something with its own role and endpoint (roux, custard, bread dough);
  - **nothing named:** it stays local to its recipe (a dish, a generic mixture). Coating, seasoning, and salting add ingredients, so they are steps, not states.
- **Dimensions** are a shared, closed list of names. Each Product declares which it supports and their values (`state` on the Product); the values below are the starting vocabulary. Extend it when a recipe conversion exposes a gap.

| Dimension | Values | Ordered? |
| --- | --- | --- |
| `cut` | whole, halved, sliced, chopped, diced, minced, julienned, grated, shredded, crushed, ground, mashed, pureed | no |
| `doneness` | per Product: raw, parcooked, cooked; sweated, sauteed, browned, caramelized; rare to well-done; toasted | where `progressive` |
| `method` | boiled, steamed, fried, roasted, grilled, poached; only when a parent cares how | no |
| `texture` | firm, softened, melted, beaten, creamed | no |
| `peak` | pourable, soft, stiff (foams) | yes |
| `stage` | mixed, kneaded, proofed, shaped, rolled, baked (doughs and batters) | where `progressive` |
| `temp` | frozen, chilled, room, warm, hot, boiling | no |
| `liquid` | drained, undrained | no |
| `treatment` | marinated, brined, dry-brined, soaked, carbonated | no |
| `size` | small, medium, large (bought) | no |

  - **Purchase specs** (`process`, `cacao`, `strength`, `ripeness`) say which one to buy. No step produces them. One that changes which recipe a parent pins should become a subtype.
  - A cut's measurement ("1-inch cubes", "¼-inch dice") stays in the input's `prep` or in the text of the cutting step until something needs to compare it.
  - **Fixture Versions.** The current recipes use `temp` for temperature and `treatment: marinated` for marinated meat. Grated, ground and whole are values of `cut`. Toasted and ground chiles carry both `doneness: toasted` and `cut: ground`. The beef’s `cut` is diced and the trimming step gives the cube size. Purchase specs, including fresh bay leaves, go in the input’s `note` or a choice’s `note` naming the option. Recipe-graph 2.0 has no separate field for them.
  - Moving the cacao and coffee specifications to choice notes changes the recipe content ID. The [fixture tests](../packages/engines/test/composition.test.ts) pin separate IDs for the current chocolate pots de crème and a copy with those specifications restored as states. Both use [checked reference IDs](spec/reference-ids.md#prerelease-migration). Readers still accept legacy state names. Rewriting them during parsing or canonicalization would invalidate existing locks.
- **Composition:** dimensions are independent. The state has no order across them; the order of work is the recipe graph's. A dimension a parent leaves out is no requirement. Only a `progressive` dimension has an order within it, used to split batches (*Settled*, below).
- **Specialization and explicit matching.** Yellow onion can be a subtype of onion. Chopped and diced are values of `cut` on the same Product. Even when a parent accepts yellow onion through `is_a`, a request for chopped onion accepts diced onion only if the parent lists both cuts, as in `"cut": ["chopped", "diced"]`. A stiffer peak cannot stand in for a softer one. The engine infers no hierarchy or preference. Among explicitly accepted alternatives the existing [use rule](spec/recipe-graph-2.md#8-uses-pins-and-sub-recipes) picks the first in the Product's declared value order. While refining an L0 import, authoring tools may suggest other values from context. Only alternatives the author records in the recipe graph apply.
- **Expansion.** Each state requested by a [use](spec/recipe-graph-2.md#8-uses-pins-and-sub-recipes) of a sub-recipe needs a matching state param for the selected output Product or an ancestor, even for a fixed output. A param without `of` uses its own name. The requested value must be supported wherever the requested Product, selected Product or param's Product declares that dimension. An output list restricts the values the param can supply. A single listed value fixes the state for conversions just as a literal value does. If the output declares a state that contradicts the request, expansion reports the problem and leaves the use unresolved. At the root, an override outside the values of the Product dimension named by `of` reports an issue and leaves the default in place.
- **Substitution** remains directional. Changing a state requires a step in a recipe. A pin still has to supply the requested Product or a subtype.
- **FDC mapping.** The Product's FDC link describes its bought form.
  - **Current implementation for review** ([#108](https://github.com/richard-berg/honest-onions/issues/108)). Each household can review separate links for raw and cooked rice. An input measured before preparation or an ingredient without a state uses the bought-form link. Otherwise use the measured state on the input, bought use, selected option or individual blend ingredient. Explicit alternatives resolve in the Product's value order. A made Product contributes its expanded ingredients.
  - The link must match the Product ID and all measured dimensions and values exactly. The Product must declare them. An unsupported or unreviewed state leaves a labeled gap even when a bought-form link exists. For example, a link for cooked rice alone leaves cooked **and steamed** rice uncovered. Broader matches and inherited links remain open for operator review.

#### State-specific conversions

For each pair of measures, an explicit recipe output conversion wins. Otherwise use a matching state-specific fact on the Product, then its default. Repeat that lookup for inherited facts in the existing lineage order, nearest first. Only the state actually measured counts. Every dimension named on a fact must be known and equal. A missing dimension cannot satisfy a condition. A Product may supply facts for any subset of its states or none. A demand still fails as incomparable if no conversion applies. Measuring before the transform still bypasses output facts.

For example, suppose a cup weighs 150 g by default, 160 g chopped and 180 g minced. A cup of diced onion uses 150 g. An output that supplies 170 g per cup overrides even the minced fact. These are [synthetic test values](../packages/engines/test/state-conversions.test.ts).

**Engine support.** `buildLibrary` accepts optional reference data keyed by Product id. Each Product's ordered list of facts uses `{ state: { cut: "chopped" }, qty: "1 [cup_us]", equals: "160 g" }`. For overlapping matches the existing [conversion rule](spec/recipe-graph-2.md#5-quantities-and-units) takes the first applicable fact for the measure pair. Put a chopped-and-sweated fact ahead of a chopped fact if both should apply and the former should win. Direct facts still precede two-fact chains.

**Nutrition.** The engine uses the same measured ingredient state for [portion weights and nutrition links](../packages/engines/test/nutrition.test.ts). Expansion first scales any made sub-recipes. Nutrition then converts the resolved ingredient amounts to mass. The following checks apply to that conversion only.

- A range in the ingredient amount carries through to the estimate.
- A state-specific conversion can override a default for its measure pair. Direct conversions take precedence over two-fact chains.
- Among the remaining applicable conversions, a range, bound or compound quantity on either side of any fact leaves the portion unknown. Conflicting default weights also leave a gap, regardless of order.

The API's nutrition file supplies food links and nutrient records only. State-specific weights are optional engine reference data.

**Remaining work.** Recipe-graph 2.0 has no state field on conversion facts. Persisting one requires a way to preserve precedence for canonical sets. Under the [version policy](spec/recipe-graph-2.md#20-version-policy), an approved addition can amend the prerelease in place. After the first public release a new optional field requires a minor version. Accepting a fixed output in place of a state param would require a change to the use rule. Carrying state through shopping remains separate work.

## Implementation (a recipe)
- **What it is:** a named, owned recipe that **produces one or more Products**: a primary output plus byproducts, e.g. stock → stock + cooked chicken.
  - *Settled by use* 2026-10-31 (#7; reviewed in R4b H1, #2, and #4; the expander picks the port): a byproduct is a second `produces` entry with its own output port, e.g. the blind-baked shell's sugar weights → `sugar-toasted`, or leftover bacon fat. Expansion uses the port of the Product the parent asked for.
  - *Settled* by the operator 2026-11-01 (#10; `complex.json`): a parent that needs two outputs of one sub-recipe draws the other as `"<use>.<port>"` (the duck plate's `duck.crumble`), from the same expansion or shared batch. A second `use` would make the recipe twice, since a batch is keyed by port.
- **Owner:** a namespace (`user/…`, `household/…`, `org/…`, `canonical/…`), with a visibility of private, household, or public.
- **Contents:** a set of branches (mutable refs) pointing into the history graph of Versions.
- **Forks** record their upstream ref and base version (*Settled*: forks track upstream, with semantic merge).
- **A whole meal is an Implementation too.** Its output is "Thanksgiving dinner for 12", and its nodes use the dish Products.
  - *Settled by use* 2026-10-31 (#7; reviewed in R4b H3, `menu.json`; the expander scales rates): a menu has one scale param (guests), and each dish is a `use` whose amount is a per-guest rate (see *Units*).
  - **Outputs, not courses** (*Settled* by the operator 2026-10-14): a meal has one output per dish, not grouped into a hierarchy. Assembling components (plating them together, a sub-recipe as a garnish) is a step only when the meal has a specific plan for it; the menu's pie plated with cream is one, the risotto served beside the biscuits is not. Restaurant plates (#126, `plated.json`) end in plating ops in the source's order. The order of a dish's own parts (the Fat Duck's oak film before the cup) stays in the instructions.
    - **Serving times** (*Settled by use*, [#32](https://github.com/honest-onions/honest-onions/issues/32)). The Cook can set a deadline per output. `ScheduleOptions.serveBy` maps port names to whole seconds relative to the overall deadline. Omitted ports default to zero. In the [fall dinner tests](../packages/engines/test/serve-by.test.ts), soup is due at 19:00, the main and biscuits at 19:25 and dessert at 20:00.
    - **Placement** (*Settled* by the operator 2026-12-25, [#132](https://github.com/honest-onions/honest-onions/issues/132), B). Keep the author's instructions and optionally describe where components sit. No geometry, dimensions or extra scheduling dependencies are required. **Implemented** with [proposed notation](spec/recipe-graph-2.md#66-placements). An op's ordered `placements` list names individual portions of its inputs or items of equipment. A position can be a clock hour, the center or the perimeter of a serving vessel. A component can sit atop, beside or underneath another named portion. In the guava bowl the plaque rests on the powder at 10 o'clock, the spoon on the powder at 4 and the sponge sits at 7. The instructions still describe the basil flower. Under [D9](decision-log.md), this optional field extends the pre-release 2.0 format in place. Omitting it preserves existing canonical forms and Version ids.
    - **[Service](decision-log.md#service)** (*Settled*). A recipe can specify where a step takes place and which role it requires. Each [Cook](#cook-an-execution-instance) supplies the people and places.
      - **Open** — The engine implements the [proposed notation](spec/recipe-graph-2.md#67-service-requirements).
        Any operation can require a `place`. Only human operations can require a `role`, with or without a place.
        Human operations omit `actor` or set it to `cook`. The roles are `cook`, `server` and `guest`.
        Recipe cards and expanded instructions show the requirements alongside the text.
        Omitting both fields preserves canonical forms, Version IDs and behavior.
      - The [guava pour](../fixtures/recipes/plated.json) requires the place `table` and leaves the role open.
        The pour takes about 5 minutes of active work with a siphon and bowls.
        Each serving uses 5 tablespoons of soda. Service follows immediately.
      - The [grilling example](../packages/engines/test/schedule-service.test.ts) requires the place `outdoor-grill` and the role `cook`.
        The step where guests finish their own portions requires only the role `guest`.
      - **Scheduling.** The Cook maps required places to kitchen stations and assigns people by expanded step path.
        The scheduler infers a station from equipment only for steps without a required place.
        It checks roles and availability and reports missing or invalid assignments.
        The timeline and focus mode show the assignments.
        The scheduler plans for one cook initially and includes walking time between stations at handoffs.
        A solo Cook without service requirements needs no roster.
      - **Open** — The [shared Cook preview](../apps/web/src/ui/shared-cook-focus.tsx) and [shared replanning](../packages/engines/src/schedule/replan.ts) are experimental.
        - The read-only preview replays simulated events on a supplied timeline for one Cook.
          The roster assigns every task, including inferred tasks, by participant ID.
          These assignments override those on the timeline for the entire replay.
        - Only the owner can record step progress. Any participant can start or stop the shared timer for an assigned step.
          Starting the timer also starts the step. Each participant sees their remaining steps, handoffs and shared timers.
        - Replanning preserves recorded start and finish times.
          The scheduler reports missing owners. It still checks each known owner's load and availability, plus the shared equipment.
        - With complete assignments, replanning can preserve [overlapping active steps](../packages/engines/test/schedule-people.test.ts) from the supplied timeline.
          The steps need different owners who are available at the revised times.
          Two cooks can use separate burners at once. With one burner, the second step waits.
        - Pending tasks share one cook's attention limit if assignments are incomplete.
          The same limit applies if the plan includes a walk or hand wash, or if reordering the steps can require one.
          The scheduler reserves time for a walk or hand wash in progress.
      - **Open** — The scheduler does not choose people, find new overlaps between their tasks, search individual calendars or track equipment in transit.
    - **Carbonation and consumables** (*Settled* in #132, C).
      - **Implemented.** In [the guava fixture](../fixtures/recipes/plated.json), the soda output comes from `charge` with `treatment: carbonated`. The bowl requests that state on the soda `use`. The pour draws directly from this output, so it inherits the treatment. A separate `requires` on the pour would ask the scheduler for an exit step when storing the soda past its as-made limit (#373). Cards and expansions show the state. The existing recipe-graph fields suffice.
      - **Equipment.** The scheduler checks pressure and occupancy on [explicitly assigned items](#operation-effects-and-validity-windows) independently of the liquid's state. The guava example can hold one item through storage and service with Cook bindings (#121). Track loss of carbonation only through declared transitions or validity windows. The fixture supplies no expiry.
      - **Consumption.** The [proposed `per_batch` notation](spec/recipe-graph-2.md#68-consumables-per-batch) ties a fixed input amount to an equipment slot at the op that draws it. Each active step in a progressive split needs the amount per batch. The notation supports a single count, mass, volume or length, including ranges, bounds and approximations. Compound quantities and `ratio_group` remain available for ordinary inputs. The guava fixture retains the source's per-siphon amount. Cards, expanded instructions and shopping show the basis of the amount. This optional field extends pre-release 2.0 under [D9](decision-log.md). Documents omitting it retain their canonical forms and Version ids.
      - **Batch planning.** For each expanded op, the Cook supplies scaled demand in its measured state, assigned item ids and a common usable fill limit. `planCapacityBatches` counts full and partial batches with exact quantities. A liner per 1 L batch means two liners for 2 L and three for 2.1 L. Distinct items can reduce the minimum number of rounds without changing consumption. Omitted ops consume nothing. Display units do not affect counts (#120). `shoppingListForCooks` combines the recipe's requirements with any additional Cook requirements before pantry deductions. An unresolved recipe requirement stays on the list with its per-batch amount, missing data and no purchase total. A one-sided bound such as “at least one liner” stays a bound after multiplication and uses no pantry stock.
      - **Follow-up.** The app still needs to supply batch bindings, and the scheduler still needs to check usable fill against the actual vessels and reserve them for the required rounds (#27). The soda's 2,855 g yield and 260 g per US cup conversion describe the carbonated output. Determining the pre-charge volume needs a measurement or a conversion for the liquid in that state. A nominal 1 L vessel also lacks a usable fill limit. Never infer a charge specification from vessel volume.
  - **Leftovers are outputs** (*Settled* by the operator 2026-10-14): when a whole batch makes more than the meal draws (the plate takes 1 serving per guest of a whole pie), the rest is an output of its own (`leftover_pie` from the pie's `use`), and the expansion reports how much.
    - **"1 recipe; you'll use 100 g"** (*Settled* by the operator 2026-11-01, #10; `complex.json`): a `use` may set `step`, one recipe of the child in the use's own units (`"qty": "100 g per {serving}", "step": "225 g"`). The child is made in whole batches, ceil(demand / step): a second batch only when the demand exceeds one. The parent draws its demand, and the rest is reported through the same leftover path (poutine's `demi_left`). A shared batch rounds the summed demand up by the largest step its members' uses declare (the menu's bourguignon and poutine ask 425 g of demi-glace: two 225 g batches). It's the parent's to set, since the source's "1 recipe" belongs to the parent; the child's own scale param `step` (whole pies) applies everywhere it's used.
    - **Restaurant batches and the limiting sub-recipe** (*Settled* by the operator 2026-11-01, #126; `plated.json`): a restaurant book gives each sub-recipe at the batch size its kitchen prepped for service, so the batches don't match each other or the dish. Each sub-recipe's yield is estimated from its own recipe, and the recipe as printed serves as many portions as its **limiting** sub-recipe, the one with the fewest portions per batch. A dish with no printed count defaults to that number. Each component is drawn per portion in whole source batches (`step`), and the rest is the leftover output.
      - **Suggested batch sizes** (*Proposed*, driver 2026-12-23, [#129](https://github.com/richard-berg/honest-onions/issues/129)): on request (`pnpm hon trim`), each sub-recipe is suggested at only what the meal draws, ignoring the parents' "1 recipe" (`use.step`). Its **workable minimum** is data the child already declares: `applies.min` (a smaller demand is made at that size) and its param `step` (whole terrines). No new `min` field, and equipment capacity isn't consulted. With neither, the suggestion is the exact demand, however small, for the cook or author to judge; no sub-recipe in `plated.json` declares an `applies.min` yet. It reports what is left over before and after, and names a byproduct a parent also draws, since a smaller batch makes less of it. It only suggests: no pin, requested scale, or recipe changes.
      - *Proposed:* where the source plates a component with no amount ("a small mound of pine nut powder", "orbits of sauce"), the author writes an estimate per portion and marks it authored.
  - **Portions** (*Settled* by the operator 2026-10-13 and 2026-10-14): **every dish Product carries a serving fact**, written as a conversion (`8 {serving}` = `1 {pie}`; `1 {serving}` = `5/4 [cup_us]`); the library flags any Product counted in `{serving}` without one. A recipe's `{serving}` param counts the Product's servings. A menu that asks for servings goes through the fact; it may override it by writing the Product's own unit (soup: `1 [cup_us] per {guest}` as a starter).

### Instructions for a child recipe

**Settled** in [the decision on child prose](https://github.com/richard-berg/honest-onions/issues/34).
The child's template is the source of truth. The parent supplies the values for slots such as `{ingredients}` and `{vessel}`.
For example, a parent can use “sweat onions” to say “sweat the onions and celery in the Dutch oven.”

The pure engine fills these slots deterministically. [Printable recipes](https://github.com/richard-berg/honest-onions/issues/35) implement this rule.
Only templates are in scope now. A later, optional language model pass outside the engine may polish the text and cache it per Version.

In an expanded step, `{id}` names a state parameter first, then a local node. An unknown placeholder stays literal.
Inlining updates instruction references along with the recipe graph edges. For example, if a parent already has `garlic`, a child step might become `Mince {mince_garlic}.` so it still names the child's clove.
The editor refuses an extract that would separate a step from a reference it needs, or an inline that would give an unresolved child placeholder a meaning in the parent.

## Version (immutable, content-addressed)

A **Version** records a recipe at one point in the history graph.
It includes metadata, scale parameters (`params`), nodes, edges, outputs, prose, media references and provenance.
The first Version has no parents. An edit creates a Version with one parent. A merge creates a Version with two parents.

A Version's **Lock** records the exact child Version for each recipe dependency, including [floating dependencies](#floating-dependencies).
Each child has its own Lock for its dependencies.
An update to a dependency creates a new parent Version.
Existing Versions keep their Locks, so the recipe stays reproducible.

The [Version ID](decision-log.md#version-history) is the SHA-256 hash of the Version's [canonical JSON](spec/recipe-graph-2.md#17-canonical-form-and-content-ids), written as `sha-256:<hex>`.
The hasher applies the recipe format's rules, then the JSON Canonicalization Scheme (JCS) from RFC 8785.
The hash covers the recipe, the parent IDs in order and the Lock.
From the first public format release, the [version policy](spec/recipe-graph-2.md#20-version-policy) freezes canonicalization and hashing within each major version.
Each branch has its own counter for display labels such as `v12`.

### Version and Ref objects

**Open** — The [recipe schema](../packages/recipe-schema/src/schema.ts) implements these [proposed object formats](spec/recipe-graph-2.md#18-versions-locks-and-refs).

- A **Version** has the form `{ format, implementation, parents, lock, meta?, lineage? }`.
  The `implementation` field contains the full recipe.
  The `parents` list contains Version IDs. A merge lists the previous head of the receiving branch first.
  The hash includes the optional metadata `{ author?, created?, message? }` in `meta`.
  The optional [lineage](#lineage) describes changes to node IDs.
- The `lock` field maps each recipe pin to the child Version ID.
  The key is `node` for a `use` and `choice:option` for a choice option.
  The Lock includes every option that pins a recipe, even if the cook selects another option.
  Purchases resolve through their pins. Purchases and plain ingredients have no Lock entries.
  The locked Version must contain the pinned Implementation.
  If the pin sets `version`, its value must match the content ID of that Implementation.
- A **Ref** has the form `{ name, target, seq? }`.
  It names a branch and points to its current Version.
  The branch can move. The optional `seq` field holds its display counter.
  The format never hashes a Ref.

**Open** — A [golden history](../fixtures/history/) has the form `{ description, format, provenance?, products, versions }`.
The [conformance cases](../packages/recipe-schema/src/conformance.ts) refer to these Versions by name.
Each parent ID and Lock entry identifies another Version in the same file.

<a name="local-mirror-review-adr-003-115"></a>

### Local mirror review

A [local export](../apps/api/src/mirror-selection.ts) uses only the library refs that the user explicitly selects in one authorized household.
Select one head per Implementation. Include each exact Version that the selected Locks require.
Each file contains the selected Version, its hash and the hashes of its parents in order.
The export keeps the original ref names and counters in memory.

The export's `preview` method [checks returned files](../apps/api/src/mirror-preview.ts) against those refs and the household's current heads.
It follows parent links and Locks in the local history.
Omitting a file never proposes its deletion.
An edit is stale if its ref moves after export, even if the ref returns to its original target.
The preview reports stale edits and any [three-way merge](#three-way-merge) conflicts for review.
It never contacts a remote, saves a Version or moves a ref.

<a name="floating-dependencies-settled-by-the-operator-2026-12-25-45"></a>

### Floating dependencies

Recipe dependencies are [pinned by default](decision-log.md#version-history).
The parent author can enable floating for each dependency separately.
The author lists trusted upstreams in order of preference. The first is the **preferred upstream**.
This order applies only to that dependency. It never ranks cooks globally.

The [interface diff](#interface-diff) compares the outputs, scaling behavior and required inputs of two resolved Versions.
It classifies the change as **compatible** or **breaking**. It never selects an upstream.

- Only the currently preferred upstream can supply an automatic update.
  The revision must satisfy the dependency's version constraint and be compatible with the locked child Version.
- Breaking changes always appear as suggestions, even from the preferred upstream.
  They take effect only if the author explicitly accepts them.
- The app offers [semantic diffs](#semantic-diff) and possible [merges](#three-way-merge) from the other forks that the author explicitly follows.
  It presents these suggestions in the author's chosen order.
  The author must explicitly choose to switch forks or accept a merge.
  The app never switches forks automatically, even if the preferred upstream is unavailable or offers only breaking changes.

For example, a lasagna recipe follows Alice's béchamel first and Bob's fork second.
A compatible technique change from Alice can update the lasagna automatically within the version constraint.
Bob's addition of nutmeg appears as a suggested diff even if his revision is newer and compatible.
If only Bob updates, the lasagna keeps its current béchamel Version until the author acts.

## Nodes (inside the recipe graph)
**Stable node IDs (invariant):** a node keeps its ID across edits, so diffs, merges, timing telemetry, and provenance can follow it through history. Only extract, inline, split, and merge refactors mint new IDs, and they record lineage (*Change requests › Lineage*).

| Kind | Meaning |
|---|---|
| `input` | Requires a Product at a quantity expression. It is resolved from the pantry, the shopping list, or a `use`. The optional [`prep` string](spec/recipe-graph-2.md#62-nodes) is *Settled by use*. The [marinade fixture](../fixtures/recipes/marinade.json) uses it to describe how the mint leaves are packed. |
| `op` | An operation: a **Technique** reference plus a prose template. It consumes input ports and produces **one or more** output ports. It carries equipment requirements, a time model, an endpoint, and storage for its output. The **actor** is the cook (default), the food ("let rise", "cool"), or the appliance ("rice cooker runs", "bread machine program"). These correspond to the flow-graph tags Ac, Af, and At. |
| `use` | A dependency on a Product, with a **pin**: a recipe (namespace/implementation, branch, pinned or floating, optional version constraint) or a purchase (optional SKU). At compile time a recipe pin expands to the child's graph; a purchase pin is a shopping-list leaf. |
| `choice` | A closed set of named alternatives for the same output, with the author's default. Today an option supplies plain ingredients and amounts (butter or oil) or a pinned `use` (homemade or bought stock). [Inline subgraphs](#inline-choice-subgraphs) are approved for a future extension. |

- **Optional work** (*Settled* 2027-01-02, [#961](https://github.com/honest-onions/honest-onions/issues/961)). `choice` is the only domain representation of cook-selectable alternatives. “Make optional” is a UI action that creates include and omit alternatives, default omit. See [choice results](#choice-results).
- **Choices** (*Settled* by the operator 2026-10-13):
  - **The engine that turns a recipe into a Cook stays rote:** lookups, arithmetic, and search over options the data declares. It never invents a substitute or ranks alternatives.
  - **People make the choices,** and a Cook records every choice it reaches. An author may bake a choice in (a pin) or defer it to Cook time (a `choice`). A deferred choice is resolved, in order, by a parent recipe that fixes it, the cook's explicit pick, a saved preference, then the author's default. The expansion lists each decision and who made it.
  - **A parent may fix a child's choice.** The binding belongs to the authored parent recipe, e.g. `"choose": { "stock": "bought" }` on its `use` (paths relative to the child). Unfixed choices bubble up as one flat list of up-front prompts, so nesting doesn't multiply forks.
  - The recipe view keeps each choice at its original path even when uses share a batch. For example, `bottom/sugar` and `top/sugar` let a cook sweeten just the top crust. The two crusts can share a batch again when their choices match.
  - **Saved preferences** pick only among offered options: per recipe (`"demi-glace-beef/stock": "bought"`) or per Product and pin (`"stock-chicken": "stock-chicken-brown-pressure-cooked"`), matched by equality. If several options match, the default stands and the cook is asked.
  - *Settled by use* 2026-10-31 (#7; reviewed in R4b H3; the expander implements it): an option that is a `use` may `bind` the parent's inputs into the child's open inputs, like a plain `use` (the menu's sugar into whichever whipped cream the cook picks).
  - **Forks** are for real divergence (an author's edits), not for enumerating combinations of choices.
- **Anonymous intermediates:**
  - Ports don't need a named Product. "The dry mix" can stay local.
  - Extracting a sub-recipe promotes the intermediate to a Product, or matches it to an existing one.
- **Selecting an Implementation** (*Settled* by the operator 2026-10-11; revised 2026-10-13):
  - Which Implementations a `use` may get is **authoring**: a single pin, or a `choice` of pinned options. Picking among offered options may happen at Cook time (see *Choices*); nothing outside the offered set is ever picked.
  - **Every `use` pins a recipe or a purchase** (invariant 2). This applies equally to a `use` offered as an option. A dangling or unresolved child link makes a recipe invalid. There is no `any`.
  - The author pins what the source implies: the cornbread's note makes its buttermilk from powder; a source that just says "buttermilk" pins `buy`.
  - When an author refactors and has to pick among variants, **use frequency** ("used in N parents") and later social signals such as stars are hints in that workflow. They are never an engine order, and there is no a-priori make-before-buy.
  - Scaling a pinned Implementation outside its `applies` range is an **issue** for the author or cook. The engine doesn't silently switch methods.
  - **Reverse dependencies follow pins** (R4b H1): a recipe depends on Product P if it uses P, or if a sub-recipe it pins does. A pie pinned to a graham crust doesn't depend on pie dough, even though another crust Implementation uses it.

### Inline choice subgraphs

*Settled* by the operator 2026-12-25 (decision C, [#74](https://github.com/richard-berg/honest-onions/issues/74)). The decision adds a third option form to the same `choice`. [Recipe Graph 2 §9](spec/recipe-graph-2.md#9-choices) describes the experimental encoding. Each alternative lists its private nodes by Implementation-wide ID. A nested choice is itself a private node. This keeps existing parent paths and Lock keys stable. Authors must give nodes distinct IDs even in separate alternatives. Plain ingredients and pinned uses remain valid.

An author can embed a local recipe subgraph of operations and edges in an option without naming a Product or creating a child Implementation. It can branch, rejoin and contain pinned uses. Each method receives the shared inputs and must satisfy the same output contract, including whether the consumer permits an absent contribution. Shared steps draw from the choice's output. They cannot refer to a branch's private nodes, and one option cannot depend on another.

#### Choice results

*Settled* 2027-01-02, extending #74. The selected option determines the edges that remain in the expanded recipe graph. The author specifies each result. Never infer it from the position of a draw.

- **Identity** returns a designated shared input unchanged with zero operations. In [baking.json](../fixtures/recipes/baking.json), one choice owns the crumbs, grinding and coating. Include returns the coated cake. Omit returns the chilled cake directly. Temper consumes exactly one cake either way.
- **Absence** supplies no draw, as for a garnish. The consumer must accept that absence. It cannot leave a required output missing. A branch may do only equipment work, such as chilling a whisk, with no food result.
- The existing plain and pinned forms remain options of the same choice. One selection controls an entire branch. Only reached choices prompt or record decisions. See the [implementation and regression cases](choice-coverage.md).

At L2 and L3, reordering inputs must not change execution. Model necessary sequencing with separate steps and edges. This does not change canonical array order or reinterpret saved Versions. See [partial preparations](#partial-preparations) and [duration quantities](#duration-quantities).

#### Worked example

**Gooey Apple Pie.** The [pie fixture](../fixtures/recipes/pie-dough.json) currently models only the stovetop method. With inline options, peeling, slicing and macerating would stay in the shared preparation. After `macerate`, the `filling-method` choice would pass the apples and their juices to exactly one option.

| Option | Local operations |
|---|---|
| `stovetop` | Warm gently, then steep in a covered pot. |
| `sous-vide` | Bag the apples with their juices, cook at 160 °F for 1 h with a circulator, then empty the bag into the pot. |

The selected method returns the cooked apples and juices to the pot. The shared `thicken` step consumes that result exactly once on the stove. Assembly and baking stay shared. Expansion includes only the selected branch alongside the shared steps. Inactive branches contribute no ingredients, equipment reservations or scheduled work.

**What is saved.** The Implementation includes every option name and subgraph, the edges connecting shared inputs and outputs, and the author's default. The immutable parent Version hashes that entire Implementation together with its Lock, parents and other Version fields. The Lock resolves dependencies across all options without selecting one.

- With two external recipes, both `filling-method:stovetop` and `filling-method:sous-vide` lock their respective child Versions.
- With two inline methods, neither method has its own Version or Lock entry. With no recipe pins inside them, the pie keeps just its usual `dough` entry. A recipe pin inside an inline option needs a key qualified by choice, option and inner node.

**Extraction and inlining.** An author can extract a method into a reusable Implementation and replace just that option with a pinned `use`, or inline a pinned method in place. Both refactors preserve [lineage](#lineage) between the local nodes and the `use`, including any ID changes. Selecting a method during a Cook never extracts, forks or rewrites a recipe.

**Acceptance cases for future implementation**

| Area | Expected behavior |
|---|---|
| Schema and Version identity | Editing either inline method changes the parent Version, even if the last Cook skipped it. Replaying that Cook still uses the old Version and recorded option, even after preferences change. |
| Validation | Both methods can use the same local node ID. Their recipe pins must resolve independently, including on an unselected branch. Changing either resolution changes the parent Version. |
| Expansion | Two Cooks share a Version and Lock. At `filling-method`, one takes `stovetop` by default and the cook picks `sous-vide` for the other. Each runs preparation and thickening once. Only `sous-vide` reserves a circulator. |
| Compatibility | Existing options, Lock keys, prompts and choice precedence carry over. A parent's `choose` overrides the cook's conflicting pick or preference. The Cook records `by` as `parent`. |
| Authoring | Extracting `stovetop` gives it its own Version and Lock. It still delivers the same result to `thicken`, and `sous-vide` remains available at the same choice. |

### Partial preparations

*Settled direction, 2027-01-02, #961.* Prefer composition whenever existing primitives express the required work. When one recipe stops partway through another, extract the common preparation into an Implementation and pin it from each consumer. Use the ordinary Product, output, `use`, Lock and lineage rules. Keep co-products of a single execution on existing output ports.

- **Baby roots.** End the common preparation at `shock`. The standalone recipe steams and seasons the parcooked roots. Bourguignon uses the same preparation and finishes the roots itself. Its shopping list excludes ingredients used only by the standalone finish.
- **Mixer cream.** End the common preparation at `medium`. Pourable cream can be used directly. A finishing Implementation takes it to soft or stiff peaks at high speed. Keep state parameters for endpoints, yields and durations, and progressive states for sharing a batch across requested peaks.

A request for a preparation introduces no cook prompt. Extraction introduces a Version boundary and can affect batching and parent paths. Check [the examples](choice-coverage.md#partial-preparations) when changing a shared preparation.

### Duration quantities

*Settled, 2027-01-02, #961.* Each linear or batched duration with `per` explicitly identifies one input whose amount determines time, even when only one input is plausible. The editor can preselect it. Determine the scaled amount for that draw. Report an unavailable or incompatible measure without guessing from array order, including upstream. The experimental notation marks the draw itself with `"timing": true`. This distinguishes two portions from the same port. In the editor, **Measure time using** lists the individual draws.

For a combined amount, a preceding step can produce one measured mixture. Adding carrots and potatoes directly to a stew pot needs no extra bowl or transfer. The UI can present the additions and simmering together. Grouping alone supplies no weight. Keep the existing capacity, overhead and state-dependent time rules.

### Ingredient-line prep (*Proposed*, operator 2026-12-24, [#558](https://github.com/richard-berg/honest-onions/issues/558))
The proposal concerns when to write a separate op. Cookbooks hide work in the ingredient list ("2 onions, chopped"). The recipe graph models it, so that it has a time, an order, and a place on the timeline.

- **An op:** anything the cook does to the food at home: peel, chop, mince, grate, zest, toast, melt, soften, drain. It cites the ingredient line. Waiting counts: softening butter is a passive op.
- **Stays in `prep`:** the state it's bought in ("canned, diced", "boneless", "low-sodium") and descriptions ("very ripe").
- **When unsure:** if most home cooks would do it themselves, it's an op.
- **Granularity:** work gets its own op when it changes the food or could be done at another time. "Peel and chop the carrots" is one op (one card in cook mode); putting oil in a cup to pour it is part of the next step.
- **Amounts:** when the line measures the prepped food ("¼ cup minced parsley"), the input's `qty` is what to buy, estimated if the source doesn't say ("~1 lemon"), and `equivalent` keeps the source's amount, `measured: "after"` (*Source equivalents*, below). `measured` on an input doesn't change the shopping list, which reads only `qty`.

## Technique (lexicon)

A Technique is a cooking verb in a controlled vocabulary. Examples include `sweat`, `whip`, `baste`, `sear`, `fold`, and `transfer`.
Each operation refers to a Technique. This helps with imports, checks, time estimates, and translation.

Each entry specifies the following information.

- The parameters for the verb, such as the target and frequency in `baste(target, frequency)`.
- A default attention class and duration model.
- For intermittent work, the default interval between checks and the default time for each check.
- Whether the cook must never leave the operation unattended. The equipment cannot override this rule.
  This rule applies to broiling, deep-frying, flambéing, and making caramel.
- The usual equipment.
- Conditions before and after the operation. For example, an operation can require a brown surface when it ends.
- Synonyms that help a language model match different words to one Technique.

The [decision log](decision-log.md#technique-lexicon) lists the sources and links to the decisions about attention.

**Open** — We may develop the lexicon with other contributors under a Creative Commons Attribution license.
See the [research summary](academic-prior-art.md).

## Edges
- **Data edges** go from an output port to an input port.
- An edge carries a **quantity**: all, a fraction, an absolute amount, or the remainder. This covers splitting, e.g. "reserve ¼ cup of the sauce for serving".
  - **Fraction notation** (*Settled* by the operator 2026-10-31, #4): a fraction is an edge quantity in `%` of whatever the source makes: `{ "from": "mix_marinade", "qty": "50 %" }` ("set half the marinade aside"), with `remainder` for the rest. A `%` edge doesn't scale with the recipe. (It replaces the R4c F2 draft's `share` on an output port.)
- **Several outputs from one node:** for example, marinate → (meat, used marinade). Each consumer edges from the specific port it uses. That removes the "add the marinade" ambiguity.
- **Draws** (*Settled by use* 2026-10-31, #7; from the #2 review; the `double-use` and `unconsumed-*` lint rules enforce them):
  - A node or port taken whole (no `qty`) can't be drawn by anything else. Split it with measured amounts and `remainder`.
  - "The rest" (`remainder`, or an Implementation output beside measured draws, like the menu's leftover pie) goes to exactly one place. As-needed draws (0 to the rest) don't count against that.
  - An unquantified input is an as-needed pool (bench flour) that any step may draw on.
  - An op's port drawn only by measured amounts leaves a rest with no consumer: discard it, keep it as an output, or draw it.
- **Control edges** (*Settled* 2026-10-11; the flow-graph `V-tm` label):
  - **start-when:** op B starts when op A starts (or a set time after), without consuming A's output: the jollof's chicken prep starts when the rice goes into the oven (`jollof.json`, #119). If B takes what A makes ("add the pasta to the boiling water"), that's a data edge; if B waits for A's end ("once the sauce has reduced, toast the rice"), it's a plain `after`; a trigger partway through A means A should be split there.
  - **finish-together:** align end times ("time the sauce to finish with the pasta"). Neither op may wait for the other to finish, directly or through other steps (lint `impossible-control`); a start-when between them is fine, since it only orders starts. Example: the jollof's chicken finishes in the oven with the rice.
  - Data edges imply finish-to-start. Control edges add the other dependencies the scheduler needs.
  - **Notation** (*Settled by use* 2026-10-31; operator review of `jollof.json`, #119): an op's `control` array uses `{ "type": "start-when", "from": "<op>", "offset"?: "<duration>", "note"?: "<source wording>" }` or `{ "type": "finish-together", "with": "<op>" }`. The former is start-to-start (B starts when A starts, or `offset` after; the scheduler reads `from` and `offset`, people read `note`); the latter is a synchronization link, not an ordering dependency. The carbonara's examples were wrong and were removed (#2). A start-when may be the source's convenience rather than a need (the jollof's dry brine); the scheduler treats it as a constraint either way.
  - **No waiting** (*Settled* by the operator 2026-10-31, #2): "work quickly; the heat cooks the sauce" is `storage` with `max: "0 s"` on each op whose output can't wait (the carbonara's drain, reserved water, and tempered sauce). It needs no control edge.
- **Interjections** (*Settled* 2026-10-11; from Kumbhakern et al.):
  - A data edge can enter a *running* op at a relative point:
    - at an offset ("add the garlic for the last 1 min");
    - at a fraction ("halfway through");
    - repeating ("add water every 2 min").
  - This models mid-op additions without splitting the op into fragments. The carbonara's garlic, added for the last ~30 s of browning, is one (`{ "before": "end", "for": "~30 s" }`; operator 2026-10-31, #2).
  - **Notation** (operator, 2026-11-27; *Settled by use* 2026-12-21, #135): a data edge's `interject` is exactly one of `{ "before": "end", "for": <duration> }`, `{ "at": <duration or %> }`, or `{ "every": <duration> }`, each with an optional `cost` (time per addition, default 15 s). `at` counts from the op's start; a `%` is a share of its duration, as in edge fractions. `every` adds at start + k·every for k = 1 … ⌊duration ÷ every⌋, the edge's amount split evenly among them.
  - **Scheduling:** each addition is an active slice of the cook (on an op that is already active, no extra load), listed on the op's task. The added food has to be ready at its first point, not at the op's start, so the step that makes it may overlap the op it enters. Points are measured on the duration the Scheduler picks; "before end" follows a step that stretches. Actions with no ingredient ("rotate the sheet halfway") are polling, not interjections.

## Quantities, units, and scaling
- **Quantity expressions** are relative to the recipe params. They support:
  - **linear** (the default);
  - **fixed** ("1 packet of yeast");
  - **piecewise or step** functions;
  - **rounding to a practical unit** (whole eggs, sticks of butter).
- **Whole counts** (*Settled* by the operator 2026-11-27, #41): a Product may declare `round_to` (`"1 {egg}"`), inherited through `is_a` (the nearest ancestor wins). In an expansion, an input whose scaled amount is in that unit is rounded to the nearest multiple, ties up, and never below one. The exact scaled amount and the difference are reported, and the shopping list totals the rounded amounts.
- **Pinches** (*Settled* by the operator 2026-11-27, #41; display only, stored amounts stay exact): a Product's fact `1 {pinch}` = `1/16 [tsp_us]` lets rendered amounts and the shopping list show a pinch amount that reaches ¼ tsp as teaspoons ("about ½ tsp"). Below that it stays in pinches, and less than one reads "1 pinch". With no fact it stays as written. No other named unit converts this way.
- **Measured before or after a transform** (*Settled* for v1): "1 onion, chopped" measures the whole onion; "1 cup chopped onion" measures the result. The edge records which, and conversion goes through the Product's facts and the Implementation's yield.
  - **Source equivalents** (*Settled* by the operator 2026-10-31, #4): when a source gives both ("1 medium onion, minced (about 1 cup)"), the input's `qty` is the primary measure and `equivalent` records the other: `"qty": "1 {medium-onion}", "measured": "before", "equivalent": { "qty": "~1 [cup_us]", "measured": "after" }`. The `equivalent-mismatch` lint warns when the Product's facts (USDA FDC) put the equivalent more than 25% away; the fixture records the warning in `expect.lint` if it stands.
- **Recipes in parts** (*Settled* by the operator 2026-10-31, [#122](https://github.com/richard-berg/honest-onions/issues/122); `jollof.json`): a ratio recipe ("4 parts ginger … ½ part nutmeg; a spoon is 1 part") writes its inputs in `{part}`. To be used by another recipe, it fixes the part size (a fact on its output: `1 {part}` = `1 [tbs_us]`, marked authored if the source leaves the spoon to the cook) and links parts to the parent's unit with a fact, from the source where it gives one (the jollof's "15 g (2 heaping tbsp)" → `1 {part}` = `15/2 g`). It's made in whole batches (`step`); the parent's uses draw from the batch, and the rest is a leftover output.
- **Stored vs computed attributes** (*Settled* by the operator 2026-10-13): everything a step outputs has attributes. Some are computed from the expansion (allergens, nutrition); others are stored because they depend on yield and evaporation (density, shelf life). An Implementation's output may carry its own `conversions`, which win over the Product's [state-specific and default facts](#state-specific-conversions).
- **Yield:**
  - Belongs to the Implementation: outputs as a function of inputs, including loss.
  - Example: a blender loses more than a bowl.
- **Demand-driven scaling:**
  - The parent asks for a quantity of Product P.
  - The scaler works in reverse topological order, from sinks to sources. In recipe-graph 2.0 it solves for one scale factor per child.
  - In the linear case this is closed-form. With discrete or piecewise rules it iterates and may produce surplus, which is shown to the user.
  - **Whole batches** (*Settled* by the operator 2026-10-14 for pies: only bake whole pies). A scale param may declare `step` (`"step": "1 {pie}"`): a parent's demand, or a cook's `--set`, rounds up to a whole number of steps, and the expansion shows what is made (6 servings of pie is ¾ pie, so 1 pie). Things made at any granularity, like stock, declare no step and scale exactly.
    - A source that says not to scale its recipe down (the Fat Duck's foie gras parfait, "made at full quantity rather than scaled") declares the same `step` (`1 {terrine}`); parents ask in grams through the output's `{terrine}` conversion, and 28 g makes one whole terrine (#126). `applies` bounds what is made, after that rounding (*Settled* by the operator 2026-11-01, #13): a 28 g demand under an `applies.min` of one terrine is fine, and 5/2 terrines that round up to 3 exceed a max of 2.
  - **Shared batches** (*Settled* by the operator 2026-10-13, R4b H3: automatic, recorded, and the cook can split; key confirmed 2026-10-14): uses anywhere in one expansion that pin the same recipe (after any what-if) at the same version lock, for the same output port, measuring basis (before/after), and requested state, with the same resolved choices inside, are made **once at the summed demand**, scaled exactly unless the recipe declares a `step`. Each use keeps a portion node with its own edge, so a parent's "the rest" stays relative to its own share. Uses that `bind` parent inputs never batch. The merge is a decision (`batch:<impl>` = `together` | `separate`, default together) in the expansion's list; the cook can keep them separate. Different states are different batches, except along a progressive state (*Settled* by the operator 2026-10-14, revising 2026-10-13): uses that differ only in it share one batch made to the highest value. Each lower value's share comes out where the recipe's one state-dependent op reaches it (a copy of that op at the lower value, then "take out the share"), and the rest goes on: whip all the cream to soft peaks, take out the pie's share, whip the rest stiff for the risotto. A recipe with more than one op depending on that state isn't split.
    - **The continuing step's time** (*Proposed*, driver 2026-12-21, [#340](https://github.com/richard-berg/honest-onions/issues/340)): where the state-dependent op's duration is a table by that state, each step after the first share comes out takes the higher value's time minus the value already reached, never below zero (soft 30–45 s, stiff 45–90 s: the rest takes 15–45 s more, typically 30). Both are measured for the step's own amount, so a `per` duration scales both alike. Ranges subtract end to end. A single duration, or a table with no row for the lower value, is taken whole. Cards still show the written table.
- **Units:**
  - Dimensional (mass, volume, count, and named units), with US customary and metric both first-class.
  - Conversions *across* dimensions (volume ↔ mass ↔ count) only go through Product facts. Never use a global density. A conversion may chain two facts through the measure they share (a pat → 5 g → a stick, #140), never more; a direct fact wins. Where two facts disagree, an engine takes the first in array order (*Proposed*, #15).
  - **Quantity grammar** (*Settled* 2026-10-11, R4a): compact strings everywhere, including the canonical form: `[~]<n>[/<d>][-<n>[/<d>]] <unit>`.
    - Numbers are exact, reduced rationals; no decimals or mixed numbers in the canonical form.
    - So `½ cup`, `1/2 cup`, and `0.5 cup` all become `1/2 [cup_us]`. Renderers display "½ cup".
    - **Negative temperatures** (*Settled* by the operator 2026-11-01, #126): a temperature may be negative (`-5 Cel`, `-18--15 Cel`: the range separator is the first `-` after a number). Nothing else may be: an amount below zero is an authoring error, since taking food away is an edge, a split, or a discard. Renderers use a true minus sign, and a range beside a negative number reads "to" ("−18 to −15 °C").
    - **Kitchen fractions only** (*Settled* by the operator 2026-10-31, #5; the whole user-facing app): stored values stay exact, but anything a cook sees uses only halves, thirds, quarters, and eighths. Other values round to the nearest of those and read "about" (27/32 cup → "about ⅞ cup"; never below ⅛). Scale factors that aren't kitchen fractions read as a percentage to the nearest 5% ("down about 15%", "up about 20%").
  - **Unit identity** (*Settled* 2026-10-11, R4a):
    - **Measurement units are UCUM codes**, referenced unmodified: `[cup_us]`, `[tbs_us]`, `[lb_av]`, `g`, `mL`, `[degF]`.
    - Regional variants are explicit (`[cup_us]` vs `[cup_m]`), so fixtures can match the source's units.
    - **Named units** (clove, stick, slice, pinch, can) are **Product-scoped** conversion facts, not units of measure.
    - Conversion factors come from NIST (public domain), not from UCUM's tables.
    - No UCUM files are vendored into MIT packages. The UCUM license forbids modification and "a different standard", but allows software that interoperates with an unmodified UCUM.
  - **Notation** (*Settled by use* 2026-10-31, #7; every fixture and the quantity grammar use it):
    - named units use UCUM annotation syntax: `1 {pinch}`, `8 {serving}`, `3 {clove}`;
    - compound amounts are joined with ` + `: `1 [cup_us] + 2 [tbs_us]`. They are stored as the source wrote them, but **never displayed as compounds**: renderers merge them into the largest unit ("1⅛ cups"; operator preference, 2026-10-11). A merge that isn't a kitchen fraction reads "about" (1 tbsp + ½ tsp → "about 1⅛ tbsp");
    - plain counts have no unit (`5`), with size in the node's state;
    - per-unit counts for equipment: `1 per {serving}`.
    - **Rates** (*Settled* by the operator 2026-10-14: real data over notes): any amount a recipe writes (an input, a `use`, a choice option, an edge, a bind) may be a rate on one of its params' units: `"1 [cup_us] per {guest}"`. The engine multiplies it by the param's value, so a menu's portions read directly and scale with the guest count.
    - **Purchase units** (*Settled by use* 2026-10-31, #7; reviewed in H3; the shopping list implements it): a Product may list `purchase_units` (butter: `[lb_av]`, `{stick}`). The shopping list totals the Product in the biggest one that wastes at most one of the smallest (5½ sticks → 6 sticks, not 2 lb; 3¾ lb → 4 lb). Merged and converted totals keep the "about" wording, even through an exact unit fact (operator 2026-10-14). If the need doesn't convert to every purchase unit, the waste can't be measured, so the list shows the amounts as written ("1 pat"), in no purchase unit (#140). *Proposed* (driver, #42): cream is bought by the cup, pint, or quart, whole milk by the quart or gallon, and stock in 32 fl oz cartons (US retail sizes, ⚠️ unverified).
    - **No recipe-relative unit** (*Settled* by the operator 2026-10-11): a source's "1 recipe Easy Pie Dough" or "0.25 recipe stock" is written in the Product's own unit (`2 {crust}`, `750 g`), with the source's wording in provenance. Not every sub-recipe has a canonical batch, and Product units stay accurate across refactors. Fixing a source's demand (Apple-Pecan says "1 recipe" but rolls one crust) is the author's call; a lint may suggest it.

### Multiple params per recipe (*Settled* by the operator 2026-12-25, [#73](https://github.com/richard-berg/honest-onions/issues/73), option C)

- **Multiple params per recipe.** Can a recipe scale by servings *and* by pan size? ([#73](https://github.com/richard-berg/honest-onions/issues/73))

An author can give components of one recipe independent scaling parameters. A recipe needs no primary parameter.

**One way to author a cake.** The [Devil's food cake fixture](../fixtures/recipes/baking.json) has one scale param today, `servings`, defaulting to 16. An author could choose to scale the batter ingredients by desired batter volume, the frosting by surface area to cover, and the decorations by servings.

- Cut the same cake into 24 slices instead of 16. At one decoration per slice, the count rises from 16 to 24 while batter and frosting stay the same.
- Keep 16 servings and divide the same batter into more layers. Frosting between layers means more surface to cover. For a cake frosted only on top, increasing depth at the same diameter takes more batter and the same frosting.

Pan substitutions stay advisory. For two 9-inch round pans in place of three 8-inch pans, the helper can suggest about 15% less batter and warn about depth and bake time. The cook confirms any change. The helper never swaps pans, guarantees a fit, or sets a baking time.

**Target behavior**
- Where several parameters could apply, the author names the one governing each scalable amount. If `adults` and `children` both count `{guest}`, a rate per guest must distinguish which count it uses. Neither the unit nor declaration order can decide.
- Each independent parameter starts at its own default unless supplied. A linear amount scales by its parameter's effective value divided by that default. Fixed amounts stay fixed. Existing single-parameter rates still multiply by the parameter value once, so `1 [cup_us] per {guest}` for four guests gives four cups.
- A whole-batch `step` rounds its parameter up before evaluating dependent amounts and checking `applies`. The parent draws its demand and the surplus is reported. Unrelated parameters keep their values.
- A parent's `use` identifies the child parameter its demand sets and can supply other child parameters by name. A menu could request one cake and pass its guest count as the number of slices to decorate, leaving volume and area at the child's defaults.

**Current support.** [recipe-graph 2.0](spec/recipe-graph-2.md#7-params-and-scaling) allows multiple `quantity` and `scale` params. The cook can set several at the root, and `$name` refers directly to a value. Expansion still uses one factor per recipe instance for ordinary linear amounts and unset quantity and scale params. A rate uses the first parameter whose unit matches. A `use` supplies one demand, for the child's input (`measured: before`) or output (`measured: after`).

**Still open.** A separate format change would specify how to write parameter references on scaled amounts and rates and how to map a parent's demand and other values to child parameters. This decision prescribes no formula language. The engine would then need to resolve those references and scale components independently.

### Source measurements, Cook rounding and purchases

*Settled* by the operator 2026-12-25 ([#120](https://github.com/richard-berg/honest-onions/issues/120)). **Changing display units alone must never change the food, yield or shopping demand.** Keep four representations of a measurement distinct.

| Layer | What it records | Unsalted butter at ¾ scale |
|---|---|---|
| Source | The complete measurement expression and its provenance, unchanged by scaling. | “2 sticks” |
| Recipe | The Product, measurement basis and exact rational quantity. A Product-scoped named unit can be canonical. | `2 {stick}` of `butter-unsalted`, measured before preparation |
| Cook | The target for the chosen scale and method, then the amount actually measured. | `3/2 {stick}`, displayed as 1½ sticks or about 170 g |
| Shopping | The net need and what to buy in available package sizes. | With none on hand and only one-pound boxes available, buy one box. |

**Current behavior.** The recipe format supports `qty`, `measured`, `equivalent` and provenance. Expansion applies the Product's `round_to` to matching input counts and rounds demand up to whole batches where a `step` applies. Both affect what gets used or made. Kitchen-fraction rounding affects only the display. The shopping list combines compatible requirements from recipes and planned Cooks. For each unchecked Product, it subtracts the usable pantry balance once before applying the general `purchase_units` heuristic above (#42). A `buy` pin can name a SKU. Store availability remains open.

On the web, **Check pantry** previews purchases from amounts entered for this shopping run. **Shop with these amounts** shows those purchases on the checklist and recalculates them as the household list refreshes. Checking an item updates the shared list. Pantry amounts stay on the page and never carry over to a new item for the same Product.

**Proposed extensions.** The examples below describe settled behavior for future tests. The field layout is illustrative. The current `recipe-graph/2.0` schema does not accept `as_written` on an input.

```json
{
  "product": "butter-unsalted",
  "qty": "2 {stick}",
  "measured": "before",
  "as_written": { "text": "2 sticks", "quantity": "2", "unit": "sticks" },
  "provenance": { "spans": ["src-example ing 1"] }
}
```

- **Schema and import.** Keep the complete expression in structured `as_written` alongside the resolved quantity. Preserve the original number, unit token, qualifiers and source span, even when parsing fails. For example, keep “a scant cup” intact if the parser cannot interpret “scant”. Keep “oz” whether source context and Product facts indicate fluid volume in a US cocktail (`[foz_us]`) or mass for chocolate (`[oz_av]`). Flag unresolved ambiguity for import review. The original supports parser comparison (#162) and source-unit lint (#38). Reserve `equivalent` (#4) for a second meaningful measure, such as a whole onion before mincing and its volume afterward.
- **Scaling.** Scale the resolved quantity with exact rational arithmetic using the applicable parameter (#73). Never use a rounded display value for another conversion, scale operation or purchase. Switching the butter display to grams and back must leave the target at exactly `3/2 {stick}`.
- **Display.** Source and editing views lead with the literal expression alongside its interpretation or conversion. Cook mode leads with the practical scaled amount and keeps the labeled original accessible. Apply kitchen fractions to rendered amounts and preserve the original notation. Honor separate preferences for mass, volume and temperature, ingredient-specific units and available equipment. Converting cups of flour to grams requires facts for that Product in that state. Account for the Implementation's yield when moving between preparation states. Mark estimates and leave unsupported conversions unresolved.
- **Cook decisions.** Practical increments depend on Product state, operation and equipment. For a target of 1⅓ eggs, frying may require a whole egg. The cook can accept whole-egg rounding with a ratio warning, weigh a portion of beaten egg if the method allows it and a reliable conversion exists, or adjust the batch scale. Record the target, choice and resulting quantity on the Cook. Preserve the recipe and source. These choices are separate from automatic `round_to` and `step` rules. Nutrition uses the amount consumed.
- **Shopping.** Combine the amounts the Cooks will actually use across all chosen recipes and components. Keep amounts separate when units cannot be reconciled reliably. Subtract usable pantry stock once, then round the net need up to available package increments. Lead with what to buy and show the need and surplus separately. A larger package never increases a Cook's ingredient amount.
  - In a separate example, three recipes specify butter in grams. They need 170 g + 115 g + 45 g = 330 g. With 80 g on hand, the net need is 250 g. Depending on which SKUs the store carries (#106), buy a 250 g block, three individual US sticks or a one-pound box. Anything purchased over 250 g is surplus.

## Time model (on `op`; *Settled*: all of the following are in the v1 data model)
- **Attention class:**
  - `active`: hands busy;
  - `passive`: walk away;
  - `intermittent`: "stir occasionally", with a polling interval and a per-poll cost.
  - **Cook load** (*Settled* by the operator 2026-10-31, #24): the scheduler treats the cook as a resource with 100% capacity. Each step takes a share for its whole duration: `active` 100% (even the best prep cook chops one thing at a time), `passive` 0%, `intermittent` the per-poll cost ÷ the poll interval (tossing a pan 10 s every minute ≈ 17%, so an experienced cook can run five). The per-user multipliers (G10) scale poll costs as well as durations. Summing shares assumes polls don't collide; focus mode staggers the prompts.
    - **Polling data** (*Settled* by the operator 2026-11-01, #123): the check interval and the time per check default from the op's Technique in the lexicon; an op may override them with `poll_every` (an interval) or `polls` (a count spread over the duration), and `poll_cost` (a time per check). The notation is in the schema; the graph check allows polling fields only on `intermittent` steps, makes `polls` and `poll_every` exclusive, and checks their dimensions; cards show "check every 2 min, 15 sec each" ([#124](https://github.com/richard-berg/honest-onions/issues/124)). `poll_cost` is *Settled by use*: the scheduler reads it ([#31](https://github.com/richard-berg/honest-onions/issues/31)). A load rounds up to a whole percent. A step's checks are spread evenly inside it (the count given, or one per full interval, at least one), and a check that would collide with another step's moves later. An intermittent op whose Technique has no polling defaults is an issue, and the scheduler assumes 100% (over-reserving the cook is safer than double-booking).
    - **No `load` field:** polls express any share (40% is 24 s of every minute) and also give focus mode its reminders; two notations for one fact would conflict. An editor may offer an attention slider that writes the interval.
    - A step that leaves the hands mostly free but **keeps the cook at the stove** (deep-frying, watching caramel) is a station restriction, not a share ([#27](https://github.com/richard-berg/honest-onions/issues/27)).
- **Duration:**
  - a range or distribution (min / typical / max, or distribution parameters);
  - **a function of quantity:** constant, linear, or batched (capacity C per batch, time per batch, optional overhead per batch).
    - **Batched notation** (*Settled* by the operator 2026-10-31, #4): `"duration": { "per": "<capacity>", "batch": "<time>" }`, e.g. `{ "per": "3/4-7/8 [lb_av]", "batch": "~5 min" }`. It carries capacity, not a batch count, so a bigger recipe means more batches; a source's count ("in four batches") stays in provenance.
    - **Counting batches** ([#304](https://github.com/honest-onions/honest-onions/issues/304)). Use ceil(amount / `per`) with range midpoints. Get the amount from the [marked input](#duration-quantities). Report an issue when no usable amount is available.
    - **Overhead** (*Proposed*, #304): an optional `"overhead": "<time>"` beside `batch` is added once per batch (unloading, reheating the pan).
    - **Per-item steps** (*Proposed*, driver 2026-12-23, [#339](https://github.com/richard-berg/honest-onions/issues/339); "roll the next one while one cooks"): no new field. A per-item step is a batched duration whose `per` is one item: `batch` is the food's time per item, and the cook's hands time per item is the attention's share of it (all of an `active` step; the polls of an `intermittent` one). Writing a per-item step this way is enough to make it pipeline.
    - **Pipelining** (*Proposed*, same): step A feeds step B item by item when both are per-item steps over the same count n ≥ 2, A's output goes only to B, B's food comes from no other step, and they don't need the same item of equipment. With food times a and b and hands times h(A) and h(B), one item leaves every cycle = max(a, b, h(A) + h(B)). A runs for (n − 1) × cycle + a. B starts a after A does and runs for (n − 1) × cycle + b. Each step's cook load is its hands time ÷ the cycle, rounded up; if rounding takes the two over 100%, the cycle grows by whole seconds until it doesn't. So the pair takes a + b + (n − 1) × cycle, and they overlap although B's food comes from A. Three or more per-item steps in a row don't pipeline. A replan moves the two steps, not single items.
    - **Pipelining details** (*Proposed*, driver 2026-12-23, [#439](https://github.com/richard-berg/honest-onions/issues/439)): a per-item duration has `per` exactly one named unit (`"1 {tortilla}"`, no range or `~`) and no `overhead`. n is the whole items each step measures, as batched durations do. Neither step is tethered, has a control edge, or takes an addition while it runs. "The same item of equipment" means the kitchen can't give both their equipment at once. Between the two, no move or hand-wash time is left: the cycle already holds both. Each pipelined task's range is its own duration. When the first step ends late while the second is running, a replan ends the second no sooner than b after the first ends: the last item still needs its own time (review of #439).
- **Endpoint:**
  - sensory ("until golden") or measurable ("internal temp 165 °F");
  - the time estimate is advisory when an endpoint exists.
  - **By state** (*Settled* by the operator 2026-10-31, #4): a measurable endpoint may be a table keyed by a state param, like a duration table: `"measurable": { "by": "doneness", "medium-rare": "125 [degF]", "medium": "135 [degF]" }`. Cards list every row; the cook's state picks the one that applies.
- **Storage** (*Settled* by the operator 2026-10-13; replaces the single hold window):
  - Storage is an attribute of what a step outputs, not a step. A Product, an Implementation's output, or an op carries `storage`: one entry per condition, e.g. `[{ "condition": "fridge", "max": "7 d" }, { "condition": "freezer", "max": "12 mo" }]`. No condition means as made (`max: "0 s"`: serve at once).
  - **Waiting for a step or for serving** (*Settled*, #141). When every storage entry names a condition, any positive wait requires one of those conditions. Choose the shortest limit that covers the wait and whose storage steps fit. For example, whipped cream with only a 2-hour fridge entry goes in the fridge even for a 90-minute wait. An immediate handoff needs no storage. If a replan or a timeline edit introduces a wait that needs an unplanned condition, report it. An as-made entry allows its written or imputed limit, and an output with no storage entries keeps the default as-made limit.
  - An entry may say how to get the food in and out: `enter` ("cool uncovered 1 h, then refrigerate") and `exit` ("thaw a day in the fridge", "warm on the counter to 65-70 °F"). These come from the source or the condition lexicon's defaults; never from engine code.
  - **Condition notation** (*Settled by use*, [#62](https://github.com/honest-onions/honest-onions/issues/62)). A `condition` names a place and can add comma-separated qualifiers, as in `"fridge, wrapped"` for [pie dough](../fixtures/recipes/pie-dough.json). The [storage tests](../packages/engines/test/storage.test.ts) cover qualifiers and lookup by place or alias.
    - **Condition lexicon** (*Proposed*, driver 2026-12-21). The [lexicon](../packages/reference-data/storage-conditions.json) lists `as-made`, `fridge`, `freezer` and `counter`. It supplies default `enter` and `exit` steps and their time models. Recipe cards label inherited steps. An explicit step takes precedence. An unlisted place supplies no defaults.
  - **Opened packages** (*Settled by use* for the `opened` qualifier, #62). On a Product, `"fridge, opened"` applies to a bought package after opening. For example, the scheduler excludes the [stock carton's limit](../fixtures/recipes/stock.json) when it looks up storage for homemade stock.
    - **Package limits** (*Proposed*, [#131](https://github.com/honest-onions/honest-onions/issues/131)). Record a limit only where USDA FoodKeeper gives one for after opening. The stock and heavy cream cartons have one. Plain milk has a package use-by date and half-and-half has a limit from purchase. Applying limits to bought packages belongs to the pantry ([#106](https://github.com/honest-onions/honest-onions/issues/106)).
  - A parent or a meal plan owns the concrete "cool and store until service" step (or the scheduler places it, using the entry's `enter` and `exit`). The child's `max` constrains how far ahead it can be made.
  - Cooling that changes the food (a custard setting, a filling cooling before assembly) stays a step, or a state the parent requires.
  - A parent's `use` may carry a `hold` that only **tightens** the child's storage for the same condition.
  - min/max rests ("rest 10–30 min") stay in the op's duration.
  - **Required states** (*Settled* by the operator 2026-10-11). Record the state the next step needs. Dough can reach rolling temperature immediately or after chilling and tempering. The scheduler chooses when to use the storage entry's `exit` step.
    - **Notation** (*Settled by use*, [#29](https://github.com/honest-onions/honest-onions/issues/29)). The consuming [data edge](spec/recipe-graph-2.md#63-data-edges) carries `requires`. The blind-baked shell's `roll` step takes `{ "from": "dough", "requires": { "temp": "65-70 [degF]" } }`. [Expansion](../packages/engines/test/requires.test.ts) preserves this requirement when scaling. Another use of the same child can omit that requirement.
- **Loops:** represented as batched or periodic durations on one op ("sear in batches", "baste every 15 min"). The recipe graph stays acyclic.
- **Vessel occupancy** (*Settled* 2026-10-11; inspired by Kumbhakern et al.'s Transfer/environment lineage):
  - Each output port records **which vessel holds it**.
  - A vessel stays occupied until a consumer moves the contents out, through an op with Technique `transfer`.
  - It then becomes *dirty-with-residue* (fat, fond). The next op can **reuse** the residue as an input ("cook the mushrooms in the bacon fat") or require a clean step.
  - This is how the scheduler knows when a pan becomes free.
  - **First rule** (*Proposed*, driver 2026-12-21, [#27](https://github.com/richard-berg/honest-onions/issues/27)): an equipment type marked `vessel` holds a step's output from the step's end until a later step that uses the same recipe slot, and draws on it, starts. When two steps feed one slot, neither is taken to hold it. A slot takes any kitchen type that can serve it (a Dutch oven for a second pot), preferring the first; a slot first served by an unattended-safe type never moves to one that isn't. When that placement leaves a wait in a vessel another step needs, the scheduler places again keeping it free, within the storage limits, and takes the result only if it breaks fewer constraints ([#347](https://github.com/richard-berg/honest-onions/issues/347)); what still collides is reported.
- **Equipment state:**
  - ops declare equipment with properties (oven @ 425 °F, burner ≥ medium, 12" skillet);
  - the scheduler inserts **preheat** and **cleaning** ops and detects conflicts, such as two oven temperatures at once or not enough clean spatulas.
  - **Cleaning** (*Proposed*, driver 2026-12-22, [#348](https://github.com/richard-berg/honest-onions/issues/348); the scheduler implements it, with the limits below): a type with a `clean` time that an op uses is **dirty** when the op ends.
    - **One physical item per slot.** A recipe slot (`skillet`, `bowl`) is one item through every step that uses it, so it needs no cleaning between those steps (the vessel rule above already holds it). A *different* slot of the same type is another item or the same one washed.
    - **Reuse needs a clean item.** When a step starts a slot and every kitchen item of its type is busy or dirty, the scheduler inserts a **cleaning op** right before it: active (cook load 1), as long as the type's `clean`, with `kind: "clean"`, named `clean@<type>`, and holding the item. A type with a free clean item gets none.
    - **Residue is not dirt to wash.** A step that draws residue from the output port of the step that dirtied the item (`pour_off.residue`, the bacon fat in the tortillas) reuses the item as it is: no cleaning, and the item stays dirty for the next different slot.
    - **When the cook can't fit it**, the scheduler reports the cleaning step as it reports any over-booked step; it never drops it. Cleaning is off without a kitchen (nothing says how many items there are). Consumable types are never cleaned.
    - **v0 limit:** the scheduler adds a cleaning op before placement, so the cook's load and the equipment account for it, only between two slots the recipe already orders (an op of the earlier slot is an ancestor of an op of the later), and not where no-wait edges or control edges tie the two slots together. Two independent slots on one item get no cleaning yet: choosing their order would fix a sequence the placer should find.
  - **Oven state** ([#26](https://github.com/richard-berg/honest-onions/issues/26); the scheduler implements it; *Proposed* until the operator ratifies it):
    - an equipment type with a `preheat` time is **stateful** (the oven, the waffle iron). The scheduler tracks each item on its own: one oven has one state at a time, and its `holds` (two racks) is its capacity;
    - an op's state on such a slot is its `effects` value, else its `settings` value (`{ "oven": "375 [degF]" }`, `"broil"`). Ops in one item at once must share the state; two sheets at 400 °F share the oven, a 350 °F and a 450 °F bake take turns;
    - an op with `effects` changes the state itself: the recipe's preheat, "lower the oven to 350 °F", or the pie's "lower to 375 °F and keep baking". A `preheat` op takes the whole item, so nothing else is in the oven while it heats;
    - any other run of one state on an item starts with an **inferred preheat**: the type's `preheat` time, right before the run, with the item empty and no cook load, so it overlaps the cook's other work. A temperature change takes the same time as a preheat in v0. The oven stays at its state between runs; turning it off is not modeled;
    - **within one recipe**, the scheduler bridges the recipe's own preheats to its steps ("the oven state comes from the preheat's effects"). A step on the oven that names no setting takes the temperature the recipe's preheats set, if they agree on one (else "on"): the cornbread's butter browns at 425 °F. A preheat comes before the recipe's steps that need its temperature, unless they come before it. A preheat with no time takes its type's.
    - **Sharing a run** (*Settled* by the operator 2026-11-01, #10): ops at the same state share an item already at it, within its `holds`, instead of each taking a turn with its own preheat. The sous vide circulator is stateful too: a duck breast (135 °F, 1 h) goes into a bourguignon's 24-hour 135 °F bath while it runs. States compare as written, so a fixture writes one unit for a shared temperature. To find such schedules, the scheduler also tries placing the longest hold on a stateful item first (rule `heat`). Sharing never beats a storage limit: in the ChefSteps tasting menu, the fries' bath on the day of serving pushes the beef's to end early, and the beef's 4-hour wait is reported (below).
  - **Unattended** (*Settled* by the operator 2026-10-31, #24; revised 2026-11-01, #123): leaving a step alone needs two things.
    - **Safe to leave:** a passive step may run while the cook is away (outside the Cook's availability windows) only if all its equipment is unattended-safe and its Technique isn't marked *never unattended*. EquipmentType carries `unattended`: true for the fridge, the freezer, the counter, and self-limiting appliances (slow cooker, rice cooker, bread machine); false for the oven, stovetop, and grill. A household's EquipmentItem may override it (some households leave a low oven on). There is no per-op flag until a fixture finds a hazard its Technique doesn't carry.
    - **Someone to stop it:** the end of a passive step is a moment the cook must be present (taking the pie out), unless the step's duration range can stretch until the cook is back. A fridge chill of "2 h to overnight" or a marinade of "1–12 h" stretches; a 25-minute bake doesn't.
- **Pan-area scaling** (*Settled* by the operator 2026-10-31, #5; G8 v1):
  - round pans record shape, count, and diameter as equipment geometry;
  - the scale helper computes the exact area ratio from diameter squared and pan count. When the batter scale differs from it, the helper warns that depth and bake time change and **suggests** the area-matched scale ("scale the batter down about 15% for 2 9-inch round pans"); the cook confirms;
  - this is not a fit/capacity guarantee or bake-time formula. It never swaps pans or changes a requested scale on its own.
- **Baking in rounds** (*Settled* for [the three-layer cake](../fixtures/recipes/baking.json), #22). Three pans bake all the layers together. Two pans bake two layers first, then the third when a pan is free. Each round needs 30 minutes in the oven and 60 minutes cooling in the pans. The last portion of the same batter can wait 90 minutes from portioning. This leaves no time for a late release or any extra turnaround. A delay breaks the hold, and one pan is a shortage.
  - *Experimental implementation.* A vessel slot can declare an alternate pair of counts in its [open equipment metadata](fixture-authoring.md#fixture-conventions). Each round uses the same slot and the original step times. Both draws share the original storage limit. Grouping steps to make a recipe ahead still respects positive written storage limits. The last step of the first round releases the vessels before the second draws its food. Assembly waits for both rounds. A repeated step adds `#2` to its expanded path for this Cook. The recipe, ingredient quantities and area calculation keep the original batch size.
  - The scheduler counts pans by type. Diameter matching remains open (#27). The [sample kitchen](../packages/reference-data/kitchens/typical-us-apartment.json) has two 9-inch round pans. The three-layer timing above assumes 8-inch pans as written.

## Equipment

### Types and recipe slots

An **EquipmentType** describes a kind of equipment, such as an oven, burner, stand mixer, 12-inch skillet, 3 qt bowl or spatula.
Capacity can refer to volume, burner count or rack count.
The [equipment registry](../packages/reference-data/equipment-types.json) contains CC0 reference data.
The [recipe-schema package](../packages/recipe-schema/src/schema.ts) defines the schemas.

Each type has a [checked `id`](spec/reference-ids.md), a `slug`, a `name` and optional `aliases`.
The registry resolves a slug or alias to the type ID.
For example, the slug `bowl` and the alias `mixing-bowl` identify the same type.

A recipe slot specifies one `type` or a `choice` of types.
Slots, choice options, `satisfies` lists and inventory entries use checked type IDs.
The command `pnpm hon check` fails if a slot names an unknown type.

| Type field | Meaning |
| --- | --- |
| `unattended` | Each type must say whether the cook can safely leave the item running unattended. |
| `holds` | The maximum number of operations one item can serve at once. The default is 1. An oven with two racks has `holds` of 2. A fridge uses `"unlimited"`. |
| `preheat` | The time the item takes to heat up. |
| `vessel` | The item holds food between steps. Examples include bowls and pans. |
| `consumable` | The cook uses up supplies such as foil, twine and plastic wrap. The scheduler never reserves them. |
| `satisfies` | The types this type can replace. A Dutch oven can replace a pot. Substitution is transitive and never implies the reverse. |
| `clean` | The time the cook needs to wash the item between uses. |

**Open** — Size matching could let a 5 qt bowl fill a slot that requires a 3 qt bowl.

### Kitchen profiles and household inventory

An **equipment snapshot** lists the items in a kitchen profile or a household inventory.
A household can start with a template such as the [typical US apartment kitchen](../packages/reference-data/kitchens/typical-us-apartment.json).
Each **EquipmentItem** records the type and can include a `count` and free-form `attributes`.
The count defaults to 1.
The household can override the type's `holds` and `unattended` values.

Before scheduling a Cook, a household member can select **Edit household kitchen** on the recipe page.
The [editor](../apps/web/src/ui/kitchen-editor.tsx) lets the member change counts, remove items or add equipment from the registry.
The preview checks the inventory against the equipment types for the selected steps.
It includes alternatives and steps in pinned sub-recipes.
The scheduler checks counts and capacity.

Only **Confirm kitchen** saves the inventory and its explicit overrides on the [server](../apps/api/src/kitchen.ts).
The first save requires that no profile exists.
Each update must match the revision the editor loaded.
The server limits the total count to 1,024 items because the scheduler allocates one lane per stateful item.

For each new Cook, the server resolves the inventory against the registry.
If the household has no profile, the server uses the typical US apartment template.
The Cook keeps the resolved snapshot privately with its timeline.
It includes each item's type ID, count, attributes, capacity and unattended setting.
Replanning uses the Cook's own snapshot, even if the household changes its inventory.
For older Cooks without a snapshot, replanning uses the same template.

Recipe requirements and planned equipment assignments do not establish ownership.

**Open** — For inventory suggestions, record which items the household confirms it used in past Cooks.

### Operation effects and validity windows

An operation can declare `effects` on any equipment slot it uses.
A **requirement** specifies the state the physical item in that slot must already have.
An **effect** specifies how the operation changes that item.
A later operation can require a state that an earlier operation creates as a [side effect](decision-log.md#equipment).
Releasing an item frees its capacity and preserves its state.

Each fact about the item has its own lifetime.
A transient fact holds only within its declared **validity window**.
An explicit transition can invalidate the fact sooner.
If the state is missing, expired or invalid, report the unmet requirement or use a declared way to restore the state.
Never guess how long cooling takes. The model requires no thermodynamic simulation.

For example, a skillet can retain both heat and fond.
After the heat window ends, the cook can still use the fond for a sauce unless a step removes it.
A step that requires a clean cutting board can rely on a cleaning effect.
A step that requires a grease-free mixing bowl can rely on a degreasing effect.
Neither waiting nor emptying the vessel establishes cleanliness.

In the [carbonara example](../fixtures/probes-yaml/carbonara.yaml), `drain` leaves the pasta in the `colander`.
Hot water flows into `big_bowl` and warms it.
The cook saves some water in `reserve` and discards the rest in `discard_water`.
The bowl is now empty and available. The step `return_pasta` requires a warm bowl.

| Case | Expected result |
| --- | --- |
| Release the bowl while warm | The same empty bowl satisfies `return_pasta` within the window. |
| Assign an identical second bowl | The second bowl inherits no warmth from the first. It cannot meet the requirement on that basis. |
| Delay `return_pasta` past the window | The original warming no longer satisfies the requirement, even on the same bowl. |
| Rinse the bowl with an explicit cooling effect inside the window | The rinse invalidates the earlier warmth before it would expire. |

**Open** — Define how recipes specify requirements, validity windows and durations.
Include these four cases in the scheduler tests.

### Scheduling equipment

Steps at the same temperature can share an oven within its `holds` capacity.
A vessel stays occupied until a transfer removes its contents.
See *Vessel occupancy* and *Equipment state* in the [time model](#time-model-on-op-settled-all-of-the-following-are-in-the-v1-data-model) for the limits on sharing, cleaning and unattended use.

**Open** — The scheduler implements the following rules, which still need [operator approval](decision-log.md#equipment).

- It uses `satisfies` to find substitutes.
- For types with a `preheat` time, it tracks heat per item.
  It uses the operation's `effects` if present, falls back to `settings` and adds missing preheats.
- It infers when a vessel holds food between steps.
- If two slots reuse an item in a fixed order, it can insert a wash between them.
  The wash takes the time in `clean`. The scheduler preserves residue that a step uses as an input.

### Explicit Cook assignments

For exclusive items, the caller supplies [physical item assignments](../packages/engines/src/schedule/item-states.ts) through `ScheduleOptions.items`.
Each assignment gives the item's type and identifies each use by its expanded task path.
Scheduling, validation and replanning check these assignments after placement.

- At the start of a task, check each requirement on the assigned item.
- At the end of the task, each effect sets or clears one named fact.
- Measure the age of a fact in whole seconds from the end of the task that sets it.
  If the fact has a maximum age, the limit is inclusive.
- A hold keeps the item occupied until the named next task uses that same item.
  Chain holds for successive draws.

For example, in the [guava recipe](../fixtures/recipes/plated.json), charging the siphon can establish pressure and reserve that siphon until the pour.
The pressure describes the siphon. It says nothing about the state of the liquid.

If the kitchen has only one item of a type, an explicit hold between slots prevents an inferred wash between them.
Every use of that lane counts toward occupancy, including a wash on an edited timeline.
With interchangeable items, the caller supplies all uses and transitions for each tracked item.
Simultaneous zero-duration uses of the same item are ambiguous and fail validation.

**Open** — The scheduler does not yet derive these assignments from recipe slots.
If an assignment causes a conflict, the scheduler reports it without trying a different placement.

## Household

A Household has members and roles. Its library is a private namespace.
The Household records its equipment. Its preferences specify units and a default kitchen profile.

The Household shares a pantry, grocery lists and a [meal plan](#cook-an-execution-instance).
More than one person can edit these records at the same time.
The app uses [different sync rules](technical-design.md#adr-005-two-sync-models-settled) for these shared records and for recipes.

## Cook (an execution instance)
- *Settled:* separate from the Recipe definition, like a workflow run vs. a workflow definition.
- **Bindings:**
  - the Version, through its Lock;
  - the scale or demanded quantity;
  - the **serve-by deadline**;
  - for each reached choice, its `path`, selected `option` and `by` (`parent`, `cook`, `preference` or `default`, in priority order). The path and option identify the selection within the recorded Version. Replay uses that decision even if preferences have changed.
  - an equipment snapshot, with each item's `unattended` resolved (type default, then household override);
  - the **lexicon version**: the content id of the Technique lexicon whose defaults (polling, attention, duration, never unattended) the schedule used (*Settled* by the operator 2026-11-01, #123). Lexicon defaults live outside the recipe's Version, so without it a Cook couldn't reproduce its schedule;
  - the cook or cooks (one in v1);
  - the cook's **availability windows** (*Settled* by the operator 2026-10-31, #24): a list of `[start, end]` times when the cook can be in the kitchen ("today 5–7 pm", "Sunday 2–6 pm"). The default is one unbounded window ending at the deadline. An earliest start is the one-window case;
  - the **schedule mode**: `jit` or `relaxed` (see *Schedule*).
- **Schedule:** computed with list scheduling, constrained by resources and working backward from the deadline. It replans live when a step runs late.
  - **Objective** (*Settled* by the operator 2026-10-31, #24). Times are integer seconds relative to the deadline T = 0. Every schedule meets the hard constraints:
    - data edges are finish-to-start, and control edges as in *Edges*;
    - each edge's wait (the consumer's start − the producer's end) is between 0 and the storage `max` for the chosen condition;
    - **where no `max` is written, one is imputed** (*Settled* by the operator 2026-11-01, #10), by condition, from USDA FSIS guidance (checked 2026-11-01): **as made, or any condition but the fridge and freezer, 2 hours** ("Never leave food out of refrigeration over 2 hours", the Danger Zone page); **fridge 3 days** ("Leftovers can be kept in the refrigerator for 3 to 4 days"); **freezer 3 months** (FSIS: 3 to 4 months for quality; frozen food is safe indefinitely). An imputed limit is a hard constraint like a written one. Every report of it says it was imputed and asks for a real limit; the timeline marks a step "keeps ≤ 2 h, imputed" where the wait uses at least half of it. A preheat makes no food and gets no limit. Hot holding at or above 140 °F has no FSIS time limit; a recipe that holds hot writes its own;
    - **making ahead past an as-made limit** (*Proposed*, driver 2026-12-21, #30): the as-made limit holds wherever it can. Only when it breaks a constraint may an output wait in a listed condition that keeps it longer (a chili that is `0 s` as made and 5 days in the fridge), and the timeline names the condition. A condition with no `max` stretches a written as-made limit only if it is the fridge or the freezer. A condition qualifies only if its written `enter` and `exit` steps (least durations) fit before the first draw that needs storage (#371); they are placed like any other step, right after the producer and right before the first consumer (or serving) that waits past the as-made limit, so the windows and the cook's other work apply to them (#383). The scheduler chooses the condition from a first placement without them, then places again with them; where the second placement would choose another condition or break more constraints, they are only added to the first timeline, and the timeline reports those outside the windows. Earlier draws come directly from the producer. Each addition to a running step counts as a separate draw. Equipment cleaning consumes no food. When a condition covers the last draw but no qualifying condition’s steps fit before the first stored draw, the timeline reports the minimum time needed and the time available. Validation and replanning count the cook load and check the windows of appended steps while keeping the first placement’s dependencies. A consumer whose `in` item `requires` a state takes only a condition with an `exit` step, which is the bridge, and the timeline says so when none has one (#373). Freshness counts the chosen condition's limit (#374);
    - equipment capacities and states hold;
    - the cook's load (*Time model › Cook load*) never exceeds 100%;
    - every step with a nonzero load lies inside one availability window. Passive steps may run outside the windows only if they are safe to leave, and their end needs the cook present unless their duration can stretch until the cook is back (*Equipment state › Unattended*);
    - **squeezing a hands-off step** (*Proposed*, driver 2026-12-21, #381): a lone step safe to leave that can't start where placement asks, because the cook is away, may be shortened to the least its range allows, keeping its end, when the cook is present at both new ends;
    - outputs are ready by their serve-by times.
  - **Schedule goals.** Among valid schedules, the scheduler prefers lower scores.
    - **Freshness (F)** (*Settled*) is the sum of each wait divided by its freshness allowance.
      Only finite, positive allowances count. The scheduler rounds the total to three decimal places.
      - On each food edge the wait runs from the producer's finish to the consumer's last draw.
        An ordering edge alone (`after`) counts to the consumer's start.
        The wait until serving also counts for a final output.
      - The usual allowance is the written or imputed storage `max` for the chosen condition.
        A written limit governs both freshness and validity, even if it equals the default.
        For food that improves with time, the recipe specifies a minimum duration or a required state.
      - **Food in a hot pan.** (*Settled*) A [shorter allowance](decision-log.md#schedule-goals) affects freshness and placement priority only.
        The scheduler applies it when all these conditions hold.
        - The imputed 2-hour limit remains the hard constraint. The scheduler does not extend it for storage.
        - The producer uses a [Technique on the scheduler's list for hot food](../packages/engines/src/schedule/operations.ts), such as sautéing.
          Draining, transferring and mixing do not qualify.
        - The consumer takes food from that producer. Both use the same slot in the same recipe instance.
          The slot permits only cooking vessels, such as pots, pans and pressure cookers.
          This check needs no kitchen profile.
      - The [scheduler](../packages/engines/src/schedule/model.ts) and [exact oracle](research/scheduler-oracle.md#hot-pan-freshness-and-storage) use 10 minutes for this allowance.
        A 12-minute wait after sautéing in the same pan adds 1.2 to F.
        With a written 2-hour limit it adds 0.1. Both waits are valid.
        The cook can [chop herbs before sautéing or during a hands-off simmer](../packages/engines/test/schedule-hot-pan.test.ts).
      - **Immediate use.** If the source explicitly requires immediate use, the [conversion prompt](../packages/conversion/src/prompts.ts) requests an as-made `max` on the producing step.
        It specifies the source's time limit or 90 seconds if the source gives none.
        Heat, step order and advice to serve warm do not imply immediate use.
    - **Span (S)** runs from the first work that needs the cook to the overall deadline.
      The scheduler ignores steps that take no time. If no work needs the cook, span is zero.
    - **Overload (O)** sums the work above 70% of the cook's capacity in each 20-minute window.
      Windows start every 5 minutes. The target is 14 minutes of full attention per window.
      Steps that must follow each other without delay can exceed this target.
  - **Modes** compare the goals in order. The first difference that exceeds the tolerance decides which schedule wins.

    | Mode | Goal order | Effect |
    | --- | --- | --- |
    | Just in time (`jit`, default) | Freshness, then span | Keeps work close to use. The cook can be busy at the end. |
    | Relaxed (`relaxed`) | Overload, freshness, then span | Can move work to an earlier window, including steps to store food and prepare it for use. |

  - **Tolerance** defaults to 5% of the larger score for each goal.
    For span and overload, the minimum tolerance is 10 minutes.
  - **No penalty for switching dishes.** Tracking several recipes is the app's job, not the cook's. Moving between stations (sink, counter, stove) or washing hands is real time, modeled as a transition between steps ([#27](https://github.com/richard-berg/honest-onions/issues/27)), not as a preference.
  - **Station transitions** (*Proposed*, driver 2026-12-22, [#349](https://github.com/richard-berg/honest-onions/issues/349); builds on *Settled* #24: real time, not a preference):
    - **Stations** are the places a cook stands: `stove`, `oven`, `counter`, `sink`. `reference-data/stations.json` (CC0) lists them and says which equipment types work at which (`burner`, `skillet`, `pot` → stove; `oven` → oven; `bowl`, `cutting-board`, `chef-knife` → counter; `colander` → sink). No schema change: a recipe never names a station.
    - **An op's station** is the station of its first equipment slot that has one. An op with none has no station and never causes a transition.
    - **Moving** (default `~30 s`, in `stations.json`): when the cook does two steps of nonzero load back to back at different stations, the scheduler adds an inferred active task `move@<station>` between them with `kind: "move"` and the destination station in `target`. It takes the gap if the gap is long enough, else it pushes the earlier step. Overlapping steps, or a passive step between them, need no move. The move sits right before the later step, or else right after the earlier one when the first place is outside the availability windows or breaks a tether; steps that may not wait (a no-wait group, a control edge) get no move and no issue.
    - **Hand-washing** (default `~30 s`, at the sink): after a hands-on step with a **raw** input, before the cook's next hands-on step, at any station (the step with the raw input needs none). The wash sits right after that step, or else right before the next one; steps that may not wait get no wash and no issue. `stations.json` lists the raw Products by id (`beef`, `poultry`, `pork`, `fish`, `shellfish`, `egg`); an `is_a` descendant counts, through `isA()`. Only direct inputs count: food a step made from raw meat is not tracked.
    - **No goal of its own:** a transition is load like any step, so span and overload already see it.
  - **Tethered steps** (*Proposed*, same issue; builds on *Settled* #123: a station restriction, not a share):
    - **Notation:** a Technique property `tethered` in the lexicon (deep-fry, caramelize, temper chocolate). It has no op field, so no `format-change`. Until the engine reads a lexicon file, `stations.json` lists the tethered technique ids.
    - **Effect:** while a tethered step runs, every other step of nonzero load must be at the same station. A step of load 0 never conflicts. A tethered step with no station blocks all other nonzero-load steps. A cleaning has no station; an addition is at its step's station. `validateTimeline` reports a violation.
  - **Ties** after the goals: when replanning, the schedule that moves already-planned steps least (a late step shouldn't reshuffle the evening); then stable node ID order, so the result is deterministic.
  - **Preference:** each user picks Just in time (the default), Relaxed, or Ask; any Cook may override it, and the Cook records the mode it used. *Ask* computes both modes and asks only when they differ by more than the tolerance on any goal or put a step in a different window. Most single dishes give the same schedule in both, so it asks nothing.
  - **Making ahead and meal prep** are the same engine, not a separate mode: several serve-by times ([#32](https://github.com/richard-berg/honest-onions/issues/32)), several availability windows, and storage limits ([#30](https://github.com/richard-berg/honest-onions/issues/30)). Freshness moves the stock to Sunday only when it doesn't fit tonight; Relaxed moves it to make room. The app may present it as a "meal prep for the week" flow.
  - **Shortest span is not a mode.** Its one benefit, a later start, is a constraint ("I can start at 5:00"), served by the availability windows. "Least hands-on time" isn't one either: the recipe fixes the sum of active durations, apart from storage steps.
  - **Implementation v0** ([#25](https://github.com/richard-berg/honest-onions/issues/25); `@honestonions/engines/schedule`, `@experimental`):
    - `schedule(exp, lib, { mode, equipment, available })` returns tasks (times relative to T, cook load, lanes, duration range), the goals F, S, and O, and issues; `validateTimeline` checks any timeline against the hard constraints; `pnpm hon schedule <impl> --serve-by HH:MM [--start HH:MM] [--mode jit|relaxed] [--equipment kitchen.json]` prints it;
    - each task has a `kind`. A recipe operation is a `step`. The scheduler adds `preheat` and `clean` tasks with an equipment `target`, `move` and `wash` tasks with a station `target`, and `storage` tasks with `phase` set to `enter` or `exit` and the producing step’s path in `source`. Cook events refer to the task by its stable `node` ID. Read the action from `kind` even when the ID also names the action.
    - durations are typical values: the middle of a range, the minimum of an open one ("at least 4 h"), the cook's state in a table, and per-unit timing based on the [duration quantity](#duration-quantities).
    - heuristic: backward list scheduling, run with three priority rules (shortest storage limit first; longest chain of work before it first; longest hold on a stateful item first, #10). The timeline that breaks the fewest hard constraints wins, then the better by the mode's goals. A one-pass placer can miss a valid timeline that needs a whole chain moved earlier (the tasting menu's fries a day ahead, so the beef can hold the bath until dinner); the gap is reported, not hidden. Ops joined by no-wait edges are placed as one group, laid out back to back; a wait the group itself forces (the carbonara's pasta waits while the water is reserved and the sauce tempered) is allowed. Each equipment slot takes units from the kitchen items that can serve it, the first type preferred, while the op runs (a stateful slot: the first type only);
    - oven state ([#26](https://github.com/richard-berg/honest-onions/issues/26); *Equipment state › Oven state*): a stateful slot binds to the first item that fits, and a run of a state with no step that sets it keeps room for its preheat while ops are placed. Inferred preheats are added after placement as tasks with `kind: "preheat"` (`preheat@oven`, `preheat@oven#2`; numbered items such as `oven 2` when the kitchen has several), and each task lists its `settings` by resource. `validateTimeline` reports two states at once, over-full items, and runs nothing heats. The text timeline shows `oven @ 375 °F` and marks inferred preheats;
    - control edges ([#28](https://github.com/richard-berg/honest-onions/issues/28); *Edges › Control edges*): a start-when op starts exactly when its `from` op starts, or `offset` after; a finish-together op ends exactly when its `with` op ends. Data edges win: an edge the timeline can't meet is reported ("b: should finish together with a, but ends 5 min later"), by `validateTimeline` too;
    - several Cooks (*Proposed*, driver 2026-12-23, [#413](https://github.com/richard-berg/honest-onions/issues/413)): `combineCooks([{ name, expansion, serveAt?, serveBy? }])` puts each Cook's node paths and output ports under its name (`mon/bake_ajar`) and returns one expansion with its serve-by times, so `schedule`, `replan`, and `validateTimeline` treat a week's dinners as one problem: one cook, one kitchen, and freshness decides what a prep window makes ahead. A sub-recipe two Cooks use is made once for each; batching across Cooks is not done;
    - not yet: the cook's presence to start a preheat (an inferred preheat has no cook load, so availability windows don't move it).
- **CookEvents:** step start and stop, timer events, notes, photos, a rating, and deviations ("used 2 onions").
- **Meal planner entries are planned Cooks** (*Settled* 2026-10-11; G12, [roadmap](roadmap.md#decision-log) D3).

## Timing telemetry
- **TimingSample:** derived from CookEvents and keyed by (implementation, stable node ID, version, quantity, equipment, user).
- *Settled:* opt-in, private by default. An anonymized aggregate feeds commons estimates.
- **Estimator v1:** commons prior × a per-user speed multiplier, with shrinkage and robust outlier handling (G10).
- *Local experiment* ([#111](https://github.com/richard-berg/honest-onions/issues/111)): `estimatePrivateStepTime` uses synthetic CookEvents attributed to one user, the household's current grant and a supplied prior in seconds. It compares the same bound Version, Implementation, expanded step path, canonical quantity text and equipment lanes. Each Cook contributes at most one elapsed interval in milliseconds. Without eligible history the prior stands. Stored CookEvents lack user attribution. The experiment has no route, persistence or connection to the synthetic export prototype.
- *Local experiment* ([synthetic timing export v1](../apps/api/timing-export/README.md)): Each public Implementation and stable node pair must meet a caller-supplied threshold of distinct opted-in contributors. The row contains only those IDs, the contributor count and the exact mean time in seconds. The format has its own version and no connection to household data.

## Provenance
- **Per Version:** source URL, author, publication, retrieval date, import method, and license status (`private-source`, `paraphrased`, `original`).
- **Per node:** the source span(s) the node came from, and whether its prose is original, paraphrased, or verbatim (verbatim is allowed in private only).
- Publishing to the commons requires there be no verbatim prose (see [product-requirements](product-requirements.md#content-scraping-and-legal)).

## Maturity levels
*Settled:* explicit levels plus lint suggestions. Levels gate features.

| Level | Meaning | Unlocks |
|---|---|---|
| L0 | Raw import: an ordered chain of `op` nodes, with ingredients as unparsed text | Display, basic timers |
| L1 | Structured ingredients: quantities, units, and resolved Products | Scaling, shopping list, nutrition |
| L2 | Explicit DAG edges, time models, equipment | Scheduler, focus mode, conflict detection |
| L3 | Uses canonical Products and Implementations; full conversion facts; paraphrased prose | DRY updates, publishing to the commons |

`Implementation.maturity` may record one of these levels; recipes without it remain unclassified (*Settled* by the operator 2026-10-31, #6). An L0 import stores `raw_ingredients` as unparsed strings and its ordered steps as a chain of generic `op` nodes. L0 can be displayed, but expansion (including scaling and shopping-list generation) is refused until ingredients are structured at L1 (*Settled* by the operator 2026-10-31, #6; `raw.json`).

**Offline commons preview** (*Experimental*, #113). The publication threshold remains open. The [household report](../apps/api/src/sharing-preview.ts) compares the L2 minimum in the [product requirements](product-requirements.md#content-scraping-and-legal) with L3 in the table above. It checks the declared level of the selected Version and each accessible locked child, including non-default options. Private children stay unread. A missing level leaves both comparisons unknown.

The [preview](../apps/api/src/commons-preview.ts) withholds the sample for L0, L1, unclassified Versions, invalid recipe graphs or incomplete reviews. A reviewed L2 Version can show where the proposals differ. Only separately approved synthetic data reaches the sample page. The preview records no consent, grants no rights and publishes nothing. The [SSR framework](technical-design.md#adr-010-public-commons-web-ssr-proposed-later-phase) remains open.

**Lint examples:**
- "4 cups onions, chopped" is a hidden sub-recipe → extract a `use` of `onion, chopped`.
- "Chicken breasts, dry-brined overnight" → extract it, and note the 12–24 h make-ahead window that moves the start of the Cook.
- An op lacks equipment.
- An oven temperature is missing.
- A spatula is reused without a cleaning step.
- An output has no consumer.
- An op has no attention class.

**Which of these are lint rules** (*Proposed*, #38). `pnpm hon check` fails on an unrecorded finding, so a rule has to be something the recipe graph and the Product facts decide:
- `oven-temperature-missing`: a step uses a slot whose type or choices include the oven, and no step in the Implementation sets that slot in `settings` or `effects`.
- **An input without a quantity** is normal ("salt", "for grating"), and no fact tells a forgotten amount from an as-you-like one. `unquantified-input` in a fixture's `expect.lint` is an author's note; a heuristic is #40.
- **A byproduct nothing uses** is normal in a private library, and a later `produces` entry can also be a menu's second course or a plate's leftover. `unconsumed-byproduct` is an author's note too.
- **A source's own error** is `equivalent-mismatch` when the input records the stated equivalent; `source-quantity-error` records a correction already made.
- **A step with no time model** is reported by the scheduler (`hon schedule`), not by lint.
- **Missing equipment:** many steps need none ("rest", "season"), so it isn't a rule.

## Change requests ("PRs")
- **What a change request is:** a source branch, a target ref, a semantic diff, a discussion, and a merge.
- **Merge:**
  - a semantic three-way merge at the AST level, using node IDs;
  - conflicts are reported per node and per field;
  - text fields merge line by line within a field.

The merge and interface rules below are *Settled* by operator review 2027-01-02 ([#43](https://github.com/honest-onions/honest-onions/issues/43)). The [review](research/merge-review.md) tracks gaps in the prototype. Household submission and permissions remain separate decisions. [#46](https://github.com/richard-berg/honest-onions/issues/46) implements the diffs, [#47](https://github.com/richard-berg/honest-onions/issues/47) the merge.

### Identity across Versions
Diff and merge compare **entities** matched by key, never by position. Each entity has **fields**; a field is compared whole, by canonical JSON.

| Entity | Key | Fields compared separately |
|---|---|---|
| node | `id` and `kind` | every member except `id`, `kind`, and the collections below |
| data edge (an `in` item) | consumer node, source ref (`node` or `node.port`), and its index among that node's edges from the same ref | `qty`, `as_needed`, `requires`, `interject` |
| control edge | node, `type`, and target | `offset`, `note` |
| `after`, `uses`, `tags` entry | the value | none (present or not) |
| choice option | choice node and option name | every member; `bind` by path |
| `bind`, `choose`, `settings`, `effects`, op `out` | its path or key | the value |
| `params`, `applies`, `equipment` | name or slot | each member |
| `produces`, `outputs` | port | each member |
| `storage` entry | owner and `condition` | `max`, `enter`, `exit` |
| Implementation | (the one) | `name`, `maturity`, `raw_ingredients`, `notes`, `provenance` |

- A field not named as a collection is **atomic**: `time`, `endpoint`, `provenance`, `conversions`, `yield`, a quantity. Merging never does arithmetic on quantities or edits inside them.
- A string is in one canonical form, so equal quantities compare equal. A quantity written another way (`48 [tsp_us]` for `1 [cup_us]`) is a change.
- A use's (or option's) **pin and Lock entry are one field**: `select` with the Version it locks. A merge never pairs one side's pin with the other's Lock.
- A node's `kind` never changes in place. Where an id comes back with another `kind` (an extract puts a `use` where the exit step was), the diff reports a removal and an addition, and lineage says why.
- The Implementation's `id` isn't compared: a fork has its own. A merge keeps `ours`.
- Compare the key order of `nodes`, `produces` and `in` as stored content. At L2+ [execution order](#choice-results) comes from edges.

### Lineage
A refactor that moves or mints node ids says so in the Version it produces: an optional `lineage` array on the **Version** (not the Implementation, so the recipe's content id doesn't depend on how it was edited). It describes the change from `parents[0]`.

| Record | Meaning |
|---|---|
| `{ "kind": "extract", "from": [ids], "to": [use], "child": impl }` | Nodes `from` moved to `child`, keeping their ids; the `use` replaces them. |
| `{ "kind": "inline", "from": [use], "to": [ids], "child": impl, "renamed": { child id: id } }` | The `use` was replaced by the child's nodes; `renamed` lists the ids that had to change. |
| `{ "kind": "split", "from": [id], "to": [ids] }` | One node became several; the first of `to` is `from`'s id. |
| `{ "kind": "merge", "from": [ids], "to": [id] }` | Several nodes became one, which keeps one of their ids. |

- Every `from` id is in the parent Version and every `to` id is in this one. A new id that no record names is a plain addition.
- Across several commits, records compose in order. Diff and merge take each side's composed records as arguments; the engines never walk history.
- `lineage` is a Version member (spec §18). `extractSubRecipe` and `inlineWithLineage` return the records; diff and merge take them as arguments.

### Semantic diff
`diff(a, b)` lists, per entity: **added**, **removed**, or **changed** with each field's old and new value, plus reorderings and the lineage that explains removed and added ids. Applying the diff reconstructs the target canonical Implementation and Lock with the receiving Implementation ID. It does not reconstruct history parents, Version metadata or a Version ID.

### Three-way merge
`merge(base, ours, theirs)` returns a draft Implementation, its Lock, and a list of conflicts. Conflicts are data, never exceptions. The draft can be saved as a Version (`parents: [ours, theirs]`, `meta` from whoever merges) only when the list is empty.

- **Base:** the nearest common ancestor of the two heads. With several (a criss-cross history), the one with the smallest Version id. With none, there is nothing to merge.
- **Each field:** if the sides agree, take it; if one side equals `base`, take the other; otherwise it conflicts. An absent value is a value, so adding and removing follow the same rule.
- **Text** (`text`, `note`, `prep`): merged line by line (diff3). Overlapping or adjacent edits conflict. Combine edits separated by unchanged lines.
- **Lock:** if both sides moved the same pin to different Versions of one recipe and one descends from the other, suggest the descendant. Select it automatically only with proof that upgrading from the ancestor to the descendant is compatible under their exact Locks. Require a choice for breaking, unknown or divergent updates. Keep every pin with its own Lock, including choice options. Purchases have no Lock.
- **Order:** if at most one side reordered the surviving keys of `base`, take that order. A side's new keys go after the surviving key they followed there; when both sides add at the same place, the block whose first key sorts first (code units) goes first.
- **At a conflict** the draft holds `base`'s value, or nothing where `base` has none, so the draft doesn't depend on which side is `ours`.

**Conflict classes.** Each names the entity, the field, and the `base`, `ours`, and `theirs` values.

| Class | When |
|---|---|
| `edit-edit` | both changed a field differently. A UI may group these by field: quantity, pin, text, time. |
| `edit-delete` | one side removed an entity, the other changed something in it |
| `add-add` | both added the same key with different content (identical additions merge) |
| `order` | both sides reordered existing keys differently or placed the same new key after different surviving predecessors. A key placed first on one side and after a surviving key on the other also conflicts. |
| `lock` | both moved a pin or its Lock differently, without a proven compatible descendant of the same pin |
| `refactor` | one side's lineage moves a node (extract, inline, split, merge) that the other side changed. v0 doesn't replay the edit onto the new nodes; the lineage tells the UI where they went. |
| `dangling-ref` | the draft refers to a node, port, option, param, or slot that isn't there (one side removed it, the other added the reference) |
| `invalid` | every field merged, but the recipe fails a check `hon check` runs: a cycle, two draws on a whole port, an amount over-drawn |

**Review before acceptance** (#109). Keep the saved-head comparison. Separately compare the receiving head to the final resolved draft under their respective exact Locks, including changes caused by trial resolutions. Show affected parent uses. Recompute after edits. Require explicit acknowledgement of breaking changes and block acceptance if comparison is unresolved. Report structural conflicts, exact Lock resolution, expansion, lint and interface findings separately. A compatible result never authorizes a merge.

**Household fork preview** (*Experimental*, #109). Open **Recipe forks** on a saved fork to compare an upstream update. Try a local or upstream value for each competing field edit, including a pin with its Lock. Leave a choice unresolved to undo it. The preview keeps direct provenance conflicts and structural conflicts open for separate review. Once the recipe graph checks pass and no conflicts remain, it shows the combined edits relative to the saved fork. The proposal lists trial choices even when the reviewer keeps the local value. It flags changes limited to locked child Versions. The initial compatibility findings compare the two saved Versions. Competing updates to one pin can resolve automatically only after comparing the exact ancestor and descendant under their respective Locks.

**Check combined recipe** checks the draft and its Lock against the household library and reports issues and lint findings. A separate comparison against the receiving head lists breaking changes and affected parent uses. The reviewer acknowledges those changes for this draft alone. A missing comparison leaves review incomplete. The draft names the saved fork and upstream Versions as parents, in that order. Before showing the results, the client reads the fork’s origin and both heads again. If either recipe has changed, the client hides the stale proposal. Reload to review the latest Versions. Changing a choice or loading a different head clears the result. Closing the preview discards the choices and the check. No ref or Version changes.

### Interface diff
`interfaceDiff(a, b)` answers one question: can every parent that used `a` use `b`, and get what it asked for? It returns `compatible` or `breaking` with a reason per finding. It compares the two recipes **as resolved by their Locks**, so a child's change can make its parent's breaking.

| Part | Breaking | Compatible |
|---|---|---|
| Products and ports | a port or Product removed or renamed; a port's Product changed to one that isn't a subtype of it; a new port for a Product another port already makes | a new port; a change to a subtype |
| Output states | a produced state's value changed or removed | a state added |
| Scale params | a scale param removed or renamed; its unit's dimension or `measures` changed; `step` added, changed, or removed; a different batch size (`produces` `qty` or the param's default), since a parent may ask in `{recipe}` | |
| State params | a param or an accepted value removed; a default changed | a new param with a default; a new value |
| `applies` | a range narrowed or added | a range widened or removed |
| Choices (by the path a parent's `choose` or a preference names) | a path or option removed; a default changed; something that was always there made optional or a choice, with another default | a new choice whose default is what was there before; a new option |
| Open inputs (by the path a parent's `bind` names) | removed or renamed; its Product changed other than to a supertype; a new one that isn't optional | a new optional one |
| Storage of an output | a condition removed; a `max` shortened | a condition added; a `max` lengthened; `enter` or `exit` text |
| Conversions of an output | a unit pair no longer covered | a new pair; a corrected value |
| Allergens | the default resolution, or the union over every choice, gains one | one dropped |
| Maturity | dropped below L1, where expansion is refused | |

Compare effective storage maxima in both directions for each retained condition. Use the scheduler’s imputed maximum where missing. Disclose imputation on each side. Equal limits are compatible.

Everything else is compatible: steps, text, times, equipment, ingredients a parent can't name. A kitchen that lacks new equipment learns it when the Cook is planned.

### Properties
The implementations test these with fast-check, comparing canonical JSON:
1. `diff(a, a)` is empty, and applying `diff(a, b)` to `a` gives `b` (two Versions of one Implementation).
2. `merge(b, a, b)` and `merge(b, b, a)` are `a` with no conflicts.
3. `merge(b, a, a)` is `a` with no conflicts.
4. `merge(b, x, y)` and `merge(b, y, x)` give the same draft (apart from the Implementation's `id`), and the same conflicts with `ours` and `theirs` swapped.
5. Sides that change different fields, and neither removes nor refactors anything, have no `edit-edit`, `edit-delete`, `add-add`, or `lock` conflict.
6. A merge with no conflicts passes the recipe checks, and holds no node id that neither side had.
7. `interfaceDiff(a, a)` is compatible with no reasons, and if `a`→`b` and `b`→`c` are compatible, so is `a`→`c`.
8. Every function is deterministic and leaves its inputs unchanged.

## Crawl index (not recipes)
- **IndexEntry:** URL, title, site, parsed ingredient facts, fingerprint, and crawl metadata (robots status, last fetched, opt-out).
- **Never stored:** instruction prose or images.
- **Purpose:** discovery. "Import" re-fetches the page on the user's behalf into their private library.

## Invariants
1. The recipe graph is acyclic. Loops are expressed as batched or periodic durations.
2. A Version's Lock resolves every recipe pin across all alternatives and contains no other entries. A purchase resolves through its pin. A Cook binds exactly one declared option per reached choice.
3. Node IDs are stable across edits. Refactors that mint IDs record lineage.
4. Cross-dimension conversions go only through Product facts.
5. Content that is public or in the commons has no verbatim third-party prose and has provenance on every node.
6. A Version is immutable. Every mutation creates a new Version and moves a ref.

## Decisions from the first fixture probes (*Settled* 2026-10-11)
- **Edges are inline on the consuming node:** `in: [...]`. Each item is a port reference or `{from, qty}`. There is no separate edge list.
- **Flavored or sweetened variants** (sweetened whipped cream): the child declares optional **open inputs** (sweetener, flavoring) that the parent's `use` binds. A lint suggests a named Product once a variant becomes common.
- **Storage limits:** the Product carries defaults per condition. A parent's `use` (`hold`) and an Implementation's output (`storage`) may only **tighten** them for the same condition; the library check enforces this.
- **Partial preparations** use a shared recipe for the common steps. See [mixer cream and baby roots](#partial-preparations).
- **Discards are explicit** `discard` nodes.
- **"As needed" amounts** mean anything from 0 to the remainder; the shopping list uses the maximum.
- **Ratio groups:** inputs that must keep a ratio (eggs and yolks in an emulsion) declare a `ratio_group`. They scale together; when rounding to a whole count changes a member, the expansion carries one warning per group with the authored and rounded ratios (#41).

## Open questions
Each open question is tracked as an issue; record the outcome here (marked *Settled*) when it closes.
- **From the fixture probes** (#8, closed 2026-10-31). Q numbers refer to the probe headers. Unless marked otherwise, these are *Settled by use* in the reviewed fixtures and engines.
  - Q6: staple Product stubs live in `fixtures/recipes/staples.json`;
  - Q7: source spans are `"<source-id> step N"` / `"ing N"` strings in `provenance.spans`; source text is never committed (importers may refine the addressing, #52);
  - Q8: applicability is declared (`applies` min/max on the Implementation); scaling outside it is an issue, never a silent switch;
  - Q9: one op per mixer speed stage (the electric-mixer whipped cream); split batches rely on it;
  - Q10: equipment is named slots per Implementation, referenced by ops' `uses` (the graph check rejects unknown slots);
  - Q15: utility inputs carry `utility: true` and scale linearly unless `scaling: "fixed"` (the fool's soaking water);
  - Q17: dropped source content is listed in the source's `dropped` array;
  - compound quantities: ` + ` notation (see *Units › Notation*).
  - **Q11** (*Settled* 2026-12-25, [#120](https://github.com/richard-berg/honest-onions/issues/120)). Keep the full source measurement in `as_written` alongside the resolved quantity. See [Source measurements, Cook rounding and purchases](#source-measurements-cook-rounding-and-purchases).
- **Q14, equipment state as a side effect** (*Settled* by the operator 2026-12-25, [#121](https://github.com/richard-berg/honest-onions/issues/121)). See [Operation effects and validity windows](#operation-effects-and-validity-windows).
