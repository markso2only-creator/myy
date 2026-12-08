import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const commit = process.env.PRISM_COMMIT || "unknown";
const run = process.env.PRISM_RUN || "local";
const info = { version, commit, run, buildId: `${version}+${commit.slice(0, 12)}.${run}` };

export default defineConfig({
  plugins: [
    react(),
    {
      name: "prism-build-info",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "build-info.json", source: JSON.stringify(info) });
      },
    },
  ],
  define: { __BUILD_INFO__: JSON.stringify(info) },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "chrome105", minify: false }, // временно: читаемые имена в ошибках
});
