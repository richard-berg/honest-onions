import { Link } from "react-router";
import { Page } from "../ui/page.tsx";

/** Any path with no screen. */
export function NotFoundPage() {
  return (
    <Page title="Page not found">
      <p>
        <Link to="/library">Go to the library</Link>
      </p>
    </Page>
  );
}
