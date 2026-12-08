import { minVersion, satisfies, validRange } from "semver";
import { installPluginHostModules } from "./host_shared";
import type { MolvisPluginModule, PluginManifest } from "./types";

/**
 * Entry URL → the blob URL its source was imported from. A plugin is one ES
 * module built with `pluginExternals` (host modules read from a global, no
 * relative chunks), so the fetched file is imported unchanged.
 */
const entryBlobs = new Map<string, string>();

/**
 * The plugin interface line of a version: `0.4` for any 0.4.x, `1` for any
 * 1.x. Plugins built against one line do not load on another: before 1.0 a
 * minor release may change the interface (0.4 moved host modules onto a
 * global and dropped the SDK's own controls).
 */
export function interfaceLine(version: string): string {
  const [major, minor] = version.split(".");
  return major === "0" ? `0.${minor}` : (major ?? version);
}

/**
 * Refuse a plugin whose manifest `molvis` range does not include the host
 * version, that states no valid range, or whose range starts on another
 * interface line (`>=0.2.0` admits 0.4 but was built for the 0.2 interface).
 */
export function checkHostCompatibility(
  manifest: PluginManifest,
  hostVersion: string,
): void {
  const range = manifest.molvis;
  if (typeof range !== "string" || !range.trim()) {
    throw new Error(
      `Plugin ${manifest.id} manifest must state the molvis versions it supports as 'molvis' (a semver range)`,
    );
  }
  if (validRange(range) === null) {
    throw new Error(
      `Plugin ${manifest.id} manifest 'molvis' is not a valid semver range: '${range}'`,
    );
  }
  if (!satisfies(hostVersion, range, { includePrerelease: true })) {
    throw new Error(
      `Plugin ${manifest.id} requires molvis ${range}; this host is ${hostVersion}`,
    );
  }
  const built = interfaceLine(minVersion(range)?.version ?? "0.0.0");
  const host = interfaceLine(hostVersion);
  if (built !== host) {
    throw new Error(
      `Plugin ${manifest.id} was built for the molvis ${built} plugin interface (range ${range}); ` +
        `this host is ${hostVersion}, interface ${host}. ` +
        `Rebuild it against @molcrafts/molvis-plugin ${host} and state 'molvis': '^${host}.0'`,
    );
  }
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return res.text();
}

export async function fetchPluginManifest(
  manifestUrl: string,
): Promise<PluginManifest> {
  const text = await fetchText(manifestUrl);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Invalid plugin manifest JSON at ${manifestUrl}`);
  }
  const m = json as PluginManifest;
  if (!m || typeof m !== "object") {
    throw new Error("Plugin manifest must be an object");
  }
  if (typeof m.id !== "string" || !m.id) {
    throw new Error("Plugin manifest missing string 'id'");
  }
  if (typeof m.entry !== "string" || !m.entry) {
    throw new Error("Plugin manifest missing string 'entry'");
  }
  if (typeof m.name !== "string") m.name = m.id;
  if (typeof m.version !== "string") m.version = "0.0.0";
  const host = await installPluginHostModules();
  checkHostCompatibility(m, host["@molcrafts/molvis-stage"].MOLVIS_VERSION);
  return m;
}

function coercePluginModule(
  mod: {
    default?: MolvisPluginModule | (new () => MolvisPluginModule);
  } & Partial<MolvisPluginModule>,
): MolvisPluginModule {
  const exported = mod.default ?? mod;
  if (typeof exported === "function") {
    // Class export (`new`-able) or plain factory (`export default () => ({…})`).
    // Arrow functions cannot be constructed, so try the call form as well
    // rather than surfacing a bare "X is not a constructor".
    const callable = exported as unknown as {
      (): unknown;
      new (): unknown;
    };
    let produced: unknown;
    try {
      produced = new callable();
    } catch {
      produced = callable();
    }
    return coercePluginModule(
      produced as Parameters<typeof coercePluginModule>[0],
    );
  }
  if (
    exported &&
    typeof exported === "object" &&
    typeof (exported as MolvisPluginModule).activate === "function" &&
    typeof (exported as MolvisPluginModule).id === "string"
  ) {
    return exported as MolvisPluginModule;
  }
  throw new Error(
    "Plugin module must default-export an object/class with id + activate()",
  );
}

/** Revoke the blob `entryUrl` was imported from. */
export function releasePluginModule(entryUrl: string): void {
  const absolute = new URL(entryUrl).href;
  const blobUrl = entryBlobs.get(absolute);
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  entryBlobs.delete(absolute);
}

/**
 * Fetch a plugin's ES module entry and import it. Host modules are
 * installed first, where the plugin's externals read them.
 */
export async function loadPluginModule(
  entryUrl: string,
): Promise<MolvisPluginModule> {
  await installPluginHostModules();
  const absolute = new URL(entryUrl).href;
  const source = await fetchText(absolute);
  releasePluginModule(absolute);
  const blobUrl = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  entryBlobs.set(absolute, blobUrl);
  const g = globalThis as { __MOLVIS_PLUGIN_ENTRY__?: string };
  const prevEntry = g.__MOLVIS_PLUGIN_ENTRY__;
  // The entry's network URL, for a module body that locates co-located
  // assets (workers, wheels): `import.meta.url` is the blob's.
  g.__MOLVIS_PLUGIN_ENTRY__ = absolute;
  try {
    const mod = (await import(
      /* webpackIgnore: true */
      blobUrl
    )) as {
      default?: MolvisPluginModule | (new () => MolvisPluginModule);
    } & Partial<MolvisPluginModule>;
    return coercePluginModule(mod);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to import plugin ${absolute}: ${message}. A plugin entry is one ES module built with pluginExternals from @molcrafts/molvis-plugin: no bare host imports and no relative chunks.`,
      { cause: err },
    );
  } finally {
    g.__MOLVIS_PLUGIN_ENTRY__ = prevEntry;
  }
}
