/**
 * Host modules every page plugin must externalize at build time.
 *
 * The host installs each one on {@link PLUGIN_HOST_GLOBAL}, keyed by its
 * specifier, before it imports a plugin; {@link pluginExternals} makes the
 * plugin bundle read them from there. Both directions fail:
 * - externalized but not installed → the bundle reads `undefined`
 * - installed but not externalized → second copy of react/molrs/WASM
 *
 * The host's install map is checked against this list at compile time
 * (`page/src/plugins/host_shared.ts`), so drift is a type error, not a
 * runtime surprise.
 *
 * Import via `@molcrafts/molvis/plugin` (or `@molcrafts/molvis-plugin`).
 */
export const PLUGIN_HOST_MODULE_IDS = [
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "@molcrafts/molvis-core/molrs",
  "@molcrafts/molvis-core/keys",
  "@molcrafts/molvis-core/elements",
  "@molcrafts/molplot",
  "@molcrafts/molvis-stage",
  "@molcrafts/molvis-plugin",
  "@fluentui/react-components",
  // The glTF (Graphics Language Transmission Format) exporter is its own
  // specifier, not part of the stage barrel: it drags @babylonjs/serializers
  // in, so the viewer graph must not reach it. The host injects this id
  // lazily (same bucket as molplot and the stage barrel).
  "@molcrafts/molvis-stage/export-gltf",
] as const;

export type PluginHostModuleId = (typeof PLUGIN_HOST_MODULE_IDS)[number];

/** Where the host installs its shared modules, keyed by specifier. */
export const PLUGIN_HOST_GLOBAL = "__MOLVIS_PLUGIN_HOST_MODULES__";

/**
 * rspack/rsbuild `externals` map: each host specifier becomes a `var`
 * external reading {@link PLUGIN_HOST_GLOBAL}. The type prefix overrides any
 * `externalsType`, so the bundle carries no bare host import and the host
 * imports it unchanged.
 *
 * A plugin is one ES module (`performance.chunkSplit.strategy:
 * "all-in-one"`): the host imports the fetched file as a blob, where a
 * relative chunk import has nothing to resolve against.
 */
export const pluginExternals: Record<PluginHostModuleId, string> =
  Object.fromEntries(
    PLUGIN_HOST_MODULE_IDS.map((id) => [
      id,
      `var globalThis.${PLUGIN_HOST_GLOBAL}[${JSON.stringify(id)}]`,
    ]),
  ) as Record<PluginHostModuleId, string>;
