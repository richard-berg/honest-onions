import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import type { Load } from "../api/useLoad.ts";
import { Page } from "../ui/page.tsx";

/** The words for an import the API refused to start, by the status it answered. */
const REFUSALS: Readonly<Record<number, string>> = {
  401: "Sign in to import recipes.",
  404: "You're not in a household yet.",
  413: "That file is too large.",
  422: "Enter a web address that starts with http or https.",
};

const START_FAILED = "Couldn't start the import. Try again.";

/** How many recipes came in, and how many the library already held. */
function outcome(imported: number, duplicates: number): string {
  const count = imported === 1 ? "1 recipe" : `${imported} recipes`;
  const already = duplicates > 0 ? ` ${duplicates} already in your library.` : "";
  return `Imported ${count}.${already}`;
}

/** One import's progress: asked about once a second until it finishes, then what it did. */
function Progress({ id }: { id: string }) {
  const api = useApi();
  const [load, setLoad] = useState<Load<Schemas["Import"]>>({ state: "loading" });

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let finished = false;
      try {
        const { data, response } = await api.GET("/api/v1/imports/{id}", {
          params: { path: { id } },
          signal: abort.signal,
        });
        if (abort.signal.aborted) return;
        if (!response.ok || data === undefined) {
          setLoad({ state: "failed", status: response.status });
        } else {
          setLoad({ state: "ready", data });
          // A finished import is asked about no more; anything else gets another look in a second.
          if (data.status === "done" || data.status === "failed") finished = true;
        }
      } catch {
        if (abort.signal.aborted) return;
        setLoad({ state: "failed", status: 0 });
      }
      // A failed request keeps asking in a second; only a finished import stops.
      if (!finished) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      abort.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, id]);

  if (load.state === "loading") return <p role="status">Importing…</p>;
  if (load.state === "failed") return <p role="alert">Couldn't check the import. Try again.</p>;
  const value = load.data;
  if (value.status === "failed") return <p role="alert">{value.error ?? "The import failed."}</p>;
  if (value.status === "done")
    return (
      <>
        <p>
          {outcome(value.imported, value.duplicates)} <Link to="/library">See your library</Link>
        </p>
        {value.recipes.length === 0 ? null : (
          <>
            <h2>Added</h2>
            <ul>
              {value.recipes.map((recipe) => (
                <li key={recipe.ref}>
                  <Link to={`/recipes/${recipe.ref}`}>{recipe.title}</Link>
                </li>
              ))}
            </ul>
          </>
        )}
        {value.failures.length === 0 ? null : (
          <>
            <h2>Couldn't import</h2>
            <ul>
              {value.failures.map((failure) => (
                <li key={failure.index}>{`${failure.name ?? `Recipe ${failure.index + 1}`}: ${failure.reason}`}</li>
              ))}
            </ul>
          </>
        )}
      </>
    );
  return (
    <p role="status">
      {value.total === null ? "Importing…" : `Importing… ${value.imported} of ${value.total} recipes imported.`}
    </p>
  );
}

/** Import: an uploaded Paprika export or a web page, followed while it runs. */
export function ImportPage() {
  const api = useApi();
  const [address, setAddress] = useState("");
  const [chosenFile, setChosenFile] = useState<File | undefined>(undefined);
  const [importId, setImportId] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [starting, setStarting] = useState(false);

  const start = async (post: () => Promise<{ data?: { id: string }; response: Response }>) => {
    setStarting(true);
    setMessage(undefined);
    try {
      const { data, response } = await post();
      if (response.ok && data !== undefined) {
        setImportId(data.id);
        return;
      }
      setMessage(REFUSALS[response.status] ?? START_FAILED);
    } catch {
      setMessage(START_FAILED);
    } finally {
      setStarting(false);
    }
  };

  const startUpload = () =>
    start(() =>
      api.POST("/api/v1/imports", {
        body: { file: "" },
        bodySerializer: () => {
          const form = new FormData();
          if (chosenFile !== undefined) form.set("file", chosenFile);
          return form;
        },
      }),
    );

  const startUrl = () => start(() => api.POST("/api/v1/imports/url", { body: { url: address } }));

  return (
    <Page title="Import">
      <label>
        Paprika export
        <input
          type="file"
          accept=".paprikarecipes"
          onChange={(event) => {
            setChosenFile(event.currentTarget.files?.[0]);
          }}
        />
      </label>
      <button type="button" onClick={() => void startUpload()} disabled={chosenFile === undefined || starting}>
        Import file
      </button>
      <label>
        Recipe page address
        <input
          type="text"
          value={address}
          onChange={(event) => {
            setAddress(event.currentTarget.value);
          }}
        />
      </label>
      <button type="button" onClick={() => void startUrl()} disabled={address.trim() === "" || starting}>
        Import from web
      </button>
      {message === undefined ? null : <p role="alert">{message}</p>}
      {importId === undefined ? null : <Progress id={importId} />}
    </Page>
  );
}
