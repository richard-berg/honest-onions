import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { createApiClient } from "./api/client.ts";
import { App } from "./app.tsx";
import { routes } from "./routes.tsx";
import "./styles.css";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");
createRoot(root).render(
  <StrictMode>
    <App api={createApiClient()} router={createBrowserRouter(routes)} />
  </StrictMode>,
);
