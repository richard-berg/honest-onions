# Explicit vessel assignments for a Cook

Use `planCookBatches` to check assignments for the Cook's selected expansion
and `shoppingListForCooks` to include [per-batch inputs](../../docs/spec/recipe-graph-2.md#68-consumables-per-batch)
in shopping. Both APIs are experimental.

The [liner example](test/per-batch.test.ts) packs 2.1 L of stock in two
containers. Each has a known usable fill of 1 L. The first container is
used again for the last 0.1 L. All three batches need liners.

```ts
import { type CookBatchBindings, planCookBatches } from "@honestonions/engines/core";
import { shoppingListForCooks } from "@honestonions/engines/scale";
import { parseQuantity } from "@honestonions/recipe-schema";

// Use this Cook's saved inventory, confirmation status, expansion and recipe library.
const usableCapacity = parseQuantity("1 L");
const batchBindings: CookBatchBindings = {
  registry,
  kitchen,
  confirmed,
  operations: new Map([
    [
      "pack",
      {
        slot: "box",
        from: "stock",
        assignments: [
          { batch: 1, row: 0, unit: 0, usableCapacity },
          { batch: 2, row: 0, unit: 1, usableCapacity },
          { batch: 3, row: 0, unit: 0, usableCapacity },
        ],
      },
    ],
  ]),
};
const plan = planCookBatches(exp, lib, batchBindings);
const shopping = shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib, pantry);
```

- Set `confirmed` from the provenance of the Cook's resolved equipment snapshot.
  Use `false` for a fallback template or unknown provenance. Keep the original
  row order. The zero-based `row` selects a snapshot entry and `unit` selects
  a physical item within its `count`, also starting at zero. The item's `holds`
  value does not increase the number of items.
- Key each operation by expanded path. Its local `slot` must match the recipe's
  batch slot. `from` identifies a single scaled draw by expanded input path.
  A measured partial draw takes precedence over the whole input. An explicit
  quantity from a preceding operation works in comparable units. For a pinned
  sub-recipe the parent draws its selected portion, excluding surplus and other
  shares. Cross-dimension conversion requires an explicit after-measure.
  The selected output's conversion takes priority over Product facts for the
  measured state.
- A named port must exist on the selected output. For example, buying a
  prepared ingredient leaves its recipe's byproducts unavailable. When the
  ingredient is made, a byproduct needs its own draw in comparable units.
  A named operation output's declared quantity scales with the operation.
  If an operation has just one output, both `serve` and `serve.out` draw
  from that same quantity when the port is named `out`. With multiple
  outputs, name the port on each draw. An ambiguous draw leaves the
  affected ports unresolved.
- A [skipped operation](test/batch-draws.test.ts) forwards the scaled draw on
  its first input. An open input receives the amount bound by the parent.
  Each draw may use less than its supply. If the parent allocated 1 L, a
  child can use 500 mL. A 2 L draw exceeds that allocation even if a later
  step uses only 500 mL. A recipe that returns the same input unchanged
  must have enough of it in comparable units. A plain choice must supply
  a Product or ingredients. A step can measure its own draw from an
  unquantified pool.
- An overdraw, a missing source or an unresolved quantity leaves the rate
  unquantified and preserves pantry stock. As-needed draws, remainders,
  ranges, bounds, compounds and percentages remain unresolved.
- A scaled draw needs a single demand, scale default and applicable step
  size. Each selected conversion and the denominator of a rate must also
  give a single value. For example, a request for 1–2 L cannot establish
  one batch just because 1 L fits. These checks follow nested and shared
  makes. A fixed input taken whole still has a known amount. An open input
  returned unchanged must fit its original allocation even if the recipe
  labels that input as measured before preparation.
- The planner checks the selected input or output measure for both
  `quantity` and `scale` parameters. A Product's applicable `round_to`,
  including one inherited from a parent Product, needs a single positive
  increment. An uncertain increment on the food leaves the batch count
  unresolved. On a liner it leaves the written liner rate unquantified
  while the batch count and other known requirements remain available.
- For a [split supply](test/batch-splits.test.ts), the planner checks all
  active draws together after scaling, including steps without vessel
  assignments. Two 500 mL draws fit a fixed 1 L supply. Doubling both
  draws leaves both liner totals unresolved. If the available total
  cannot be established for a split, all affected draws stay unresolved.
  A forwarded portion counts once against its source. The steps sharing
  it must then fit within that portion. Separate makes and distinct
  output ports each have their own supply.
- Number the batches from one, with one assignment per full or partial batch.
  Supply the applicable usable limit for every assignment. The current planner
  requires the same positive, exact limit across the operation. Equivalent units
  such as 1 L and 1000 mL work. Nominal volume alone leaves the total unknown.
  Distinct items can work concurrently. The most uses of any one item give the
  minimum rounds, two in this example.
- Use `perBatch` for additional Cook requirements only. Recipe inputs are
  already included. Omitted operations and zero demand consume nothing.
  Inspect `issues` for gaps. Missing or invalid assignments leave the written
  rate on the shopping list without using pantry stock, even when only one
  available item fits. Supplying `batchBindings` replaces the lower-level
  `capacity` option for that Cook. `planCapacityBatches` still accepts
  precomputed requirements without inventory checks.

## Schedule the assigned items

The [scheduler](test/schedule-batch-items.test.ts) accepts the same
`batchBindings`. Pass the same resolved kitchen and registry objects in
`equipment`, so the row numbers always refer to the checked inventory.
Supply these options again for validation and replanning.

```ts
import { schedule, validateTimeline, replan } from "@honestonions/engines/schedule";

const options = { equipment: { kitchen, registry }, batchBindings };
const timeline = schedule(exp, lib, options);
const issues = validateTimeline(exp, lib, timeline, options);
const updated = replan(exp, lib, timeline, progress, options);
```

Each assigned item occupies all its places for the operation's duration.
In the liner example, the first container serves two batches. The scheduler
reserves two containers throughout the one packing operation. Another
operation can use a third container at the same time. If the two operations
need the same container, the scheduler tries to place them separately and
reports any remaining conflict. An edited timeline and recorded progress
are checked against the current assignments.

- `scheduleProblem` lists the assigned `batchItems` on each equipment need
  as zero-based `row/unit` ids. For example, `0/1` is the second item in
  the first row. `units` counts all the places occupied in that equipment
  type. The assignment fills the recipe slot and must meet its minimum
  count. Supply the exact local slot name in the binding, including any
  literal slash. The task's node path identifies the owning recipe.
  For example, a parent can name a slot `cold/vessel` while its child
  `cold` uses a separate slot `vessel`. Their displayed paths can match.
  The timeline's resources still name the equipment types.
  The exported problem flags explicit bindings for validation after
  placement because pooled counts alone cannot verify item identity.
  For a count such as `1 per {guest}`, the scheduler multiplies the matching
  parameter's default by the operation's scale factor. Independently changing
  that parameter can leave the slot minimum incorrect (#73). This limitation
  concerns equipment counts, separate from measuring the batch input.
- The recipe's duration rules still apply. The minimum round count gives
  no times for filling, emptying or reusing an item. The scheduler neither
  multiplies the duration nor generates a task per batch. A missing duration
  leaves a timing issue. Separate timed rounds already generated by the
  recipe, equipment with preheating and unlimited-capacity items cannot yet
  take these reservations.
- For [item effects and holds](src/schedule/item-states.ts), key
  `options.items` by the same `row/unit` ids. A sole item of its type
  can keep an existing name. Use one name per item across the Cook.
  The scheduler reports ambiguous names and multiple names for one item.
  A checked batch assignment already counts as a use for a `holdUntil`
  handoff. It creates no effects. Supply all other uses and transitions of
  tracked items. The scheduler checks effects, requirements and explicit
  handoffs after placement.
- Confirmed `batchBindings` also opt into reserving the items named in
  `options.items` on ordinary recipe steps. An empty `operations` map works
  for a Cook with no batches. For example, if packing uses tub `1/0` as
  a substitute for a box, name `1/0` on the serving step to reserve that
  same tub. The item must fit exactly one remaining recipe slot. If the
  slot needs several items, identify each one. A shortage leaves that
  slot unresolved even if every available item is assigned. The scheduler
  reports ambiguous, incompatible and partial assignments. An item declaration
  cannot replace missing batch assignments or fill limits. A zero draw
  creates no batch reservation. Other slots on that same step still keep
  their own assigned items, requirements, effects and holds, even when
  the batch assignment is missing or invalid. When a binding names the
  wrong slot, the recipe's `per_batch` declaration still identifies
  the batch slot. The other slot can keep its ordinary assignment.
- The scheduler lists these reservations on `batchItems` too. When food
  waits for a step that draws from the same vessel slot, the assigned items
  stay occupied through the wait, including across generated storage steps.
  If the food enters a running step, the wait lasts until the last addition
  from that vessel. An addition at the end uses the vessel until the food
  enters, even when the cook starts the work a little earlier.
  An ordinary step drawing directly from that slot inherits the assignment
  when it needs one vessel and only the assigned item can serve. If the
  kitchen offers a choice, name the item on each draw in `options.items`.
  For successive portions, each draw occupies its assigned vessels.
  The scheduler keeps the other vessels occupied and protects the gaps
  between draws. Even a use at a single instant inside a gap conflicts.
  Chain explicit holds and use recipe dependencies if draw order matters.
- Reuse across different ordered slots can require a wash on the actual
  item even when a clean spare exists. The scheduler checks the preceding
  use of each item individually, including when a slot gains another item.
  A continued hold or a draw of the preceding slot's residue can skip
  that wash. If a step dirties two vessels, the residue port names which
  slot supplies the residue. A draw from only that port leaves the other
  vessel free for washing, even if the draw reuses its slot name.
  If `residue` is the only declared output, `pack` and `pack.residue`
  identify the same vessel. When several outputs could supply a draw,
  name the port explicitly. Missing ports, ambiguous draws, unresolved
  draws through skipped steps and vessel names outside the producing
  step's slots leave an issue and cannot excuse a wash.
- When ordered slots can reuse a tracked type with a cleaning time or a
  substitute, the scheduler can assign ordinary spares before placement.
  It lists their ids in `batchItems` and reserves the same items for their
  washes. It prefers continuing on the same item, then fresh spares.
  Each selected item occupies all its places. If separate items cannot
  cover the demand, the chosen items do not fit together, or a slot would
  require more than 1,024 implicit assignments, the scheduler reports the
  unresolved wash. Supply explicit assignments to specify the intended
  items. The existing limits on cleaning between independent or tied
  steps still apply.
- Omit `batchBindings` to keep ordinary equipment scheduling. In that case
  `options.items` checks explicit uses after placement. With `batchBindings`,
  an unresolved reservation leaves the ordinary slot requirement in place
  and produces an issue. Untracked items continue to share pooled capacity.

## Integration work

Separate timing for each batch, item-specific cleaning between rounds,
tracking equipment in transit and deriving holds through storage and
service remain open.

The guava example has no scaled measurement for the liquid before charging.
The carbonated output's yield and conversion cannot establish that demand.
The planner leaves the consumable total unresolved.
