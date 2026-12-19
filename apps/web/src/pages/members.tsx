import { useCallback, useState } from "react";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";

const FAILURES: Readonly<Record<number, string>> = {
  401: "Sign in to see your household.",
  404: "You're not in a household yet.",
};

/** An owner's invite link, made on request; a cook is offered nothing here. */
function Invite() {
  const api = useApi();
  const [token, setToken] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState<string>();

  const create = async () => {
    setCreating(true);
    setMessage(undefined);
    try {
      const { data, response } = await api.POST("/api/v1/household/invites");
      if (response.ok && data !== undefined) {
        setToken(data.token);
        return;
      }
      setMessage("Couldn't make an invite link. Try again.");
    } catch {
      setMessage("Couldn't make an invite link. Try again.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => void create()} disabled={creating}>
        Create invite link
      </button>
      {token === undefined ? null : (
        <div>
          {/* The token follows `#`, so it stays out of a server's logs. */}
          <label>
            Invite link
            <input readOnly value={`${globalThis.location.origin}/invite#${token}`} />
          </label>
          <p>It works once, for 7 days.</p>
        </div>
      )}
      {message === undefined ? null : <p role="alert">{message}</p>}
    </>
  );
}

/** The household and who is in it. The pattern for a screen that reads from the API. */
export function MembersPage() {
  const api = useApi();
  const household = useLoad(useCallback((signal: AbortSignal) => api.GET("/api/v1/household", { signal }), [api]));
  return (
    <Page title="Members">
      <Loaded load={household} failure={(status) => FAILURES[status]}>
        {({ name, role, members }) => (
          <>
            <h2>{name}</h2>
            <ul>
              {members.map((member) => (
                <li key={member.userId}>
                  {member.name} ({member.email}), {member.role}
                </li>
              ))}
            </ul>
            {role === "owner" ? <Invite /> : null}
          </>
        )}
      </Loaded>
    </Page>
  );
}
