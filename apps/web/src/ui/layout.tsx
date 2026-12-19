import { useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation } from "react-router";

const NAV = [
  { to: "/library", label: "Library" },
  { to: "/grocery", label: "Grocery" },
  { to: "/import", label: "Import" },
  { to: "/members", label: "Members" },
] as const;

/** The frame around every screen: a skip link, the navigation, and the main landmark. */
export function Layout() {
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const shown = useRef(pathname);
  // After a navigation (not the first load), move focus to the new screen, as a page load would.
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    main.current?.focus();
  }, [pathname]);
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header>
        <p className="brand">Honest Onions</p>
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
        <Outlet />
      </main>
    </div>
  );
}
