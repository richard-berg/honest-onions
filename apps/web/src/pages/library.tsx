import { useCallback, useState } from "react";
import { Link } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { recipePath } from "../recipe-path.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";

type Entry = Schemas["Library"]["recipes"][number];

/** Whether an entry belongs to the maturity filter's kind; "converted" is everything that isn't an L0 import. */
function matches(entry: Entry, show: string): boolean {
  if (show === "imported") return entry.maturity === "L0";
  if (show === "converted") return entry.maturity !== "L0";
  return true;
}

/** The household's recipes, searched by title and filtered by maturity. */
export function LibraryPage() {
  const api = useApi();
  const library = useLoad(useCallback((signal: AbortSignal) => api.GET("/api/v1/library", { signal }), [api]));
  return (
    <Page title="Library">
      <Loaded load={library}>
        {({ recipes }) =>
          recipes.length === 0 ? (
            <p>
              Nothing here yet. <Link to="/import">Import a recipe</Link>
            </p>
          ) : (
            <Recipes recipes={recipes} />
          )
        }
      </Loaded>
    </Page>
  );
}

/** The search box, the maturity filter, and the recipes that pass both. */
function Recipes({ recipes }: { recipes: readonly Entry[] }) {
  const [search, setSearch] = useState("");
  const [show, setShow] = useState("all");
  const needle = search.toLowerCase();
  const shown = recipes.filter((entry) => matches(entry, show) && entry.title.toLowerCase().includes(needle));
  return (
    <>
      <label>
        Search titles
        <input
          type="search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
      </label>
      <label>
        Show
        <select
          value={show}
          onChange={(event) => {
            setShow(event.target.value);
          }}
        >
          <option value="all">All</option>
          <option value="imported">Imported</option>
          <option value="converted">Converted</option>
        </select>
      </label>
      {shown.length === 0 ? (
        <p>No recipes match.</p>
      ) : (
        <ul>
          {shown.map((entry) => (
            <li key={entry.ref}>
              <Link to={recipePath(entry.ref)}>{entry.title}</Link>
              {entry.maturity === "L0" ? " Imported" : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
