import { defineConfig } from "vite";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  build: { outDir: "../dist/web", emptyOutDir: true },
  // `npx vite web` while `hive board --no-open` runs gives hot reload against real tickets.
  server: { proxy: { "/api": { target: "http://127.0.0.1:4680", changeOrigin: true } } },
});
