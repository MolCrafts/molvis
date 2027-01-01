import { getPluginHostModules, type PluginHostModules } from "./host_shared";
import type { MolvisPluginModule, PluginManifest } from "./types";

let importMapReady = false;
let pluginHostModules: PluginHostModules | undefined;
/**
 * Bare host specifier → blob URL. These are process-wide singletons shared by
 * every plugin, created once, and are deliberately never revoked.
 */
const moduleBlobUrls = new Map<string, string>();
/** Absolute source URL → rewritten blob URL (supports multi-chunk graphs). */
const rewrittenModuleBlobs = new Map<string, string>();
/** Pending imports are tracked across parallel branches of the same graph. */
const rewriteInFlight = new Map<
  string,
  { promise: Promise<string>; imports: Map<string, string> }
>();
/**
 * Entry URL → every chunk URL its graph pulled in, so unload can revoke them.
 *
 * Without this the rewritten blobs lived forever: each reload leaked a full
 * copy of the plugin's chunks, and the stale cache entry meant "Reload" also
 * re-imported the *old* source instead of re-fetching.
 */
const graphChunks = new Map<string, Set<string>>();

function buildModuleBlob(
  spec: string,
  exports: Record<string, unknown>,
): string {
  const existing = moduleBlobUrls.get(spec);
  if (existing) return existing;

  const hostKey = `__MOLVIS_PLUGIN_HOST_MODULES__`;
  const g = globalThis as typeof globalThis & {
    [key: string]: Record<string, Record<string, unknown>>;
  };
  if (!g[hostKey]) g[hostKey] = {};
  g[hostKey][spec] = exports as Record<string, unknown>;

  const lines: string[] = [
    `const mod = globalThis[${JSON.stringify(hostKey)}][${JSON.stringify(spec)}];`,
  ];

  const keys = Object.keys(exports).filter(
    (k) => k !== "default" && k !== "__esModule",
  );
  if ("default" in exports) {
    lines.push(`export default mod.default ?? mod;`);
  } else {
    lines.push(`export default mod;`);
  }
  for (const key of keys) {
    if (!/^[A-Za-z_$][\w$]*$/.test(key)) continue;
    lines.push(`export const ${key} = mod[${JSON.stringify(key)}];`);
  }

  const blob = new Blob([lines.join("\n")], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  moduleBlobUrls.set(spec, url);
  return url;
}

export async function ensurePluginHostModules(): Promise<PluginHostModules> {
  if (!pluginHostModules) {
    pluginHostModules = await getPluginHostModules();
  }
  const modules = pluginHostModules;
  if (importMapReady) return modules;
  for (const [spec, mod] of Object.entries(modules)) {
    buildModuleBlob(spec, mod as unknown as Record<string, unknown>);
  }
  importMapReady = true;
  return modules;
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
  return m;
}

// Consume comments and quoted tokens before looking for import syntax. Keep
// offsets inside the quotes so rewriting preserves the original delimiters,
// whitespace and bundler comments.
function moduleSpecifiers(source: string) {
  const tokens =
    /\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|\S/g;
  const specs: { start: number; spec: string }[] = [];
  let previous = "";
  let expectSpecifier = false;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith("//") || token.startsWith("/*")) continue;
    if (expectSpecifier && (token[0] === '"' || token[0] === "'")) {
      specs.push({ start: match.index + 1, spec: token.slice(1, -1) });
    }
    expectSpecifier =
      (previous !== "." && (token === "import" || token === "from")) ||
      (expectSpecifier && previous === "import" && token === "(");
    previous = token;
  }
  return specs;
}

// A sibling may already be waiting on this chunk. Follow pending imports
// before awaiting them, even if the two loads began on separate branches.
function checkImportCycle(url: string, imports: Iterable<string>): void {
  const seen = new Set<string>();
  const path: string[] = [];
  function visit(child: string): void {
    if (child === url) {
      const cycle = [...path, child, path[0] ?? child];
      throw new Error(`Plugin import cycle: ${cycle.join(" -> ")}`);
    }
    const pending = rewriteInFlight.get(child);
    if (!pending || seen.has(child)) return;
    seen.add(child);
    path.push(child);
    for (const next of pending.imports.values()) visit(next);
    path.pop();
  }
  for (const child of imports) visit(child);
}

