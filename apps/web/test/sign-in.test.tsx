// Target: apps/web/test/sign-in.test.tsx
// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const alertText = async () => (await screen.findByRole("alert")).textContent;
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const PASSWORD = "correct horse battery";
const signedIn: FakeApi = {
  "GET /api/v1/me": () => json({ id: "u1", name: "Ada", email: "ada@example.com" }),
  "GET /api/v1/library": () => json({ recipes: [] }),
};
const signedOut: FakeApi = { "GET /api/v1/me": () => json({ status: 401 }, 401) };

/** A handler that keeps each request's JSON body, then answers. */
function recording(answer: () => Response) {
  const bodies: unknown[] = [];
  const handler = async (request: Request) => {
    bodies.push(await request.clone().json());
    return answer();
  };
  return { bodies, handler };
}

async function fill(user: ReturnType<typeof renderAt>["user"], fields: Record<string, string>) {
  for (const [label, value] of Object.entries(fields)) await user.type(screen.getByLabelText(label), value);
}

describe("signed-out users", () => {
  test.each(["/library", "/members", "/grocery", "/recipes/abc", "/"])(
    "%s redirects to sign-in without loading the screen",
    async (path) => {
      const { router, requests } = renderAt(path, signedOut);
      await heading("Sign in");
      expect(router.state.location.pathname).toBe("/sign-in");
      expect(requests).not.toContain("GET /api/v1/household");
      expect(screen.queryByRole("navigation")).toBeNull();
    },
  );

  test.each([200, 500])("a %i from the session check does not redirect", async (status) => {
    const { router } = renderAt("/grocery", { "GET /api/v1/me": () => json({ status }, status) });
    await heading("Grocery list");
    expect(router.state.location.pathname).toBe("/grocery");
  });
});

describe("the sign-in screen", () => {
  test("has labeled, autofillable fields", async () => {
    renderAt("/sign-in");
    await heading("Sign in");
    expect(document.title).toBe("Sign in · Honest Onions");
    const email = screen.getByLabelText("Email");
    expect([email.getAttribute("type"), email.getAttribute("autocomplete")]).toEqual(["email", "username"]);
    expect(email.hasAttribute("required")).toBe(true);
    const password = screen.getByLabelText("Password");
    expect([password.getAttribute("type"), password.getAttribute("autocomplete")]).toEqual([
      "password",
      "current-password",
    ]);
    expect(password.hasAttribute("required")).toBe(true);
  });

  test("signs in and goes to the library", async () => {
    const signIn = recording(() => json({ redirect: false }));
    const { user, router } = renderAt("/sign-in", { ...signedIn, "POST /api/auth/sign-in/email": signIn.handler });
    await heading("Sign in");
    await fill(user, { Email: "ada@example.com", Password: PASSWORD });
    await user.click(button("Sign in"));
    await heading("Library");
    expect(router.state.location.pathname).toBe("/library");
    expect(signIn.bodies).toEqual([{ email: "ada@example.com", password: PASSWORD }]);
  });

  test.each([
    [401, "That email and password don't match."],
    [500, "Something went wrong. Try again."],
  ])("explains a %i and lets the person try again", async (status, message) => {
    const { user, router } = renderAt("/sign-in", { "POST /api/auth/sign-in/email": () => json({ status }, status) });
    await heading("Sign in");
    await fill(user, { Email: "ada@example.com", Password: PASSWORD });
    await user.click(button("Sign in"));
    expect(await alertText()).toBe(message);
    expect(router.state.location.pathname).toBe("/sign-in");
    expect(button("Sign in").disabled).toBe(false);
  });

  test("explains a request that never got an answer", async () => {
    const offline = () => Promise.reject(new TypeError("offline"));
    const { user } = renderAt("/sign-in", { "POST /api/auth/sign-in/email": offline });
    await heading("Sign in");
    await fill(user, { Email: "ada@example.com", Password: PASSWORD });
    await user.click(button("Sign in"));
    expect(await alertText()).toBe("Something went wrong. Try again.");
  });

  test("can't be submitted twice while the request is out", async () => {
    const never = () => new Promise<Response>(() => undefined);
    const { user, requests } = renderAt("/sign-in", { "POST /api/auth/sign-in/email": never });
    await heading("Sign in");
    await fill(user, { Email: "ada@example.com", Password: PASSWORD });
    await user.click(button("Sign in"));
    await waitFor(() => {
      expect(button("Sign in").disabled).toBe(true);
    });
    await user.click(button("Sign in"));
    expect(requests.filter((r) => r === "POST /api/auth/sign-in/email")).toHaveLength(1);
  });
});

