import { createRequire } from "node:module";
import { defineConfig, type LibConfig } from "@rslib/core";
import { rspack } from "@rspack/core";
import { nativeIconAssets } from "../rslib.native-icons";

/**
 * `@molcrafts/molvis-stage-viewer` — custom elements, not the 3D engine.
 *
 * Two outputs, one package:
 *   1. Unbundled `./element` for bundlers that already import the engine.
 *   2. Bundled `dist/main.js` CDN that registers the tags (script tag / docs).
 *
 * Page / plugin / vsc-ext never build this package. The engine stays in
 * `@molcrafts/molvis-stage`. molrs is reached only via that engine.
 */
const ENGINE_EXTERNALS = [
  "@babylonjs/core",
  "@babylonjs/gui",
  "@babylonjs/materials",
  "@molcrafts/molvis-stage",
  "@molcrafts/molvis-stage/io",
  "@molcrafts/molvis-core",
  "@molcrafts/molvis-core/molrs",
] as const;

const BABYLON_BANNED = [
  "@babylonjs/inspector",
  "@babylonjs/gui-editor",
  "@babylonjs/loaders",
] as const;

const watching = process.argv.includes("--watch");

const require = createRequire(import.meta.url);

/**
 * One self-contained worker file at the dist path stage's spawn module names
 * (`new URL("./compute/worker.js", import.meta.url)` from the bundle chunks
 * in `dist/`). rslib leaves that expression unfolded, so without these the
 * CDN bundle's trajectory and compute workers 404. One lib item each, so the
 * two never share chunks with each other or with the page graph.
 */
function workerLib(entryName: string, specifier: string): LibConfig {
  return {
    format: "esm",
    bundle: true,
    autoExtension: false,
    dts: false,
    source: {
      entry: { [entryName]: require.resolve(specifier) },
      define: { "process.env.NODE_ENV": '"production"' },
    },
    output: {
      autoExternal: false,
      target: "web",
      filename: { js: "[name].js" },
      cleanDistPath: false,
      externals: [],
    },
    tools: {
      rspack(config) {
        config.optimization = {
          ...config.optimization,
          splitChunks: false,
          runtimeChunk: false,
        };
        config.experiments = { ...config.experiments, asyncWebAssembly: true };
        config.performance = { hints: false };
      },
    },
  };
}

export default defineConfig({
  lib: [
    {
      format: "esm",
      bundle: false,
      dts: !watching,
      source: {
        entry: {
          element: "./src/element.ts",
          gallery_camera: "./src/gallery_camera.ts",
          shared_engine: "./src/shared_engine.ts",
          viewer_source: "./src/viewer_source.ts",
          web_component_runtime: "./src/web_component_runtime.ts",
        },
        tsconfigPath: "./tsconfig.json",
      },
      output: {
        target: "web",
        cleanDistPath: !watching,
        externals: [...ENGINE_EXTERNALS, ...BABYLON_BANNED],
      },
    },
    {
      format: "esm",
      bundle: true,
      plugins: [nativeIconAssets],
      dts: false,
      source: {
        entry: { main: "./src/element_entry.ts" },
        tsconfigPath: "./tsconfig.json",
      },
      output: {
        autoExternal: false,
        target: "web",
        cleanDistPath: false,
      },
      tools: {
        // The workers are the self-contained files of `workerLib` below.
        // Bundled here they would import the page's chunks, custom elements
        // included, and die on `HTMLElement`: the spawn module keeps its URLs.
        bundlerChain(chain) {
          chain.module
            .rule("worker-spawner")
            .test(/[\\/]stage[\\/]dist[\\/]worker_spawner\.js$/)
            .parser({ worker: false, url: false, importMeta: false });
        },
        rspack(config) {
          config.experiments = {
            ...config.experiments,
            asyncWebAssembly: true,
          };
          config.output = {
            ...config.output,
            publicPath: "auto",
            filename: (pathData) =>
              pathData.chunk?.name === "main" ? "[name].js" : "1~[name].js",
            chunkFilename: "1~[name].js",
            workerChunkLoading: "import",
          };
          config.optimization = {
            ...config.optimization,
            chunkIds: "named",
            splitChunks: {
              chunks: "all",
              cacheGroups: {
                molrs: {
                  test: /[\\/]node_modules[\\/]@molcrafts[\\/]molrs[\\/]/,
                  name: "lib-molrs",
                  priority: 30,
                  enforce: true,
                },
                babylonjs: {
                  test: /[\\/]node_modules[\\/]@babylonjs[\\/](?!serializers)/,
                  name: "lib-babylonjs",
                  priority: 20,
                  enforce: true,
                },
              },
            },
          };
          const ban = BABYLON_BANNED.map((name) =>
            name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          ).join("|");
          const unusedMaterials =
            /[\\/]@babylonjs[\\/]core[\\/](?:Shaders|Materials|Meshes)[\\/](?:water|lava|fur|sky|terrain|triPlanar|cell|fire|fluent|gaussianSplatting|mixMaterial|gradient)/i;
          config.plugins = [
            ...(config.plugins ?? []),
            new rspack.IgnorePlugin({
              resourceRegExp: new RegExp(ban),
            }),
            new rspack.IgnorePlugin({
              resourceRegExp: unusedMaterials,
            }),
          ];
        },
      },
    },
    workerLib("compute/worker", "@molcrafts/molvis-stage/compute-worker"),
    workerLib(
      "transport/trajectory_worker/worker",
      "@molcrafts/molvis-stage/trajectory-worker",
    ),
  ],
});
