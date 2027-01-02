# Honest Onions — domain model

The [Recipe Graph 2 specification](spec/recipe-graph-2.md) defines the document format.
**Open** marks a proposal or a decision that needs review. A prototype can implement an open proposal.
The [decision log](decision-log.md) explains the reasons for the rules.

Two directed acyclic graphs describe a recipe. Always specify which one you mean.

- The **recipe graph** connects operations within one Version.
- The **history graph** connects Versions through edits and merges.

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

A **state** describes the form of a food. Each dimension has at most one value in the food that a recipe makes.
For example, chopped and sweated onion has the state `{ "cut": "chopped", "doneness": "sweated" }`.

The author classifies each intermediate food. See the [evaluation of 100 common intermediates](research/product-states.md).

| Kind | When to use it | Examples |
|---|---|---|
| State | One recipe or preparation step can reach it. | Chopped onion, melted butter, soft peaks |
| [Subtype](#states-and-subtypes) | A distinct purchase or recipe satisfies a more general request. | Yellow onion, brown stock |
| Separate Product | The food is a part or has its own role and endpoint. | Zest, juice, egg white, roux, custard, bread dough |
| Local output | The food needs no shared name outside its recipe. | A mixture or a dish |

Coating, seasoning and salting add ingredients. Model these actions as steps.
Each Product declares supported dimensions and their values in `state`.
Use the closed list of shared dimensions below. Extend the vocabulary when recipe conversion exposes a gap.

| Dimension | Values | Ordered? |
| --- | --- | --- |
| `cut` | whole, halved, sliced, chopped, diced, minced, julienned, grated, shredded, crushed, ground, mashed, pureed | no |
| `doneness` | raw, parcooked, cooked, sweated, sauteed, browned, caramelized, rare to well-done, toasted (values depend on the Product) | where `progressive` |
| `method` | boiled, steamed, fried, roasted, grilled, poached (only when the parent requires a method) | no |
| `texture` | firm, softened, melted, beaten, creamed | no |
| `peak` | pourable, soft, stiff (foams) | yes |
| `stage` | mixed, kneaded, proofed, shaped, rolled, baked (doughs and batters) | where `progressive` |
| `temp` | frozen, chilled, room, warm, hot, boiling | no |
| `liquid` | drained, undrained | no |
| `treatment` | marinated, brined, dry-brined, soaked, carbonated | no |
| `size` | small, medium, large (bought) | no |

Dimensions are independent. The recipe graph determines the order of work.
For example, toasted ground chiles have both `doneness: toasted` and `cut: ground`.
Write a size such as “1-inch cubes” in the cutting step or the input's `prep` until a comparison needs the size.
Use `cut: diced` for the cubes. Preserve state keys exactly in the [canonical form](spec/recipe-graph-2.md#17-canonical-form-and-content-ids).

Purchase specifications such as process, cacao content, strength and ripeness tell the cook which item to buy.
No operation produces them. Put details such as fresh bay leaves in the input's `note` or the choice's `note` for that option.
When the specification changes the recipe a parent pins, use a subtype.

#### Matching a state

A parent constrains only the dimensions it names. A change of state requires a step.
A subtype does not change this rule. For example, chopped yellow onion can satisfy a request for chopped onion.
Diced onion requires explicit permission, such as `"cut": ["chopped", "diced"]`.
A stiffer peak cannot replace a softer peak.
Authoring tools can suggest alternatives during import. Only recorded alternatives apply.
The [use rule](spec/recipe-graph-2.md#8-uses-pins-and-sub-recipes) selects the first acceptable value in the Product's declared order.

Each requested dimension needs a matching state parameter on the child recipe, even for a fixed output.
The parameter applies to the selected output Product or an ancestor. If `of` is missing, the parameter name identifies the dimension.
The requested Product, selected Product and parameter's Product must support the value wherever they declare the dimension.
An output list restricts the values the parameter can supply.
A single listed value fixes the conversion state just like a literal value.
If the output contradicts the request, expansion reports the conflict and leaves the use unresolved.
At the root, an invalid override for the dimension in `of` reports an issue and retains the default.

#### State-specific conversions

Use the facts for the **measured** state. A fact matches only if every dimension it names is known and equal.
A Product can supply facts for any subset of its states.
For a pair of measures, check these sources in order.

1. The Implementation's explicit output conversion.
2. The Product's matching state-specific fact, then its default.
3. Each ancestor's matching fact, then its default, in lineage order from nearest to farthest.

Prefer a direct conversion. Otherwise [chain at most two facts](spec/recipe-graph-2.md#5-quantities-and-units) through a shared measure.
For example, convert a pat to grams and grams to sticks. Never apply a global density.
Without a conversion, the amounts remain incomparable.

Suppose a cup of onion weighs 150 g by default, 160 g chopped and 180 g minced.
Diced onion uses 150 g. An output conversion of 170 g per cup overrides even the minced value.
See the [conversion tests](../packages/engines/test/state-conversions.test.ts).

The [library](../packages/engines/src/core/library.ts) accepts ordered reference facts per Product ID.
For example, `{ "state": { "cut": "chopped" }, "qty": "1 [cup_us]", "equals": "160 g" }` applies to chopped onion.
Put a more specific fact first if it must take precedence. The engine uses the first applicable fact for each measure pair.

**Open** — The order rule for conflicting facts needs review.
Recipe Graph 2 stores conversion facts as canonical sets without state.
Persisting state requires a way to preserve precedence under the [version policy](spec/recipe-graph-2.md#20-version-policy).
Allowing a fixed output without a state parameter changes the use rule. Shopping also needs a way to carry state.

#### State and nutrition

The engine [uses the same measured state](../packages/engines/test/nutrition.test.ts) for portion weights and nutrition links.
Each household can review separate links for raw and cooked rice.
Use the bought form when the input has no state or the recipe measures it before preparation.
Otherwise use the measured state of the input, bought use, selected option or individual blend ingredient.
Expansion scales made sub-recipes before nutrition converts their ingredients to mass.

The nutrition link must match the Product ID and all measured dimensions and values exactly.
The Product must declare these values. An unsupported or unreviewed state leaves a labeled gap.
For example, a link to cooked rice alone excludes cooked and steamed rice. A bought-form link cannot fill the gap.

A range in the ingredient amount carries through to the estimate.
For nutrition alone, check every remaining applicable conversion after applying the precedence rules above.
A range, bound or compound amount on either side leaves the weight unknown.
Conflicting default weights also leave a gap, regardless of order.
The server's nutrition file supplies only food links and nutrient records. The engine accepts state-specific weights separately.

**Open** — Broader matches and inherited nutrition links need review.

## Implementation (a recipe)

An **Implementation** is a named recipe. Its owner is a namespace (`user/…`, `household/…`, `org/…` or `canonical/…`).
Its visibility is private, household or public. Its branches point to [Versions](#version-immutable-content-addressed) in the history graph.
A fork records its upstream ref and base Version for [semantic merge](#three-way-merge).

An Implementation produces one or more Products. Each byproduct has a separate `produces` entry and output port.
For example, a recipe can make stock and cooked chicken, or a pie shell and toasted sugar.
Expansion selects the port for the requested Product.
For another output of the same batch, use `<use>.<port>`, as in [`duck.crumble`](../fixtures/recipes/complex.json).
A second use for a different port makes another batch.

### Meals and portions

A meal is an Implementation with one output per dish and no course hierarchy.
In the [dinner menu](../fixtures/recipes/menu.json), a single guest count scales each dish's per-guest rate.
Model a specific assembly such as pie plated with cream as an operation.
Serving risotto beside biscuits needs no assembly step.

Every dish Product has a serving conversion, such as `8 {serving}` for `1 {pie}` or `1 {serving}` for `5/4 [cup_us]`.
The library reports a missing conversion for any Product counted in `{serving}`.
A recipe's serving parameter counts these servings.
A menu can specify the Product's own unit to change a portion, for example `1 [cup_us] per {guest}` for soup.

The Cook can specify a deadline per output.
`ScheduleOptions.serveBy` maps port names to whole seconds relative to the overall deadline. Omitted ports default to zero.
In the [fall dinner](../packages/engines/test/serve-by.test.ts), soup is due at 19:00, the main and biscuits at 19:25 and dessert at 20:00.

### Plating and service

Keep the source's order of plating operations. Keep the order of a dish's parts in the instructions.
The author can describe placement without geometry, dimensions or additional scheduling dependencies.

**Open** — The [placement notation](spec/recipe-graph-2.md#66-placements) uses an ordered list of portions or equipment items on an operation.
Positions include clock hours, the center and the perimeter of a vessel.
A component can sit on, beside or underneath another portion.
In the guava bowl the plaque sits on powder at 10 o'clock, the spoon at 4 and the sponge at 7.
The instructions also describe the basil flower.

The [recipe specifies service requirements](decision-log.md#service) for place and role.
The [Cook](#cook-an-execution-instance) supplies the people and places.
- **Open** — The engine implements the [service notation](spec/recipe-graph-2.md#67-service-requirements).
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

### Carbonation and batch assignments

In the [guava recipe](../fixtures/recipes/plated.json), `charge` produces soda with `treatment: carbonated`.
The bowl requests this state on its `use`. The pour draws that output directly. Cards and expansions show its treatment.
A separate `requires` on the pour would request an exit step after storage beyond the as-made limit.
[Explicit item assignments](#operation-effects-and-validity-windows) let the scheduler track pressure and occupancy separately from the liquid's state.
A single siphon can stay occupied through storage and service. Only declared transitions or validity windows indicate loss of carbonation.
The guava recipe gives no expiry.

**Open** — The [`per_batch` notation](spec/recipe-graph-2.md#68-consumables-per-batch) ties a fixed consumable input to an equipment slot on the consuming operation.
Each active step of a progressive split needs that amount for each batch. Omitted steps consume nothing.
Use one count, mass, volume or length. A range, bound or approximation is valid.
Reserve compound quantities and `ratio_group` for ordinary inputs.
Cards, instructions and shopping show the basis, such as an amount per siphon.
Omission of the optional placement, service and consumable fields preserves the canonical form and Version ID.

The [batch planner](../packages/engines/src/core/capacity.ts) compares one scaled input demand with a known usable fill limit in the measured state.
Use exact quantities before display rounding. Zero demand needs no batches.
Count each partial batch. One liner per 1 L batch means two liners for 2 L and three for 2.1 L.
Apply the Product's `round_to` to one batch before multiplying. Show the exact amount per batch if rounding changes it.
More vessels can reduce the number of rounds without changing consumption.

The guava soda's 2,855 g yield and 260 g per US cup describe the carbonated output.
The volume before charging needs a measurement or a conversion for that state.
A nominal 1 L vessel supplies neither a usable fill limit nor a charge specification.

1. In the [Cook's batch form](../apps/web/src/ui/cook-batches.tsx), select a unique expanded input draw for the operation and its batch slot.
   The amount must fit within the selected supply. One fill limit cannot cover different slots.
2. Assign one reusable item per batch, numbered from one. Identify each physical item by row and unit within the Cook's confirmed inventory.
   Each item must serve the slot. Each assignment needs the same exact positive usable fill limit, even if units differ.
3. The minimum number of rounds for these assignments equals the largest number of batches on any one item.
   For example, three batches on the same item require at least three rounds.
4. [Saving assignments](../apps/api/src/routes/cook-batches.ts) replaces the previous selection. The server rejects stale edits.
   Saving alone does not reserve items on the timeline.
5. [Shopping for Cooks](../packages/engines/src/scale/index.ts) combines recipe requirements and additional Cook requirements before pantry deductions.
   An unresolved requirement retains its written rate and the missing information. It has no purchase total.
   A bound such as “at least one liner” stays a bound after multiplication and uses no pantry stock.

With these bindings, the [scheduler](../packages/engines/src/schedule/batch-items.ts) requires the same inventory and registry.
It reserves each distinct assigned item for the entire operation, including repeated uses.
It checks [occupation, cleaning and competing uses](../packages/engines/test/schedule-batch-items.test.ts), including the use of spare items.
This reservation excludes heated and unlimited lanes. It cannot span separate recipe rounds.

**Open** — A batch count alone gives no duration for individual rounds.
The scheduler uses the operation's duration. It does not infer tasks or timing for each refill or track items in transit.

### Instructions for a child recipe

The child supplies the instruction template. The parent supplies values for slots such as `{ingredients}` and `{vessel}`.
For example, a step to sweat onions can include celery and name the Dutch oven.
The engine fills the template deterministically for [printable recipes](../packages/engines/src/render/print.ts).

An expanded step resolves `{id}` first as a state parameter, then as a local node. An unknown placeholder stays literal.
Inlining updates references in both the recipe graph and the instructions.
If the parent already has `garlic`, the child step can refer to `{mince_garlic}` to retain its meaning.
Reject extraction that separates a step from a required reference.
Reject inlining that gives an unresolved child placeholder a meaning in the parent.

**Open** — An optional language model outside the engine could polish the text and cache it per Version.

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

A node keeps its ID across edits. Timing, provenance, diffs and merges use this ID.
Only extraction, inlining, splitting and merging create replacement IDs. Each such refactor records [lineage](#lineage).

| Kind | Meaning |
|---|---|
| `input` | A Product with a quantity expression. The recipe can draw from the pantry, shopping or a `use`. The [mint example](../fixtures/recipes/marinade.json) uses `prep` for packing. |
| `op` | An operation with a [Technique](#technique-lexicon) and an instruction template. It consumes inputs and supplies one or more output ports. It can specify equipment, time, endpoint and storage. |
| `use` | A [pin](#pins-and-purchases) that expands to a child recipe or a purchase. |
| `choice` | A closed set of named alternatives for the same output, with the author's default. |
| `discard` | An explicit destination for food the cook discards. |

The actor of an operation is the cook by default. Food can rise or cool. An appliance can run a program.
The corresponding [flow-graph labels](academic-prior-art.md) are `Ac` for cook, `Af` for food and `At` for appliance.

### Authoring and selection

Authors pin what the source implies. For example, a cornbread recipe can specify buttermilk made from powder.
A source that simply asks for buttermilk implies a purchase.
Authoring tools can show reuse counts and ratings. The engine never ranks alternatives, favors homemade food or invents substitutes.
An unresolved child link makes the recipe invalid.

Reverse dependencies follow direct uses and their pinned sub-recipes.
A pie with a graham crust has no dependency on dough just because another crust recipe uses dough.
An intermediate output such as a dry mix can stay local.
Extraction gives it a Product or matches it to an existing one.

Only `choice` represents a decision that the author leaves to the cook.
“Make optional” creates include and omit options with omit as the default.
An option can supply plain ingredients, a pinned use or an [inline method](#inline-choice-subgraphs).
A pinned option can bind parent ingredients to open child inputs, like any other use.
For example, the menu can supply sugar to the selected whipped cream recipe.

For each choice the Cook reaches, use the first applicable source below.

1. A parent's `choose` binding on its `use`. Paths are relative to the child, as in `"choose": { "stock": "bought" }`.
2. The cook's explicit selection.
3. A matching saved preference for the recipe and choice path, or for a Product and pin.
   Match only offered options by equality. If several pins match, retain the default and ask the cook.
4. The author's default.

Expansion records the path, option and source of each decision.
The recipe view shows one list of prompts for choices the parent leaves open.
Keep each path even when uses share a batch.
For example, `bottom/sugar` and `top/sugar` let the cook sweeten only the top crust.
The crusts can share a batch when their choices match.

### Inline choice subgraphs

An author can keep a method inside one option without naming a Product or creating a child Implementation.
Local operations can branch, rejoin and include pinned uses.
Each method receives the shared inputs and must satisfy the same output contract.
Shared steps draw the choice result. They cannot read private nodes.
One option cannot depend on another option's private work.

**Open** — [Recipe Graph 2](spec/recipe-graph-2.md#9-choices) encodes an inline option with a list of private node IDs and an explicit result.
An author can reuse a local name in separate alternatives.
Qualify local names by choice and option when necessary. Stored node IDs must be unique within the Implementation.
This rule also applies to nested choices.
Check all branches for valid references, ports, states, defaults, joins and cycles before selection.

#### Choice results

One selection controls a whole branch. Only the selected branch contributes work, ingredients, equipment reservations or decisions.
The author specifies the result independently of draw order.

- **Food** returns the specified node or output port.
- **Identity** returns a named shared input unchanged with zero operations.
  In the [cake recipe](../fixtures/recipes/baking.json), include supplies crumbs, grinding and coating together. Omit returns the chilled cake directly.
  Temper consumes exactly one cake in either case.
- **Absence** contributes no draw. The consumer must permit absence. A required output cannot be absent.
- **Control** supplies an ordering dependency without food. For example, omitting whisk chilling removes both the work and the wait for it.

At [maturity levels](#maturity-levels) L2 and L3, reordering inputs must preserve execution.
Express required sequencing with separate steps and dependencies. Preserve authored order for [hashing](#version-immutable-content-addressed).

#### Worked example

Consider two methods for [Gooey Apple Pie](../fixtures/recipes/pie-dough.json). Both share peeling, slicing and macerating.
The `filling-method` choice sends apples and their juices to one method. The default is `stovetop`.

| Option | Local operations |
|---|---|
| `stovetop` | Warm gently, then steep in a covered pot. |
| `sous-vide` | Bag apples and juices, cook at 160 °F for 1 h with a circulator, then empty the bag into the pot. |

Both methods return cooked apples and juices to the pot.
The shared `thicken` step consumes the result once. Assembly and baking stay shared.
Only the second method needs the circulator.

The [Version and Lock](#version-and-ref-objects) cover both methods.
For two external methods the Lock keys are `filling-method:stovetop` and `filling-method:sous-vide`.
An inline method has no separate Version or Lock. A private recipe pin within it has its own distinct Lock key.
With both methods inline and no private pins, only `dough` needs a Lock entry in the pie.
Editing either method or a locked dependency creates a new parent Version.
A Cook replays its recorded choices on the same Version even when preferences change.

The author can extract one method as a child Implementation and pin it, or inline a pinned method.
Preserve the result for `thicken`, keep the other alternative available and record [lineage](#lineage).
A cook's selection never extracts, forks or rewrites a recipe. See the [acceptance cases](choice-coverage.md).

### Partial preparations

When one recipe stops partway through another, extract the common work into an Implementation. Pin it from each consumer.
Use separate output ports for products of a single execution.
A preparation adds no prompt of its own. Extraction can change batching and parent paths.
See the [composition examples](choice-coverage.md#partial-preparations).

- **Baby roots.** End the common preparation at `shock`. The standalone recipe steams and seasons the parcooked roots.
  Bourguignon finishes them itself. Its shopping list excludes ingredients specific to the standalone finish.
- **Mixer cream.** End the common preparation at `medium`. A consumer can use pourable cream directly.
  A finishing recipe whips it to soft or stiff peaks at high speed.
  State parameters control endpoints, yields and durations. [Progressive states](#shared-batches) allow sharing across peaks.

### Duration quantities

For each linear or batched duration with `per`, identify exactly one input, even if only one is plausible.
The editor's **Measure time using** selector lists individual draws and can preselect one.
Use the scaled amount for the selected occurrence.
Report unavailable or incompatible measures. Never infer them from input order, even in an upstream step.

**Open** — The [duration notation](spec/recipe-graph-2.md#11-time) marks the draw with `"timing": true`.
This distinguishes portions from the same port.

For a combined amount, a preceding step can supply a measured mixture.
The cook can add carrots and potatoes to one pot and simmer them without an extra vessel or transfer.
The editor can present these actions together. Grouping alone supplies no weight.

<a name="ingredient-line-prep-proposed-operator-2026-12-24-558"></a>

### Ingredient-line prep

**Open** — Apply the following rules to work in ingredient descriptions.

- Write an operation for work at home such as peeling, chopping, melting or draining. Cite the ingredient line.
  Waiting counts. For example, softening butter is passive work.
- Use `prep` for the bought state or a description such as “canned, diced” or “low-sodium”.
- If most home cooks do the work themselves, prefer an operation.
- Give work its own operation if it changes the food or can happen at another time.
  Peeling and chopping carrots can share a card. Putting oil in a cup belongs with the next step.
- If the line measures the prepared food, estimate the purchase quantity in `qty` when necessary.
  Record the written measure as an [equivalent](#measurements-and-yield) with `measured: "after"`.
  For example, the purchase can be about one lemon for a measured amount of juice.
  Shopping reads `qty` regardless of `measured` on the input.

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

A data edge connects an output port to an input. Write the edge in the consumer's `in` list.
Each consumer identifies the port it uses. For example, marinated meat and used marinade leave the same step through different ports.

### Draws

- A reference with no `qty` takes the whole node or port. No other step can draw it.
  An unquantified input such as bench flour is an exception. Any step can draw from this pool.
- To split an amount, use explicit measures, percentages and `remainder`.
  For example, `{ "from": "mix_marinade", "qty": "50 %" }` takes half the marinade.
  The percentage stays fixed as the recipe scales.
- The rest goes to one destination. This can be a `remainder` draw or an Implementation output beside measured draws.
  An as-needed draw can take zero up to the remainder. It does not count as the single destination. Shopping uses the maximum.
- If a port supplies only measured draws, assign the rest to a consumer, output or discard.
  See [lint rules](fixture-authoring.md#fixture-conventions) for double use and missing consumers.

### Control and timing

A data dependency normally requires the producer to finish before the consumer starts.
Use `after` to wait for completion without consuming food.
For example, toast rice after the sauce reduces.
Use [control edges](spec/recipe-graph-2.md#64-control-edges) for other timing constraints.
The scheduler enforces even a constraint the source gives for convenience.

| Control | Effect |
|---|---|
| `{ "type": "start-when", "from": "a" }` | Start when `a` starts. An optional `offset` delays the start. An optional `note` preserves the source wording for people. |
| `{ "type": "finish-together", "with": "a" }` | Align end times. Neither operation can wait directly or indirectly for the other to finish. A start constraint between them is valid. |

In [jollof](../fixtures/recipes/jollof.json), chicken preparation starts when the rice enters the oven. Chicken and rice finish together.
Split a step at a trigger inside it. For food that cannot wait, use [storage](#storage) with `max: "0 s"`.
For example, [carbonara](../fixtures/recipes/pasta.json) requires immediate use of drained pasta, reserved water and tempered sauce.

### Interjections

An interjection adds food to an operation in progress. Set `interject` on the data edge.
The addition needs the food at the first addition time. Its producer can overlap the receiving operation.

| Form | When to add |
|---|---|
| `{ "before": "end", "for": "~30 s" }` | About 30 seconds before the operation ends, even if the step stretches. |
| `{ "at": "50 %" }` | Halfway through the scheduled duration. An elapsed time from the start is also valid. |
| `{ "every": "2 min" }` | After each complete two-minute interval. Divide the amount equally among these additions. |

Each form accepts an optional `cost` per addition, with a default of 15 seconds.
Each addition appears on the task and needs active attention. An already active step takes no additional load.
Use polling for actions without ingredients, such as rotating a sheet.

## Quantities, units, and scaling

Scale using exact, reduced rational numbers. A value in display units must never change the food, yield or shopping demand.
Use US customary or metric measures. The [quantity grammar](spec/recipe-graph-2.md#5-quantities-and-units) defines the compact string format.

| Quantity | Example | Rule |
|---|---|---|
| Fraction | `1/2 [cup_us]` | Write an exact fraction for ½ cup, including when the source uses a decimal. |
| Range | `-18--15 Cel` | Only temperatures can be negative. The first hyphen after a number separates the range. Display “−18 to −15 °C”. |
| Approximation | `~1 [cup_us]` | Keep the estimate marker. |
| Plain count | `5` | Record size in the node's state. |
| Named unit | `1 {pinch}`, `8 {serving}`, `3 {clove}` | Define conversions on the Product. |
| Compound | `1 [cup_us] + 2 [tbs_us]` | Preserve the source terms. Display one amount in the largest unit, here 1⅛ cups. |
| Rate | `1 [cup_us] per {guest}` | Multiply once by the parameter value. Four guests need four cups. |

Reference unmodified Unified Code for Units of Measure (UCUM) symbols such as `[lb_av]`, `g`, `mL` and `[degF]`.
Specify regional variants such as `[cup_us]` and `[cup_m]`.
Use public-domain conversion factors from the National Institute of Standards and Technology.
Do not vendor UCUM files or modify its codes. Use annotation syntax for Product-specific units.
A rate can appear on an input, use, choice option, edge or binding. Equipment counts can also use rates such as `1 per {serving}`.

### Measurements and yield

“1 onion, chopped” measures the whole onion before preparation. “1 cup chopped onion” measures the result.
Record the basis in `measured`. Use `qty` for the primary measure and `equivalent` for a second meaningful measure.
For example, a medium onion before mincing can produce about a cup after mincing.
If the stated equivalent differs from Product facts by more than 25%, `equivalent-mismatch` warns the author.
Record an accepted warning in the fixture's `expect.lint`.

Yield belongs to the Implementation. A blender can lose more food than a bowl.
Store density and shelf life where yield and evaporation affect them. Compute allergens and nutrition from the expansion.
Use [conversion facts](#state-specific-conversions) for the measured form.

A recipe in parts uses `{part}` for each input.
To let parents draw from it, define the part size and conversions on the output.
For example, [jollof](../fixtures/recipes/jollof.json) uses a spoon as a part and equates one part to `15/2 g`.
Use the source's values when available. Mark an estimated spoon size as authored.
Make whole batches and keep the remainder as a leftover output.

Express a source's recipe count in Product units such as `2 {crust}` or `750 g`.
Keep the original wording in provenance.
If the source requests a batch of dough but rolls only one crust, the author decides whether to change the demand.
Lint can suggest a correction.

### Demand and whole batches

The parent asks for an amount of a Product. The scaler works backward from outputs to inputs.
Ordinary amounts scale linearly by default. Fixed amounts stay fixed.
A linear demand gives a direct solution. Piecewise and discrete rules can require iteration.
Show both the amount made and any surplus.

A scale parameter's `step` rounds parent demand or a cook's override up to the next whole multiple.
For example, six servings of an eight-serving pie require one pie. Stock without a step scales exactly.
Apply `applies` limits after rounding. Report a violation without switching methods.
For example, a 28 g request can meet a one-terrine minimum when the child makes only whole terrines.
A request for 2½ terrines makes three and exceeds a two-terrine maximum.

A parent can request whole source batches with `step` on its `use`.
For `"qty": "100 g per {serving}"` and `"step": "225 g"`, two servings require one batch. Three require two.
The parent draws its demand. Keep the rest as a separate output, such as `demi_left` in [poutine](../fixtures/recipes/complex.json).
The child's own step applies to every use.
For shared uses, round the sum up by the largest parent step.
For example, 425 g of demi-glace for bourguignon and poutine needs two 225 g batches.

Restaurant components can have different batch sizes. Estimate each yield from its own recipe.
The component with the fewest portions per batch limits the printed dish. Use that count when the source gives none.
Draw each portion from whole source batches and keep the leftovers.

**Open** — When a plating instruction omits an amount, estimate it per portion and mark it as authored.

**Open** — `pnpm hon trim` [suggests smaller batches](../packages/engines/src/scale/index.ts) without changing pins, recipes or requested scales.
Use exact demand and ignore the parent's `use.step`.
Respect the child's `applies.min` and scale parameter `step`. Ignore equipment capacity.
Without these limits, let the cook judge whether the exact demand is workable.
Report leftovers before and after the suggestion. Identify any byproduct the parent also draws because the smaller batch supplies less of it.

### Shared batches

Within one expansion, combine uses with the same values for all of the following.

- Pinned Implementation after any author override, locked Version and output port.
- Measuring basis and requested state, subject to the progressive exception below.
- Resolved choices inside the recipe.

Uses that bind parent inputs always stay separate.
Record the batch decision as `batch:<impl>` with `together` by default. The cook can select `separate`.
Make the total demand once. Give each use a portion node so its remainder refers only to its share.

Uses that differ only in a [progressive state](#states-and-subtypes) can share one batch.
Exactly one operation must depend on that state.
Continue to the highest requested value. At each lower value, take out the requested share before continuing.
For example, remove soft cream for pie before beating the rest to stiff peaks for risotto.

**Open** — For [incremental timing](../packages/engines/src/core/timing.ts), subtract the time for the previous state from the next state's time.
Scale both table entries to the remaining amount. Subtract corresponding range endpoints, with a minimum of zero.
For soft peaks at 30–45 seconds and stiff peaks at 45–90 seconds, allow 15–45 more seconds, typically 30.
Use the full duration for a single time or a table without the earlier row. Cards show the written table.

<a name="multiple-params-per-recipe-settled-by-the-operator-2026-12-25-73-option-c"></a>

### Multiple params per recipe

A recipe can have independent scaling parameters without a primary parameter.
For a cake, batter can scale by volume, frosting by surface area and decorations by servings.

- Cutting 24 slices instead of 16 can increase the decoration count alone.
- Adding layers can increase frosting between layers without changing the volume.
- A deeper cake of the same diameter with frosting only on top needs more batter and the same frosting.

Each independent parameter starts at its default unless supplied.
The author identifies the parameter for each scalable amount when several could apply.
For example, a rate per guest must distinguish `adults` from `children` if both count `{guest}`.
Use the parameter's effective value divided by its default for linear amounts.
Apply whole-batch rounding before calculating dependent amounts. Leave unrelated parameters unchanged.
The parent's use identifies the parameter that its demand sets. It can set other child parameters by name.
A menu can request one cake and specify the number of slices to decorate, keeping default volume and area.

[Recipe Graph 2](spec/recipe-graph-2.md#7-params-and-scaling) accepts several `quantity` and `scale` parameters at the root.
Use `$name` for a direct reference. Expansion uses one factor per recipe for linear amounts and unset quantities and scales.
A rate uses the first parameter with a matching unit. A use supplies one demand for the child's input or output.

**Open** — Independent scaling needs a format for parameter references on amounts and rates, and for mapping parent demands to child parameters.
The engine also needs to resolve those references. No formula language is specified.

### Source measurements, Cook rounding and purchases

Keep four representations of each measurement distinct.

| Layer | What it records | Unsalted butter at ¾ scale |
|---|---|---|
| Source | The complete measurement expression and its provenance, unchanged by scaling. | “2 sticks” |
| Recipe | The Product, measurement basis and exact rational quantity. A Product-scoped named unit can be canonical. | `2 {stick}` of `butter-unsalted`, measured before preparation |
| Cook | The target for the chosen scale and method, then the amount actually measured. | `3/2 {stick}`, displayed as 1½ sticks or about 170 g |
| Shopping | The net need and what to buy in available package sizes. | With none on hand and only one-pound boxes available, buy one box. |

#### Source and display

Retain the complete expression, including the number, unit token, qualifiers and source span.
Keep “a scant cup” even if parsing fails.
Preserve “oz” whether it represents cocktail volume (`[foz_us]`) or chocolate mass (`[oz_av]`).
Flag ambiguity during import. The original supports parser comparison and unit checks.

**Open** — One possible structured field is `"as_written": { "text": "2 sticks", "quantity": "2", "unit": "sticks" }`.
The schema accepts `qty`, `measured`, `equivalent` and provenance. It does not accept this extra input field.

Show the literal source first in source and editing views, alongside the interpretation or conversion.
Show the scaled amount first in cook mode. Keep the labeled original accessible.
Honor preferences for mass, volume, temperature and ingredient units, and account for available equipment.
Mark estimates. Leave unsupported conversions unresolved.
Switching the butter display to grams and back preserves exactly `3/2 {stick}`.

Use halves, thirds, quarters and eighths for practical fractions.
Round other fractions to the nearest of these and say “about”, with a minimum of ⅛ for positive fractions.
For example, 27/32 cup reads “about ⅞ cup”.
Display other scale factors as percentages to the nearest 5%, such as “down about 15%”.

A Product fact of `1 {pinch}` for `1/16 [tsp_us]` allows display in teaspoons from ¼ teaspoon upward.
Below that threshold, keep pinches and show at least one pinch.
Without the fact, retain the original unit. This display rule applies only to pinches.

#### Rounding for a Cook

A Product can specify `round_to`, such as `1 {egg}`. The nearest ancestor supplies an inherited value.
Round matching scaled inputs to the nearest multiple, with ties up and a minimum of one multiple.
Report the exact scaled amount and the difference. Shopping totals the rounded amounts.
A `ratio_group` keeps ingredients such as eggs and yolks together during scaling.
If whole-count rounding changes a member, report one warning per group with the authored and rounded ratios.

In addition to automatic rounding, practical increments depend on state, operation and equipment.
For a target of 1⅓ eggs, frying can require a whole egg.
The cook can accept rounding with a ratio warning or adjust the batch scale.
Weighing part of a beaten egg requires a suitable method and reliable conversion.
Record the target, decision and resulting quantity on the Cook. Preserve the recipe and source.
Use the consumed amount for nutrition.

#### Purchases

Combine amounts for selected recipes and planned Cooks. Keep amounts separate when conversion is unreliable.
For each unchecked Product, subtract usable pantry stock once. Round the net need up to available package increments.
Show the purchase first, with need and surplus separately. A larger package leaves the Cook's quantities unchanged.

For example, three recipes require 170 g, 115 g and 45 g of butter, or 330 g in total.
With 80 g on hand, buy at least 250 g.
Depending on availability, buy a 250 g block, three individual US sticks or a one-pound box.

When a Product lists `purchase_units`, choose the largest unit that wastes at most one smallest unit.
For butter, 5½ sticks need six sticks and 3¾ pounds need four pounds.
Merged and converted totals retain “about”, even with an exact conversion.
If the need cannot convert to every purchase unit, show it as written.

On the web, **Check pantry** previews purchases for this shopping run.
**Shop with these amounts** shows the purchases on the checklist and recalculates them when the household list refreshes.
Checking an item updates the shared list. The page keeps entered amounts only for the same item.
A new item for the same Product never inherits them.

**Open** — Store availability needs review.
Proposed US sizes include cups, pints and quarts for cream, quarts and gallons for whole milk, and 32 fl oz cartons for stock.

<a name="time-model-on-op-settled-all-of-the-following-are-in-the-v1-data-model"></a>

## Time model

### Attention

The scheduler gives each cook 100% capacity. Each step uses a share of this capacity for its entire duration.

| Attention | Share |
|---|---|
| `active` | 100%. The cook's hands are busy. |
| `passive` | 0%. Check the [unattended rules](#unattended-work) before leaving. |
| `intermittent` | Time per check divided by the interval, rounded up to a whole percent. |

For example, tossing a pan for 10 seconds each minute uses 17%.
A cook can handle five such pans if the checks do not overlap.
Use the [Technique](#technique-lexicon) defaults. Personal multipliers apply to check costs and durations.
An intermittent step can override the interval with `poll_every` or specify a count with `polls`. Never supply both.
Use `poll_cost` for the time per check. Only intermittent steps accept polling fields.
Cards show the interval and cost. An editor slider can express a share through the interval. No separate load field is necessary.
For missing polling data, the scheduler reports an issue and reserves 100%.

Spread the specified number of checks evenly inside the step.
For an interval, use one check per complete interval, with at least one check.
Move a conflicting check later. Focus mode staggers the prompts.
A step that requires the cook to remain at the stove also needs a [station restriction](#stations-and-transitions).

### Duration and endpoint

An operation can have a range or distribution of times.
Use a constant duration, a linear duration per quantity or a time per batch.
Represent loops as batched or periodic work on one operation.

For a batched duration, supply capacity and time, as in `{ "per": "3/4-7/8 [lb_av]", "batch": "~5 min" }`.
Keep any source batch count in provenance.
Divide the [marked amount](#duration-quantities) by `per` and round up to a whole batch. Use range midpoints.
A missing usable amount is an issue.

**Open** — Add the optional `overhead` duration once per batch for work such as unloading or reheating the pan.

The endpoint can be sensory, such as a golden surface, or measurable, such as an internal temperature.
With an endpoint the time estimate is advisory.
A measurable endpoint can use a table by state, such as `{ "by": "doneness", "medium-rare": "125 [degF]", "medium": "135 [degF]" }`.
Cards list each row. The cook's state selects the applicable one.

### Overlapping work by item

**Open** — The scheduler can overlap two steps when the first supplies the second one item at a time.
For example, the cook can roll one tortilla while another cooks.

- Each duration gives time per batch of exactly one named unit, such as `"1 {tortilla}"`.
  The unit has no range or approximation. Neither step has overhead.
- Both steps measure the same whole count `n` of at least two items.
  Only the second step uses the first step's output. It receives food from no other step.
- Both steps must have equipment available simultaneously.
  Neither has a station restriction, a control edge or an addition during the step.
- Chains of three or more such steps do not overlap this way.

Let `a` and `b` be the two food times per item.
Each step's hands-on time per item is its attention share of its food time.
The cycle is the largest of `a`, `b` and the sum of the two hands-on times.
Divide each hands-on time by the cycle and round each load up to a whole percent.
Increase the cycle by whole seconds until the sum fits within 100%.
The cycle includes both steps. It reserves no extra time between them for walking or hand washing.

The first step takes `(n − 1) × cycle + a`. The second starts `a` later and takes `(n − 1) × cycle + b`.
Together they take `a + b + (n − 1) × cycle`.
Each task's range equals its own duration.
Replanning moves whole steps. If the first finishes late while the second runs, allow at least `b` after the first finishes.

### Storage

Storage describes food at an output.
A Product, an Implementation output or an operation can specify one `storage` entry per condition.
The output can only tighten the Product's limit for the same condition.
A parent's `hold` can only tighten the child's limit.
A condition can include qualifiers after the place, as in `"fridge, wrapped"` for [pie dough](../fixtures/recipes/pie-dough.json).
See [lookup by place and alias](../packages/engines/test/storage.test.ts).

No condition means as made. A maximum of `"0 s"` requires immediate use.
An output with no entries has the default as-made limit.
When `max` is missing, the scheduler imputes a hard limit.

| Condition | Imputed limit |
|---|---|
| Fridge | 3 days |
| Freezer | 3 months |
| As made or another condition | 2 hours |

The defaults use the US Department of Agriculture's food storage guidance. The freezer default concerns quality.
A recipe that holds food hot at or above 140 °F specifies its own limit.
A preheat produces no food and has no limit.
Identify imputed limits and request an explicit limit. Mark the timeline when a wait uses at least half the imputed limit.

An immediate handoff needs no storage.
If every entry names a condition, any positive wait needs a condition.
Choose the shortest limit that covers the wait and allows the necessary storage steps.
For example, cream with only a two-hour fridge entry requires refrigeration even for 90 minutes.
Report any wait that needs an unplanned condition after a timeline edit or replan.

The parent, meal plan or scheduler places the storage steps.
An entry can specify `enter` steps such as cooling and `exit` steps such as thawing.
Use instructions from the recipe or condition data. Never invent them in code.
Cooling that changes food, such as setting custard, remains a step or a required state.
A rest of 10–30 minutes remains an operation duration.

**Open** — The [condition lexicon](../packages/reference-data/storage-conditions.json) provides default steps and times for `as-made`, `fridge`, `freezer` and `counter`.
An explicit step takes precedence. Cards label inherited steps. Unlisted places provide no defaults.

On a Product, `"fridge, opened"` describes a bought package after opening.
For example, homemade stock excludes the [carton's limit](../fixtures/recipes/stock.json).

**Open** — Use USDA FoodKeeper limits only when they apply after opening, as for stock and heavy cream cartons.
Plain milk has a package use-by date. Half-and-half has a limit from purchase. Pantry tracking handles bought packages.

A consuming [data edge](spec/recipe-graph-2.md#63-data-edges) can require a state.
For example, `{ "from": "dough", "requires": { "temp": "65-70 [degF]" } }` specifies rolling temperature.
[Scaling preserves this requirement](../packages/engines/test/requires.test.ts). Other uses can omit it.
The scheduler can meet it immediately or after chilling and tempering.

### Making food ahead

**Open** — Use the as-made limit when possible.
Only a constraint violation permits a longer listed condition. Identify the condition on the timeline.
A condition without `max` can extend a written as-made limit only for a fridge or freezer.

- The condition must cover the last draw.
  The minimum entry and exit times must fit before the first draw that needs storage.
  Report the required and available time if no eligible steps fit.
- Place entry just after production and exit just before the first consumer or serving beyond the as-made limit.
  Earlier draws come directly from the producer.
  Each addition to a running operation counts as a draw. Cleaning uses no food.
- A consumer with `requires` needs an exit step to bridge the storage condition and required state.
  Report an issue when no condition supplies one.
- Choose the condition from an initial placement. Place again with storage steps, including cook load and availability.
  If the second placement changes the condition or breaks more constraints, append the steps to the first timeline.
  Report steps outside the windows. Validation and replanning check load and availability while preserving the original dependencies.
- Use the selected condition's limit to measure freshness.

### Unattended work

A passive step can run outside the cook's availability only if every item permits unattended use and the Technique allows it.
Fridges, freezers, counters and self-limiting appliances such as rice cookers normally permit it. Ovens, stovetops and grills normally do not.
Use the household override when present. The recipe has no separate operation flag.

The cook must be present to end the step.
A range can permit stretching until the cook returns, as with a marinade lasting 1–12 hours.
A fixed 25-minute bake cannot stretch.

### Pan area and baking rounds

Round pans specify shape, count and diameter.
Calculate the exact area ratio using pan count and diameter squared.
When batter scale differs, warn about depth and bake time. Suggest an area-matched scale and ask the cook to confirm.
For example, replacing three 8-inch pans with two 9-inch pans suggests about 15% less batter.
The helper never swaps pans, changes scale automatically, guarantees fit or sets bake time.

The [three-layer cake](../fixtures/recipes/baking.json) bakes together in three pans.
With two pans, bake two layers first and the third when a pan is free.
Each round needs 30 minutes baking and 60 minutes cooling in the pans.
The last portion can wait 90 minutes from portioning. Any delay breaks the limit. One pan is insufficient.

**Open** — [Equipment metadata](fixture-authoring.md#fixture-conventions) can specify an alternate pair of counts for a vessel slot.
Both rounds use the same slot, original step times and original storage limit.
Grouping steps for advance preparation preserves positive written limits.
The first round releases the vessels before the second draws food. Assembly waits for both.
Repeated steps add `#2` to the Cook's expanded path. Recipe quantities and pan area retain the original batch size.
The scheduler counts pans by type. The sample kitchen has two 9-inch pans. This timing example assumes 8-inch pans.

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
Replanning falls back to the same template when the Cook has no snapshot.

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

In a carbonara recipe, `drain` leaves the pasta in the `colander`.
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

Operations can specify a temperature, burner setting, vessel size or another equipment property.
Record the vessel holding each output port.
A vessel stays occupied until a consumer transfers its contents.
An empty pan can retain fat or fond. Another operation can use that residue as an input or require cleaning.

Operations at the same state can share an item within its `holds` capacity.
For example, a duck breast can spend one hour in a 24-hour sous vide bath at 135 °F.
The scheduler compares settings as written. Use the same unit for shared temperatures.
Sharing never overrides storage limits. Report excessive waits even if they result from competing uses of a bath.

#### Occupancy and substitution

**Open** — The [scheduling rules for equipment](decision-log.md#equipment) need review.
The scheduler uses `satisfies` to find substitutes and prefers the first listed type.
A slot initially served by equipment safe for unattended use cannot move to an unsafe substitute.

A vessel can hold food between a producer's finish and the start of a consumer using the same slot.
When two steps feed one slot, the scheduler does not infer which one holds it.
If another step needs the occupied vessel, the scheduler tries a new placement that keeps it free within the storage limits.
Use the new placement only if it breaks fewer constraints. Report remaining collisions.
See also [assignments for capacity batches](#carbonation-and-batch-assignments).

#### Cleaning

**Open** — With a kitchen inventory, a type with a `clean` time becomes dirty after use.
Steps using one vessel slot keep the item without washing between steps.
A different slot needs a clean item unless it draws residue from the step that dirtied the item.
For example, drawing `pour_off.residue` for tortillas uses bacon fat and leaves the item dirty.
Consumable types never need cleaning.

When no clean item is free, the scheduler can add a wash before the next slot needs it.
It does this before placement only when a dependency orders the slots.
It excludes pairs tied by control edges or a requirement for immediate use.
Independent slots that share an item do not get an inferred wash.
The task `clean@<type>` takes the type's `clean` time, the item and the cook's full attention.
Report a wash that cannot fit. Never silently remove it.

#### Heat

**Open** — A type with `preheat` time is stateful. Track each oven or other heated item separately.
Use the first type for a stateful slot and the first item that fits.
Use the operation's `effects` value for its state, then `settings` if no effect exists.
Different temperatures on one item require separate runs.
An operation with `effects` changes the state itself. A preheat takes the whole item.

A recipe's preheat precedes the steps that need that temperature unless a dependency places them earlier.
Use the type's time when the preheat has no duration.
An unspecified oven setting takes the recipe's common preheat temperature, or `on` without agreement.

Reserve time before a run when no step establishes the state.
After placement, insert an inferred preheat immediately before the run, using the type's time and an empty item.
A temperature change takes the same time. The item retains its state between runs. The model omits shutdown.
Inferred preheats take no cook load and can overlap other work.
For example, a preheat for `oven 2` shows its settings and its inferred status on the timeline.
Validation reports incompatible states, excess load and missing heat.

### Explicit Cook assignments

For exclusive items, the caller supplies [physical item assignments](../packages/engines/src/schedule/item-states.ts) through `ScheduleOptions.items`.
Each assignment gives the item's type and identifies each use by its expanded task path.
Scheduling, validation and replanning check these assignments after placement.
With [batch bindings](#carbonation-and-batch-assignments), ordinary slots can also reserve specific inventory items during placement.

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

**Open** — The scheduler does not derive explicit state assignments from recipe slots.
A conflict detected only after placement is reported without another placement attempt.

## Household

A Household has members and roles. Its library is a private namespace.
The Household records its equipment. Its preferences specify units and a default kitchen profile.

The Household shares a pantry, grocery lists and a [meal plan](#cook-an-execution-instance).
More than one person can edit these records at the same time.
The app uses [different sync rules](technical-design.md#adr-005-two-sync-models-settled) for these shared records and for recipes.

## Cook (an execution instance)

A **Cook** is one execution of a recipe. A meal planner entry is a planned Cook with a scheduled serve time.
The Cook records the following information.

- The Version and its Lock, the scale or requested quantity and the serve-by deadline.
- Each reached [choice](#authoring-and-selection), including `path`, `option` and `by` (`parent`, `cook`, `preference` or `default`).
- The [equipment snapshot](#kitchen-profiles-and-household-inventory) with resolved unattended settings.
- The content ID of the [Technique lexicon](#technique-lexicon). Its defaults affect the schedule and are external to the Version.
- The participants, initially one cook, and their availability windows. Each window specifies when the cook can be present.
  The default is one unbounded window ending at the deadline. A specified earliest start limits that window.
- The schedule mode.

Cook events record step starts and stops, timers, notes, photos, ratings and deviations such as using two onions.

### Schedule constraints

Use integer seconds relative to the overall deadline at zero. The [scheduler](../packages/engines/src/schedule/index.ts) works backward from that deadline.
It replans when a step runs late. Each valid schedule meets all of the following requirements.

- Respect the [data and control edges](#edges). Data dependencies take priority. Report any timing constraint the schedule cannot meet.
- Keep food waits between zero and the [storage maximum](#storage) for the selected condition.
- Respect equipment capacity, occupancy and state. Limit each cook's [attention](#attention) to 100%.
- Keep each step with positive load inside one availability window. Apply the [unattended rules](#unattended-work) to passive work.
- Finish each output by its own deadline.

**Open** — If a single unattended step would start while the cook is away, the scheduler can shorten it to its minimum duration.
Keep its end fixed. The cook must be present at both revised endpoints.

### Schedule goals

Among valid schedules, the scheduler prefers lower scores.

- **Freshness (F)** is the sum of each wait divided by its freshness allowance.
  Only finite, positive allowances count. The scheduler rounds the total to three decimal places.
  - On each food edge the wait runs from the producer's finish to the consumer's last draw.
    An ordering edge alone (`after`) counts to the consumer's start.
    The wait until serving also counts for a final output.
  - The usual allowance is the written or imputed storage `max` for the chosen condition.
    A written limit governs both freshness and validity, even if it equals the default.
    For food that improves with time, the recipe specifies a minimum duration or a required state.
  - **Food in a hot pan.** A [shorter allowance](decision-log.md#schedule-goals) affects freshness and placement priority only.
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

After the goals, replanning favors the smallest change to planned step times.
Stable node ID order resolves remaining ties.

Users can prefer Just in time, Relaxed or Ask. Each Cook can override the preference.
Ask computes both schedules. It prompts only when a goal differs beyond tolerance or a step moves to another window.
Use availability windows to specify a later start.
The recipe fixes the sum of active durations apart from storage work.

Meal preparation uses the same scheduler with several deadlines, availability windows and storage limits.
Just in time can move stock to Sunday when it cannot fit tonight. Relaxed can move it to reduce overload.

### Stations and transitions

Switching dishes carries no penalty. Moving between stations and washing hands take real time.
They contribute to span and overload like any other work.
Some operations require the cook to stay at a station even with hands free.

**Open** — The [station data](../packages/reference-data/stations.json) maps equipment to stations such as the stove, oven, counter and sink.
For example, burners and skillets use the stove. Bowls and cutting boards use the counter.
Without a required service place, use the first equipment slot with a station.
A step with no station causes no movement.

- For consecutive steps with positive load at different stations, add an active `move@<station>` task.
  Use the gap if possible. Otherwise move the earlier step back.
  Place the walk just before the later step.
  If that violates availability or a station restriction, place it just after the earlier step.
  Overlap or an intervening passive step removes the need for a walk.
- After hands-on work with a raw ingredient, add a hand wash at the sink before the next hands-on step at any station.
  Prefer just after the raw step, then just before the next.
  The station data identifies beef, poultry, pork, fish, shellfish and egg. Include subtypes.
  Check only direct inputs. Do not trace prepared food back to a raw ingredient.
- Both transitions default to about 30 seconds. For control links or no-wait groups that prohibit a gap, omit the transition without reporting an issue.

**Open** — The proposed `tethered` Technique property restricts a cook to one station.
The station data lists affected Techniques, including deep-frying, caramelizing and tempering chocolate.
While one runs, every other step with positive load must use the same station.
If the restricted step has no station, it blocks every other step with positive load.
A cleaning task has no station. An addition uses its operation's station. Timeline validation reports violations.

### Timeline construction

**Open** — The [scheduling interface](../packages/engines/src/schedule/index.ts) is experimental.
`schedule` returns tasks, freshness, span, overload and issues.
`validateTimeline` checks the hard constraints on any timeline.
Use `pnpm hon schedule <impl> --serve-by HH:MM` with optional `--start HH:MM`, `--mode jit|relaxed` and `--equipment kitchen.json`.

Each task has times, cook load, equipment lanes and a duration range.
Use typical durations. Select the middle of a range, the minimum for an open lower bound or the selected state in a table.
Use the [marked draw](#duration-quantities) for quantity-dependent times.
Events identify tasks by stable `node` ID. Read the action from `kind`.

| Kind | Meaning |
|---|---|
| `step` | Recipe operation |
| `preheat` or `clean` | Equipment task with the equipment as `target` |
| `move` or `wash` | Transition with the station as `target` |
| `storage` | Storage task with `phase` set to `enter` or `exit` and the producer's path in `source` |

Try three priorities for backward list scheduling.
Give priority to the shortest storage allowance, longest preceding chain or longest hold on a stateful item.
Prefer the timeline with the fewest broken constraints, then compare the mode's goals.
One pass can miss a valid plan that requires moving a whole chain earlier. Report the gap.
Place operations linked by immediate-use requirements together and back to back.
Allow only the delay the group itself forces. For example, drained pasta waits while the cook reserves water and tempers sauce.

**Open** — [`combineCooks`](../packages/engines/src/schedule/cooks.ts) prefixes each Cook's paths and output ports with its name, such as `mon/bake_ajar`.
It combines expansions and serve-by times to schedule, validate and replan several meals for one cook in one kitchen.
Each Cook makes its own sub-recipes. Shared batching stops at the Cook boundary.

**Open** — Availability windows do not require the cook's presence to start an inferred preheat.

## Timing telemetry

Timing data is private by default. Participation requires consent. An anonymized aggregate supplies common estimates.
A timing sample comes from Cook events.
Its key includes Implementation, stable node ID, Version, quantity, equipment and user.
Multiply the common estimate by a personal speed factor. Use shrinkage and robust handling of outliers.

**Open** — The [local estimator](../apps/api/src/timing-estimate.ts) uses synthetic events for one user, the household's current grant and a prior in seconds.
Match the bound Version, Implementation, expanded step path, canonical quantity text and equipment lanes.
Each Cook contributes at most one interval in milliseconds. Without eligible history, keep the prior.
The estimator stores no data and has no route or connection to the export.

**Open** — The [private timing experiment](../apps/api/timing-personal.md) links a Cook event to a member only with the owner's permission and the member's consent.
Withdrawal removes the links and preserves Cook progress. Renewing consent cannot restore the links.
Only steps with matching parameters, choices, equipment and one exact draw qualify.
The server returns seconds and a multiplier. It changes no plan and exposes no route.

**Open** — The separate [synthetic timing export](../apps/api/timing-export/README.md) has its own version and no connection to household data.
Each public Implementation and stable node pair requires a minimum number of distinct consenting users, set by the caller.
Export only those IDs, the count and the exact mean time in seconds.

## Provenance

Record the source URL, author, publication, retrieval date, import method and license status for each Version.
The status is `private-source`, `paraphrased` or `original`.
For each node, identify its source spans and mark its prose as original, paraphrased or verbatim.
Keep verbatim text private. [Public content](product-requirements.md#content-scraping-and-legal) requires provenance on every node and excludes verbatim third-party prose.

## Maturity levels

`Implementation.maturity` records the level that controls access to features. Recipes without a level remain unclassified.
Lint suggests improvements.
| Level | Meaning | Unlocks |
|---|---|---|
| L0 | Raw import: an ordered chain of `op` nodes, with ingredients as unparsed text | Display, basic timers |
| L1 | Structured ingredients: quantities, units, and resolved Products | Scaling, shopping list, nutrition |
| L2 | Explicit DAG edges, time models, equipment | Scheduler, focus mode, conflict detection |
| L3 | Canonical Products and Implementations, full conversion facts and paraphrased prose | Shared updates, proposed publication to the commons |

A [raw import](../fixtures/recipes/raw.json) stores ingredient lines in `raw_ingredients`.
Expansion, including scaling and shopping, requires structured ingredients at L1 or above.

**Open** — The [household report](../apps/api/src/sharing-preview.ts) compares the L2 publication threshold in the [product requirements](product-requirements.md#content-scraping-and-legal) with L3.
Check the selected Version and each accessible locked child, including non-default options. Never read private children.
A missing level leaves both comparisons unknown.

The [offline preview](../apps/api/src/commons-preview.ts) withholds samples for L0, L1, unclassified Versions, invalid recipe graphs and incomplete reviews.
A reviewed L2 Version can show the difference between thresholds.
Only separately approved synthetic data reaches the sample page.
The preview records no consent, grants no rights and publishes nothing.
The [server rendering framework](technical-design.md#adr-010-public-commons-web-ssr-proposed-later-phase) also needs a decision.

### Lint and author review

A recipe review can reveal hidden work such as chopping onions or dry-brining chicken.
The latter can move the start of the Cook by 12–24 hours.
Reviewers also check missing equipment, oven temperatures, cleaning, unused outputs and attention requirements.

**Open** — Use automatic lint findings only where the recipe graph and Product facts decide the result.
`pnpm hon check` fails on unrecorded findings.

- `oven-temperature-missing` applies when a slot can use an oven and no operation gives that slot a setting or effect.
- An input without an amount can be deliberate. An unused byproduct can be legitimate.
  A later output might also represent a second course or leftovers.
  Keep `unquantified-input` and `unconsumed-byproduct` as author notes in `expect.lint`.
- `source-quantity-error` records a correction. Use [`equivalent-mismatch`](#measurements-and-yield) for a recorded discrepancy.
- The scheduler reports missing time models. A step such as resting or seasoning can require no equipment.

## Change requests ("PRs")

A change request identifies a source branch and a target ref.
It includes a semantic diff, discussion and three-way merge of the recipe structures.
The [acceptance cases](choice-coverage.md) cover merge and interface checks.

**Open** — [Household change requests](research/merge-review.md) need separate decisions for submission and permissions.

### Identity across Versions

Diff and merge match [entities by key](../packages/engines/src/core/entities.ts). Compare each field as a whole using canonical JSON.

| Entity | Key | Fields compared separately |
|---|---|---|
| node | `id` and `kind` | every member except `id`, `kind`, and the collections below |
| Data edge (`in`) | Consumer, source reference and occurrence among draws from that source | `qty`, `as_needed`, `requires`, `interject`, `timing`, `accepts_absence` |
| control edge | node, `type`, and target | `offset`, `note` |
| `after`, `uses`, `tags` entry | the value | none (present or not) |
| choice option | choice node and option name | every member, with `bind` by path |
| `bind`, `choose`, `settings`, `effects`, op `out` | its path or key | the value |
| `params`, `applies`, `equipment` | name or slot | each member |
| `produces`, `outputs` | port | each member |
| `storage` entry | owner and `condition` | `max`, `enter`, `exit` |
| Implementation | (the one) | `name`, `maturity`, `raw_ingredients`, `notes`, `provenance` |

- Fields outside the listed collections are atomic. Examples include `time`, `endpoint`, `provenance`, `conversions`, `yield` and quantities.
  Never perform arithmetic during merge. Replacing `1 [cup_us]` with `48 [tsp_us]` counts as an edit.
- A recipe pin and its Lock entry form one field, including in an option.
  Never pair a pin from one side with a Lock entry from the other.
- A different `kind` at the same node ID counts as removal and addition.
  For example, extraction can replace the final operation with a use.
- Ignore the Implementation ID during comparison. A fork has its own ID. A merge retains the receiving ID.
- Compare the stored order of `nodes`, `produces` and `in`. See [execution order](#choice-results).

### Lineage

A refactor records changes relative to `parents[0]` in the [Version's optional lineage](spec/recipe-graph-2.md#18-versions-locks-and-refs).
Lineage leaves the Implementation's content ID unchanged.

| Record | Meaning |
|---|---|
| `extract` | Move `from` nodes to `child` with their IDs intact. The single `to` use replaces them. |
| `inline` | Replace the `from` use with `to` nodes from `child`. The `renamed` map lists changed child IDs and their replacements. |
| `split` | Split one node into several. The first `to` ID retains the `from` ID. |
| `merge` | Combine several nodes. The `to` ID retains one of the `from` IDs. |

Each `from` ID belongs to the parent Version. Each `to` ID belongs to the new Version.
A new ID outside these records is a plain addition.
[Extraction and inlining](../packages/engines/src/core/refactor.ts) return these records.
Compose records in commit order for each side. Pass them to diff and merge. The engines never traverse history.

### Semantic diff

[`diff(a, b)`](../packages/engines/src/core/diff.ts) lists added, removed and changed entities.
Include old and new field values, reorderings and lineage for removed and added IDs.
Applying a diff reconstructs the target canonical Implementation and Lock with the receiving Implementation ID.
The result excludes history parents, Version metadata and the Version ID.

### Three-way merge

[`merge(base, ours, theirs)`](../packages/engines/src/core/merge.ts) returns a draft Implementation, its Lock and a list of conflicts.
Report conflicts as data. A new Version requires an empty conflict list and [acceptance review](#review-before-acceptance).
Use `parents: [ours, theirs]` and metadata from the person who merges.

- **Base.** Select the nearest common ancestor of the two heads.
  Break ties by smallest Version ID. Without an ancestor there is no merge.
- **Fields.** If both sides agree, use that value. If only one side differs from the base, use that side.
  Otherwise report a conflict. Absence counts as a value.
- **Text.** Merge `text`, `note` and `prep` line by line. Combine edits separated by unchanged lines.
  Overlapping or adjacent edits conflict.
- **Locks.** If two updates to the same pin select an ancestor and descendant, suggest the descendant.
  Select it automatically only after proving that the upgrade is compatible under the two exact Locks.
  Require a decision for breaking, unknown or divergent updates.
- **Order.** Keep the surviving base order unless one side reorders it or both agree on a new order.
  Place each new block after its surviving predecessor.
  At the same location, order blocks by their first keys in code unit order.
- **Conflicts.** Keep the base value in the draft, including absence.
  Identify the entity and field. Show the `base`, `ours` and `theirs` values.

| Class | When |
|---|---|
| `edit-edit` | both changed a field differently. A UI may group these by field: quantity, pin, text, time. |
| `edit-delete` | one side removed an entity, the other changed something in it |
| `add-add` | both added the same key with different content (identical additions merge) |
| `order` | The sides reorder existing keys differently or place one new key after different surviving predecessors. First position and a position after a surviving key also conflict. |
| `lock` | Both change a pin or Lock differently without a proven compatible descendant of the same pin. |
| `refactor` | Lineage moves a node that the other side edits. Show where it moves. Never replay the edit on guessed nodes. |
| `dangling-ref` | The draft references a missing node, port, option, parameter or slot. |
| `invalid` | The fields merge but the recipe fails validation. Examples include cycles, double use and excessive draws. |

#### Review before acceptance

Keep the comparison of the two saved heads.
Separately compare the receiving head with the final draft under their exact Locks.
Show the affected parent uses. Recompute after each edit, including trial resolutions.
Require explicit acknowledgement of breaking changes for this draft alone.
Block acceptance if the comparison remains unresolved.
Report structural conflicts, exact Lock resolution, expansion, lint and interface findings separately.
Compatibility alone never authorizes a merge.

**Open** — The [household preview](../apps/web/src/ui/upstream-preview.tsx) offers the following read-only workflow.

1. Open **Recipe forks** on a saved fork to compare an upstream update.
2. Try local or upstream values for competing field edits. Clear a choice to undo it.
   Direct provenance conflicts and structural conflicts require separate review.
3. When recipe graph checks pass and no conflicts remain, review the combined edits relative to the fork.
   The proposal lists trial choices even when they retain local values. It flags changes confined to child Locks.
4. **Check combined recipe** checks the draft and Lock against the household library.
   It reports issues and lint findings and performs the separate draft comparison.
5. Before showing results, the client rereads the origin and both heads.
   If either recipe changes, reload to review the latest Versions.
   Changing a choice or loading a different head clears the result.
   Closing the preview discards choices and checks. No ref or Version changes.

### Interface diff

[`interfaceDiff(a, b)`](../packages/engines/src/core/interface-diff.ts) checks whether every parent using `a` can use `b` with the requested result.
It compares the recipes under their exact Locks and returns `compatible` or `breaking` with reasons.
A child change can break a parent's interface.
| Part | Breaking | Compatible |
|---|---|---|
| Products and ports | Remove or rename a port or Product. Replace a Product with one other than a subtype. Duplicate a Product on a new port. | Add a distinct port. Supply a subtype. |
| Output states | Change or remove a produced state value. | Add a state. |
| Scale parameters | Remove or rename a parameter. Change dimension, `measures` or batch size via `produces.qty` or the parameter default. Add, change or remove `step`. | |
| State parameters | Remove a parameter or accepted value. Change a default. | Add a parameter with a default or add a value. |
| `applies` | Narrow or add a range. | Widen or remove a range. |
| Choices by path | Remove a path or option. Change a default. Make existing work a choice with a different default. | Add an option or a choice whose default preserves existing work. |
| Open inputs by binding path | Remove or rename an input. Replace its Product with anything except a supertype. Require a new input. | Add an optional input. |
| Output storage | Remove a condition or shorten its maximum. | Add a condition, extend a limit or change entry or exit text. |
| Output conversions | Lose a measure pair. | Add a pair or correct a value. |
| Allergens | Add an allergen to the default selection or to the union of all choices. | Remove an allergen. |
| Maturity | Drop below L1. | |

Compare effective storage maxima in both directions for each retained condition. Use the scheduler’s imputed maximum where missing. Disclose imputation on each side. Equal limits are compatible.

Other changes are compatible, including instructions, times, equipment and ingredients the parent cannot name.
The Cook's plan reports missing equipment.

### Properties

The property tests compare canonical JSON.

1. `diff(a, a)` is empty. Applying `diff(a, b)` to `a` gives the recipe and Lock of `b` for the same Implementation.
2. `merge(b, a, b)` and `merge(b, b, a)` give `a` without conflicts.
3. `merge(b, a, a)` gives `a` without conflicts.
4. Swapping sides keeps the same draft except for the receiving Implementation ID. The conflicts exchange `ours` and `theirs`.
5. Independent changes to different fields without removal or refactoring cause no `edit-edit`, `edit-delete`, `add-add` or `lock` conflict.
6. A conflict-free merge passes recipe checks. Every resulting node ID comes from at least one side.
7. `interfaceDiff(a, a)` is compatible with no reasons. Compatibility is transitive.
8. All functions are deterministic and leave inputs unchanged.

## Crawl index (not recipes)

An `IndexEntry` stores the URL, title, site, parsed ingredient facts and fingerprint for discovery.
Crawl metadata includes robots status, last fetch time and opt-out status.
The index stores no instructions or images. Import fetches the page again for the user's private library.

## Invariants

1. [Recipe dependencies](#edges) form an acyclic recipe graph.
2. [Locks](#version-and-ref-objects) resolve exactly the recipe pins across all alternatives. [Choices](#authoring-and-selection) resolve once per reached path.
3. [Lineage](#lineage) explains changes to stable node IDs.
4. [Product facts](#state-specific-conversions) govern conversion across dimensions.
5. [Public content](#provenance) requires per-node provenance and excludes verbatim third-party prose.
6. Every mutation creates an immutable [Version](#version-immutable-content-addressed) and moves a ref.

## Recipe authoring rules

Use [open inputs](#authoring-and-selection) for variants such as sweetened or flavored whipped cream.
The child declares the inputs and the parent can bind them. Lint can suggest a named Product for a frequent variant.
For common steps, see [partial preparations](#partial-preparations).

### Fixture conventions

- Define staple Products in [staples.json](../fixtures/recipes/staples.json).
- Cite source steps and ingredients in `provenance.spans` using `<source-id> step N` or `ing N`. Keep source text out of the repository. List omissions in the source's `dropped` array.
- Use one operation per mixer speed so a batch can split between stages.
- Reference declared equipment slots in `uses`. Unknown slots are errors. See [operation effects and validity windows](#operation-effects-and-validity-windows).
- Mark utility inputs with `utility: true`. They scale linearly unless marked `scaling: "fixed"`.
- Preserve the [source measurement](#source-measurements-cook-rounding-and-purchases) alongside the resolved quantity.
