import path from "node:path";
import { defineConfig } from "@rsbuild/core";
import { pluginReact } from "@rsbuild/plugin-react";

const root = import.meta.dirname;

/**
 * Product host (React). Engines resolve as normal workspace/npm packages
 * (`@molcrafts/molvis-stage`, `@molcrafts/molvis-sketch`, … → package exports
 * → dist). Root `npm run dev:page` starts engine watches first (ordered
 * core → stage+sketch → the sketch link → page). The sketch link
 * (`@molcrafts/molvis-sketch-viewer/link`) is watched as a service on the
 * engine watches — never a one-shot build, which would rebuild sketch beside
 * its own watch. The stage CDN viewer (`molvis-stage-viewer`) is not on
 * this graph.
 * One-shot `build:page` runs `build:engines` (plugin + sketch; plugin
 * pulls the stage library, not a viewer package).
 *
 * ``MOLVIS_PYTHON_DEV=1`` writes the bundle into the Python package tree.
 *
 * Workers need no config here: stage spawns them via the static
 * `new Worker(new URL("./worker.js", import.meta.url))` form, which rspack
 * folds into this build as worker chunks (trajectory + compute).
 * @see https://rsbuild.rs/guide/basic/web-workers
 */
const pythonDev = process.env.MOLVIS_PYTHON_DEV === "1";
const distRoot = pythonDev
  ? path.join("..", "python", "src", "molvis", "dist")
  : "dist";
/** Host path prefix, e.g. `/molvis/` or `/nightly/molvis/`. Empty → auto. */
const assetBase = (process.env.MOLVIS_ASSET_BASE ?? "").trim();

export default defineConfig({
  server: {
    // No port/host: Rsbuild defaults (auto free port when 3000 is taken).
    // COOP/COEP: required for SharedArrayBuffer / pyodide kernel; drop these
    // and in-browser Python falls back to a broken comlink path.
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  plugins: [pluginReact()],
  html: {
    template: "./public/index.html",
    tags: assetBase
      ? [
          {
            tag: "script",
            head: true,
            append: false,
            children: `window.__MOLVIS_ASSET_BASE__=${JSON.stringify(
              assetBase.endsWith("/") ? assetBase : `${assetBase}/`,
            )};`,
          },
        ]
      : [],
  },
  output: {
    // `auto` derives the runtime public path from each chunk's
    // `import.meta.url`. It resolves `wasm/` relative to the entry (`js/` →
    // `../wasm/`) and to module workers (`js/async/` → `../../wasm/`), so a
    // document-relative prefix is not needed and sub-path hosting (e.g.
    // app.molcrafts.org/molvis/) keeps working. Jupyter / vscode-webview
    // hosts still override via `page/src/public-path.ts`
    // (`__MOLVIS_ASSET_BASE__`).
    assetPrefix: "auto",
    // Native ESM output (stable since Rsbuild 1.6 for web): entry + chunks
    // are real ES modules (`<script type="module">`), async chunks load via
    // dynamic `import()`, and module workers get `import`-based chunk
    // loading — no legacy importScripts anywhere. The Python notebook
    // loader injects these scripts with `type="module"` (scene.py).
    module: true,
    // The theme that every host document shares.
    copy: [{ from: "../core/src/document.css", to: "document.css" }],
    distPath: {
      root: distRoot,
      js: "js",
      jsAsync: "js/async",
      css: "css",
      cssAsync: "css/async",
      wasm: "wasm",
      image: "image",
      font: "font",
      media: "media",
      svg: "svg",
      assets: "assets",
    },
    cleanDistPath: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(root, "./src"),
    },
  },
  performance: {
    chunkSplit: {
      strategy: "custom",
      splitChunks: {
        chunks: "all",
        cacheGroups: {
          // One copy of the WASM glue for the main thread + both workers.
          molrs: {
            test: /[\\/]node_modules[\\/]@molcrafts[\\/]molrs[\\/]/,
            name: "lib-molrs",
            chunks: "all",
            priority: 30,
            enforce: true,
          },
          molvisBridge: {
            test: /[\\/]core[\\/]dist[\\/](molrs|elements|opfs)\.js$/,
            name: "lib-molvis-bridge",
            chunks: "all",
            priority: 28,
            enforce: true,
          },
          babylonjs: {
            // Babylon `import()`s every shader/loader as its own module.
            // `chunks: "all"` folds those ~100 0.2–2 KB files back into
            // the one engine chunk instead of emitting them as async shreds.
            test: /[\\/]node_modules[\\/]@babylonjs[\\/](?!serializers)/,
            name: "lib-babylonjs",
            chunks: "all",
            priority: 20,
            enforce: true,
          },
          react: {
            test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            name: "lib-react",
            chunks: "initial",
            priority: 15,
          },
          vendors: {
            test: /[\\/]node_modules[\\/]/,
            name: "lib-vendors",
            chunks: "initial",
            priority: 10,
            minSize: 20000,
          },
        },
      },
    },
  },
  tools: {
    rspack(config) {
      config.experiments = {
        ...config.experiments,
        asyncWebAssembly: true,
      };
      // Unbundled stage dist uses `function f(){} export { f }`.
      config.module = {
        ...config.module,
        parser: {
          ...(config.module?.parser ?? {}),
          javascript: {
            ...(config.module?.parser?.javascript ?? {}),
            exportsPresence: "warn",
          },
        },
        rules: [
          ...(config.module?.rules ?? []),
          {
            resourceQuery: /raw/,
            type: "asset/source",
          },
        ],
      };
    },
  },
});
