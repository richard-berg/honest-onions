# Feature diagram of recipe-graph 0.1, and ideas from CWL and PDDL (2026-12-21)

The FODA pass that R4a left undone ([#12](https://github.com/richard-berg/honest-onions/issues/12)): what the format as ratified can express, which parts are required, and where we lack or over-model something. The source is the [0.1 spec](../spec/recipe-graph-0.1.md); the usage counts are from the fixtures (101 Implementations, 829 ops) and the engines on 2026-12-21.

**Notation.** An arrow points from a feature to a part of it:

| Line | FODA meaning |
|---|---|
| solid arrow | mandatory: every instance of the parent has it |
| dotted arrow, "opt" | optional |
| arrows from a `one of` diamond | alternative: exactly one |
| arrows from an `any of` diamond | or: one or more |

## Documents and history

```mermaid
flowchart LR
  doc{"one of"} --> bundle[Bundle]
  doc --> product[Product]
  doc --> impl[Implementation]
  doc --> version[Version]
  doc --> ref[Ref]
  doc --> equipdoc[EquipmentTypes or EquipmentSnapshot]

  bundle --> fmt[format]
  bundle --> impls[implementations]
  bundle -. opt .-> products[products]

  version --> vfmt[format]
  version --> embedded[whole Implementation]
  version --> parents["parents: 0, 1, or 2"]
  version --> lock["lock: one entry per recipe pin"]
  version -. opt .-> meta[author, created, message]

  ref --> target[target content id]
  ref -. opt .-> seq[display counter]
```

## Implementation

```mermaid
flowchart LR
  impl[Implementation] --> id[id]
  impl --> produces["produces: 1 or more ports"]
  impl --> params["params (may be empty)"]
  impl --> nodes[recipe graph]
  impl --> outputs["outputs: one per produced port"]
  impl -. opt .-> applies[applies range]
  impl -. opt .-> equipment[equipment slots]
  impl -. opt .-> maturity[maturity L0 to L3]
  impl -. opt .-> raw[raw ingredient lines]
  impl -. opt .-> prov[provenance]
  impl -. opt .-> people[name, tags, notes]

  produces --> pport[port and Product]
  produces -. opt .-> pstate[state, qty]
  outputs --> from[from]
  outputs -. opt .-> ofacts[vessel, yield, loss, storage, conversions]

  params --> pkind{"one of"}
  pkind --> state[state]
  pkind --> quantity[quantity]
  pkind --> scale[scale]
  params -. opt .-> pstep[step, measures]

  equipment -. opt .-> count["count, or n per unit"]
```

## Nodes

Every node has an id and a kind, and may have `optional`, `note`, and `provenance`.

```mermaid
flowchart LR
  node[node] --> kind{"one of"}
  kind --> input[input]
  kind --> use[use]
  kind --> choice[choice]
  kind --> op[op]
  kind --> discard[discard]

  input --> iproduct[Product]
  input -. opt .-> iqty["qty (absent: as-needed pool)"]
  input -. opt .-> imore[state, measured, equivalent]
  input -. opt .-> iflags[utility, open, scaling, ratio_group, prep]

  use --> uproduct[Product, qty, measured]
  use --> pin{"one of"}
  pin --> recipe[recipe pin]
  pin --> buy[buy]
  recipe -. opt .-> vlock[version]
  use -. opt .-> umore[state, bind, choose, hold, step]

  choice --> default[default]
  choice --> options["options"]
  options --> okind{"one of"}
  okind --> ouse[use option]
  okind --> oplain[plain option]

  op --> technique[Technique and text]
  op -. opt .-> actor[actor]
  op -. opt .-> edges[edges]
  op -. opt .-> when[when guard on a state param]
  op -. opt .-> res[equipment: uses, settings, effects]
  op -. opt .-> time[time]
  op -. opt .-> storage[storage]
  op -. opt .-> out[out ports]

  discard --> din[in]
  discard -. opt .-> frees[frees]
```

## Edges and control

```mermaid
flowchart LR
  edges[op ordering] --> any{"any of"}
  any --> data["data edge (in)"]
  any --> after[after]
  any --> control[control edge]

  data --> src[source node or port]
  data -. opt .-> amount{"one of"}
  amount --> qty[amount or percent]
  amount --> rem[remainder]
  data -. opt .-> asneeded[as_needed]
  data -. opt .-> requires[requires a state]
  data -. opt .-> interject[interject]
  interject --> when{"one of"}
  when --> before[before end]
  when --> at[at]
  when --> every[every]
  interject -. opt .-> cost[cost]

  control --> ctype{"one of"}
  ctype --> start[start-when]
  ctype --> finish[finish-together]
  start -. opt .-> offset[offset]
```

## Quantities

```mermaid
flowchart LR
  q[quantity string] --> terms["1 or more terms"]
  terms --> number["exact rational"]
  terms -. opt .-> unit{"one of"}
  unit --> ucum[UCUM code]
  unit --> named[named unit]
  terms -. opt .-> approx["~ approximate"]
  terms -. opt .-> shape{"one of"}
  shape --> range[range]
  shape --> bound["bound: at least, at most"]
  q -. opt .-> rate[rate per a param]
  named --> fact[needs a conversion fact to cross measures]
```

## Time, storage, and provenance

```mermaid
flowchart LR
  time[time] --> attention{"one of"}
  attention --> active[active]
  attention --> passive[passive]
  attention --> inter[intermittent]
  inter -. opt .-> polling[polls or poll_every, poll_cost]
  time -. opt .-> duration{"one of"}
  duration --> fixed[quantity or range]
  duration --> table[table by state param]
  duration --> batched[batched: per and batch]
  time -. opt .-> endpoint["endpoint (open object)"]

  storage["storage: 1 or more entries"] -. opt .-> condition[condition]
  storage -. opt .-> limits[min, max, note]
  storage -. opt .-> steps[enter and exit steps]

  prov["provenance (open object)"] -. opt .-> status[status]
  status --> s{"one of"}
  s --> original[original]
  s --> para[paraphrased]
  s --> private[private-source]
  prov -. opt .-> spans[spans, authored, inferred, note]
```

## Products and equipment

```mermaid
flowchart LR
  product[Product] --> pid[id and name]
  product -. opt .-> isa[is_a, base, aliases]
  product -. opt .-> states["state values (progressive)"]
  product -. opt .-> conv[conversion facts]
  product -. opt .-> shop[allergens, purchase_units]
  product -. opt .-> pstorage[storage]

  etype[EquipmentType] --> ebase[id, name, unattended]
  etype -. opt .-> emore[aliases, satisfies, consumable, holds, preheat, clean]
  item[EquipmentItem] --> itype[type]
  item -. opt .-> iover[count, holds, unattended, attributes]
```

## What we lack

Each gap the diagram shows already has an issue, except where noted.

| Missing | Why it might matter | Tracked in |
|---|---|---|
| A choice between op sequences | A sous-vide alternative inside one recipe needs a second Implementation today | [#74](https://github.com/richard-berg/honest-onions/issues/74) |
| A second scale param | Servings and pan size can't both drive one recipe | [#73](https://github.com/richard-berg/honest-onions/issues/73) |
| The as-written unit beside the resolved one | Importers can't show the source's measure | [#120](https://github.com/richard-berg/honest-onions/issues/120) |
| Side-effect equipment state | A pan left hot or dirty by one op isn't a fact another can require | [#121](https://github.com/richard-berg/honest-onions/issues/121) |
| Plating, table service, carbonation | Prose only | [#132](https://github.com/richard-berg/honest-onions/issues/132) |
| Refactor lineage on a Version | Diffs across an extract or merge guess | [#327](https://github.com/richard-berg/honest-onions/issues/327) |
| Stable Product and Technique ids | A rename breaks references | [#59](https://github.com/richard-berg/honest-onions/issues/59) |
| A Product state algebra | States are flat names; L3 needs more | [#58](https://github.com/richard-berg/honest-onions/issues/58) |
| Per-batch overhead in a batched duration | The domain model lists it; the format has no member and the scheduler ignores an extra key | [#304](https://github.com/richard-berg/honest-onions/issues/304) |
| A checked shape for the duration table | `{}` and `{ "per": … }` without `batch` pass the schema | a line in [#141](https://github.com/richard-berg/honest-onions/issues/141) |
| Size classes on a per-count conversion | The domain model says small, medium, large; a fact holds one amount or range | Not filed: a range or a separate Product covers every fixture |
| A nutrition or FoodData Central link | `base` names another Product, not a database record | [#108](https://github.com/richard-berg/honest-onions/issues/108) |

## What we may over-model

"Over-modeled" here means authored or specified, but nothing reads it yet. None of these is a proposal to remove anything: canonical form is frozen in 0.x, and a member that waits for its reader costs little.

| Feature | Fixture uses | Read by an engine or app? | Verdict |
|---|---|---|---|
| `ratio_group` | 16 inputs | No, though the domain model says members round together with a warning | Keep; [#41](https://github.com/richard-berg/honest-onions/issues/41) implements it |
| `actor` | 75 ops | No: the scheduler uses `attention` | Keep for now; drop in a later format unless a reader appears |
| endpoint `overshoot`, `undershoot` | 6 ops | No: cards and focus mode show neither | A bug: the cook never sees the warning ([#336](https://github.com/richard-berg/honest-onions/issues/336)) |
| `discard.frees` | 1 | No | Keep for vessel occupancy, [#27](https://github.com/richard-berg/honest-onions/issues/27) |
| output `yield`, `loss` | 3, 1 | No | Keep for nutrition, [#108](https://github.com/richard-berg/honest-onions/issues/108) |
| Product `base` | 1 | No | Keep for the taxonomy, [#57](https://github.com/richard-berg/honest-onions/issues/57) |
| `requires` | 1 edge | Expansion carries it; nothing acts on it yet | Keep; [#30](https://github.com/richard-berg/honest-onions/issues/30) schedules it |
| `interject`, `finish-together` | 1 each | Yes | Keep: rare in the fixtures, but they change the schedule |

## CWL and PDDL

Ideas only; we copy no text or code. CWL facts are from the [CWL v1.2 Workflow specification](https://www.commonwl.org/v1.2/Workflow.html) (Apache-2.0) ✅ 2026-12-21. PDDL facts are from [planning.wiki](https://planning.wiki/ref), a community reference, not the official manuals ⚠️.

| Idea | What it is | For us |
|---|---|---|
| CWL `when` with `pickValue` | A step runs only if an expression holds; a skipped step yields `null`, and the consumer picks the first, or the only, non-null source | **The one worth borrowing, if #74 says yes.** Let `when` name a choice option as well as a state param, and let one input take "whichever branch ran". Our `when` already skips an op, but it passes the first input through, which can't join two branches. Posted on [#74](https://github.com/richard-berg/honest-onions/issues/74) |
| CWL `requirements` vs `hints` | An unmet requirement is fatal; an unmet hint is at most a warning | We reject unknown members, with a few open objects. Ignorable extensions would help third-party writers, but nobody has asked. No proposal |
| CWL `scatter` | One step run over an array of inputs | Batched durations and shared batches cover the kitchen cases without arrays. No proposal |
| PDDL durative actions | Conditions and effects `at start`, `over all`, `at end` | We have the same three points less generally: `requires` (at start), `settings` (over all), `effects`. Useful vocabulary for the state algebra; posted on [#58](https://github.com/richard-berg/honest-onions/issues/58) |
| PDDL 3.0 trajectory constraints | `always-within`, `sometime-before`, and others over a whole plan | Storage `max` is our only deadline and covers the fixtures. No proposal |
| PDDL preferences and numeric fluents | Soft goals; continuous quantities such as temperature over time | Preferences belong to the scheduler's options, not the format ([#32](https://github.com/richard-berg/honest-onions/issues/32)). A thermal model is out of scope |

No new decision issue: the only concrete proposal extends the open decision #74.
