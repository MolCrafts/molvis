import { readFileSync } from "node:fs";
import { defineConfig } from "@rslib/core";
import { inlineIconRequest, relativeNewUrls } from "../rslib.inline-icons";

/**
 * Unbundled library build for `@molcrafts/molvis-core`.
 * molrs is external so hosts share one WASM graph.
 *
 * Watch must not wipe `dist/` — dependents resolve package exports to dist,
 * and a clean mid-rebuild races stage/sketch/page (Module not found).
 */
const logo = readFileSync(
  new URL("../.github/assets/molvis-logo.svg", import.meta.url),
  "utf8",
);

export default defineConfig({
  tools: { bundlerChain: relativeNewUrls },
  source: {
    define: {
      MOLVIS_PRODUCT_MARK_URL: JSON.stringify(
        `data:image/svg+xml,${encodeURIComponent(logo)}`,
      ),
    },
  },
  lib: [
    {
      format: "esm",
      bundle: false,
      dts: true,
      source: {
        entry: { index: "./src/**" },
      },
      output: {
        // Never empty dist. `stage` and `page` resolve `@molcrafts/molvis-core`
        // subpaths straight into it, and a build that wipes dist first opens a
        // window where those resolve to nothing — which rspack then *caches*,
        // so every later build fails with "Can't resolve" until the cache is
        // deleted by hand. The entry map is one file per module, so stale
        // output only appears if a source module is deleted.
        cleanDistPath: false,
        target: "web",
        externals: ["@molcrafts/molwasm", inlineIconRequest],
      },
    },
  ],
});
