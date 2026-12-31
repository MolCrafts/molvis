import type { Molvis } from "@molcrafts/molvis-stage";
import { extractMessage } from "@molcrafts/molvis-stage/io";
import { type CreatedPluginAPI, createPluginAPI } from "./api/create_api";
import { HOST_LOG_TAG } from "./constants";
import { registerBuiltinModifierPanels } from "./contributions/builtins";
import { type ContributionListener, Emitter } from "./contributions/emitter";
import {
  fetchPluginManifest,
  loadPluginModule,
  releasePluginModuleGraph,
} from "./loader";
import {
  canonicalizePluginSourceKey,
  resolvePluginEntryUrl,
  resolvePluginSource,
} from "./resolve";
import {
  loadPluginStore,
  removeInstallRecord,
  setInstallEnabled,
  upsertInstallRecord,
} from "./storage";
import type { MolvisPluginModule, PluginRuntimeState } from "./types";

interface ActivePlugin {
  state: PluginRuntimeState;
  activation?: Activation;
}

interface Activation {
  module?: MolvisPluginModule;
  created?: CreatedPluginAPI;
  /** Entry the module graph was loaded from; needed to free its blobs. */
  entryUrl?: string;
}

/**
 * Owns plugin install / load / activate lifecycle for one mounted app.
 */
export class PluginManager {
  private app: Molvis | null = null;
  private plugins = new Map<string, ActivePlugin>();
  // Imports, live APIs and pending cleanup hooks can share a loader entry.
  private graphUsers = new Map<string, number>();
  private graphCleanup = new Map<string, Set<Promise<void>>>();
  private events = new Emitter("plugin manager");
  private restorePromise: Promise<void> | null = null;
  /** Stable list snapshot for useSyncExternalStore. */
  private listSnapshot: PluginRuntimeState[] = [];

  bindApp(app: Molvis): void {
    this.app = app;
    registerBuiltinModifierPanels();
  }

  subscribe(listener: ContributionListener): () => void {
    return this.events.subscribe(listener);
  }

  private emit(): void {
    this.listSnapshot = Array.from(this.plugins.values())
      .map((p) => p.state)
      .sort((a, b) => a.source.localeCompare(b.source));
    this.events.emit();
  }

  /** Stable until the next install/enable/status change. */
  list(): PluginRuntimeState[] {
    return this.listSnapshot;
  }

  /**
   * Restore localStorage plugins, then merge host-injected sources
   * (VSCode `molvis.plugins` / Python `plugins=` / MountOpts.plugins).
   * Host sources are enabled and activated; they are also persisted so
   * Settings lists them.
   */
  async restore(hostSources: readonly string[] = []): Promise<void> {
    if (this.restorePromise) return this.restorePromise;
    this.restorePromise = this._restore(hostSources);
    return this.restorePromise;
  }

  private async _restore(hostSources: readonly string[]): Promise<void> {
    const store = loadPluginStore();
    for (const entry of store.entries) {
      // Migrate long/pasted URLs to short owner/repo[@ref] keys.
      const source = canonicalizePluginSourceKey(entry.source);
      if (!source) continue;
      const prev = this.plugins.get(source);
      // An install already in progress owns its runtime state and API.
      if (prev?.activation) continue;
      this.plugins.set(source, {
        state: {
          source,
          enabled: entry.enabled || prev?.state.enabled === true,
          id: entry.id ?? prev?.state.id,
          status: entry.enabled || prev?.state.enabled ? "idle" : "disabled",
          installedAt: prev?.state.installedAt ?? entry.installedAt,
        },
      });
      if (source !== entry.source) {
        removeInstallRecord(entry.source);
        upsertInstallRecord({
          source,
          enabled: entry.enabled || prev?.state.enabled === true,
          id: entry.id ?? prev?.state.id,
          installedAt: prev?.state.installedAt ?? entry.installedAt,
        });
      }
    }
    this.emit();

    // Host inject: ensure each source is present and enabled.
    const normalizedHost = hostSources
      .map((s) => canonicalizePluginSourceKey(s.trim()))
      .filter((s) => s.length > 0);
    for (const source of normalizedHost) {
      const existing = this.plugins.get(source);
      if (!existing) {
        const installedAt = new Date().toISOString();
        this.plugins.set(source, {
          state: {
            source,
            enabled: true,
            status: "idle",
            installedAt,
          },
        });
        upsertInstallRecord({ source, enabled: true, installedAt });
      } else if (!existing.state.enabled) {
        this.patchState(source, { enabled: true });
        setInstallEnabled(source, true);
      }
    }
    this.emit();

    const toActivate = new Set<string>();
    for (const [source, active] of this.plugins) {
      if (active.state.enabled) toActivate.add(source);
    }
    for (const source of toActivate) {
      if (!this.plugins.get(source)?.activation)
        await this.loadAndActivate(source);
    }
  }

