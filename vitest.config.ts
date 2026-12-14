import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // Next's bundler swaps this for an empty module in server contexts;
      // plain Node (Vitest) needs the same substitution, or the unconditional
      // throw in server-only's real index.js fires on import.
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    environment: "node",
  },
});
