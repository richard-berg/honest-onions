// Cooklang text (with cooklang-rs step references) to an L1 bundle: structured ingredients and a chain of
// generic steps. It reads what people write, not every corner of the grammar; README.md lists what is lost.
import {
  FORMAT,
  localReferenceId,
  privateProductId,
  EquipmentTypes,
  EquipmentTypeId,
  ReferenceSlug,
  cmp,
  formatQuantity,
  parseLooseNumber,
  rat,
  type Bundle,
  type Implementation,
  type Node,
  type OpNode,
  type Term,
} from "@honestonions/recipe-schema";
import equipmentData from "@honestonions/reference-data/equipment-types.json" with { type: "json" };
import { unitCodeOf } from "./cooklang-units.ts";
import { nextFree, slugOf } from "./text.ts";

export const defaultEquipmentTypes = EquipmentTypes.parse(equipmentData).equipment_types;

/** Where and when the file was read; the converter never reads a clock or a file. */
export interface CooklangSource {
  readonly retrieved: string;
  /** The title when the text states none. */
  readonly title?: string;
  readonly equipmentTypes?: readonly { id: string; slug: string; aliases?: readonly string[] }[];
}

// A sigil, its modifiers, a step number, then `name{…}` or a single word; `(…)` right after is a preparation.
const TOKEN =
  /([@#~])([@&?+-]*)(\(=?~?\d+\))?(?:([^@#~{}\n]*?)\{([^{}]*)\}|([\p{L}\p{N}_](?:[\p{L}\p{N}_/-]|\.(?=[\p{L}\p{N}]))*))?(\([^()]*\))?/gu;

/** A plain amount: "2", "1 1/2", "0.5", "½", or a "2-3" range. */
function rangeOf(text: string): Pick<Term, "lo" | "hi"> | undefined {
  const [low = "", high, extra] = text.split("-");
  if (extra !== undefined) return undefined;
  try {
    const lo = parseLooseNumber(low);
    const hi = high === undefined ? undefined : parseLooseNumber(high);
    return hi === undefined ? { lo } : { lo, hi };
  } catch {
    return undefined;
  }
}

/** The canonical quantity for the inside of `{…}`, or undefined when it isn't one (words, a bare fixed marker). */
function quantityOf(braces: string): string | undefined {
  const [amount = "", unitWord] = braces.replace(/^\s*=/, "").split("%");
  const range = rangeOf(amount.trim());
  if (!range) return undefined;
  const unit = unitWord === undefined || unitWord.trim() === "" ? undefined : unitCodeOf(unitWord);
  if (unitWord?.trim() && unit === undefined) return undefined;
  // A range that runs backwards ("3-2") is not a quantity.
  if (range.hi && cmp(range.hi, range.lo) <= 0) return undefined;
  return formatQuantity({ terms: [{ approx: false, ...range, ...(unit === undefined ? {} : { unit }) }] });
}

/** Text a step can hold: braces would read as node references. */
const prose = (text: string) => text.replace(/\{/g, "(").replace(/\}/g, ")");

interface Parsed {
  readonly meta: Map<string, string>;
  readonly notes: string[];
  /** Each step, with the index of the section it belongs to. */
  readonly steps: { readonly text: string; readonly section: number }[];
}

/** A front-matter or `>>` value, without the quotes YAML allows. */
const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2");

/** The file split into metadata, notes, and step paragraphs, comments removed. */
function blocksOf(source: string): Parsed {
  const meta = new Map<string, string>();
  const notes: string[] = [];
  const steps: { text: string; section: number }[] = [];
  const setMeta = (line: string) => {
    const match = /^([\w .-]+):\s*(.*)$/.exec(line.trim());
    if (match?.[1] && match[2]) meta.set(match[1].trim().toLowerCase(), unquote(match[2]));
  };
  let body = source.replace(/\r\n?/g, "\n").normalize("NFC");
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(body);
  if (front) {
    for (const line of (front[1] ?? "").split("\n")) setMeta(line);
    body = body.slice(front[0].length);
  }
  body = body.replace(/\[-[\s\S]*?-\]/g, "");
  let section = 0;
  let paragraph: string[] = [];
  const flush = () => {
    const text = paragraph.join(" ").replace(/\s+/g, " ").trim();
    if (text !== "") steps.push({ text, section });
    paragraph = [];
  };
  for (const raw of body.split("\n")) {
    const line = raw.replace(/--.*$/, "").trim();
    if (line === "") {
      // A line that only held a comment doesn't end a step.
      if (raw.trim() === "") flush();
    } else if (line.startsWith(">>")) {
      flush();
      setMeta(line.slice(2));
    } else if (line.startsWith(">")) {
      flush();
      const note = line.slice(1).trim();
      if (note !== "") notes.push(note);
    } else if (line.startsWith("=")) {
      flush();
      section += 1;
      const name = line.replace(/^=+|=+$/g, "").trim();
      if (name !== "") notes.push(`Section: ${name}`);
    } else {
      paragraph.push(line.replace(/\\$/, "").trim());
    }
  }
  flush();
  return { meta, notes, steps };
}

/** Cooklang text as an L1 bundle with private-source provenance. */
export function fromCooklang(text: string, source: CooklangSource): Bundle {
  const { meta, notes, steps } = blocksOf(text);
  if (steps.length === 0) throw new Error("recipe has no steps");
  const title = meta.get("title") ?? source.title ?? "Untitled recipe";
  const slug = slugOf(title);
  const sourceId = `src-${slug}`;
  const products = new Map<string, string>([[slug, title]]);
  const taken = new Set<string>(steps.map((_, i) => `step-${i + 1}`));
  const nodes: Node[] = [];
  const omissible = new Set<string>();
  const byName = new Map<string, string>();
  const equipmentIds = new Map<string, string>();
  for (const tool of source.equipmentTypes ?? defaultEquipmentTypes) {
    EquipmentTypeId.parse(tool.id);
    for (const alias of [tool.slug, ...(tool.aliases ?? [])]) {
      ReferenceSlug.parse(alias);
      if (equipmentIds.has(alias) && equipmentIds.get(alias) !== tool.id)
        throw new Error("Ambiguous equipment name " + alias);
      equipmentIds.set(alias, tool.id);
    }
  }
  const equipment: Record<string, { type: string }> = {};
  const ops: OpNode[] = [];
  // Steps whose food a later step already took.
  const eaten = new Set<string>();

  steps.forEach((step, index) => {
    const id = `step-${index + 1}`;
    const inputs: string[] = [];
    const uses: string[] = [];
    const waits: string[] = [];
    let duration: string | undefined;
    const take = (ref: string) => {
      if (!inputs.includes(ref)) inputs.push(ref);
    };
    const inSection = ops.filter((_, i) => steps[i]?.section === step.section);

    let out = "";
    let end = 0;
    for (const match of step.text.matchAll(TOKEN)) {
      const [whole, sigil, modifiers = "", number, long, braces, short, parens] = match;
      const name = (long ?? short ?? "").trim();
      const shown = name.split("|")[1] ?? name;
      const label = name.split("|")[0] ?? name;
      if (sigil !== "~" && label === "") continue;
      if (sigil === "~" && braces === undefined) continue;
      out += prose(step.text.slice(end, match.index));
      end = match.index + whole.length;
      // `(…)` belongs to an ingredient only; elsewhere it is prose.
      const trailing = sigil === "@" ? "" : prose(parens ?? "");

      if (sigil === "~") {
        const qty = quantityOf(braces ?? "");
        duration ??= qty;
        out += prose((braces ?? "").replace("%", " ")) + trailing;
      } else if (sigil === "#") {
        const type = slugOf(label);
        equipment[type] = { type: equipmentIds.get(type) ?? localReferenceId("e", "private:" + type) };
        if (!uses.includes(type)) uses.push(type);
        out += prose(shown) + trailing;
      } else if (number !== undefined) {
        const back = /^\((~?)(\d+)\)$/.exec(number);
        const offset = Number(back?.[2] ?? "0");
        const target = back?.[1] === "~" ? inSection.at(-offset) : inSection[offset - 1];
        if (back && offset > 0 && target) {
          // A step's food can be taken whole only once; a second reference just waits for it.
          if (eaten.has(target.id)) {
            waits.push(target.id);
            out += prose(shown);
          } else {
            take(target.id);
            eaten.add(target.id);
            out += `{${target.id}}`;
          }
        } else {
          out += prose(shown);
        }
      } else {
        const isRecipe = modifiers.includes("@") || label.startsWith("./") || label.startsWith("../");
        const plainName = isRecipe ? (label.split("/").at(-1) ?? label) : label;
        const product = nextFreeProduct(slugOf(plainName), plainName);
        const qty = quantityOf(braces ?? "");
        const known = byName.get(product);
        if (modifiers.includes("&") && known !== undefined && qty === undefined) {
          take(known);
          out += `{${known}}`;
          continue;
        }
        const node = nextFree(taken, product);
        taken.add(node);
        byName.set(product, node);
        const words = (braces ?? "").replace("%", " ").trim();
        const remarks = [
          ...(isRecipe ? [`recipe reference: ${label}`] : []),
          ...(qty === undefined && words !== "" ? [`amount: ${words}`] : []),
        ];
        const prep = parens?.slice(1, -1).trim();
        const common = {
          id: node,
          ...(prep ? { prep } : {}),
          ...(remarks.length ? { note: remarks.join("; ") } : {}),
          provenance: { spans: [`${sourceId} step ${index + 1}`] },
        };
        const ingredient = { product: privateProductId(product), ...(qty === undefined ? {} : { qty }) };
        if (modifiers.includes("?")) {
          omissible.add(node);
          nodes.push({
            ...common,
            kind: "choice",
            default: "omit",
            options: { omit: { inline: [], result: { absent: true } }, include: ingredient },
          });
        } else nodes.push({ ...common, kind: "input", ...ingredient });
        take(node);
        out += `{${node}}`;
      }
    }
    out += prose(step.text.slice(end));

    const previous = ops.at(-1)?.id;
    const after = [...new Set([...waits, ...(previous === undefined ? [] : [previous])])].filter(
      (d) => !inputs.includes(d),
    );
    ops.push({
      id,
      kind: "op",
      technique: "t-fqp67cexthu", // step
      text: out,
      ...(inputs.length === 0
        ? {}
        : { in: inputs.map((from) => (omissible.has(from) ? { from, accepts_absence: true as const } : from)) }),
      ...(after.length === 0 ? {} : { after }),
      ...(uses.length === 0 ? {} : { uses }),
      // Cooklang doesn't say who is busy, so a timed step claims the cook.
      ...(duration === undefined ? {} : { time: { attention: "active" as const, duration } }),
      provenance: { spans: [`${sourceId} step ${index + 1}`] },
    });
  });

  /** The Product slug for an ingredient name, never the made recipe's own. */
  function nextFreeProduct(stem: string, name: string): string {
    const id = stem === slug ? `${stem}-ingredient` : stem;
    if (!products.has(id)) products.set(id, name);
    return id;
  }

  const servings = /^(?:serves\s+)?(\d+)(?:\s*(?:servings?|portions?))?$/i.exec(meta.get("servings") ?? "")?.[1];
  const qty =
    servings === undefined || /^0+$/.test(servings)
      ? undefined
      : formatQuantity({ terms: [{ approx: false, lo: rat(BigInt(servings)), unit: "{serving}" }] });
  const yieldNote = qty === undefined && meta.has("servings") ? [`servings: ${meta.get("servings")}`] : [];
  const allNotes = [...yieldNote, ...notes];
  const implementation: Implementation = {
    id: `${slug}-l1`,
    name: title,
    maturity: "L1",
    produces: [{ port: "out", product: privateProductId(slug), ...(qty === undefined ? {} : { qty }) }],
    params: {},
    provenance: {
      status: "private-source",
      hadPrimarySource: [{ ref: sourceId }],
      note: "Imported from Cooklang; techniques and attention are not stated by the source.",
    },
    ...(allNotes.length === 0 ? {} : { notes: allNotes }),
    ...(Object.keys(equipment).length === 0 ? {} : { equipment }),
    nodes: [...nodes, ...ops],
    outputs: { out: { from: `step-${steps.length}` } },
  };
  return {
    format: FORMAT,
    products: [...products].map(([stem, name]) => ({ id: privateProductId(stem), slug: stem, name })),
    sources: [{ id: sourceId, title, retrieved: source.retrieved, via: "Cooklang", license_status: "private-source" }],
    implementations: [implementation],
  };
}