  /**
   * Apply additional host sources after restore (e.g. settings change).
   * Idempotent for already-active plugins.
   */
  async applyHostSources(sources: readonly string[]): Promise<void> {
    for (const raw of sources) {
      const source = canonicalizePluginSourceKey(raw.trim());
      if (!source) continue;
      const existing = this.plugins.get(source);
      if (existing?.state.status === "active") continue;
      if (existing?.state.enabled) {
        await this.loadAndActivate(source);
        continue;
      }
      await this.install(source);
    }
  }

  /**
   * Install from user input (GitHub short form or URL), enable, and activate.
   * GitHub sources are stored as `owner/repo[@ref]` — never as release URLs.
   */
  async install(source: string): Promise<void> {
    const raw = source.trim();
    if (!raw) throw new Error("Empty plugin source");
    const sourceKey = canonicalizePluginSourceKey(raw);

    const existing = this.plugins.get(sourceKey);
    const installedAt = existing?.state.installedAt ?? new Date().toISOString();
    if (existing) {
      this.patchState(sourceKey, { enabled: true });
    } else {
      this.plugins.set(sourceKey, {
        state: {
          source: sourceKey,
          enabled: true,
          status: "idle",
          installedAt,
        },
      });
    }
    upsertInstallRecord({
      source: sourceKey,
      enabled: true,
      installedAt,
    });
    await this.loadAndActivate(sourceKey);
  }

  async setEnabled(source: string, enabled: boolean): Promise<void> {
    const active = this.plugins.get(source);
    if (!active) return;

    if (!enabled) {
      this.patchState(source, {
        enabled: false,
        status: "disabled",
        error: undefined,
      });
      try {
        setInstallEnabled(source, false);
      } finally {
        const cleanup = this.deactivate(active);
        this.emit();
        await cleanup;
      }
      return;
    }

    this.patchState(source, { enabled: true });
    setInstallEnabled(source, true);
    await this.loadAndActivate(source);
  }

  async reload(source: string): Promise<void> {
    await this.loadAndActivate(source);
  }

  async uninstall(source: string): Promise<void> {
    const active = this.plugins.get(source);
    this.plugins.delete(source);
    try {
      removeInstallRecord(source);
    } finally {
      const cleanup = active && this.deactivate(active);
      this.emit();
      await cleanup;
    }
  }

  private async deactivate(
    active: ActivePlugin,
    next?: Activation,
  ): Promise<void> {
    // Transfer ownership before calling plugin code, which can itself
    // trigger a reload. Only the detached activation is ours to clean up.
    const previous = active.activation;
    active.activation = next;
    if (!previous?.entryUrl) return;

    // A replacement can outlive the installation record (uninstall/install).
    // Track cleanup by the same URL the loader uses to cache rewritten code.
    const { entryUrl } = previous;
    const pending = this.graphCleanup.get(entryUrl) ?? new Set<Promise<void>>();
    this.graphCleanup.set(entryUrl, pending);
    const cleanup = this.disposeActivation(
      previous,
      active.state.source,
    ).finally(() => {
      pending.delete(cleanup);
      if (!pending.size) this.graphCleanup.delete(entryUrl);
      this.releaseGraph(entryUrl);
    });
    pending.add(cleanup);
    await cleanup;
  }

  private async disposeActivation(
    { module, created }: Activation,
    source: string,
  ): Promise<void> {
    try {
      let pending: void | Promise<void>;
      try {
        pending = created && module?.deactivate?.(created.api);
      } finally {
        // Close registrations synchronously, even if the hook throws or
        // awaits work while the user starts another activation.
        created?.disposeAll();
      }
      await pending;
    } catch (err) {
      console.error(`${HOST_LOG_TAG} deactivate failed for ${source}`, err);
    }
  }

