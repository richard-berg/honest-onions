import { RouterProvider, type RouterProviderProps } from "react-router";
import type { ApiClient } from "./api/client.ts";
import { ApiContext } from "./api/context.ts";

/** The client, given its API client and router, so a test can supply a fake API and a memory router. */
export function App({ api, router }: { api: ApiClient; router: RouterProviderProps["router"] }) {
  return (
    <ApiContext value={api}>
      <RouterProvider router={router} />
    </ApiContext>
  );
}
