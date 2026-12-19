import { useState, type SubmitEvent } from "react";
import { useNavigate } from "react-router";
import { useApi } from "../api/context.ts";
import { Page } from "../ui/page.tsx";

/** The words for a refused sign-in: a wrong email or password, or anything else. */
function failureOf(status: number): string {
  return status === 401 ? "That email and password don't match." : "Something went wrong. Try again.";
}

/** Sign in with an email and a password; a session lasts 90 days. */
export function SignInPage() {
  const api = useApi();
  const navigate = useNavigate();
  const [signingIn, setSigningIn] = useState(false);
  const [message, setMessage] = useState<string>();

  const signIn = async (email: string, password: string) => {
    setSigningIn(true);
    setMessage(undefined);
    try {
      const { response } = await api.POST("/api/auth/sign-in/email", { body: { email, password } });
      if (response.ok) {
        void navigate("/library");
        return;
      }
      setMessage(failureOf(response.status));
    } catch {
      setMessage("Something went wrong. Try again.");
    } finally {
      setSigningIn(false);
    }
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = form.get("email");
    const password = form.get("password");
    if (typeof email !== "string" || typeof password !== "string") return;
    void signIn(email, password);
  };

  return (
    <Page title="Sign in">
      <form onSubmit={submit}>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {message === undefined ? null : <p role="alert">{message}</p>}
        <button type="submit" disabled={signingIn}>
          Sign in
        </button>
      </form>
    </Page>
  );
}