  private releaseGraph(entryUrl: string): void {
    const users = this.graphUsers.get(entryUrl);
    if (!users) return;
    if (users > 1) {
      this.graphUsers.set(entryUrl, users - 1);
      return;
    }
    this.graphUsers.delete(entryUrl);
    releasePluginModuleGraph(entryUrl);
  }

  private async loadAndActivate(source: string): Promise<void> {
    const active = this.plugins.get(source);
    if (!active?.state.enabled) return;
    if (!this.app) {
      return this.setError(active, "App not ready");
    }

    const activation: Activation = {};
    const isCurrent = () => this.plugins.get(source)?.activation === activation;
    this.patchState(source, { status: "loading", error: undefined });
    const cleanup = this.deactivate(active, activation);
    this.emit();

    try {
      await cleanup;
      if (!isCurrent()) return;
      const resolved = await resolvePluginSource(source);
      if (!isCurrent()) return;
      const manifest = await fetchPluginManifest(resolved.manifestUrl);
      if (!isCurrent()) return;
      const entryUrl = resolvePluginEntryUrl(manifest.entry, resolved.baseUrl, {
        layout: resolved.layout,
      });
      // Cleanup can still import the old chunks. Let it evict the cached
      // graph before acquiring a new reference for the replacement.
      const pending = this.graphCleanup.get(entryUrl);
      if (pending) {
        await Promise.all(pending);
        if (!isCurrent()) return;
      }
      this.graphUsers.set(entryUrl, (this.graphUsers.get(entryUrl) ?? 0) + 1);
      try {
        activation.module = await loadPluginModule(entryUrl);
      } finally {
        // Only a current, loaded module transfers its graph to deactivate().
        if (!activation.module || !isCurrent()) this.releaseGraph(entryUrl);
      }
      if (!isCurrent()) return;
      activation.entryUrl = entryUrl;
      const mod = activation.module;

      if (mod.id !== manifest.id) {
        throw new Error(
          `Plugin module id '${mod.id}' does not match manifest id '${manifest.id}'. ` +
            "Contribution ids are namespaced by the manifest id, so a mismatch " +
            "would let this plugin register under another plugin's namespace.",
        );
      }

      activation.created = createPluginAPI(this.app, manifest.id);
      await mod.activate(activation.created.api);
      if (!isCurrent()) return;

      this.patchState(source, {
        id: manifest.id,
        name: manifest.name || mod.name || manifest.id,
        version: manifest.version || mod.version,
        resolvedRef: resolved.resolvedRef,
        status: "active",
        error: undefined,
      });
      upsertInstallRecord({
        source,
        enabled: true,
        id: manifest.id,
        installedAt: active.state.installedAt,
      });
      this.emit();
    } catch (err) {
      if (!isCurrent()) return;
      let message = "The plugin did not provide an error message.";
      try {
        const detail = err instanceof Error ? err.message : extractMessage(err);
        if (typeof detail === "string" && detail.trim()) message = detail;
      } catch {
        // Even reading a plugin's error properties can throw.
      }
      if (isCurrent()) await this.setError(active, message);
    }
  }

  /**
   * Replace a plugin's runtime state with a patched copy.
   *
   * `PluginRuntimeState` is read by React through `useSyncExternalStore`, and
   * the project's immutability invariant applies: mutating `state` in place
   * leaves subscribers holding an object whose fields changed underneath
   * them, so a re-render can be skipped or show stale values.
   */
  private patchState(
    source: string,
    patch: Partial<PluginRuntimeState>,
  ): boolean {
    const active = this.plugins.get(source);
    if (!active) return false;
    active.state = { ...active.state, ...patch };
    return true;
  }

  /**
   * Record a plugin failure **and say so on the console**.
   *
   * Without the log, a plugin whose module throws at evaluation time simply
   * does not appear: no contributions, no console output, and the only
   * signal is a small icon inside Settings → Plugins. A broken bundle then
   * reads exactly like a plugin that was never installed, which is how a
   * build-time breakage went unnoticed until someone opened that panel.
   */
  private async setError(active: ActivePlugin, message: string): Promise<void> {
    const { source } = active.state;
    console.error(`${HOST_LOG_TAG} plugin failed: ${source} — ${message}`);
    this.patchState(source, { status: "error", error: message });
    const cleanup = this.deactivate(active);
    this.emit();
    await cleanup;
  }
}

/** Process-wide manager used by the standalone page Settings UI. */
export const pluginManager = new PluginManager();
