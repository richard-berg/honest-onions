import { Navigate, type RouteObject } from "react-router";
import { CookPage } from "./pages/cook.tsx";
import { GroceryPage } from "./pages/grocery.tsx";
import { ImportPage } from "./pages/import.tsx";
import { LibraryPage } from "./pages/library.tsx";
import { MembersPage } from "./pages/members.tsx";
import { NotFoundPage } from "./pages/not-found.tsx";
import { RecipePage } from "./pages/recipe.tsx";
import { Layout } from "./ui/layout.tsx";

/** Every screen, inside the shell's layout. */
export const routes: RouteObject[] = [
  {
    path: "/",
    element: <Layout />,
    children: [
      { index: true, element: <Navigate to="/library" replace /> },
      { path: "library", element: <LibraryPage /> },
      { path: "recipes/:recipeId", element: <RecipePage /> },
      { path: "cooks/:cookId", element: <CookPage /> },
      { path: "grocery", element: <GroceryPage /> },
      { path: "import", element: <ImportPage /> },
      { path: "members", element: <MembersPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];
