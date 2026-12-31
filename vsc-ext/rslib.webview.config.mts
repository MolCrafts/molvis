import path from "node:path";
import { defineConfig } from "@rslib/core";
import { relativeNewUrls } from "../rslib.inline-icons";
import { nativeIconAssets } from "../rslib.native-icons";

/**
 * VS Code webview — main-thread bundle
 * =====================================
 *
 * Entries:
 *   - `webview/index`    — Stage editor tab + Quick View (stage only)
 *   - `sketch/index`     — Sketch editor tab + Sketch Quick View
 *
 * The trajectory worker is a **separate** build
 * (`rslib.webview.worker.config.mts`) so it never shares a module graph
 * with this file. See that file + package.json `build:webview` for the
 * two-step pipeline.
 *
 * ## Hard rules
 *
 * 1. **One webpack runtime** (`chunks/runtime.js`) for every main-thread
 *    chunk. Dual runtimes previously caused
 *    `chunkId === owner ? value : null` exports and
 *    `f[e] is not a function` / `Object.values(undefined)` /
 *    `X is not iterable` failures at module init.
 *
 * 2. **One sync shared chunk** (`chunks/shared`) for engines + core +
 *    node_modules used by webview entries. **Never** pull `page/src`
 *    (page depends on sketch/stage; hosts must not reverse that).
 *
 * 3. **Async-only heavies** — plotly / babylon-serializers.
 *
 * 4. **No worker extraction** (`worker: false`). Main loads
 *    `chunks/worker.js` via a runtime-relative URL (see
 *    `src/webview/worker_spawner.ts`, aliased over the stage
 *    `@molcrafts/molvis-stage/worker-spawner` subpath below).
 *
 * ## Output (after both builds)
 *
 * ```
 * out/
 *   webview/index.js  sketch/index.js
 *   chunks/runtime.js chunks/shared.js chunks/styles.css
 *   chunks/worker.js                  ← from worker config
 *   chunks/babylon-serializers.js
 *   static/wasm/*.module.wasm
 * ```
 *
 * Stage / Quick View must not statically import `page/src` (React product).
 */

const sharedDefine = {
  "process.env.NODE_ENV": '"production"',
};

// Engines resolve via package exports → dist (workspace symlink realpath
// still lands under monorepo package dirs — match dist only, never src).
const sharedModulesPattern =
  /[\\/](node_modules|core[\\/]dist|stage[\\/]dist|sketch[\\/]dist)[\\/]/;

export default defineConfig({
  lib: [
    {
      format: "esm",
      bundle: true,
      autoExtension: false,
      source: {
        entry: {
          "webview/index": "./src/webview/index.ts",
          "sketch/index": "./src/sketch/index.ts",
        },
        define: sharedDefine,
      },
      output: {
        autoExternal: false,
        target: "web",
        distPath: { root: "out" },
        copy: [{ from: "../page/public/document.css", to: "document.css" }],
        filename: { js: "[name].js", css: "[name].css" },
        chunkFilename: {
          js: "chunks/[name].js",
          css: "chunks/[name].css",
        },
        sourceMap: { js: false },
        cleanDistPath: false,
        externals: [],
        minify: true,
      },
    },
  ],

  // No React in webview entries (Stage/QV = stage; Sketch = sketch package).
  plugins: [nativeIconAssets],

  tools: {
    bundlerChain: relativeNewUrls,
    rspack(config) {
      config.node = {
        ...(config.node || {}),
        __dirname: "mock",
      };
      config.module = {
        ...(config.module || {}),
        parser: {
          ...(config.module?.parser || {}),
          javascript: {
            ...(config.module?.parser?.javascript || {}),
            // Worker is a separate rslib config — keep it out of this graph.
            worker: false,
            // Unbundled stage dist uses `function f(){} export { f }`.
            exportsPresence: "warn",
          },
        },
        rules: [
          ...(config.module?.rules || []),
          { resourceQuery: /raw/, type: "asset/source" },
        ],
      };
      config.resolve = {
        ...(config.resolve || {}),
        alias: {
          ...(config.resolve?.alias || {}),
          // Exact-match swap of stage's spawn seam for the webview graph:
          // the isolated chunks/worker.js + chunks/compute-worker.js load
          // via the vsc-ext blob bootstrap instead of in-graph literal
          // `new Worker(new URL(...))` folding.
          "@molcrafts/molvis-stage/worker-spawner$": path.resolve(
            import.meta.dirname,
            "./src/webview/worker_spawner.ts",
          ),
        },
        fallback: {
          ...(config.resolve?.fallback || {}),
          vm: false,
          fs: false,
          path: false,
        },
      };
      config.ignoreWarnings = [
        ...(config.ignoreWarnings || []),
        /Critical dependency/,
        /__dirname/,
        /Can't resolve 'vm'/,
        /Can't resolve 'fs'/,
      ];

      config.optimization = {
        ...config.optimization,
        minimize: true,
        usedExports: true,
        sideEffects: true,
        providedExports: true,
        innerGraph: true,
        concatenateModules: true,
        runtimeChunk: {
          name: "chunks/runtime",
        },
        splitChunks: {
          chunks: "all",
          cacheGroups: {
            plotly: {
              name: "chunks/plotly",
              test: /[\\/]node_modules[\\/]plotly\.js-dist-min[\\/]/,
              priority: 50,
              enforce: true,
              chunks: "async",
            },
            babylonSerializers: {
              name: "chunks/babylon-serializers",
              test: /[\\/]node_modules[\\/]@babylonjs[\\/]serializers[\\/]/,
              priority: 55,
              enforce: true,
              chunks: "async",
            },
            styles: {
              name: "chunks/styles",
              type: "css/mini-extract",
              priority: 100,
              enforce: true,
              chunks: "initial",
            },
            shared: {
              name: "chunks/shared",
              test: sharedModulesPattern,
              priority: 20,
              enforce: true,
              chunks: "all",
              minSize: 0,
            },
          },
        },
      };

      config.experiments = {
        ...config.experiments,
        asyncWebAssembly: true,
      };
      config.performance = {
        hints: false,
        maxAssetSize: 15 * 1024 * 1024,
        maxEntrypointSize: 15 * 1024 * 1024,
      };
    },
  },
});
