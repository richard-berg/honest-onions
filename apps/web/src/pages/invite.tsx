import { useState, type SubmitEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useApi } from "../api/context.ts";
import { Page } from "../ui/page.tsx";

/** The words for an invite that can't be used, by the status the server answered. */
const FAILURES: Readonly<Record<number, string>> = {
  403: "This invite link has expired or was already used. Ask for a new one.",
  422: "That email already has an account. Sign in instead.",
};

/** Accept an invite: the token rides in the link's fragment, so it never reaches a server's log. */
export function InvitePage() {
  const api = useApi();
  const navigate = useNavigate();
  const token = useLocation().hash.slice(1);
  const [joining, setJoining] = useState(false);
  const [message, setMessage] = useState<string>();

  if (token === "")
    return (
      <Page title="Join your household">
        <p role="alert">This invite link is incomplete. Ask for a new one.</p>
        <p>
          <Link to="/sign-in">Sign in</Link>
        </p>
      </Page>
    );

  const join = async (fields: { name: string; email: string; password: string }) => {
    setJoining(true);
    setMessage(undefined);
    try {
      const { response } = await api.POST("/api/auth/sign-up/email", {
        body: { ...fields, invite: token },
      });
      if (response.ok) {
        void navigate("/library");
        return;
      }
      setMessage(FAILURES[response.status] ?? "Something went wrong. Try again.");
    } catch {
      setMessage("Something went wrong. Try again.");
    } finally {
      setJoining(false);
    }
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = form.get("name");
    const email = form.get("email");
    const password = form.get("password");
    if (typeof name !== "string" || typeof email !== "string" || typeof password !== "string") return;
    void join({ name, email, password });
  };

  return (
    <Page title="Join your household">
      <form onSubmit={submit}>
        <label>
          Name
          <input name="name" type="text" autoComplete="name" required />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="new-password" minLength={8} required />
        </label>
        {message === undefined ? null : <p role="alert">{message}</p>}
        <button type="submit" disabled={joining}>
          Join
        </button>
      </form>
      <p>
        Already in the household? <Link to="/sign-in">Sign in</Link>
      </p>
    </Page>
  );
}
