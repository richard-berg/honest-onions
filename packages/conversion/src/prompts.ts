// The staged prompts (ADR-006, after Kumbhakern et al. 2025). Bump PROMPT_VERSION on any change to their
// text: cached conversions are keyed on it.
import { EXAMPLE_BUNDLE, EXAMPLE_SOURCE } from "./example.ts";
import { renderSource, type ConversionSource } from "./source.ts";

export const PROMPT_VERSION = "7";

export interface Message {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

const SYSTEM =
  "You convert recipes into structured data. Use only what the source says, except where a step is plainly " +
  "implied. Reply with one JSON object and nothing else.";

const PREP = `Work the cook does to food at home is an op, never a "prep": peel, chop, mince, grate, zest, toast,
melt, soften, drain. "2 onions, chopped" is an input of 2 onions and then an op that chops them, whether the
ingredient line or a step asks for it. When most home cooks would do the work themselves, it is an op.
"prep" keeps only the state the food is bought in ("canned, diced", "boneless", "low-sodium") and
descriptions ("very ripe"). Work gets its own op when it changes the food or could be done at another time:
"peel and chop" is one op whose technique is the main verb, "chop"; putting oil in a cup to pour it is part of
the next step. Waiting is work too: softening butter is a passive op.`;

const STEPS = `One op is one piece of work, as a cook would say it: not one motion. These are part of the op they serve,
with their time and food in it, never ops of their own:
- heating a pan, or the oil or butter in it: "brown the shanks in the hot oil" takes the shanks and the oil;
- adding food to a pot, then cooking it: "cook the onions in the pot, 9 minutes" takes the onions;
- moving food to a plate, bowl, or pan, covering or uncovering it, taking a pot out of the oven, setting a rack.
These are ops, since they can run while the cook does something else: heating an oven, boiling water, a simmer, a
rest. So is melting butter that goes into a batter or sauce. Count time the source leaves out: coming to pressure, to
the boil, or to a simmer takes minutes, so make it an op of its own before the timed cooking ("heat to high
pressure, 10 minutes", then "cook at pressure, 15 minutes").`;

const ORDER = `The cook may do ops in any order that "in" and "after" allow, so say every order that matters. When two ops
use the same pot, pan, or skillet and no food passes from one to the other, list the earlier in the later's
"after": deglazing after the browning it scrapes up, the second batch after the first batch's deglazing. When the
source uses two pans of one kind, give each its own equipment slot. Liquid to keep from a drain (pasta water) is
the drain's "liquid" port, or is taken before it, with the drain "after" that.`;

const OPTIONAL = `Represent each optional contribution with one choice, never independent flags on the graph nodes.
For optional walnuts, include the walnuts and every private step together. Keep all node IDs unique.
{"id":"nuts","kind":"choice","default":"omit","options":{"include":{"inline":["walnuts","chop","fold"],"result":"fold"},"omit":{"inline":[],"result":"boil"}},"provenance":{"inferred":true}}
Here boil is the shared porridge. Use nuts as the result downstream. To omit a garnish use {"inline":[],"result":{"absent":true}}
and draw it as {"from":"nuts","accepts_absence":true}. Never omit a required output. For equipment work use
{"inline":["chill"],"result":{"after":"chill"}} against an absent option and put the choice in "after".
Only the selected alternative runs. Never put an optional flag or a when guard on a node. "To taste" is required.`;

const FORMAT = `The reply is {"products": [...], "implementations": [exactly one]}.

Local ids and slugs are lowercase [a-z0-9_-]. Use slugs for product, technique, and equipment type references.

Product: {"slug", "name"}. Do not supply Product ids. Every product that a node or output names must be listed. If anything is counted in
{serving}, its Product also needs "conversions": [{"qty": "1 {serving}", "equals": "<quantity>"}].

Quantities are strings: "<number> <unit>". Numbers are integers or reduced fractions ("3/2"), never decimals.
A range is "5-7 min"; approximate is "~1 min"; two amounts add with " + ". Units are UCUM codes
([cup_us] [tbs_us] [tsp_us] [foz_us] [oz_av] [lb_av] g kg mL L min h s [degF] Cel [in_i] cm) or named units in
braces ({clove} {slice} {egg} {can} {pinch} {serving}). A count of whole items uses a named unit, never a bare number.

Implementation: {"id", "name", "produces": [{"port": "out", "product", "qty"?}],
"equipment": {"<slot>": {"type": "<kind>"}},
"nodes": [...], "outputs": {"out": {"from": "<node id>"}}}
The produced "qty" is the recipe's yield. Recipe scaling is set from it, so write no parameters.

Nodes. Node ids are unique within the recipe.
- input (an ingredient): {"id", "kind": "input", "product", "qty"?, "measured"?: "before" | "after",
  "equivalent"?: {"qty", "measured"}, "prep"?, "provenance"}
  "qty" measures the food before the work on it ("1 onion, chopped"). When the line
  gives both ("1 onion, chopped (about 1 cup)"), "qty" is the first and "equivalent" the other, with
  "measured": "after". When the line measures only the result ("2 teaspoons minced lemon zest"), the shopping
  list still needs the food to buy: estimate it in "qty", in the unit it is bought in, and keep the line's
  amount in "equivalent": {"product": "lemon", "qty": "~1 {lemon}", "measured": "before",
  "equivalent": {"qty": "2 [tsp_us]", "measured": "after"}}.
- op (a step): {"id", "kind": "op", "technique": "<one verb>", "in": [...], "after"?: [node ids], "uses"?: [slot ids],
  "settings"?: {"<slot>": "..."}, "effects"?: {"<slot>": "..."}, "text",
  "time": {"attention": "active" | "passive" | "intermittent",
  "duration": "<quantity>", "endpoint"?: {"sensory": "..."}}, "out"?: {"<port>": {"product", "vessel"?}},
  "storage"?: [{"condition"?: "fridge" | "freezer" | "counter", "max": "<quantity>"}], "provenance"}
- discard (food thrown away): {"id", "kind": "discard", "in": [...], "provenance"}
- "in" lists what goes into the op: a node id, "node.port" for one of its "out" ports, or
  {"from": "<node>", "qty": "<amount>" | "remainder"} for part of it. Each node's output is taken in full by
  exactly one later node, unless it is split with "qty". "after" is for ordering that moves no food (a preheat).
- "text" refers to what goes in as {node_id}.
- For a duration with "per", mark exactly one draw as {"from":"source","timing":true}. Use a measured output port or an explicit quantity for prepared food.
- Every op has "time", with a "duration": estimate it where the source gives none, including quick steps
  (add, stir, place) and preheats.
- Every op that applies heat has "settings": the slot's temperature or level, such as {"oven": "400 [degF]"}
  or {"burner": "medium"}, and names that slot in "uses".
- For a preheat (including an inferred one) or a change of oven temperature, copy the new setting into
  "effects": {"oven": "400 [degF]"}. A bake that keeps that temperature repeats the same slot and value
  in "settings" only.
- A wait step (chill, rest, proof, marinate) has "storage" with "max", the longest its result may wait, but
  only when the source states that limit. Never estimate one. Give "condition" where the source names the
  place; without one it means where the food already is. A range for the step itself stays in "duration".
- Only when the source explicitly requires immediate use ("toss immediately" or "while still hot"), put
  "storage": [{"max": "90 s"}] on the op that produces the food. Omit "condition" for this as-made limit.
  This allows two station moves and a hand wash. Keep an explicit time limit from the source instead.
  Heat alone, the order of steps and advice to serve warm do not imply immediate use.
- A drain or strain has an "out" port for each part, such as "out": {"solids": {"product": "<slug>"},
  "liquid": {"product": "<slug>"}}. A later step takes a part as "<node>.<port>"; a part thrown away goes to a
  discard node.

provenance: {"spans": ["<source id> ingredient 2", "<source id> step 1"]} citing where the node comes from, or
{"inferred": true} for a step the source doesn't say. An op for work that only an ingredient line asks for
cites that line, such as {"spans": ["<source id> ingredient 2"]}; it is not inferred.

${PREP}

${STEPS}

${ORDER}

${OPTIONAL}`;

const EXAMPLE = `Example source:\n${renderSource(EXAMPLE_SOURCE)}\n\nExample reply:\n${JSON.stringify(EXAMPLE_BUNDLE)}`;

/** Stage 1: atomic steps with coreference resolved, and each ingredient as a Product and a quantity. */
export function analyzePrompt(source: ConversionSource, knownProducts: readonly string[], hints = ""): Message[] {
  return [
    { role: "system", content: SYSTEM },
    {
      role: "user",
      content: `Stage 1 of 3: simplify and standardize. Reply with
{"ingredients": [{"line": <number or 0 if only the steps mention it>, "product": "<slug>", "qty": "<quantity or empty>", "prep": "...", "optional": <true or false>}],
 "steps": [{"from_step": <number, or 0 for work only an ingredient line asks for>, "from_line": <that line, or 0>, "action": "<one verb>", "inputs": ["<product slug or an earlier result's name>"], "result": "<name>", "text": "...", "optional": <true or false>}]}
Split the steps into one piece of work each, and replace words like "it" or "the mixture" with what they refer to.
${PREP}
${STEPS}
Mark optional ingredients and their private steps with "optional": true for this analysis only.

Name Products generically. Reuse these slugs where they fit: ${knownProducts.join(", ") || "(none)"}.

${renderSource(source)}${hints}`,
    },
  ];
}

/** Stage 2: the recipe graph. */
export function buildPrompt(source: ConversionSource, analysis: string): Message[] {
  return [
    { role: "system", content: SYSTEM },
    {
      role: "user",
      content: `Stage 2 of 3: build the recipe graph.

${FORMAT}

${EXAMPLE}

Source:
${renderSource(source)}

Stage 1 analysis:
${analysis}`,
    },
  ];
}

/** Stage 3: the steps the source leaves out. */
export function inferPrompt(source: ConversionSource, draft: string): Message[] {
  return [
    { role: "system", content: SYSTEM },
    {
      role: "user",
      content: `Stage 3 of 3: recover implicit steps. Add only what a cook must do that the source doesn't say
(heating the oven, boiling water, draining, cleaning equipment before reuse), each with provenance
{"inferred": true}. Also, for any work the draft left in an input's "prep", add the op, citing that
ingredient line; take the work out of "prep"; and make every step that took the input take the op instead.
Change nothing else. If nothing is missing, repeat the draft unchanged.

${FORMAT}

Source:
${renderSource(source)}

Draft:
${draft}`,
    },
  ];
}

/** The follow-up after a reply failed the checks. */
export function repairMessage(problems: readonly string[]): Message {
  return {
    role: "user",
    content: `That failed these checks:\n${problems.slice(0, 20).join("\n")}\nReply with the whole corrected JSON object.`,
  };
}
