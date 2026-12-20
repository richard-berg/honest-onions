import { Version } from "@honestonions/recipe-schema";
import { useCallback, useState } from "react";
import { useParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";
import { Editor } from "./edit.tsx";

type Draft = Schemas["RecipeDraft"];

/** The words for a recipe with no draft waiting; anything else keeps `Loaded`'s default. */
function failureOf(status: number): string | undefined {
  if (status === 404) return "No draft is waiting for review.";
  return undefined;
}

/** The draft a conversion left, beside the source it converts, to fix and accept or reject. */
export function ReviewPage() {
  const api = useApi();
  const ref = useParams().recipeId ?? "";
  const load = useCallback(
    (signal: AbortSignal) => api.GET("/api/v1/recipes/{ref}/draft", { params: { path: { ref } }, signal }),
    [api, ref],
  );
  const pending = useLoad(load);
  return (
    <Page title="Review draft">
      <Loaded load={pending} failure={failureOf}>
        {(draft: Draft) => <Review draft={draft} recipeRef={ref} />}
      </Loaded>
    </Page>
  );
}

/** The source beside the draft: one node's lines marked at a time, and the editor accepting or rejecting it. */
function Review(props: { readonly draft: Draft; readonly recipeRef: string }) {
  const { draft, recipeRef } = props;
  const [selected, setSelected] = useState<string>();
  const version = Version.safeParse(draft.version);
  if (!version.success) return <p role="alert">Something went wrong. Try reloading the page.</p>;
  const node = version.data.implementation.nodes.find((each) => each.id === selected);
  return (
    <div className="review">
      <Source source={draft.source} spans={node?.provenance?.spans ?? []} />
      <Editor
        head={version.data}
        target={draft.target}
        recipeRef={recipeRef}
        review={{ selected, onSelect: setSelected }}
      />
    </div>
  );
}

/** The source's text: an ingredient or direction a line, from the page it came from when it states one. */
function Source(props: { readonly source: Draft["source"]; readonly spans: readonly string[] }) {
  const { source, spans } = props;
  /** Whether the selected node cites this source line. */
  const cites = (at: string) => spans.includes(`${source.id} ${at}`);
  const listOf = (label: string, lines: readonly string[], kind: "ingredient" | "step") => (
    <ol aria-label={label}>
      {lines.map((line, index) => {
        const at = `${kind} ${index + 1}`;
        return (
          <li key={at} aria-current={cites(at) ? "true" : undefined}>
            {line}
          </li>
        );
      })}
    </ol>
  );
  return (
    <section aria-label="Source">
      <h2>Source</h2>
      {listOf("Source ingredients", source.ingredients, "ingredient")}
      {listOf("Source directions", source.directions, "step")}
      {source.url === null ? null : <a href={source.url}>Original page</a>}
    </section>
  );
}
