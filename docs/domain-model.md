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
- **What it is:** a kind of food in a specific state. Examples:
  - `onion` (whole, raw)
  - `onion, diced ¼"`
  - `onion, sweated`
  - `whipped cream, soft peaks`
  - `chicken breast, dry-brined`
- **The contract between parent and child** (*Settled*: Products plus Implementations):
  - A parent depends on a Product.
  - An Implementation produces one.
- **Fields:**
  - name and aliases;
  - base food (a link to USDA FoodData Central where one exists);
  - state descriptors;
  - **conversion facts:** density (g/ml), per-count weights with a size distribution (e.g. small, medium, large onion), and named units ("1 stick", "1 clove");
  - storage per condition (shelf life in the fridge, freezer, or as made; see *Storage* below);
  - allergens;
  - a nutrition link.
  - *Settled:* conversion facts live **on the Product**, seeded from USDA FDC portion data and editable by the community. Revised by the operator 2026-10-13: the Product holds the defaults (its bought form), and an Implementation's output may override them, since density depends on yield and evaporation.
  - *Settled by use* 2026-10-31 (#7; reviewed in R4b and #4; the expander and shopping list use it): written as `conversions: [{ "qty": "1 [cup_us]", "equals": "245 g" }]`. Expansion uses them only when a parent measures the Product *after* the transform; converted amounts are marked approximate.
- **Buying is a pin, not an Implementation** (*Settled* by the operator 2026-10-11: pins and purchases are orthogonal). A Product can be bought, made, or both; each `use` pins one of:
  - **a recipe:** `{ "implementation": "id" }`, optionally locked to a version: `"version": "sha-256:…"` (the library rejects a lock that doesn't match the recipe's content hash);
  - **a purchase:** `{ "buy": {} }`, optionally naming a SKU: `{ "buy": { "sku": "…" } }`. The use becomes a shopping-list leaf in the parent's units, and it must be `measured: "after"`. A SKU registry is *Open* ([#106](https://github.com/richard-berg/honest-onions/issues/106)).
  - Something that is neither, like "store-bought whipped cream with sugar the cook folds in", is just part of the parent recipe: an input, another input, and an op. It is not a pin. It becomes a sub-recipe only if an author extracts one.
- **Allergens** (*Settled* by the operator 2026-10-11: tag what a recipe *has*, never what it lacks):
  - A Product's `allergens` describe its **bought** form (buttermilk: dairy).
  - A recipe's allergens are derived from the leaves of its expansion, so a made Product picks up whatever its chosen Implementation uses. Nothing is ever tagged `x-free`.
  - **EU allergens too** (*Settled* by the operator 2026-11-01, #126): besides the existing ids, bought forms carry `mustard`, `celery`, and `sulfites` (wines, fortified wines, wine vinegars), and oats count as `gluten`. Where it varies by brand (sulfites in dried fruit, celery in bought stock), nothing is tagged yet. **The list is fixed** (*Proposed*, driver 2026-12-21, [#118](https://github.com/richard-berg/honest-onions/issues/118)): `beef`, `celery`, `crustacean`, `dairy`, `egg`, `fish`, `gluten`, `lupin`, `mollusk`, `mustard`, `peanut`, `pork`, `sesame`, `soy`, `sulfites`, `tree-nut`, `wheat`. It covers the EU's 14 and the US's 9 (`dairy` is milk, `soy` is soybeans), plus `beef` and `pork`, which the fixtures already tag. `wheat` and `gluten` stay separate: a wheat allergy and celiac disease avoid different grains. The library check reports any other id (`ALLERGENS` in `recipe-schema`).
  - Much later, a client-side "dairy-free" picker is a filter that **excludes** recipes containing dairy ingredients. It doesn't select sub-recipes.
- **Taxonomy (G13; [#58](https://github.com/richard-berg/honest-onions/issues/58)):**
  - **Substitution is directional** (*Settled* by the operator 2026-10-11): a recipe that calls for buttermilk can use powder + water, but a recipe that calls for buttermilk powder can't use buttermilk. In the model this falls out of Implementations: buttermilk-from-powder makes buttermilk, never the reverse.
  - **State, specialization, and FDC:** see *State algebra* below.
- **Identity is a functional role plus a state and sensory spec, not a composition** (*Settled* 2026-10-11).
  - **Evidence:** Peterson 2025 found that intermediates with the same name across recipes share about 5% of their ingredients (see [academic-prior-art](academic-prior-art.md)).
  - So "batter" is not one Product, but "whipped cream, soft peaks" is: its role and its endpoint are well defined.
  - *Settled* by the operator 2026-10-11 (pie cluster): `pie-dough` (raw, one piece per crust, ready to roll; counted in `{crust}`) and `pie-shell-baked` (baked through in its plate, ready for a filling that isn't baked again; counted in `{shell}`) are two Products. A crumb crust is unlikely to be reused, so it isn't a Product of its own.
  - **Subtypes** (*Settled* by the operator 2026-10-13, stock cluster): a Product may declare `is_a: ["parent"]`, like crunchy vs creamy peanut butter. Low-sodium chicken stock and brown chicken stock are both subtypes of chicken stock; brown and white chicken stock are two Products.
    - **Pin rule** (rote): a use of Product P may pin a recipe or a purchase of P or of any subtype of P, never the reverse. Whether a homemade stock will do where a source asks for low-sodium is the parent author's call, written as an explicit option.
    - **Inheritance:** a subtype inherits its parents' conversion facts and storage unless it has its own, and carries the union of their allergens.
    - **Subtype or state?** A *state* is what a parent asks one recipe to hit (whipped cream, soft or stiff). A *subtype* is a distinct thing you'd buy or make by a different recipe.
    - **Progressive states** (*Settled* by the operator 2026-10-14): a state may declare `progressive: true` when its values are reached in order, each on the way to the next (pourable, soft, stiff). That is what lets one batch be split along the way (see *Shared batches*).
    - **Don't over-condense** (operator): the goal isn't a minimal library of Products with variants packed into each recipe. Writing and refactoring tools may suggest wiring in an existing recipe that sounds similar; that is the author's choice.
  - **Which intermediates become Products is the author's decision, not the engine's.** The engine and lints can suggest an extraction; they never require one or merge Products.
  - **Handling conditions that depend on composition** (*Settled* by the operator 2026-10-11): a pie dough's roll-out temperature depends on its gluten and fat. It can sit on the sub-recipe (its output condition), leaving one Product state ("ready to roll") across doughs, or on the parent's own step, since the parent chose the dough. Both are valid; the author decides.

### State algebra (*Proposed*, driver 2026-12-22, [#58](https://github.com/richard-berg/honest-onions/issues/58))
Tested on the 100 most frequent intermediate names from R3: [research/product-states](research/product-states.md).

- **What a parent asks for** is a Product plus a **state**: at most one value on each of a few dimensions. `onion, chopped and sweated` is `onion` with `{ "cut": "chopped", "doneness": "sweated" }`, not a Product of its own.
- **Four things an intermediate can be,** decided by its author:
  - **a state** of the same food: one recipe or prep step can be asked to reach it (chopped, melted, soft peaks);
  - **a subtype** (`is_a`): you would buy it, or make it from different ingredients (yellow onion, brown stock);
  - **another Product:** a part of a food (zest, juice, egg white), or something with its own role and endpoint (roux, custard, bread dough);
  - **nothing named:** it stays local to its recipe (a dish, a generic mixture). Coating, seasoning, and salting add ingredients, so they are steps, not states.
- **Dimensions** are a shared, closed list of names. Each Product declares which it supports and their values (`state` on the Product); the values below are the starting vocabulary.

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
| `treatment` | marinated, brined, dry-brined, soaked | no |
| `size` | small, medium, large (bought) | no |

  - **Purchase specs** (`process`, `cacao`, `strength`, `ripeness`) say which one to buy. No step produces them. One that changes which recipe a parent pins should become a subtype.
  - A cut's measurement ("1-inch cubes", "¼-inch dice") is prose in the input's `prep` until something needs to compare it.
  - One name per dimension: `temp`, not `temperature`; `cut` and `doneness`, not `form`. The fixtures that predate this list are not yet renamed.
- **Composition:** dimensions are independent. The state has no order across them; the order of work is the recipe graph's. A dimension a parent leaves out is no requirement. Only a `progressive` dimension has an order within it, used to split batches (*Settled*, below).
- **No implied satisfaction.** "Diced" is not treated as "chopped", and a stiffer peak does not satisfy a softer one. A parent that accepts several values lists them (`"cut": ["chopped", "diced"]`, which the format already allows). So there is no hierarchy of state values and nothing for the engine to rank; authoring tools may suggest adding a value to the list.
- **No state substitution, and no way back.** A pinned recipe reaches a state or it doesn't. Turning one state into another is a step in a recipe.
- **FDC mapping:** a Product's facts and FDC link describe its bought form. FDC entries that differ by state (raw and cooked rice) are left to nutrition ([#108](https://github.com/richard-berg/honest-onions/issues/108)).
- **Known gaps:** conversion facts are not keyed by state (a cup of chopped and of minced onion weigh the same to the expander, unless a recipe's output says otherwise); the expander matches a requested state against the pinned recipe's state params only, not a fixed state on its output.

## Implementation (a recipe)
- **What it is:** a named, owned recipe that **produces one or more Products**: a primary output plus byproducts, e.g. stock → stock + cooked chicken.
  - *Settled by use* 2026-10-31 (#7; reviewed in R4b H1, #2, and #4; the expander picks the port): a byproduct is a second `produces` entry with its own output port, e.g. the blind-baked shell's sugar weights → `sugar-toasted`, or leftover bacon fat. Expansion uses the port of the Product the parent asked for.
  - *Settled* by the operator 2026-11-01 (#10; `complex.json`): a parent that needs two outputs of one sub-recipe draws the other as `"<use>.<port>"` (the duck plate's `duck.crumble`), from the same expansion or shared batch. A second `use` would make the recipe twice, since a batch is keyed by port.
- **Owner:** a namespace (`user/…`, `household/…`, `org/…`, `canonical/…`), with a visibility of private, household, or public.
- **Contents:** a set of branches (mutable refs) pointing into the history graph of Versions.
- **Forks** record their upstream ref and base version (*Settled*: forks track upstream, with semantic merge).
- **A whole meal is an Implementation too.** Its output is "Thanksgiving dinner for 12", and its nodes use the dish Products.
  - *Settled by use* 2026-10-31 (#7; reviewed in R4b H3, `menu.json`; the expander scales rates): a menu has one scale param (guests), and each dish is a `use` whose amount is a per-guest rate (see *Units*).
  - **Outputs, not courses** (*Settled* by the operator 2026-10-14): a meal has one output per dish, not grouped into a hierarchy. Assembling components (plating them together, a sub-recipe as a garnish) is a step only when the meal has a specific plan for it; the menu's pie plated with cream is one, the risotto served beside the biscuits is not. *Proposed* until the scheduler implements it ([#32](https://github.com/richard-berg/honest-onions/issues/32)): serving order and times belong to the Cook, as a serve-by time per output. Restaurant plates (#126, `plated.json`) end in plating ops in the source's order; where things go on the plate (the Alinea guava's clock positions), a pour at the table, and the order of a dish's own parts (the Fat Duck's oak film before the cup) stay prose for now.
  - **Leftovers are outputs** (*Settled* by the operator 2026-10-14): when a whole batch makes more than the meal draws (the plate takes 1 serving per guest of a whole pie), the rest is an output of its own (`leftover_pie` from the pie's `use`), and the expansion reports how much.
    - **"1 recipe; you'll use 100 g"** (*Settled* by the operator 2026-11-01, #10; `complex.json`): a `use` may set `step`, one recipe of the child in the use's own units (`"qty": "100 g per {serving}", "step": "225 g"`). The child is made in whole batches, ceil(demand / step): a second batch only when the demand exceeds one. The parent draws its demand, and the rest is reported through the same leftover path (poutine's `demi_left`). A shared batch rounds the summed demand up by the largest step its members' uses declare (the menu's bourguignon and poutine ask 425 g of demi-glace: two 225 g batches). It's the parent's to set, since the source's "1 recipe" belongs to the parent; the child's own scale param `step` (whole pies) applies everywhere it's used.
    - **Restaurant batches and the limiting sub-recipe** (*Settled* by the operator 2026-11-01, #126; `plated.json`): a restaurant book gives each sub-recipe at the batch size its kitchen prepped for service, so the batches don't match each other or the dish. Each sub-recipe's yield is estimated from its own recipe, and the recipe as printed serves as many portions as its **limiting** sub-recipe, the one with the fewest portions per batch. A dish with no printed count defaults to that number. Each component is drawn per portion in whole source batches (`step`), and the rest is the leftover output.
      - **Suggested batch sizes** (*Proposed*, driver 2026-12-23, [#129](https://github.com/richard-berg/honest-onions/issues/129)): on request (`pnpm hon trim`), each sub-recipe is suggested at only what the meal draws, ignoring the parents' "1 recipe" (`use.step`). Its **workable minimum** is data the child already declares: `applies.min` (a smaller demand is made at that size) and its param `step` (whole terrines). No new `min` field, and equipment capacity isn't consulted. With neither, the suggestion is the exact demand, however small, for the cook or author to judge; no sub-recipe in `plated.json` declares an `applies.min` yet. It reports what is left over before and after, and names a byproduct a parent also draws, since a smaller batch makes less of it. It only suggests: no pin, requested scale, or recipe changes.
      - *Proposed:* where the source plates a component with no amount ("a small mound of pine nut powder", "orbits of sauce"), the author writes an estimate per portion and marks it authored.
  - **Portions** (*Settled* by the operator 2026-10-13 and 2026-10-14): **every dish Product carries a serving fact**, written as a conversion (`8 {serving}` = `1 {pie}`; `1 {serving}` = `5/4 [cup_us]`); the library flags any Product counted in `{serving}` without one. A recipe's `{serving}` param counts the Product's servings. A menu that asks for servings goes through the fact; it may override it by writing the Product's own unit (soup: `1 [cup_us] per {guest}` as a starter).

## Version (immutable, content-addressed)
- **Identity:**
  - SHA-256 over **RFC 8785 (JCS)** canonical JSON plus our canonicalization rules (technical-design ADR-002), written as `sha-256:<hex>` so the algorithm can change later (*Settled* 2026-10-11; ID format revised after R4a);
  - frozen within a format major version.
- **Parents:** one for an edit, two for a merge.
- **Contents:**
  - metadata;
  - **params** (the scale variable or variables);
  - nodes, edges, and outputs;
  - prose;
  - media references;
  - provenance;
  - **the Lock**: the resolved Versions of every dependency, so the content hash covers the resolution and a version is reproducible.
- **Human label:** a per-branch counter (v12) for display. The hash is the identity.
- **Objects** (*Proposed*, #18; `Version` and `Ref` in `recipe-schema`):
  - A **Version** is `{ format, implementation, parents, lock, meta?, lineage? }`. It embeds the whole Implementation, so one object is the whole recipe. `parents` is ordered and holds none (the first Version), one, or two Version ids. `meta` is `{ author?, created?, message? }`, and it is hashed.
  - The **Lock** maps every recipe pin to the exact child Version id, including pins in every choice alternative. The existing keys are `node` for a recipe-pinned `use` and `choice:option` for a recipe-pinned option. Each child's own Lock covers the next level down. Purchases resolve through their pins. Neither purchases nor plain ingredients need Lock entries. A pin's optional `version` still names the child Implementation's content id, and the locked Version must hold that recipe.
  - A **Ref** is `{ name, target, seq? }`: a mutable branch. The display counter is its `seq`, so it is never hashed.
  - A **golden history** (*Proposed*, #48; `fixtures/history/`) is `{ description, format, provenance?, products, versions }`: Versions under names the conformance cases use. Every parent and Lock entry is another Version of the same file.
- The **[interface diff](#interface-diff)** compares the outputs, scaling behavior, and required inputs of two resolved Versions. It classifies the change as **compatible** or **breaking**. It never selects an upstream.

### Floating dependencies (*Settled* by the operator 2026-12-25, [#45](https://github.com/richard-berg/honest-onions/issues/45))

- **Floating range** ([#45](https://github.com/richard-berg/honest-onions/issues/45)). Do floating dependents float over compatible changes only on the same branch, or also across forks?

Recipe dependencies are **pinned by default**. The parent author can opt an individual dependency into floating and list trusted upstreams in order of preference. The first entry is the **preferred upstream**. This order applies only to that dependency and never ranks cooks globally.

- **Automatic updates.** Only a revision from the currently preferred upstream can advance automatically. It must satisfy the dependency's version constraint and be compatible with the locked child Version. Breaking changes always appear as suggestions and require explicit acceptance, even on the preferred upstream.
- **Fork suggestions.** Other explicitly followed forks offer [semantic diffs](#semantic-diff) and possible [merges](#three-way-merge) in the author's chosen order. Switching forks or accepting a merge requires the author's explicit choice. There is no automatic fallback to another fork, even if the preferred upstream is unavailable or offers only breaking changes.
- **Lock.** Each parent Version's Lock records the exact child Version id, even for a floating dependency. An update creates a new parent Version. Existing Versions keep their Locks and remain reproducible.

For example, a lasagna follows Alice's béchamel first and Bob's fork second. A compatible technique update from Alice can advance automatically within the version constraint. Bob's addition of nutmeg appears as a suggested diff even if it's compatible and newer. If only Bob updates, the lasagna keeps its current béchamel Version until the author acts.

## Nodes (inside the recipe graph)
**Stable node IDs (invariant):** a node keeps its ID across edits, so diffs, merges, timing telemetry, and provenance can follow it through history. Only extract, inline, split, and merge refactors mint new IDs, and they record lineage (*Change requests › Lineage*).

| Kind | Meaning |
|---|---|
| `input` | Requires a Product at a quantity expression. It is resolved from the pantry, the shopping list, or a `use`. |
| `op` | An operation: a **Technique** reference plus a prose template. It consumes input ports and produces **one or more** output ports. It carries equipment requirements, a time model, an endpoint, and storage for its output. The **actor** is the cook (default), the food ("let rise", "cool"), or the appliance ("rice cooker runs", "bread machine program"). These correspond to the flow-graph tags Ac, Af, and At. |
| `use` | A dependency on a Product, with a **pin**: a recipe (namespace/implementation, branch, pinned or floating, optional version constraint) or a purchase (optional SKU). At compile time a recipe pin expands to the child's graph; a purchase pin is a shopping-list leaf. |
| `choice` | A closed set of named alternatives for the same output, with the author's default. Today an option supplies plain ingredients and amounts (butter or oil) or a pinned `use` (homemade or bought stock). [Inline subgraphs](#inline-choice-subgraphs) are approved for a future extension. |

- **Optional:** any node can be optional (garnish). Optional subtrees drop out of the shopping list unless the user picks them.
  - *Settled by use* 2026-10-31 (#7; reviewed in R4b H1; the expander and shopping list implement it; `baking.json`'s crumb coat): an optional `use` drops out and is listed as optional. An optional `op` drops out and passes its first input through, so a topping or an "if needed" step doesn't break the chain.
  - An optional node is a yes/no choice (`include` / `omit`, default omit), resolved like any other.
- **Choices** (*Settled* by the operator 2026-10-13):
  - **The engine that turns a recipe into a Cook stays rote:** lookups, arithmetic, and search over options the data declares. It never invents a substitute or ranks alternatives.
  - **People make the choices,** and a Cook records every choice it reaches. An author may bake a choice in (a pin) or defer it to Cook time (a `choice`). A deferred choice is resolved, in order, by a parent recipe that fixes it, the cook's explicit pick, a saved preference, then the author's default. The expansion lists each decision and who made it.
  - **A parent may fix a child's choice.** The binding belongs to the authored parent recipe, e.g. `"choose": { "stock": "bought" }` on its `use` (paths relative to the child). Unfixed choices bubble up as one flat list of up-front prompts, so nesting doesn't multiply forks.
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

*Settled* by the operator 2026-12-25 (decision C, [#74](https://github.com/richard-berg/honest-onions/issues/74)). The decision adds a third option form to the same `choice`. [Recipe Graph 1 §9](spec/recipe-graph-1.md#9-choices-and-optional-nodes) and the engines still support only plain ingredients and pinned uses. Existing recipes stay valid. The inline syntax and encoding of nested paths remain open.

An author can embed a local recipe subgraph of operations and edges in an option without naming a Product or creating a child Implementation. It can branch, rejoin and contain pinned uses. Each method receives the shared inputs and must satisfy the same output contract. Shared steps draw from the choice's output. They cannot refer to a branch's private nodes, and one option cannot depend on another.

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

### Ingredient-line prep (*Proposed*, operator 2026-12-24, [#558](https://github.com/richard-berg/honest-onions/issues/558))
Cookbooks hide work in the ingredient list ("2 onions, chopped"). The recipe graph models it, so that it has a time, an order, and a place on the timeline.

- **An op:** anything the cook does to the food at home: peel, chop, mince, grate, zest, toast, melt, soften, drain. It cites the ingredient line. Waiting counts: softening butter is a passive op.
- **Stays in `prep`:** the state it's bought in ("canned, diced", "boneless", "low-sodium") and descriptions ("very ripe").
- **When unsure:** if most home cooks would do it themselves, it's an op.
- **Granularity:** work gets its own op when it changes the food or could be done at another time. "Peel and chop the carrots" is one op (one card in cook mode); putting oil in a cup to pour it is part of the next step.
- **Amounts:** when the line measures the prepped food ("¼ cup minced parsley"), the input's `qty` is what to buy, estimated if the source doesn't say ("~1 lemon"), and `equivalent` keeps the source's amount, `measured: "after"` (*Source equivalents*, below). `measured` on an input doesn't change the shopping list, which reads only `qty`.

## Technique (lexicon; *Settled* 2026-10-11)
- **What it is:** a controlled vocabulary of cooking verbs (`sweat`, `whip`, `baste`, `sear`, `fold`, `transfer`…).
- **Each entry has:**
  - **parameter slots** (e.g. `baste(target, frequency)`);
  - defaults for attention class and duration model, and for an intermittent step, its polling: a typical check interval and time per check (*Settled* by the operator 2026-11-01, #123);
  - whether it must **never be left unattended** (broil, deep-fry, flambé, caramel), whatever the equipment allows (#123);
  - typical equipment;
  - pre- and postconditions (e.g. postcondition "surface browned");
  - synonyms for LLM normalization.
- **Effect:** ops reference a Technique, which makes import normalization, lints, time priors, and translation tractable.
- **Seed sources:**
  - flow-graph Ac verbs;
  - the UQAC action vocabulary;
  - Kumbhakern et al.'s planned lexicon.
- **Collaboration:** this is a candidate open (CC BY) lexicon to co-develop. See [academic-prior-art](academic-prior-art.md) and the lexicon epic ([#64](https://github.com/richard-berg/honest-onions/issues/64)).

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
- **Stored vs computed attributes** (*Settled* by the operator 2026-10-13): everything a step outputs has attributes. Some are computed from the expansion (allergens, nutrition); others are stored because they depend on yield and evaporation (density, shelf life). An Implementation's output may carry its own `conversions`, which win over the Product's (then the Product's parents').
- **Yield:**
  - Belongs to the Implementation: outputs as a function of inputs, including loss.
  - Example: a blender loses more than a bowl.
- **Demand-driven scaling:**
  - The parent asks for a quantity of Product P.
  - The scaler works in reverse topological order, from sinks to sources. In recipe-graph 1.0 it solves for one scale factor per child.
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

**Current support.** [recipe-graph 1.0](spec/recipe-graph-1.md#7-params-and-scaling) allows multiple `quantity` and `scale` params. The cook can set several at the root, and `$name` refers directly to a value. Expansion still uses one factor per recipe instance for ordinary linear amounts and unset quantity and scale params. A rate uses the first parameter whose unit matches. A `use` supplies one demand, for the child's input (`measured: before`) or output (`measured: after`).

**Still open.** A separate format change would specify how to write parameter references on scaled amounts and rates and how to map a parent's demand and other values to child parameters. This decision prescribes no formula language. The engine would then need to resolve those references and scale components independently.

### Source measurements, Cook rounding and purchases

*Settled* by the operator 2026-12-25 ([#120](https://github.com/richard-berg/honest-onions/issues/120), Q11 in the [whipped cream probe](../fixtures/probes-yaml/whipped-cream.yaml)). **Changing display units alone must never change the food, yield or shopping demand.** Keep four representations of a measurement distinct.

| Layer | What it records | Unsalted butter at ¾ scale |
|---|---|---|
| Source | The complete measurement expression and its provenance, unchanged by scaling. | “2 sticks” |
| Recipe | The Product, measurement basis and exact rational quantity. A Product-scoped named unit can be canonical. | `2 {stick}` of `butter-unsalted`, measured before preparation |
| Cook | The target for the chosen scale and method, then the amount actually measured. | `3/2 {stick}`, displayed as 1½ sticks or about 170 g |
| Shopping | The net need and what to buy in available package sizes. | With none on hand and only one-pound boxes available, buy one box. |

**Current behavior.** The recipe format supports `qty`, `measured`, `equivalent` and provenance. Expansion applies the Product's `round_to` to matching input counts and rounds demand up to whole batches where a `step` applies. Both affect what gets used or made. Kitchen-fraction rounding affects only the display. The shopping list combines compatible requirements within an expansion and uses the general `purchase_units` heuristic above (#42). A `buy` pin can name a SKU, but the list has no store availability or pantry balance.

**Proposed extensions.** The examples below describe settled behavior for future tests. The field layout is illustrative. The current `recipe-graph/1.0` schema does not accept `as_written` on an input.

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
    - **Counting batches** (*Proposed*, driver 2026-12-21, [#304](https://github.com/richard-berg/honest-onions/issues/304)): batches = ceil(amount / `per`), where `per` is the capacity of one batch and the amount is the op's first input measured in the same dimension (the middle of a range). An input's amount is its own, else its source's, else the declared yield of the port it draws, or of the port an earlier step's first input draws: the chili's "sear the salted cubes" measures the trimmed cubes, 3–3½ lb, so four batches. Raw amounts further back don't count (a fry step's first input is often the heated oil). When nothing measures, the step takes one batch's time and the timeline says so.
    - **Overhead** (*Proposed*, same): an optional `"overhead": "<time>"` beside `batch` is added once per batch (unloading, reheating the pan).
    - **Per-item steps** (*Proposed*, driver 2026-12-23, [#339](https://github.com/richard-berg/honest-onions/issues/339); "roll the next one while one cooks"): no new field. A per-item step is a batched duration whose `per` is one item: `batch` is the food's time per item, and the cook's hands time per item is the attention's share of it (all of an `active` step; the polls of an `intermittent` one). Writing a per-item step this way is enough to make it pipeline.
    - **Pipelining** (*Proposed*, same): step A feeds step B item by item when both are per-item steps over the same count n ≥ 2, A's output goes only to B, B's food comes from no other step, and they don't need the same item of equipment. With food times a and b and hands times h(A) and h(B), one item leaves every cycle = max(a, b, h(A) + h(B)). A runs for (n − 1) × cycle + a. B starts a after A does and runs for (n − 1) × cycle + b. Each step's cook load is its hands time ÷ the cycle, rounded up; if rounding takes the two over 100%, the cycle grows by whole seconds until it doesn't. So the pair takes a + b + (n − 1) × cycle, and they overlap although B's food comes from A. Three or more per-item steps in a row don't pipeline. A replan moves the two steps, not single items.
    - **Pipelining details** (*Proposed*, driver 2026-12-23, [#439](https://github.com/richard-berg/honest-onions/issues/439)): a per-item duration has `per` exactly one named unit (`"1 {tortilla}"`, no range or `~`) and no `overhead`. n is the whole items each step measures, as batched durations do. Neither step is tethered, has a control edge, or takes an addition while it runs. "The same item of equipment" means the kitchen can't give both their equipment at once. Between the two, no move or hand-wash time is left: the cycle already holds both. Each pipelined task's range is its own duration. When the first step ends late while the second is running, a replan ends the second no sooner than b after the first ends: the last item still needs its own time (review of #439).
- **Endpoint:**
  - sensory ("until golden") or measurable ("internal temp 165 °F");
  - the time estimate is advisory when an endpoint exists.
  - **By state** (*Settled* by the operator 2026-10-31, #4): a measurable endpoint may be a table keyed by a state param, like a duration table: `"measurable": { "by": "doneness", "medium-rare": "125 [degF]", "medium": "135 [degF]" }`. Cards list every row; the cook's state picks the one that applies.
- **Storage** (*Settled* by the operator 2026-10-13; replaces the single hold window):
  - Storage is an attribute of what a step outputs, not a step. A Product, an Implementation's output, or an op carries `storage`: one entry per condition, e.g. `[{ "condition": "fridge", "max": "7 d" }, { "condition": "freezer", "max": "12 mo" }]`. No condition means as made (`max: "0 s"`: serve at once).
  - An entry may say how to get the food in and out: `enter` ("cool uncovered 1 h, then refrigerate") and `exit` ("thaw a day in the fridge", "warm on the counter to 65-70 °F"). These come from the source or the condition lexicon's defaults; never from engine code.
  - **Condition lexicon** (*Proposed*, driver 2026-12-21, [#62](https://github.com/richard-berg/honest-onions/issues/62)): `reference-data/storage-conditions.json` lists `as-made`, `fridge`, `freezer`, and `counter`, with default `enter` and `exit` steps and their time models. A `condition` is a place, then qualifiers after commas ("fridge, wrapped"); the place (or an alias of it) picks the defaults, a step the entry writes wins, and an unlisted place gets none.
  - **Opened packages** (*Proposed*, same): the qualifier `opened` (`{ "condition": "fridge, opened", "max": "4 d" }`, on the Product) is a bought package's shelf life once opened. It never limits food a recipe made. A figure is added only where USDA FoodKeeper gives one for after opening ([#131](https://github.com/richard-berg/honest-onions/issues/131)): the cartons of stock and heavy cream have one; plain milk (package use-by date) and half-and-half (days from purchase) don't. The scheduler and the shopping list don't read it yet; the pantry is its first reader ([#106](https://github.com/richard-berg/honest-onions/issues/106)).
  - A parent or a meal plan owns the concrete "cool and store until service" step (or the scheduler places it, using the entry's `enter` and `exit`). The child's `max` constrains how far ahead it can be made.
  - Cooling that changes the food (a custard setting, a filling cooling before assembly) stays a step, or a state the parent requires.
  - A parent's `use` may carry a `hold` that only **tightens** the child's storage for the same condition.
  - min/max rests ("rest 10–30 min") stay in the op's duration.
  - **Required states, not timings** (*Settled* by the operator 2026-10-11): when what matters is a state at the next step (dough at 65-70 °F when rolled), record the state, not "right away". The scheduler picks how to reach it from the deadline: roll at once, or store in the fridge and leave by the entry's `exit` (temper on the counter for hours). The scheduler decides *when*, never *what*. **Notation** (*Proposed*, driver 2026-12-21, [#29](https://github.com/richard-berg/honest-onions/issues/29)): the consuming `in` item carries `requires`, a state such as `{ "from": "dough", "requires": { "temp": "65-70 [degF]" } }`. It sits where the source states it, so the same child can feed a step with no requirement, and it composes with the storage entry's `exit` step.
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
    - **Reuse needs a clean item.** When a step starts a slot and every kitchen item of its type is busy or dirty, the scheduler inserts a **cleaning op** right before it: active (cook load 1), as long as the type's `clean`, marked inferred, named `clean@<type>`, and holding the item. A type with a free clean item gets none.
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

## Equipment
- **EquipmentType:** an oven, a burner, a stand mixer, a 12" skillet, a 3 qt bowl, a spatula, and so on. Each type has capacity attributes (volume, burner count, rack count), substitution rules (a 5 qt bowl satisfies a 3 qt requirement), and whether it is safe to leave running unattended (*Time model › Equipment state › Unattended*).
- **EquipmentItem:** a household's inventory (count, attributes, and an `unattended` override). It is seeded from kitchen-profile templates (G9).
- **Registry v0** (#63; CC0 reference data in `packages/reference-data/equipment-types.json`, schemas in `recipe-schema`):
  - a type has an `id` (a slug until opaque ids, [#59](https://github.com/richard-berg/honest-onions/issues/59)), a `name`, `aliases` (the other ids recipes use: `mixing-bowl` for `bowl`), `satisfies` (types it can stand in for: a Dutch oven for a pot; transitive, never the reverse), `unattended` (required), `holds` (how many ops one item serves at once: 1 by default, 2 racks for an oven, `"unlimited"` for the fridge), `preheat`, `vessel` (it holds food between steps: a bowl, a pan), and `clean` (time to wash it between uses). `consumable` types (foil, twine, plastic wrap) are never scheduling resources;
  - a recipe's equipment slot names a type by id or alias, or a `choice` of them; `pnpm hon check` fails on an unknown type;
  - an **equipment snapshot** (a kitchen profile or a household's inventory; sample: `kitchens/typical-us-apartment.json`) lists items with a `count`, free-form `attributes`, and optional `holds` and `unattended` overrides. A Cook binds it **resolved**: canonical type ids, with count, holds, and `unattended` filled from the type unless the household overrides them;
  - *Settled by use* (the library check, snapshot resolution, and the scheduler implement them): ids, aliases, `consumable`, `unattended`, `holds` (#25), and `preheat` ([#26](https://github.com/richard-berg/honest-onions/issues/26)). *Proposed* until the scheduler uses them: `clean` and `satisfies` ([#27](https://github.com/richard-berg/honest-onions/issues/27)). Matching sizes (a 5 qt bowl for a 3 qt slot) is #27's.

## Household
- Members and roles.
- A private namespace, which is the library.
- Equipment.
- Pantry.
- Grocery list(s).
- Meal plan, made of planned Cooks.
- Preferences: units and default kitchen profile.
- **Note:** the grocery list, pantry, and meal plan are **mutable shared state** with a different sync model from recipes (G4).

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
    - **making ahead past an as-made limit** (*Proposed*, driver 2026-12-21, #30): the as-made limit holds wherever it can. Only when it breaks a constraint may an output wait in a listed condition that keeps it longer (a chili that is `0 s` as made and 5 days in the fridge), and the timeline names the condition. A condition with no `max` stretches a written as-made limit only if it is the fridge or the freezer. A condition qualifies only if its written `enter` and `exit` steps (least durations) fit in the wait (#371); they are placed like any other step, right after the producer and right before the first consumer (or serving), so the windows and the cook's other work apply to them (#383). The scheduler chooses the condition from a first placement without them, then places again with them; where the second placement would choose another condition or break more constraints, they are only added to the first timeline, and the timeline reports those outside the windows. A consumer whose `in` item `requires` a state takes only a condition with an `exit` step, which is the bridge, and the timeline says so when none has one (#373). Freshness counts the chosen condition's limit (#374);
    - equipment capacities and states hold;
    - the cook's load (*Time model › Cook load*) never exceeds 100%;
    - every step with a nonzero load lies inside one availability window. Passive steps may run outside the windows only if they are safe to leave, and their end needs the cook present unless their duration can stretch until the cook is back (*Equipment state › Unattended*);
    - **squeezing a hands-off step** (*Proposed*, driver 2026-12-21, #381): a lone step safe to leave that can't start where placement asks, because the cook is away, may be shortened to the least its range allows, keeping its end, when the cook is present at both new ends;
    - outputs are ready by their serve-by times.
  - Among valid schedules it minimizes these **goals**:
    - **Freshness** F = Σ (wait ÷ storage `max`) over edges between ops whose `max` is finite and nonzero (written or imputed, so food with no written limit is still pulled toward its use): the share of each intermediate's storage life spent waiting. Thirty minutes costs stock (7 d) almost nothing and whipped cream (2 h) a quarter. Food that *improves* with time (a stew, a cold-fermented dough) isn't a freshness case: it is a minimum duration or a required state in the recipe.
    - **Span** S = T − the start of the first step with a nonzero load.
    - **Overload** O: on a 5-minute grid, for each 20-minute window, the cook's load-time above 70% of the window (70% × 20 min = 14 min of full attention), summed over windows. It is soft because a no-wait chain (the carbonara's finish) may not fit under it.
  - **Modes** compare goals in a fixed order (tolerance-lexicographic: a goal decides only when two schedules differ on it by more than the tolerance):

    | Mode | Order | For the cook |
    |---|---|---|
    | `jit` (Just in time; the default) | F → S | Each part is made right before it's used; busy at the end |
    | `relaxed` | O → F → S | Breathing room in every 20 minutes; storable work moves earlier, into an earlier window if needed, with its storage `enter`/`exit` steps |

  - **Tolerance:** the larger of 10 minutes and 5% for the time-valued goals (S; O in minutes of full attention), and 5% for F. These are defaults to tune against the oracle ([#33](https://github.com/richard-berg/honest-onions/issues/33)).
  - **No penalty for switching dishes.** Tracking several recipes is the app's job, not the cook's. Moving between stations (sink, counter, stove) or washing hands is real time, modeled as a transition between steps ([#27](https://github.com/richard-berg/honest-onions/issues/27)), not as a preference.
  - **Station transitions** (*Proposed*, driver 2026-12-22, [#349](https://github.com/richard-berg/honest-onions/issues/349); builds on *Settled* #24: real time, not a preference):
    - **Stations** are the places a cook stands: `stove`, `oven`, `counter`, `sink`. `reference-data/stations.json` (CC0) lists them and says which equipment types work at which (`burner`, `skillet`, `pot` → stove; `oven` → oven; `bowl`, `cutting-board`, `chef-knife` → counter; `colander` → sink). No schema change: a recipe never names a station.
    - **An op's station** is the station of its first equipment slot that has one. An op with none has no station and never causes a transition.
    - **Moving** (default `~30 s`, in `stations.json`): when the cook does two steps of nonzero load back to back at different stations, the scheduler adds an inferred active task `move@<station>` between them (marked `inferred`, like a preheat). It takes the gap if the gap is long enough, else it pushes the earlier step. Overlapping steps, or a passive step between them, need no move. The move sits right before the later step, or else right after the earlier one when the first place is outside the availability windows or breaks a tether; steps that may not wait (a no-wait group, a control edge) get no move and no issue.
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
    - durations are typical values: the middle of a range, the minimum of an open one ("at least 4 h"), the cook's state in a table, and per-unit amounts times the op's first comparable input;
    - heuristic: backward list scheduling, run with three priority rules (shortest storage limit first; longest chain of work before it first; longest hold on a stateful item first, #10). The timeline that breaks the fewest hard constraints wins, then the better by the mode's goals. A one-pass placer can miss a valid timeline that needs a whole chain moved earlier (the tasting menu's fries a day ahead, so the beef can hold the bath until dinner); the gap is reported, not hidden. Ops joined by no-wait edges are placed as one group, laid out back to back; a wait the group itself forces (the carbonara's pasta waits while the water is reserved and the sauce tempered) is allowed. Each equipment slot takes units from the kitchen items that can serve it, the first type preferred, while the op runs (a stateful slot: the first type only);
    - oven state ([#26](https://github.com/richard-berg/honest-onions/issues/26); *Equipment state › Oven state*): a stateful slot binds to the first item that fits, and a run of a state with no step that sets it keeps room for its preheat while ops are placed. Inferred preheats are added after placement as tasks marked `inferred` (`preheat@oven`, `preheat@oven#2`; numbered items such as `oven 2` when the kitchen has several), and each task lists its `settings` by resource. `validateTimeline` reports two states at once, over-full items, and runs nothing heats. The text timeline shows `oven @ 375 °F` and marks inferred preheats;
    - control edges ([#28](https://github.com/richard-berg/honest-onions/issues/28); *Edges › Control edges*): a start-when op starts exactly when its `from` op starts, or `offset` after; a finish-together op ends exactly when its `with` op ends. Data edges win: an edge the timeline can't meet is reported ("b: should finish together with a, but ends 5 min later"), by `validateTimeline` too;
    - several Cooks (*Proposed*, driver 2026-12-23, [#413](https://github.com/richard-berg/honest-onions/issues/413)): `combineCooks([{ name, expansion, serveAt?, serveBy? }])` puts each Cook's node paths and output ports under its name (`mon/bake_ajar`) and returns one expansion with its serve-by times, so `schedule`, `replan`, and `validateTimeline` treat a week's dinners as one problem: one cook, one kitchen, and freshness decides what a prep window makes ahead. A sub-recipe two Cooks use is made once for each; batching across Cooks is not done;
    - not yet: the cook's presence to start a preheat (an inferred preheat has no cook load, so availability windows don't move it).
- **CookEvents:** step start and stop, timer events, notes, photos, a rating, and deviations ("used 2 onions").
- **Meal planner entries are planned Cooks** (*Settled* 2026-10-11; G12, [roadmap](roadmap.md#decision-log) D3).

## Timing telemetry
- **TimingSample:** derived from CookEvents and keyed by (implementation, stable node ID, version, quantity, equipment, user).
- *Settled:* opt-in, private by default. An anonymized aggregate feeds commons estimates.
- **Estimator v1:** commons prior × a per-user speed multiplier, with shrinkage and robust outlier handling (G10).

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

**Lint examples:**
- "4 cups onions, chopped" is a hidden sub-recipe → extract a `use` of `onion, chopped`.
- "Chicken breasts, dry-brined overnight" → extract it, and note the 12–24 h make-ahead window that moves the start of the Cook.
- An op lacks equipment.
- An oven temperature is missing.
- A spatula is reused without a cleaning step.
- An output has no consumer.
- An op has no attention class.

**Which of these are lint rules** (*Proposed*, #38). `pnpm hon check` fails on an unrecorded finding, so a rule has to be something the recipe graph and the Product facts decide:
- `oven-temperature-missing`: a step uses the oven and no step in the Implementation sets `settings.oven`.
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

The rest of this section is *Proposed* (driver, 2026-12-21, [#44](https://github.com/richard-berg/honest-onions/issues/44)) until the operator reviews it. [#46](https://github.com/richard-berg/honest-onions/issues/46) implements the diffs, [#47](https://github.com/richard-berg/honest-onions/issues/47) the merge.

### Identity across Versions
Diff and merge compare **entities** matched by key, never by position. Each entity has **fields**; a field is compared whole, by canonical JSON.

| Entity | Key | Fields compared separately |
|---|---|---|
| node | `id` | every member except `id`, `kind`, and the collections below |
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
- The order of `nodes` and of a node's `in` edges is content too (an omitted optional op passes its *first* input through), and is compared as the order of their keys.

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
`diff(a, b)` lists, per entity: **added**, **removed**, or **changed** with each field's old and new value, plus reorderings and the lineage that explains removed and added ids. Applying `diff(a, b)` to `a` gives `b`.

### Three-way merge
`merge(base, ours, theirs)` returns a draft Implementation, its Lock, and a list of conflicts. Conflicts are data, never exceptions. The draft can be saved as a Version (`parents: [ours, theirs]`, `meta` from whoever merges) only when the list is empty.

- **Base:** the nearest common ancestor of the two heads. With several (a criss-cross history), the one with the smallest Version id. With none, there is nothing to merge.
- **Each field:** if the sides agree, take it; if one side equals `base`, take the other; otherwise it conflicts. An absent value is a value, so adding and removing follow the same rule.
- **Text** (`text`, `note`, `prep`): merged line by line (diff3). Only overlapping edits conflict.
- **Lock:** if both sides moved the same pin to different Versions of one recipe and one is an ancestor of the other (which the caller can say), take the descendant.
- **Order:** if at most one side reordered the surviving keys of `base`, take that order. A side's new keys go after the surviving key they followed there; when both sides add at the same place, the block whose first key sorts first (code units) goes first.
- **At a conflict** the draft holds `base`'s value, or nothing where `base` has none, so the draft doesn't depend on which side is `ours`.

**Conflict classes.** Each names the entity, the field, and the `base`, `ours`, and `theirs` values.

| Class | When |
|---|---|
| `edit-edit` | both changed a field differently. A UI may group these by field: quantity, pin, text, time. |
| `edit-delete` | one side removed an entity, the other changed something in it |
| `add-add` | both added the same key with different content (identical additions merge) |
| `order` | both reordered `base`'s keys, differently |
| `lock` | both moved a pin or its Lock differently, and neither Version descends from the other |
| `refactor` | one side's lineage moves a node (extract, inline, split, merge) that the other side changed. v0 doesn't replay the edit onto the new nodes; the lineage tells the UI where they went. |
| `dangling-ref` | the draft refers to a node, port, option, param, or slot that isn't there (one side removed it, the other added the reference) |
| `invalid` | every field merged, but the recipe fails a check `hon check` runs: a cycle, two draws on a whole port, an amount over-drawn |

### Interface diff
`interfaceDiff(a, b)` answers one question: can every parent that used `a` use `b`, and get what it asked for? It returns `compatible` or `breaking` with a reason per finding. It compares the two recipes **as resolved by their Locks**, so a child's change can make its parent's breaking.

| Part | Breaking | Compatible |
|---|---|---|
| Products and ports | a port or Product removed or renamed; a port's Product changed to one that isn't a subtype of it; a new port for a Product another port already makes | a new port; a change to a subtype |
| Output states | a produced state's value changed or removed | a state added |
| Scale params | a scale param removed or renamed; its unit's dimension or `measures` changed; `step` added, changed, or removed; a different batch size (`produces` `qty` or the param's default), since a parent may ask in `{recipe}` | |
| State params | a param or an accepted value removed; a default changed | a new param with a default; a new value |
| `applies` | a range narrowed or added | a range widened or removed |
| Choices and optional nodes (by the path a parent's `choose` or a preference names) | a path or option removed; a default changed; something that was always there made optional or a choice, with another default | a new choice whose default is what was there before; a new option |
| Open inputs (by the path a parent's `bind` names) | removed or renamed; its Product changed other than to a supertype; a new one that isn't optional | a new optional one |
| Storage of an output | a condition removed; a `max` shortened | a condition added; a `max` lengthened; `enter` or `exit` text |
| Conversions of an output | a unit pair no longer covered | a new pair; a corrected value |
| Allergens | the default resolution, or the union over every choice and optional node, gains one | one dropped |
| Maturity | dropped below L1, where expansion is refused | |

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
The two YAML probes are in `fixtures/probes-yaml/`.
- **Edges are inline on the consuming node:** `in: [...]`. Each item is a port reference or `{from, qty}`. There is no separate edge list.
- **Flavored or sweetened variants** (sweetened whipped cream): the child declares optional **open inputs** (sweetener, flavoring) that the parent's `use` binds. A lint suggests a named Product once a variant becomes common.
- **Storage limits:** the Product carries defaults per condition. A parent's `use` (`hold`) and an Implementation's output (`storage`) may only **tighten** them for the same condition; the library check enforces this.
- **State-dependent steps:** an op may carry a `when` guard on the requested state (e.g. stop whipping before high speed for "pourable"). A skipped op passes its input through.
- **Discards are explicit** `discard` nodes.
- **"As needed" amounts** mean anything from 0 to the remainder; the shopping list uses the maximum.
- **Ratio groups:** inputs that must keep a ratio (eggs and yolks in an emulsion) declare a `ratio_group`. They scale together; when rounding to a whole count changes a member, the expansion carries one warning per group with the authored and rounded ratios (#41).

## Open questions
Each open question is tracked as an issue; record the outcome here (marked *Settled*) when it closes.
- **From the fixture probes** (#8, closed 2026-10-31). Q numbers refer to the probe headers. Unless marked otherwise, these are *Settled by use* in the reviewed fixtures and engines.
  - Q6: staple Product stubs live in `fixtures/recipes/staples.json` (opaque ids come with #59);
  - Q7: source spans are `"<source-id> step N"` / `"ing N"` strings in `provenance.spans`; source text is never committed (importers may refine the addressing, #52);
  - Q8: applicability is declared (`applies` min/max on the Implementation); scaling outside it is an issue, never a silent switch;
  - Q9: one op per mixer speed stage (the electric-mixer whipped cream); split batches rely on it;
  - Q10: equipment is named slots per Implementation, referenced by ops' `uses` (the graph check rejects unknown slots);
  - Q15: utility inputs carry `utility: true` and scale linearly unless `scaling: "fixed"` (the fool's soaking water);
  - Q17: dropped source content is listed in the source's `dropped` array;
  - compound quantities: ` + ` notation (see *Units › Notation*).
  - **Q11** (*Settled* 2026-12-25, [#120](https://github.com/richard-berg/honest-onions/issues/120)). Keep the full source measurement in `as_written` alongside the resolved quantity. See [Source measurements, Cook rounding and purchases](#source-measurements-cook-rounding-and-purchases).
  - **Deferred:** Q14, side-effect equipment state ([#121](https://github.com/richard-berg/honest-onions/issues/121), with the scheduler's equipment slices).
- **Product taxonomy and state algebra (G13).** This blocks L3. *Proposed* in *Product › State algebra*, awaiting operator review. ([#58](https://github.com/richard-berg/honest-onions/issues/58))
- **Parameterized child prose (G7)** ([#34](https://github.com/richard-berg/honest-onions/issues/34)). Options:
  - template slots bound by the parent (`{ingredients}`, `{vessel}`);
  - LLM rendering at compile time, cached per Version;
  - both.
- **Namespacing for canonical Products vs Implementations** ([#60](https://github.com/richard-berg/honest-onions/issues/60)). Should Products be global (one shared registry, as in Wikidata) while Implementations stay namespaced (as on GitHub)?
