// Renders the whole client at a path, against a fake API. The pattern for every screen's test; the test
// file needs `// @vitest-environment jsdom` on its first line.
import { cleanup, configure, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router";
import { afterEach } from "vitest";
import { createApiClient } from "../src/api/client.ts";
import { App } from "../src/app.tsx";
import { routes } from "../src/routes.tsx";

afterEach(cleanup);

// `findBy*` and `waitFor` wait 5 s, not 1 s: under a full parallel run (verify, or pi:runs attempts side by side) a
// screen can sit on "Loading…" past 1 s, and #168, #154, and #165 each saw a test time out there.
configure({ asyncUtilTimeout: 5000 });

/** Responses by "METHOD /path"; anything else is a 404. */
export type FakeApi = Readonly<Record<string, (request: Request) => Response | Promise<Response>>>;

/** A JSON response, or a problem response when `status` is an error. */
export function json(body: unknown, status = 200): Response {
  const type = status < 400 ? "application/json" : "application/problem+json";
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": type } });
}

/** Renders the client at `path`. `requests` collects each "METHOD /path" the client asked for. */
export function renderAt(path: string, fake: FakeApi = {}) {
  const requests: string[] = [];
  const api = createApiClient(async (request) => {
    const key = `${request.method} ${new URL(request.url).pathname}`;
    requests.push(key);
    return (await fake[key]?.(request)) ?? json({ title: "Not found", status: 404 }, 404);
  });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(<App api={api} router={router} />);
  return { ...view, router, requests, user: userEvent.setup() };
}
