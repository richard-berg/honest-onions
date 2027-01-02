import { Ref, Version, versionId } from "@honestonions/recipe-schema";
import { useCallback, useState, useRef, useEffect, type SubmitEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { recipePath } from "../recipe-path.ts";
import { UpstreamPreview } from "./upstream-preview.tsx";
import { useWrite } from "./useWrite.ts";

type Head = { name: string; target: string };

/** Only ask about the source when the cook opens the fork controls. */
export function RecipeFork(head: Head) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        Recipe forks
      </button>
      {open && <ForkControls {...head} />}
    </div>
  );
}

function Origin({ name, target }: Head) {
  const api = useApi();
  const load = useCallback(
    (signal: AbortSignal) => api.GET("/api/v1/forks/lineage", { params: { query: { fork: name } }, signal }),
    [api, name],
  );
  const lineage = useLoad(load);
  if (lineage.state === "loading") return <p>Checking for an upstream recipe…</p>;
  if (lineage.state === "failed")
    return lineage.status === 404 ? (
      <p>No recorded upstream recipe.</p>
    ) : (
      <p role="alert">Couldn’t load the upstream recipe.</p>
    );
  const { fork, upstream, base } = lineage.data;
  if (fork.name !== name || fork.target !== target || upstream.name === name || upstream.name.startsWith("draft/"))
    return <p role="alert">This recipe has changed. Reload before comparing versions.</p>;
  return (
    <>
      <p>
        Forked from <Link to={recipePath(upstream.name)}>{upstream.name}</Link>.{" "}
        {upstream.target === target ? "Both recipes use the same version." : "The two recipes use different versions."}
      </p>
      {upstream.target !== target && upstream.target !== base && <ForkSuggestion origin={lineage.data} />}
    </>
  );
}

function ForkSuggestion({ origin }: { origin: Schemas["ForkLineage"] }) {
  const api = useApi();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const { fork, upstream, base } = origin;
      const { data, response } = await api.GET("/api/v1/forks/preview", {
        params: {
          query: {
            fork: fork.name,
            expected: fork.target,
            upstream: upstream.name,
            expectedUpstream: upstream.target,
            base,
          },
        },
        signal,
      });
      if (!data?.review) return { response, data: null };
      const review = data.review;
      const local = Version.parse(review.local);
      const incoming = Version.parse(review.upstream);
      if (versionId(local) !== fork.target || versionId(incoming) !== upstream.target)
        throw new Error("Unexpected preview heads");
      return {
        response,
        data: {
          origin,
          base: Version.parse(review.base),
          local,
          upstream: incoming,
          compatibility: review.compatibility,
          uses: review.uses,
          options: {
            lineage: review.lineage,
            compatibleUpgrade: (older: string, newer: string) =>
              review.descendants.some((pair) => pair.newer === newer && pair.older === older),
            descends: (newer: string, older: string) =>
              review.descendants.some((pair) => pair.newer === newer && pair.older === older),
          },
        },
      };
    },
    [api, origin],
  );
  const preview = useLoad(load);
  if (preview.state === "loading") return <p role="status">Checking upstream changes…</p>;
  if (preview.state === "failed")
    return (
      <p role="alert">
        {preview.status === 409
          ? "These versions can’t be compared. Reload to check the latest recipes."
          : "Couldn’t load the upstream preview."}
      </p>
    );
  if (!preview.data) return <p>This fork already includes the upstream version.</p>;
  return <UpstreamPreview name={origin.upstream.name} fork={preview.data} />;
}

function ForkControls({ name, target }: Head) {
  const api = useApi();
  const navigate = useNavigate();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [destination, setDestination] = useState("");
  const { saving, message, write } = useWrite();
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const failed = "Couldn’t create the fork. Try again.";
    await write(async () => {
      const fork = destination.trim();
      if (!Ref.shape.name.safeParse(fork).success || fork.startsWith("draft/"))
        return "Choose a lowercase recipe ID outside draft/.";
      if (fork === name) return "Use a different ID for the fork.";
      const { data, response } = await api.POST("/api/v1/forks", { body: { upstream: name, expected: target, fork } });
      if (data) {
        if (active.current) void navigate(recipePath(data.fork.name));
        return undefined;
      }
      if (response.status === 409)
        return "That ID is taken or the original changed. Check the ID and reload before trying again.";
      if (response.status === 404) return "The original recipe is no longer available.";
      return failed;
    }, failed);
  }
  return (
    <section aria-label="Recipe forks">
      <Origin name={name} target={target} />
      <p>
        Create a separate recipe in this household starting at the saved version. Changes to scale and choices on this
        page won’t be copied.
      </p>
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label>
          New recipe ID{" "}
          <input
            required
            disabled={saving}
            value={destination}
            placeholder="weekend/toast"
            onChange={(event) => {
              setDestination(event.target.value);
            }}
          />
        </label>
        <button type="submit" disabled={saving}>
          Create fork
        </button>
        {message && <p role="alert">{message}</p>}
      </form>
    </section>
  );
}
