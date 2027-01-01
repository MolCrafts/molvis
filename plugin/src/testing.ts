/**
 * Test double for {@link PluginAPI}.
 *
 * Plugin tests used to hand-write a partial `PluginAPI` literal, which only
 * compiled because each repo's contract copy had been trimmed to whatever
 * that test happened to implement. Building the double from the real
 * contract means a new domain shows up as a compile error in one place here
 * rather than silently passing everywhere.
 */

import { namespacePluginId } from "@molcrafts/molvis-stage/plugin-id";
import type { PluginAPI, PluginStorage } from "./contract";

/** In-memory {@link PluginStorage}, so tests can assert on persistence. */
export function mapStorage(backing = new Map<string, string>()): PluginStorage {
  return {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      backing.set(key, value);
    },
    removeItem: (key) => {
      backing.delete(key);
    },
  };
}

/**
 * A complete no-op `PluginAPI`. Pass `overrides` to record the calls a test
 * cares about; every other domain stays a silent stub.
 *
 * `app` defaults to `null` cast to the engine type: no test in a plugin repo
 * can build a real `Molvis`, and the alternative — typing `app` loosely in
 * the contract — is what let `app: unknown` leak into a published surface.
 */
export function fakePluginAPI(overrides: Partial<PluginAPI> = {}): PluginAPI {
  return {
    app: null as unknown as PluginAPI["app"],
    pluginId: "com.example.test",
    log: { info() {}, warn() {}, error() {} },
    storage: mapStorage(),
    modifiers: { register() {} },
    modes: { register() {}, registerToolsPanel() {} },
    analysis: { register() {} },
    commands: { register() {} },
    dialogs: { register() {} },
    panels: { register() {} },
    overlays: { add() {}, registerType() {} },
    formats: { registerReader() {}, registerWriter() {} },
    representations: { register() {} },
    palettes: { registerElementPalette() {}, registerCategoricalTheme() {} },
    settings: { registerSection() {} },
    project: { register() {} },
    caches: { register() {} },
    rpc: { registerMethod() {} },
    ...overrides,
  };
}

type Services = Pick<PluginAPI, "app" | "pluginId" | "log" | "storage">;
type Domains = Required<Omit<PluginAPI, keyof Services>>;

type ContributionsByDomain = {
  [D in keyof Domains]: {
    [M in keyof Domains[D]]: {
      readonly domain: D;
      readonly method: M;
      readonly id: string;
      readonly args: Domains[D][M] extends (...args: infer A) => void
        ? Readonly<A>
        : never;
    };
  }[keyof Domains[D]];
};

/** One registration call with its namespaced id and recorded arguments. */
export type RecordedContribution = ContributionsByDomain[keyof Domains];

/** A test host for one plugin. Pass `api` to activate and inspect contributions in call order. */
export function recordingPluginAPI(services: Partial<Services> = {}) {
  const contributions: RecordedContribution[] = [];

  function record(call: RecordedContribution) {
    contributions.push({
      ...call,
      id: namespacePluginId(api.pluginId, call.id),
    });
  }

  // Require all domains here even if fakePluginAPI has a stub for a new one.
  const domains: Domains = {
    modifiers: {
      register(...args) {
        record({ domain: "modifiers", method: "register", id: args[0], args });
      },
    },
    modes: {
      register(...args) {
        record({ domain: "modes", method: "register", id: args[0], args });
      },
      registerToolsPanel(...args) {
        record({
          domain: "modes",
          method: "registerToolsPanel",
          id: args[1].id,
          args,
        });
      },
    },
    analysis: {
      register(spec) {
        // The page calls run() on a separate namespaced spec per registration.
        const id = namespacePluginId(api.pluginId, spec.id);
        contributions.push({
          domain: "analysis",
          method: "register",
          id,
          args: [{ ...spec, id }],
        });
      },
    },
    commands: {
      register(...args) {
        record({
          domain: "commands",
          method: "register",
          id: args[0],
          args: args as Parameters<PluginAPI["commands"]["register"]>,
        });
      },
    },
    dialogs: {
      register(...args) {
        record({ domain: "dialogs", method: "register", id: args[0].id, args });
      },
    },
    panels: {
      register(...args) {
        const { id, position } = args[0];
        if (position !== "bottom") {
          throw new Error(
            `Plugin panel position '${String(position)}' is not supported (v1: bottom only)`,
          );
        }
        record({ domain: "panels", method: "register", id, args });
      },
    },
    overlays: {
      add(...args) {
        record({ domain: "overlays", method: "add", id: args[0].id, args });
      },
      registerType(...args) {
        record({
          domain: "overlays",
          method: "registerType",
          id: args[0].type,
          args,
        });
      },
    },
    formats: {
      registerReader(...args) {
        record({
          domain: "formats",
          method: "registerReader",
          id: args[0].format,
          args,
        });
      },
      registerWriter(...args) {
        record({
          domain: "formats",
          method: "registerWriter",
          id: args[0],
          args,
        });
      },
    },
    representations: {
      register(...args) {
        record({
          domain: "representations",
          method: "register",
          id: args[0].id,
          args,
        });
      },
    },
    palettes: {
      registerElementPalette(...args) {
        record({
          domain: "palettes",
          method: "registerElementPalette",
          id: args[0].id,
          args,
        });
      },
      registerCategoricalTheme(...args) {
        record({
          domain: "palettes",
          method: "registerCategoricalTheme",
          id: args[0].id,
          args,
        });
      },
    },
    project: {
      register(...args) {
        record({ domain: "project", method: "register", id: args[0].id, args });
      },
    },
    settings: {
      registerSection(...args) {
        record({
          domain: "settings",
          method: "registerSection",
          id: args[0].id,
          args,
        });
      },
    },
    caches: {
      register(...args) {
        record({ domain: "caches", method: "register", id: args[0].id, args });
      },
    },
    rpc: {
      registerMethod(...args) {
        record({ domain: "rpc", method: "registerMethod", id: args[0], args });
      },
    },
  };
  const api = fakePluginAPI({ ...services, ...domains });

  const labels = {
    commands: "command",
    analysis: "analysis",
    rpc: "RPC method",
  };

  function lookup<D extends keyof typeof labels>(domain: D, name: string) {
    const id = namespacePluginId(api.pluginId, name);
    const entries = contributions.filter(
      (entry): entry is ContributionsByDomain[D] => entry.domain === domain,
    );
    // Registries replace earlier handlers with the same id.
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].id === id) return entries[i];
    }
    const prefix = namespacePluginId(api.pluginId, "");
    const known = new Set(
      entries.map(({ id }) =>
        id.startsWith(prefix) ? id.slice(prefix.length) : id,
      ),
    );
    throw new Error(
      `Unknown ${labels[domain]} '${name}'. Known: ${[...known].join(", ") || "(none)"}`,
    );
  }

  return {
    api,
    contributions: contributions as readonly RecordedContribution[],
    runCommand(name: string, args?: unknown) {
      const [, fn] = lookup("commands", name).args;
      return fn(api.app, args);
    },
    runAnalysis(name: string, params: Record<string, unknown> = {}) {
      const [spec] = lookup("analysis", name).args;
      return spec.run({ app: api.app, params });
    },
    callRpc(
      name: string,
      params: Record<string, unknown> = {},
      buffers: readonly DataView[] = [],
    ) {
      const [, handler] = lookup("rpc", name).args;
      return handler(params, { app: api.app, buffers });
    },
    disposeAll() {
      contributions.length = 0;
    },
  };
}
