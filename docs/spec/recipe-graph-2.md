# recipe-graph 2.0

**Status: 2.0 prerelease.** Compatibility begins at the first public format release ([Version policy](#20-version-policy)).

This text is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The reference schema and library (`@honestonions/recipe-schema`) and the [conformance data](../../conformance/) are MIT.

recipe-graph is a JSON format for recipes as versioned, composable, typed graphs. A parent recipe depends on a **Product** (a kind of food in a state), and interchangeable **Implementations** (recipes) produce it. This document is meant to be enough to read, write, hash, and expand recipe-graph documents without reading anyone's code.

## 1. Conventions

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, and MAY are to be interpreted as described in [BCP 14](https://www.rfc-editor.org/info/bcp14) (RFC 2119, RFC 8174) when, and only when, they appear in capitals.

Two different graphs exist, and this text never says just "the graph":

- the **recipe graph**: the directed acyclic graph of operations inside one recipe;
- the **history graph**: the graph of Versions, by their parents.

There are three kinds of conforming software. A claim of conformance names which.

| Class | Does | Sections |
|---|---|---|
| **Reader** | Accepts valid documents and rejects invalid ones | 2–9, 11–16 |
| **Hasher** | A Reader that writes canonical forms and content ids | 17, 18 |
| **Engine** | A Reader that expands recipes | 10, 19 |

## 2. Documents

| Document | What it is |
|---|---|
| **Bundle** | Products and Implementations exchanged together |
| **Product** | A kind of food in a state: the interface between recipes |
| **Implementation** | One recipe, which produces one or more Products |
| **Version** | An immutable, content-addressed Implementation in the history graph |
| **Ref** | A mutable name pointing at a Version |
| **EquipmentTypes**, **EquipmentSnapshot** | Kinds of equipment, and what one kitchen has |

A Bundle is `{ format, products?, implementations, sources?, fixture?, expect? }`. `implementations` is REQUIRED. `sources`, `fixture`, and `expect` are free-form and carry no meaning in this format.

`format` MUST match `recipe-graph/<major>.<minor>`. A Reader MUST reject a version it doesn't know. This text defines `recipe-graph/2.0`. A writer SHOULD declare the lowest version that defines everything the document uses, so that older Readers can read it.

Unless a section says an object is **open**, a Reader MUST reject a member that this document doesn't define for it. The open objects are provenance, `endpoint`, `yield`, `loss`, the values of an op's `out`, and an equipment slot.

## 3. JSON

Documents are JSON (RFC 8259), UTF-8 encoded. A Reader MUST reject:

- a duplicate member name in one object, including two spellings that differ only by escapes;
- a number with a fraction or an exponent (amounts are strings);
- an integer outside ±(2^53 − 1);
- a string containing a lone surrogate;
- arrays and objects nested more than 256 deep.

No member this format defines takes `null`, and a Hasher MUST reject `null` anywhere, including in open objects. A Hasher MUST also reject a string or member name that isn't in Unicode NFC. It MUST NOT normalize it: a writer normalizes before hashing.

## 4. Identifiers

- An **id** matches `^[a-z0-9][a-z0-9_-]*$`. Products, Implementations, nodes, techniques, equipment types, and allergens have ids.
- A **port ref** is `<node>` or `<node>.<port>`: what a node makes.
- A **param ref** is `$<name>`, where the name matches `^[a-z_][a-z0-9_]*$`.
- A **content id** is `sha-256:` followed by 64 lowercase hex digits.
- A **ref name** is one or more ids joined by `/`.

A node id SHOULD stay the same across edits of a recipe, so that diffs and timing data can follow it through history. Only a refactor that extracts, splits, or merges nodes SHOULD mint new ids.

Product, Technique and EquipmentType ids MUST follow the [reference ID contract](reference-ids.md). A Reader MUST check the kind (`p`, `t` or `e` respectively), length, alphabet and check symbol at every definition and typed reference. Slugs and aliases MUST NOT stand in for ids. A required `slug` follows the general id grammar. Slugs and aliases MUST NOT have the reserved shape of a reference id, even with a wrong check symbol.

This covers Product `base` and `is_a`, every `product` member defined by this spec (including op output products), the Product in a state param's `of`, op and storage step techniques, slot and choice types, `satisfies` and snapshot item types. Local names keep the general grammar.

## 5. Quantities and units

### 5.1 Grammar

Amounts are strings. Numbers are exact rationals; there are no decimals or mixed numbers.

```ebnf
quantity    = term , { " + " , term } ;
term        = [ "~" ] , [ bound ] , number , [ "-" , number ] , [ " " , unit ] ;
bound       = ">=" | "<=" ;
number      = [ "-" ] , ( integer | integer , "/" , denominator ) ;
integer     = "0" | nonzero , { digit } ;
denominator = integer ;                       (* 2 or more *)
unit        = ucum-code | named-unit ;
named-unit  = "{" , lower , { lower | digit | "-" } , "}" ;
rate        = quantity , " per " , named-unit ;
amount      = quantity | rate ;
```

A quantity is **canonical** when:

1. every fraction is reduced and its denominator is at least 2 (`3`, never `3/1` or `6/2`);
2. a minus sign appears only on a temperature, and never on zero;
3. a range's second number is greater than its first;
4. a term has a bound or a range, never both.

A Reader MUST reject a quantity that isn't canonical, or that names an unknown unit. The first `-` after a number separates a range, so `-18--15 Cel` is −18 to −15. `~` marks an approximate amount. ` + ` joins a compound amount (`1 [cup_us] + 2 [tbs_us]`), which is kept as written. A term with no unit is a plain count.

### 5.2 Units

A measurement unit is a [UCUM](https://ucum.org/) code, used unmodified. The set is closed:

| Dimension | Base | Codes and their size in the base unit |
|---|---|---|
| volume | mL | `mL` 1, `cL` 10, `dL` 100, `L` 1000, `[gal_us]` 3785.411784, `[qt_us]` gal/4, `[pt_us]` gal/8, `[cup_us]` gal/16, `[foz_us]` gal/128, `[tbs_us]` gal/256, `[tsp_us]` gal/768, `[cup_m]` 240, `[tbs_m]` 15, `[tsp_m]` 5 |
| mass | g | `mg` 1/1000, `g` 1, `kg` 1000, `[lb_av]` 453.59237, `[oz_av]` lb/16 |
| time | s | `s` 1, `min` 60, `h` 3600, `d` 86400, `mo` 2629800 |
| length | mm | `mm` 1, `cm` 10, `[in_i]` 25.4 |
| temperature | — | `[degF]`, `Cel` |
| ratio | 1 | `%` 1/100 |

All factors are exact. An Engine MUST do arithmetic on quantities exactly, never in floating point.

A **named unit** (`{clove}`, `{stick}`, `{serving}`, `{pie}`) is scoped to a Product: what it weighs or measures is a conversion fact on that Product (section 13). Each named unit is its own measure.

An amount converts across measures (volume, mass, count, a named unit) only through conversion facts. An Engine MUST NOT assume a density. It MAY chain two facts through the one measure they share, never three; a direct fact wins, and where two facts disagree the first in array order applies. A converted amount across measures is marked approximate.

### 5.3 Rates and params

Anywhere a recipe writes an input's, a use's, a choice option's, an edge's, or a bind's amount, it MAY write a **rate** on the unit of one of its quantity or scale params: `"1 [cup_us] per {guest}"`. A Reader MUST reject a rate whose unit no such param is counted in. The amount is the rate times that param's value.

## 6. The recipe graph

### 6.1 Implementation

| Member | | Meaning |
|---|---|---|
| `id` | REQUIRED | |
| `name`, `tags`, `notes` | | For people. `tags` is a set |
| `produces` | REQUIRED, at least one | `{ port, product, state?, qty? }`: what it makes, the first being primary |
| `params` | REQUIRED, may be empty | Section 7 |
| `nodes` | REQUIRED | The recipe graph |
| `outputs` | REQUIRED | Port → `{ from, vessel?, yield?, loss?, storage?, conversions?, provenance? }` |
| `applies` | | Param → `{ min?, max? }`: the range the recipe is written for |
| `equipment` | | Slot name → `{ count?, … }` (section 15) |
| `raw_ingredients` | | Unparsed lines of an L0 import |
| `maturity` | | `L0`–`L3` (section 16) |
| `provenance` | | Section 14 |

Every `produces` port MUST have an entry in `outputs`. A second product (a byproduct: leftover fat, spent stock meat) is a second `produces` entry with its own port.

### 6.2 Nodes

Every node has `id`, `kind`, and may have `note` and `provenance`. Node ids MUST be unique within a recipe.

**`input`**: something to take from the pantry or buy, or a slot a parent fills.

| Member | Meaning |
|---|---|
| `product` (REQUIRED) | Product id |
| `state` | State name → a value, or a list of accepted values, which MUST NOT be empty |
| `qty` | An amount or param ref. Absent means an as-needed pool any step may draw on |
| `measured` | `before` or `after` preparation ("1 onion, diced" vs "1 cup diced onion") |
| `equivalent` | `{ qty, measured? }`: the source's second estimate of the same amount |
| `scaling` | `linear` (default) or `fixed` (doesn't scale) |
| `per_batch` | Equipment slot whose batches each consume this fixed amount (6.8) |
| `utility` | Used but not eaten or shopped for (soaking water) |
| `open` | A slot the parent's `bind` fills. An open input MUST NOT have `qty` |
| `prep`, `ratio_group` | Preparation words; inputs sharing a `ratio_group` keep their ratio |

**`op`**: an operation.

| Member | Meaning |
|---|---|
| `technique` (REQUIRED) | Id of the verb |
| `text` (REQUIRED) | The instruction. `{name}` refers to a state param |
| `actor` | `cook` (default), `food`, or `appliance` |
| `place` | Required place for the op, given as an id such as `table` or `outdoor-grill` (6.7) |
| `role` | Required performer role for human work, one of `cook`, `server` or `guest` (6.7) |
| `in` | Data edges (6.3) |
| `after` | Node ids that finish first, with no food passed |
| `control` | Control edges (6.4) |
| `uses` | Equipment slot names |
| `placements` | Positions of components on a serving vessel or relative to one another (6.6) |
| `settings`, `effects` | Slot → the setting it needs, or the setting it leaves |
| `time` | Section 11 |
| `storage` | Section 12 |
| `out` | Output port → open object (e.g. its `vessel`) |

**`use`**: a dependency on a Product (section 8).

**`choice`**: a closed set of alternatives, with `default` (an option key) and `options` (section 9).

**`discard`**: `in` (REQUIRED) is thrown away or set aside; `frees` names what becomes free.

### 6.3 Data edges

Edges are written on the consumer, in `in`. Each item is a port ref, or `{ from, qty?, as_needed?, requires?, interject? }`.

- `qty` is an amount, or `remainder`. A quantity in `%` is a share of whatever the source makes, so it doesn't scale.
- `as_needed` means anything from none up to `qty`; shopping counts the maximum.
- `requires` is the state the food must be in when the consuming op starts, such as `{ "temp": "65-70 [degF]" }`. It states what, not when: a Scheduler picks how to reach it. It doesn't scale.
- A source taken whole (no `qty`) SHOULD NOT also be drawn elsewhere, and a source drawn in measured parts SHOULD have at most one `remainder` consumer. Breaking either is an authoring error for a linter, not grounds to reject the document.
- A parent draws a second output of one sub-recipe as `<use>.<port>`; it SHOULD NOT add a second `use`, which would make the recipe twice.

`interject` says the food enters an op that is already running, without splitting the op. Only an op's input MAY have it, and it MUST be exactly one of:

- `{ "before": "end", "for": <duration> }`: for the last stretch of the op;
- `{ "at": <duration or %> }`: that long after the op starts, or that share of its duration;
- `{ "every": <duration> }`: repeatedly, at that interval from the op's start while it lasts, the edge's amount split evenly among the additions.

Each MAY add `cost`, the cook's time per addition (a Scheduler assumes 15 s). A Reader MUST reject a `for`, `every`, or `cost` that isn't a duration, an `at` that is neither a duration nor a percentage in (0, 100], and an `at` past the longest the op takes, where the op has one bounded duration.

The food has to be ready by the point where it first enters, not when the op starts.

### 6.4 Control edges

`control` is a list of:

- `{ "type": "start-when", "from": <op>, "offset"?: <duration>, "note"?: <string> }`: this op starts when `from` starts, or `offset` later. `note` is for people.
- `{ "type": "finish-together", "with": <op> }`: this op ends when `with` ends.

Both MUST name an `op` in the same recipe. Two ops joined by finish-together SHOULD NOT wait for each other to finish, directly or through other steps.

### 6.5 Validity

A Reader MUST reject a recipe in which:

1. a node id repeats;
2. a data edge, `after`, control edge, `bind`, or output names a node that doesn't exist;
3. `uses` names a slot that `equipment` doesn't declare;
4. a duration with `per` lacks exactly one marked input or a draw is marked without `per`;
5. a param ref names no param;
6. a `bind` entry has neither `from` nor `product`;
7. there is a cycle through data edges (a `bind`'s `from` included), `after`, and start-when edges.

Loops in cooking ("sear in batches", "baste every 15 min") are durations on one op (section 11), never cycles.

### 6.6 Placements

An op MAY supplement its instruction with a non-empty ordered list of `placements`. Each entry is `{ id, subject, at? }`. Its id identifies one occurrence within the op and MUST be unique there. A `subject` is either `{ from }` naming a port ref exactly as drawn in this op's `in`, or `{ slot }` naming equipment in this op's `uses`.

- `{ "vessel": "bowls", "position": 10 }` locates the subject in a serving vessel. The vessel MUST be a slot in this op's `uses`. The position is a clock hour (integer 1 through 12), `"center"` or `"perimeter"`.
- `{ "relation": "atop", "target": "powder_10" }` locates the subject relative to another occurrence. The relation is `atop`, `beside` or `underneath`. The target MUST name an earlier placement in this list. Omit `at` to name a target whose own position is unspecified.

A Reader MUST reject invalid references. List order is for presentation. Placements add no draws, resource requirements or execution dependencies.

### 6.7 Service requirements

Any op MAY require a `place`. A human op (`actor` omitted or `"cook"`) MAY independently require a `role`. A Reader MUST reject `role` on a `food` or `appliance` op. An omitted field adds no requirement. For example, `"place": "table"` alone leaves the performer open. An op with `"role": "guest"` still has a human actor.

These requirements travel with the recipe. Each Cook supplies the actual people and places. A place does not identify an equipment slot or set an equipment station. Neither field changes the op's timing, attention or dependencies.

### 6.8 Consumables per batch

**Proposed notation.** A purchased input MAY name an equipment slot in `per_batch`. Its `qty` is a single literal term with `scaling: "fixed"`. Use a count (bare or named), mass, volume or length. The term may express a range, a one-sided bound or an approximation. A Reader MUST reject a `per_batch` input with a compound quantity, an unsupported measure, a `ratio_group`, no fixed amount, or `open` or `utility` set to true. Exactly one op draws the entire input once, without an edge quantity or `as_needed`. An `after` dependency orders steps without drawing the input. The input cannot also supply a recipe output. A Reader MUST reject a `per_batch` input without this single draw or without the named slot in the consuming op's `uses`.

For example, `"qty": "1 {liner}", "scaling": "fixed", "per_batch": "box"` specifies a liner for each batch in the box. Count each full or partial batch at the scaled demand and usable fill limit of this Cook's assigned items. Apply the Product's `round_to` to the amount for one batch before multiplying by the batch count. When rounding changes that amount, report the exact per-batch quantity too. When a shared batch progresses through multiple states, each active instance of the consuming op needs its own batches. Skipped ops and zero demand consume nothing. If the required data are missing, keep the per-batch amount and report the gap. Nominal capacity alone cannot determine a count.

## 7. Params and scaling

A param is `{ kind, default, of?, measures?, step? }`.

| `kind` | `default` | Meaning |
|---|---|---|
| `state` | A state value | A state the caller may ask for; `of` names it as `<product>.<state>` (else the param's name is the state) |
| `quantity` | A quantity | An amount the recipe is scaled by, measuring the input unless `measures` says otherwise |
| `scale` | A quantity | The same, measuring the output unless `measures` says otherwise |

`measures` is `input` or `output`, matching a use's `measured: before` or `after`.

The **scale factor** is the wanted value of the demand param divided by its default. It multiplies every amount in the recipe except: `scaling: "fixed"` inputs, `%` shares, rates (which follow their own param), and param refs (which already are the param's value). The other quantity and scale params scale with it.

`step` makes the recipe only in whole multiples of it (one 9-inch pie): a demand rounds up to at least one step, and the surplus is reported. A `step` MUST be comparable with its `default`.

`applies` bounds what is made, after rounding. An amount outside it is reported as an issue; an Engine MUST NOT switch recipes because of it.

## 8. Uses, pins, and sub-recipes

A `use` is `{ product, qty, measured, select, state?, bind?, choose?, hold?, step? }`, with `product`, `qty`, `measured`, and `select` REQUIRED. `qty` is an amount or a param ref.

### 8.1 Pins

`select` is exactly one of:

- `{ "implementation": <id>, "version"?: <content id> }`: make it with this recipe. `version` is the recipe's content id (section 17), and a Reader that holds the recipe MUST reject a mismatch.
- `{ "buy": { "sku"?, "note"? } }`: buy it. A bought use MUST be `measured: "after"`.

Every use and every choice option that is a use MUST resolve: there is no "any recipe". The pinned recipe MUST produce the Product or one of its subtypes (section 13), never a supertype.

### 8.2 Demand

`measured: after` asks for an amount of what the child makes, which converts to the child's output param through the child's output `conversions`, then the Product's. `measured: before` asks for an amount of the child's input, in the units of its input param, with no conversion. A demand that can't be compared with the param is an issue.

`state` asks the child for a state. The child MUST have a state param for each state asked. Where a list of values is accepted, an Engine MUST make the one that comes first in the order of the Product's `state` `values`; a value the Product doesn't list comes after those it does, in UTF-16 code unit order.

### 8.3 `bind`, `choose`, `hold`, `step`

- `bind` maps a child's open input id to `{ from?, product?, qty? }`: `from` feeds it one of the parent's ports; `product` has it shopped for as that Product. An open input nothing binds is left out.
- `choose` fixes choices inside the child: a path relative to it (`stock`, or `crust/fat`) → an option key.
- `hold` is `{ condition?, min?, max?, note? }`: how long the made Product may wait in this parent. It MUST only tighten the child's storage.
- `step` makes the child in whole batches of this much, in the use's own units (the source's "1 recipe"): the child is made at ceil(demand ÷ step) steps, the parent draws its demand, and the rest is left over.

## 9. Choices

Use [choices](../domain-model.md#choice-results) for optional work and [composition](../domain-model.md#partial-preparations) for partial recipes.

A choice option is one of:

- **inline** (experimental) with `inline` listing the private node IDs and `result` naming a food reference, `{"after":"step"}` for control work or `{"absent":true}` for no contribution. Optional `product` and `state` describe the result.
- a **use**: `{ product, qty, measured, select, state?, bind? }`;
- **plain**: `{ product?, qty?, qty_text?, state?, inputs? }`, where `inputs` lists `{ product, qty, state?, utility? }`.

`default` MUST be a key of `options`. All alternatives are checked for dependencies, private references and cycles before selection. Private nodes belong to exactly one alternative and use unique IDs within the Implementation. Their pins use the ordinary Lock keys, including on inactive branches. An inactive branch contributes no work or decisions.

An inner branch can draw shared inputs from its enclosing alternatives. Neither a binding nor a control edge can reference a sibling's private work.
Every possible nested result must respect the enclosing result's declared Product and state. A control result cannot supply a food binding.
Check named child outputs against the exact child Version in the Lock. A purchase has no named output ports.

For example, `{"include":{"inline":["crumbs","grind","coat"],"result":"coat"},"omit":{"inline":[],"result":"chill"}}` returns the chilled cake unchanged on omission. Downstream steps draw the choice ID. A draw that permits no contribution uses `{"from":"garnish","accepts_absence":true}`. A required output cannot be absent. A step waiting on a control choice through `after` waits only for selected work.

Each choice is resolved by the first of: a parent's `choose`; the cook's explicit pick; a saved preference; the author's default. A preference picks only among offered options. An Engine MUST NOT invent a substitute or choose an option not offered, and it SHOULD report every decision and who made it.

## 10. Shared batches

Within one expansion, uses that pin the same recipe at the same version, for the same output port, measuring basis, and requested state, with the same choices inside, are made **once at the summed demand**. Each use keeps its own portion. A use with a `bind` never batches. The merge is a decision the cook MAY undo.

States differ → different batches, except for a state declared `progressive` on the Product, on which exactly one op of the child depends: then one batch is made to the highest value, and each lower value's share is taken out where that op reaches it.

## 11. Time

For a duration with `per`, mark exactly one occurrence in `in`, for example `{"from":"divide.balls","timing":true}`. Measure its scaled quantity, the ingredient quantity or a declared output port quantity. Missing or incompatible measures produce an issue. Do not trace back through a previous operation’s first input. Input order remains part of canonical content.

Removing the marked source or port invalidates the timing reference. A valid port can still lack a usable measure.
For example, add carrots and potatoes directly to a pot. Mark the mixture port as the timing input to the simmer step.
The printed method can group both instructions in that pot. Each step keeps its own duration.

An op's `time` is `{ attention, duration?, endpoint? }`.

`attention` is `active` (hands busy), `passive` (walk away), `intermittent` (check now and then), or `{ class, polls?, poll_every?, poll_cost? }`. The three polling members MUST appear only with `intermittent`. `polls` (a count) and `poll_every` (a duration) are exclusive; `poll_cost` is a duration.

`duration` is one of:

- a quantity of time (`"20-25 min"`);
- a table keyed by a state param: `{ "by": "doneness", "medium-rare": "8 min", … }`, which MAY add `per`: the picked time is then for that much food, in proportion;
- batched: `{ "per": <capacity>, "batch": <time>, "overhead"?: <time> }`, so that more food means more batches. `overhead` (unloading, reheating the pan) is added to each batch, the first included.

A table's `by` MUST name a state param, and its other members, apart from `per`, are that state's values. A Reader MUST reject a duration with any other member (section 2).

`endpoint` says how to tell it is done, e.g. `{ "sensory": "until golden" }` or `{ "measurable": "165 [degF]" }`. When there is an endpoint, the duration is advisory.

A required state is recorded as a state, not a timing, in the consuming edge's `requires` (section 6.3).

## 12. Storage

`storage` appears on a Product, an output, or an op. It is a non-empty set of entries `{ condition?, min?, max?, note?, enter?, exit? }`. No `condition` means as made, where it is; `max: "0 s"` means it can't wait.

`enter` and `exit` are steps `{ technique, text, time?, provenance? }` for getting the food into and out of the condition.

A Product carries the defaults. An output's `storage` and a use's `hold` MUST only tighten the `max` for the same condition.

## 13. Products

`{ id, slug, name, base?, is_a?, aliases?, state?, conversions?, round_to?, allergens?, purchase_units?, storage?, provenance? }`

- `is_a` lists Products this one is a subtype of. It MUST NOT form a cycle, and every entry MUST exist. A subtype inherits its parents' conversion facts and storage unless it has its own, and has the union of their allergens.
- `state` maps a state name to `{ values, doc?, progressive? }`. `progressive` means each value is reached on the way to the next, in the order listed.
- `conversions` is a set of `{ qty, equals, provenance? }`: this much of the Product is that much. An output's `conversions` override them for what that recipe makes.
- `round_to` is a quantity (`"1 {egg}"`): an Engine rounds a scaled input in that unit to the nearest multiple of it, ties up and never below one, and reports the exact amount. A subtype inherits it, the nearest ancestor winning.
- Every id in `allergens` MUST be one of: `beef`, `celery`, `crustacean`, `dairy`, `egg`, `fish`, `gluten`, `lupin`, `mollusk`, `mustard`, `peanut`, `pork`, `sesame`, `soy`, `sulfites`, `tree-nut`, `wheat`.
- `allergens` describes the **bought** form. A made Product's allergens are those of the leaves of its expansion. Nothing is tagged as free of anything.
- A Product counted in `{serving}` MUST have a conversion fact in `{serving}`, its own or inherited.
- `purchase_units` lists the units a shopper buys it in. A shopping list uses the largest one that wastes at most one of the smallest.

## 14. Provenance

`provenance` is an open object with, among others, `status` (`original`, `paraphrased`, or `private-source`), `spans` (where in a source it came from), `authored` (which members the author supplied), `inferred`, and `note`. A document published to others SHOULD NOT contain verbatim third-party prose.

## 15. Equipment

An Implementation's `equipment` maps a slot name to an open object naming a `type` (or a `choice` of types), with an optional `count`: a canonical quantity, or `<n> per {unit}`.

The scheduling engine recognizes an optional `continue_from` hint on equipment slots. To finish in the same vessel, name the same pinned use on every slot of the finishing recipe. Its sole equipment-using op must take the use once as a whole input by ID and use all those slots, including the output vessel. The preparation's output op must use matching slots with identical declarations apart from the hint and no explicit count. Progressive stages of one finishing op share this equipment. Only a final portion with no surplus can continue in the vessel. When the preparation is batched, take out the other portions before continuing. If multiple finishes claim one preparation or the conditions do not hold, the slots stay independent.

An **EquipmentType** is `{ id, slug, name, aliases?, satisfies?, consumable?, holds?, vessel?, unattended, preheat?, clean?, note? }`. `holds` is how many ops one item serves at once (default 1; `"unlimited"`). `vessel: true` says it holds food between steps, so it stays occupied until the next step takes over. `unattended` says it is safe to leave running. `satisfies` is transitive and never reversed.

An **EquipmentSnapshot** is `{ format, id, name, provenance?, items }`, each item `{ type, count?, holds?, unattended?, attributes?, note? }`, overriding the type's values.

## 16. Maturity

`maturity` is optional. `L0` is a raw import, `L1` has structured ingredients, `L2` has explicit edges, times, and equipment, and `L3` uses canonical Products with full conversion facts and paraphrased prose.

An L0 recipe MUST have non-blank `raw_ingredients` and nodes that are only `op`s with no `in`, chained in order by `after`. An Engine MUST refuse to expand or scale it.

## 17. Canonical form and content ids

A content id is `sha-256:` and the hex SHA-256 of the UTF-8 bytes of the canonical JSON.

**Canonical JSON** is [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (JCS) of a value that passed section 3.

Before serializing, a Hasher MUST bring a recipe, Product, or Version into **canonical form**:

**Sets** are sorted by their elements' canonical JSON, compared as UTF-16 code units, and omitted when empty. A duplicate element MUST be rejected. The sets are: `tags`; `after`, `uses`, `control`; `storage`; output and Product `conversions`; an option's `inputs`; `provenance.spans` and `.authored`; a Product's `is_a`, `aliases`, `allergens`, `purchase_units`; and each list of accepted values in a `state`.

All other arrays keep their order, including `nodes`, `in`, `produces`, and `parents`.

**Defaults are omitted:**

- `false` for `utility`, `open`, `as_needed`, and a state's `progressive`;
- `scaling: "linear"`;
- an `attention` object with only `class` becomes the string;
- an edge item with only `from` becomes the string, where that string is a port ref;
- empty `in` (except a discard's), `requires`, `bind`, `choose`, `settings`, `effects`, `out`, `state` (on a node or option), `provenance`, `notes`, `raw_ingredients`, `applies`, `equipment`, a Product's `state`, a Version's `meta` and `lineage`, and a lineage record's `renamed`.

Open objects other than provenance are kept as written.

The hashed value is:

| Document | Hashed |
|---|---|
| Implementation | `{ "format": "recipe-graph/<major>", "implementation": <canonical form> }` |
| Product | its canonical form |
| Version | its canonical form, with `format` replaced by `"recipe-graph/<major>"` |

From the first public format release, the canonical form is frozen within a major version: the same document MUST keep the same id, whichever minor version it declares.

[`conformance/`](../../conformance/README.md) maps each requirement in this document to its case.

[`conformance/canonical/`](../../conformance/canonical/) holds golden vectors. A Hasher MUST reproduce every `canonical` text and `id`, and reject every `reject` vector.

## 18. Versions, locks, and refs

`meta.created` MUST be a UTC time in whole seconds ending in `Z` (`2026-12-20T10:00:00Z`), so that one instant has one id.

A **Version** is `{ format, implementation, parents, lock, meta?, lineage? }`, all but `meta` and `lineage` REQUIRED. It embeds the whole recipe.

- `parents` holds none (a first Version), one (an edit), or two distinct content ids (a merge, the branch merged into first).
- `lock` maps each recipe-pinned use (`<node>`) and choice option (`<choice>:<option>`) to the content id of the child's Version. It MUST have exactly one entry for each and no others; bought uses have none. The locked Version MUST be of the pinned Implementation, and match the pin's `version` if given.
- `meta` is `{ author?, created?, message? }`. It is hashed. `created` is an ISO 8601 UTC datetime.

- `lineage` says how a refactor moved or minted node ids since `parents[0]`, as an array of records in the order they apply. A Version with a record MUST have a parent. Each record is one of:

| Record | Meaning | Shape |
|---|---|---|
| `{ kind: "extract", from, to, child }` | Nodes `from` moved to the recipe `child`, keeping their ids; the use `to` replaces them | `to` holds one id |
| `{ kind: "inline", from, to, child, renamed? }` | The use `from` was replaced by the nodes `to` of `child`; `renamed` maps each child id that had to change to its new id | `from` holds one id |
| `{ kind: "split", from, to }` | One node became several | `from` holds one id, `to` two or more, the first of them that id |
| `{ kind: "merge", from, to }` | Several nodes became one | `from` holds two or more ids, `to` one of them |

A Reader MUST reject a record of another shape. The ids in a record's `from`, and those in its `to`, MUST each be distinct. Lineage is on the Version, not the recipe, so a recipe's content id doesn't depend on how it was edited. A writer SHOULD record one for a refactor that moves or mints ids.

A Version is immutable: a change makes a new Version, with a new id. A **Ref** `{ name, target, seq? }` is a movable branch; `seq` is its display counter. Refs are never hashed.

## 19. Expansion

**Expanding** an Implementation turns it and its pinned sub-recipes into one flat recipe graph, at a chosen scale, states, and choices. Node paths are `<use>/<node>`, nested to any depth. An Engine MUST refuse a recipe that uses itself, directly or through others, and MAY limit depth (the reference Engine allows 12).

An expansion's result MUST depend only on the documents and the options given: no clock, randomness, or locale. Strings are ordered by UTF-16 code units.

[`conformance/engines/`](../../conformance/engines/) holds cases: inputs and the decisions, quantities, batches, and shopping lines an Engine MUST produce. Scheduling, rendering, and lint are not part of this format.

## 20. Version policy

- The format is versioned on its own, not with any app or package, by semantic versioning.
- Readers accept only `recipe-graph/2.0` during this prerelease. Rebuild Version identities, parents and Locks together. Saved decisions and Cooks from the previous format cannot be replayed.
- Until the first public format release, approved breaking changes amend 2.0 in place. Migrate all affected fixtures and conformance cases together. Readers accept only the current contract. The following compatibility rules apply from the first public release.
- A change is **breaking**, and needs a new major version, if it changes the id of an existing valid document, makes a valid document invalid, changes what an existing document means, or breaks lineage.
- Adding an optional member or a new node member that older Readers reject is a new minor version.
- `endpoint`, `yield`, `loss`, and equipment slots are open objects, kept and hashed as written. A later minor version may give a member of one a meaning, but MUST NOT reject a document for what an earlier one accepts there.

## 21. Linked data (non-normative)

[`recipe-graph-2.jsonld`](../../packages/recipe-schema/context/recipe-graph-2.jsonld) is a `@protected` JSON-LD 1.1 context that reads a recipe-graph document as RDF. It is a projection for consumers, not part of the format: documents don't carry `@context` (a Reader rejects it), and content ids come from section 17, never from RDF. A consumer supplies the context beside the document, with a base IRI.

| In the document | In RDF |
|---|---|
| a Version's `parents` | `prov:wasRevisionOf` |
| `meta.author`, `meta.created` | `prov:wasAttributedTo`, `prov:generatedAtTime` |
| `provenance.hadPrimarySource[].ref`, `sources[].id` | `prov:hadPrimarySource` and the source's IRI, resolved against the base |
| `wasDerivedFrom`, `wasRevisionOf`, `wasAttributedTo` | the PROV-O terms of the same name (no member of this version writes `wasDerivedFrom`) |
| `name`, `aliases`, `tags`, `text`, `id` | schema.org `name`, `alternateName`, `keywords`, `text`, `identifier` |
| `kind` | `rdf:type` |
| a unit code, as the value of `unit` | a [QUDT](https://qudt.org/) unit IRI (CC BY 4.0, QUDT.org) |
| anything else | `https://honestonions.org/ns/recipe-graph/2#<member>` |

- **Order:** `nodes`, `in`, `produces`, `notes`, `raw_ingredients`, and `conversions` are RDF lists. `parents` is not, so that each is a direct `prov:wasRevisionOf`; which parent a merge went into is not in the RDF.
- **Ids** are literals, not node IRIs: a context can't build `<version>#<node>` IRIs. A consumer that needs them adds `@id` itself.
- **Open and free-form objects** whose keys are data (`state`, `settings`, `yield`, `lock`, `expect`, and others) are `@json` literals. `params`, `outputs`, `options`, `bind`, and `equipment` keep each key as `hon:key`.
- **`provenance` and `meta`** add no node of their own: their members belong to the thing they describe, so a `provenance.note` and a `note` are both `hon:note`.
- **Units:** quantities stay strings. The context maps the unit codes of section 5.2 for a consumer that parses them into a `unit` member. QUDT has no metric cup or spoons, so `[cup_m]`, `[tbs_m]`, and `[tsp_m]` are in the `hon` namespace. Named units are Product-scoped and have no IRI. No UCUM content is shipped.
