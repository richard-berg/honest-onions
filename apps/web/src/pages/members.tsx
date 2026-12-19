import { useCallback } from "react";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";

const FAILURES: Readonly<Record<number, string>> = {
  401: "Sign in to see your household.",
  404: "You're not in a household yet.",
};

/** The household and who is in it. The pattern for a screen that reads from the API. */
export function MembersPage() {
  const api = useApi();
  const household = useLoad(useCallback((signal: AbortSignal) => api.GET("/api/v1/household", { signal }), [api]));
  return (
    <Page title="Members">
      <Loaded load={household} failure={(status) => FAILURES[status]}>
        {({ name, members }) => (
          <>
            <h2>{name}</h2>
            <ul>
              {members.map((member) => (
                <li key={member.userId}>
                  {member.name} ({member.email}), {member.role}
                </li>
              ))}
            </ul>
          </>
        )}
      </Loaded>
    </Page>
  );
}
