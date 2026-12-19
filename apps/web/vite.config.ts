import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // In development the API runs on its own port; in production one origin serves both.
  server: { proxy: { "/api": "http://localhost:8080" } },
});