/**
 * Fetch a module graph starting at `url`, rewrite bare host imports to
 * shared blobs, and rewrite relative imports to recursively rewritten
 * chunk blobs. Returns a blob: URL ready for `import()`.
 */
export async function rewriteModuleGraph(
  url: string,
  /** Entry that owns this graph; chunks are revoked together with it. */
  owner: string = new URL(url).href,
): Promise<string> {
  const absolute = new URL(url).href;
  let owned = graphChunks.get(owner);
  if (!owned) {
    owned = new Set();
    graphChunks.set(owner, owned);
  }
  owned.add(absolute);

  const cached = rewrittenModuleBlobs.get(absolute);
  if (cached) return cached;

  const inflight = rewriteInFlight.get(absolute);
  if (inflight) return inflight.promise;

  const imports = new Map<string, string>();
  const promise = (async () => {
    const source = await fetchText(absolute);
    await ensurePluginHostModules();
    const specs = moduleSpecifiers(source);
    for (const { spec } of specs) {
      if (spec.startsWith(".")) {
        imports.set(spec, new URL(spec, absolute).href);
      }
    }
    checkImportCycle(absolute, imports.values());

    const relToBlob = new Map<string, string>();
    await Promise.all(
      [...imports].map(async ([rel, childAbs]) => {
        const childBlob = await rewriteModuleGraph(childAbs, owner);
        relToBlob.set(rel, childBlob);
      }),
    );

    // Pin the network entry URL for co-located assets (workers, .whl, all.json).
    // rspack often freezes `import.meta.url` to a build-time file: path inside
    // the plugin bundle, and blob modules would make it a blob: URL — both
    // break Release/local flat assets next to plugin.js.
    const parts = [
      `globalThis.__MOLVIS_PLUGIN_ENTRY__=${JSON.stringify(absolute)};\n`,
    ];
    let cursor = 0;
    for (const { start, spec } of specs) {
      const url = relToBlob.get(spec) ?? moduleBlobUrls.get(spec);
      if (!url) continue;
      parts.push(source.slice(cursor, start), url);
      cursor = start + spec.length;
    }
    parts.push(source.slice(cursor));

    const blob = new Blob(parts, { type: "text/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    rewrittenModuleBlobs.set(absolute, blobUrl);
    return blobUrl;
  })();

  rewriteInFlight.set(absolute, { promise, imports });
  try {
    return await promise;
  } finally {
    rewriteInFlight.delete(absolute);
  }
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

/**
 * Revoke every blob created for `entryUrl`'s module graph and drop it from
 * the rewrite cache, so the next load re-fetches the plugin's current source.
 *
 * Host singleton blobs (`moduleBlobUrls`) are intentionally left alone —
 * other plugins still import them.
 */
export function releasePluginModuleGraph(entryUrl: string): void {
  const owned = graphChunks.get(new URL(entryUrl).href);
  if (!owned) return;
  for (const chunk of owned) {
    const blobUrl = rewrittenModuleBlobs.get(chunk);
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    rewrittenModuleBlobs.delete(chunk);
  }
  graphChunks.delete(new URL(entryUrl).href);
}

/**
 * Load a plugin ESM entry (and any relative chunk graph it imports).
 * Bare imports of react / molvis-stage / molvis-core/molrs resolve to host singletons.
 */
export async function loadPluginModule(
  entryUrl: string,
): Promise<MolvisPluginModule> {
  await ensurePluginHostModules();
  const absolute = new URL(entryUrl).href;
  const blobUrl = await rewriteModuleGraph(entryUrl);
  const g = globalThis as { __MOLVIS_PLUGIN_ENTRY__?: string };
  const prevEntry = g.__MOLVIS_PLUGIN_ENTRY__;
  // Visible while the module body runs (capture PLUGIN_ENTRY_AT_LOAD).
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
    throw err instanceof Error
      ? err
      : new Error(`Failed to import plugin: ${String(err)}`);
  } finally {
    g.__MOLVIS_PLUGIN_ENTRY__ = prevEntry;
  }
}