describe("accepting an invite", () => {
  const join = { Name: "Grace", Email: "grace@example.com", Password: PASSWORD };

  test("has labeled fields and a way to sign in instead", async () => {
    renderAt("/invite#tok123");
    await heading("Join your household");
    expect(screen.getByLabelText("Name").getAttribute("autocomplete")).toBe("name");
    expect(screen.getByLabelText("Email").getAttribute("type")).toBe("email");
    const password = screen.getByLabelText("Password");
    expect([password.getAttribute("autocomplete"), password.getAttribute("minlength")]).toEqual(["new-password", "8"]);
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
  });

  test("signs up with the invite from the link and goes to the library", async () => {
    const signUp = recording(() => json({ token: "t" }));
    const { user, router } = renderAt("/invite#tok123", {
      ...signedIn,
      "POST /api/auth/sign-up/email": signUp.handler,
    });
    await heading("Join your household");
    await fill(user, join);
    await user.click(button("Join"));
    await heading("Library");
    expect(router.state.location.pathname).toBe("/library");
    expect(signUp.bodies).toEqual([
      { name: "Grace", email: "grace@example.com", password: PASSWORD, invite: "tok123" },
    ]);
  });

  test.each([
    [403, "This invite link has expired or was already used. Ask for a new one."],
    [422, "That email already has an account. Sign in instead."],
    [500, "Something went wrong. Try again."],
  ])("explains a %i", async (status, message) => {
    const { user } = renderAt("/invite#tok123", { "POST /api/auth/sign-up/email": () => json({ status }, status) });
    await heading("Join your household");
    await fill(user, join);
    await user.click(button("Join"));
    expect(await alertText()).toBe(message);
    expect(button("Join").disabled).toBe(false);
  });

  test("a link with no token says so and offers no form", async () => {
    renderAt("/invite");
    await heading("Join your household");
    expect(await alertText()).toBe("This invite link is incomplete. Ask for a new one.");
    expect(screen.queryByRole("button", { name: "Join" })).toBeNull();
  });
});

describe("signing out", () => {
  test("ends the session and goes to sign-in", async () => {
    const signOut = recording(() => json({ success: true }));
    const { user, router } = renderAt("/library", { ...signedIn, "POST /api/auth/sign-out": signOut.handler });
    await heading("Library");
    await user.click(button("Sign out"));
    await heading("Sign in");
    expect(router.state.location.pathname).toBe("/sign-in");
    expect(signOut.bodies).toEqual([{}]);
  });

  test("a failure says so and stays", async () => {
    const { user, router } = renderAt("/library", {
      ...signedIn,
      "POST /api/auth/sign-out": () => json({ status: 500 }, 500),
    });
    await heading("Library");
    await user.click(button("Sign out"));
    expect(await alertText()).toBe("Couldn't sign out. Try again.");
    expect(router.state.location.pathname).toBe("/library");
  });
});

describe("inviting a cook", () => {
  const home = (role: "owner" | "cook"): FakeApi => ({
    ...signedIn,
    "GET /api/v1/household": () =>
      json({
        id: "h1",
        name: "The Test Kitchen",
        role,
        members: [{ userId: "u1", name: "Ada", email: "ada@example.com", role }],
      }),
  });
  const household = () => screen.findByRole("heading", { level: 2, name: "The Test Kitchen" });

  test("the owner gets a link to copy", async () => {
    const { user } = renderAt("/members", {
      ...home("owner"),
      "POST /api/v1/household/invites": () => json({ token: "tok123", expiresAt: "2030-01-01T00:00:00.000Z" }, 201),
    });
    await household();
    await user.click(button("Create invite link"));
    const link = await screen.findByLabelText<HTMLInputElement>("Invite link");
    expect(link.value).toBe(`${globalThis.location.origin}/invite#tok123`);
    expect(link.readOnly).toBe(true);
    expect(screen.getByRole("main").textContent).toContain("It works once, for 7 days.");
  });

  test("a cook is offered no invite button", async () => {
    renderAt("/members", home("cook"));
    await household();
    expect(screen.queryByRole("button", { name: "Create invite link" })).toBeNull();
  });

  test("a failure says so", async () => {
    const { user } = renderAt("/members", {
      ...home("owner"),
      "POST /api/v1/household/invites": () => json({ status: 500 }, 500),
    });
    await household();
    await user.click(button("Create invite link"));
    expect(await alertText()).toBe("Couldn't make an invite link. Try again.");
    expect(screen.queryByLabelText("Invite link")).toBeNull();
  });
});
