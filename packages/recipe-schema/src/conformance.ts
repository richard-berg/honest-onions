import { z } from "zod";
import { Bundle, Product, Version } from "./schema.ts";

const Str = z.string();
const Notes = z.array(Str).optional();

/** The what-if inputs of an expansion, as the engines take them. */
export const ConformanceOptions = z
  .object({
    params: z.record(Str, Str).optional(),
    select: z.record(Str, Str).optional(),
    choose: z.record(Str, Str).optional(),
    includeOptional: z.boolean().optional(),
  })
  .strict();

/** What an expansion must produce. Every key is optional: a case pins only what it names. */
export const ConformanceExpansionExpect = z
  .object({
    /** The expansion's issue texts, in order. */
    issues: z.array(Str).optional(),
    /** The Product selections, in order; `demand` is the displayed quantity. */
    selections: z
      .array(
        z
          .object({
            at: Str,
            product: Str,
            impl: Str,
            demand: Str,
            /** The choice option taken at a choice node (`homemade`, `bought`, ...). */
            option: Str.optional(),
            override: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
    /** Choice path -> the option taken and who decided it (`default`, `parent`, `cook`, ...). */
    decisions: z.record(Str, z.object({ option: Str, by: Str }).strict()).optional(),
    /** Output name -> the path of the node that produces it. */
    outputs: z.record(Str, Str).optional(),
    /** Shared batches, in order: the batch path and its members' demands. */
    batches: z
      .array(
        z
          .object({
            path: Str,
            members: z.array(z.object({ at: Str, demand: Str }).strict()),
          })
          .strict(),
      )
      .optional(),
    /** Node path -> displayed quantity. */
    quantities: z.record(Str, Str).optional(),
    /** Product id -> the shopping line's totals joined with " + "; `null` means no such line. */
    shopping: z.record(Str, Str.nullable()).optional(),
    /** Product ids of the optional shopping lines, in order. */
    optional: z.array(Str).optional(),
    /** Allergen id -> the bought Products that carry it, in order. */
    allergens: z.record(Str, z.array(Str)).optional(),
  })
  .strict();

/** A case that expands one Implementation and checks what comes out. */
export const ExpandCase = z
  .object({
    description: Str,
    op: z.literal("expand"),
    implementation: Str,
    /** The documents the case runs against; absent, the golden fixtures. */
    bundles: z.array(Bundle).min(1).optional(),
    options: ConformanceOptions.optional(),
    expect: ConformanceExpansionExpect,
    /** Free text for expectations no engine produces yet (schedule, lint). Never checked. */
    notes: Notes,
  })
  .strict();

/** A case that asks which Implementations depend on a Product, and with what pin. */
export const DependentsCase = z
  .object({
    description: Str,
    op: z.literal("dependents"),
    product: Str,
    /** Dependent Implementation id -> the Implementation it pins. */
    expect: z.record(Str, Str),
    notes: Notes,
  })
  .strict();

/** A golden history (fixtures/history/): Versions that name each other by id, and the Products they use. */
export const HistoryFixture = z
  .object({
    description: Str,
    format: Bundle.shape.format,
    provenance: z.record(Str, z.unknown()).optional(),
    products: z.array(Product),
    /** A name for the cases to use -> the Version. Every parent and Lock entry is another of these. */
    versions: z.record(Str, Version),
  })
  .strict();
export type HistoryFixture = z.infer<typeof HistoryFixture>;

/** A case that compares and merges Versions of a golden history: `ours` and `theirs` against `base`. */
export const HistoryCase = z
  .object({
    description: Str,
    op: z.literal("history"),
    /** A file of fixtures/history/, without `.json`. */
    history: Str,
    base: Str,
    ours: Str,
    theirs: Str,
    expect: z
      .object({
        /** The interface diff from `base` to `theirs`, resolved by each one's Lock; `reasons` without their texts. */
        compatibility: z.enum(["compatible", "breaking"]),
        reasons: z.array(z.object({ part: Str, at: Str }).strict()),
        /** The semantic diff's changes from `base` to `theirs`, in full. */
        changes: z.array(z.record(Str, z.unknown())),
        /** The three-way merge's conflicts, in full. */
        conflicts: z.array(z.record(Str, z.unknown())),
        /** The Version whose recipe and Lock the merge's draft equals. */
        merged: Str.optional(),
      })
      .strict(),
    notes: Notes,
  })
  .strict();

/** One conformance case: inputs against the golden fixtures, and the outputs another implementation must match. */
export const ConformanceCase = z.discriminatedUnion("op", [ExpandCase, DependentsCase, HistoryCase]);
export type ConformanceCase = z.infer<typeof ConformanceCase>;

const readerBase = {
  description: Str,
  /** Why a Reader must refuse the document; absent, it must accept it. */
  reject: Str.optional(),
};

/** One Reader case: a document a Reader must accept or refuse. */
export const ReaderCase = z.discriminatedUnion("kind", [
  z.strictObject({ ...readerBase, kind: z.literal("bundle"), bundle: z.unknown() }),
  /** A Version and its Lock, with the child Versions a Reader holds. */
  z.strictObject({ ...readerBase, kind: z.literal("version"), version: z.unknown(), versions: z.array(z.unknown()) }),
]);
export type ReaderCase = z.infer<typeof ReaderCase>;
