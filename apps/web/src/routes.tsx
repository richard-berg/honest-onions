import { Navigate, type RouteObject } from "react-router";
import { CookPage } from "./pages/cook.tsx";
import { EditPage } from "./pages/edit.tsx";
import { GroceryPage } from "./pages/grocery.tsx";
import { ImportPage } from "./pages/import.tsx";
import { InvitePage } from "./pages/invite.tsx";
import { LibraryPage } from "./pages/library.tsx";
import { MembersPage } from "./pages/members.tsx";
import { NotFoundPage } from "./pages/not-found.tsx";
import { RecipePage } from "./pages/recipe.tsx";
import { ReviewPage } from "./pages/review.tsx";
import { SignInPage } from "./pages/sign-in.tsx";
import { Layout } from "./ui/layout.tsx";

/** Every screen: sign-in and an invite stand alone, and every other screen sits in the shell's layout. */
export const routes: RouteObject[] = [
  { path: "/sign-in", element: <SignInPage /> },
  { path: "/invite", element: <InvitePage /> },
  {
    path: "/",
    element: <Layout />,
    children: [
      { index: true, element: <Navigate to="/library" replace /> },
      { path: "library", element: <LibraryPage /> },
      { path: "recipes/:recipeId", element: <RecipePage /> },
      { path: "recipes/:recipeId/edit", element: <EditPage /> },
      { path: "recipes/:recipeId/review", element: <ReviewPage /> },
      { path: "cooks/:cookId", element: <CookPage /> },
      { path: "grocery", element: <GroceryPage /> },
      { path: "import", element: <ImportPage /> },
      { path: "members", element: <MembersPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];
