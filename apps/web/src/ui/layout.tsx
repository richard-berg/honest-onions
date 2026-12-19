import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";

const NAV = [
  { to: "/library", label: "Library" },
  { to: "/grocery", label: "Grocery" },
  { to: "/import", label: "Import" },
  { to: "/members", label: "Members" },
] as const;

/** The frame around every screen: a skip link, the navigation, the sign-out button, and the main landmark. */
export function Layout() {
  const api = useApi();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const session = useLoad(useCallback((signal: AbortSignal) => api.GET("/api/v1/me", { signal }), [api]));
  const [signingOut, setSigningOut] = useState(false);
  const [message, setMessage] = useState<string>();
  const main = useRef<HTMLElement>(null);
  const shown = useRef(pathname);
  // After a navigation (not the first load), move focus to the new screen, as a page load would.
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    main.current?.focus();
  }, [pathname]);
  // Only a 401 means signed out: the server may fail for reasons that aren't the session's.
  if (session.state === "failed" && session.status === 401) return <Navigate to="/sign-in" replace />;

  const signOut = async () => {
    setSigningOut(true);
    setMessage(undefined);
    try {
      const { response } = await api.POST("/api/auth/sign-out", { body: {} });
      if (response.ok) {
        void navigate("/sign-in");
        return;
      }
      setMessage("Couldn't sign out. Try again.");
    } catch {
      setMessage("Couldn't sign out. Try again.");
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header>
        <p className="brand">Honest Onions</p>
        <button type="button" onClick={() => void signOut()} disabled={signingOut}>
          Sign out
        </button>
        {message === undefined ? null : <p role="alert">{message}</p>}
      </header>
      <nav aria-label="Main">
        <ul>
          {NAV.map(({ to, label }) => (
            <li key={to}>
              <NavLink to={to}>{label}</NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <main id="main" ref={main} tabIndex={-1}>
        {session.state === "loading" ? <p role="status">Loading…</p> : <Outlet />}
      </main>
    </div>
  );
}
