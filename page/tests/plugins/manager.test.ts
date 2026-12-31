import { mapStorage } from "@molcrafts/molvis-plugin/testing";
import { commands, type Molvis } from "@molcrafts/molvis-stage";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  rstest,
} from "@rstest/core";
import {
  listBottomPanels,
  panelStore,
  toolbarActionStore,
} from "../../src/plugins/contributions/ui";
import {
  fetchPluginManifest,
  loadPluginModule,
  releasePluginModuleGraph,
} from "../../src/plugins/loader";
import { PluginManager } from "../../src/plugins/manager";
import {
  removeInstallRecord,
  setInstallEnabled,
  upsertInstallRecord,
} from "../../src/plugins/storage";
import type { MolvisPluginModule, PluginAPI } from "../../src/plugins/types";

rstest.mock("../../src/plugins/contributions/builtins", () => ({
  registerBuiltinModifierPanels() {},
}));
rstest.mock("../../src/plugins/loader", () => ({
  fetchPluginManifest: rstest.fn(),
  loadPluginModule: rstest.fn(),
  releasePluginModuleGraph: rstest.fn(),
}));
rstest.mock("../../src/plugins/storage", () => ({
  pluginStorageNamespace: () => mapStorage(),
  upsertInstallRecord: rstest.fn(),
  removeInstallRecord: rstest.fn(),
  setInstallEnabled: rstest.fn(),
}));

const source = "http://127.0.0.1:4173/";
const manifest = {
  id: "com.example.count",
  name: "Count",
  version: "1.0.0",
  entry: "dist/plugin.js",
};
const command = "plugin.com.example.count.atoms";
const app = {} as Molvis;

function contribute(api: PluginAPI, title: string) {
  api.commands.register("atoms", () => title, { toolbar: { label: title } });
  api.panels.register({
    id: "counts",
    title,
    position: "bottom",
    render: () => null,
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("PluginManager", () => {
  let manager: PluginManager;
  beforeEach(() => {
    manager = new PluginManager();
    manager.bindApp(app);
    rstest.mocked(fetchPluginManifest).mockResolvedValue(manifest);
    rstest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    await manager.uninstall(source);
    rstest.restoreAllMocks();
    rstest.clearAllMocks();
  });

  for (const failure of ["throw", "reject"]) {
    it(`removes registrations and listeners on ${failure} and allows retry`, async () => {
      const listener = rstest.fn();
      let unsubscribe: () => void;
      const deactivate = rstest.fn(() => unsubscribe());
      rstest.mocked(loadPluginModule).mockResolvedValueOnce({
        id: manifest.id,
        activate(api) {
          contribute(api, "Broken");
          unsubscribe = panelStore.subscribe(listener);
          const error = new Error("No atom data");
          if (failure === "throw") throw error;
          return Promise.reject(error);
        },
        deactivate,
      });
      await manager.install(source);
      expect(manager.list()[0]).toMatchObject({
        status: "error",
        error: "No atom data",
      });
      expect(commands.has(command)).toBe(false);
      expect(listBottomPanels()).toHaveLength(0);
      expect(toolbarActionStore.list()).toHaveLength(0);
      expect(deactivate).toHaveBeenCalledTimes(1);
      expect(releasePluginModuleGraph).toHaveBeenCalledWith(
        `${source}dist/plugin.js`,
      );

      listener.mockClear();
      rstest.mocked(loadPluginModule).mockResolvedValueOnce({
        id: manifest.id,
        activate: (api) => contribute(api, "Retry"),
      });
      await manager.reload(source);
      expect(manager.list()[0]).toMatchObject({
        status: "active",
        error: undefined,
      });
      expect(commands.execute(command, app, {})).toBe("Retry");
      expect(listBottomPanels()).toHaveLength(1);
      expect(listener).not.toHaveBeenCalled();
      expect(deactivate).toHaveBeenCalledTimes(1);
    });
  }

  for (const [label, reason] of [
    ["an empty Error", new Error()],
    ["an empty string", ""],
    ["a record without a prototype", Object.create(null)],
    ["a plain message", "Missing trajectory"],
  ] as const) {
    it(`cleans up and reports activation failure for ${label}`, async () => {
      const deactivate = rstest.fn();
      rstest.mocked(loadPluginModule).mockResolvedValueOnce({
        id: manifest.id,
        activate(api) {
          contribute(api, "Failed");
          if (reason instanceof Error) throw reason;
          return Promise.reject(reason);
        },
        deactivate,
      });

      const [result] = await Promise.allSettled([manager.install(source)]);
      const [state] = manager.list();
      expect({
        status: state.status,
        command: commands.has(command),
        panels: listBottomPanels().length,
        toolbar: toolbarActionStore.list().length,
        deactivations: deactivate.mock.calls.length,
      }).toEqual({
        status: "error",
        command: false,
        panels: 0,
        toolbar: 0,
        deactivations: 1,
      });
      expect(result.status).toBe("fulfilled");
      expect(state.error).toMatch(/\S/);
      if (label === "a plain message") expect(state.error).toBe(reason);
    });
  }

  for (const action of ["disable", "uninstall", "reload", "reinstall"]) {
    it(`ignores late registrations and completion after ${action}`, async () => {
      const started = deferred();
      const resume = deferred();
      const deactivate = rstest.fn();
      const unregister = rstest.spyOn(commands, "unregister");
      rstest.mocked(loadPluginModule).mockResolvedValueOnce({
        id: manifest.id,
        async activate(api) {
          contribute(api, "Pending");
          started.resolve();
          await resume.promise;
          contribute(api, "Late");
          if (action === "reload") throw new Error("Stale failure");
        },
        deactivate,
      });
      const pending = manager.install(source);
      await started.promise;
      expect(commands.execute(command, app, {})).toBe("Pending");
      if (action === "disable") await manager.setEnabled(source, false);
      else if (action === "uninstall") await manager.uninstall(source);
      else {
        rstest.mocked(loadPluginModule).mockResolvedValueOnce({
          id: manifest.id,
          activate: (api) => contribute(api, "Current"),
        });
        if (action === "reload") await manager.reload(source);
        else await manager.install(source);
      }
      expect(deactivate).toHaveBeenCalledTimes(1);
      expect(unregister).toHaveBeenCalledTimes(1);
      const snapshot = manager.list();
      rstest.mocked(upsertInstallRecord).mockClear();
      resume.resolve();
      await pending;
      expect(manager.list()).toBe(snapshot);
      expect(upsertInstallRecord).not.toHaveBeenCalled();
      expect(deactivate).toHaveBeenCalledTimes(1);
      expect(unregister).toHaveBeenCalledTimes(1);
      expect(releasePluginModuleGraph).toHaveBeenCalledTimes(1);
      if (action === "disable" || action === "uninstall") {
        expect(commands.has(command)).toBe(false);
        expect(listBottomPanels()).toHaveLength(0);
        expect(toolbarActionStore.list()).toHaveLength(0);
        if (action === "disable") {
          expect(snapshot[0]).toMatchObject({
            status: "disabled",
            enabled: false,
          });
          expect(setInstallEnabled).toHaveBeenCalledWith(source, false);
        } else {
          expect(snapshot).toHaveLength(0);
          expect(removeInstallRecord).toHaveBeenCalledWith(source);
        }
      } else {
        expect(snapshot[0]).toMatchObject({ status: "active", enabled: true });
        expect(commands.execute(command, app, {})).toBe("Current");
        expect(listBottomPanels().map((p) => p.title)).toEqual(["Current"]);
        expect(toolbarActionStore.list().map((p) => p.label)).toEqual([
          "Current",
        ]);
      }
    });
  }

  it("releases an uninstalled API even when removing its record fails", async () => {
    rstest.mocked(loadPluginModule).mockResolvedValueOnce({
      id: manifest.id,
      activate: (api) => contribute(api, "Count"),
    });
    await manager.install(source);
    rstest.mocked(removeInstallRecord).mockImplementationOnce(() => {
      throw new Error("Storage unavailable");
    });
    await expect(manager.uninstall(source)).rejects.toThrow(
      "Storage unavailable",
    );
    expect(manager.list()).toHaveLength(0);
    expect(commands.has(command)).toBe(false);
    expect(listBottomPanels()).toHaveLength(0);
  });

  it("keeps a reinstall alive when the previous import completes late", async () => {
    const importing = deferred();
    const resume = deferred();
    const activate = rstest.fn();
    rstest.mocked(loadPluginModule).mockImplementationOnce(async () => {
      importing.resolve();
      await resume.promise;
      return { id: manifest.id, activate };
    });
    const first = manager.install(source);
    await importing.promise;
    await manager.uninstall(source);
    rstest.mocked(loadPluginModule).mockResolvedValueOnce({
      id: manifest.id,
      activate: (api) => contribute(api, "Replacement"),
    });
    await manager.install(source);
    resume.resolve();
    await first;
    expect(activate).not.toHaveBeenCalled();
    expect(releasePluginModuleGraph).not.toHaveBeenCalled();
    expect(commands.execute(command, app, {})).toBe("Replacement");
  });

  for (const action of ["disable", "uninstall", "reload"]) {
    it(`keeps chunks available through async deactivate on ${action}`, async () => {
      const events: string[] = [];
      rstest.mocked(releasePluginModuleGraph).mockImplementationOnce(() => {
        events.push("revoke chunks");
      });
      rstest.mocked(loadPluginModule).mockResolvedValueOnce({
        id: manifest.id,
        activate() {},
        async deactivate() {
          await Promise.resolve();
          // A relative import here still needs the rewritten chunk URL.
          events.push("load cleanup chunk");
        },
      });
      await manager.install(source);
      if (action === "disable") await manager.setEnabled(source, false);
      else if (action === "uninstall") await manager.uninstall(source);
      else {
        rstest.mocked(loadPluginModule).mockResolvedValueOnce({
          id: manifest.id,
          activate() {},
        });
        await manager.reload(source);
      }
      expect(events).toEqual(["load cleanup chunk", "revoke chunks"]);
      expect(releasePluginModuleGraph).toHaveBeenCalledTimes(1);
    });
  }

  for (const [action, stop, replace] of [
    ["reload", () => manager.reload(source), () => manager.reload(source)],
    [
      "disable",
      () => manager.setEnabled(source, false),
      () => manager.setEnabled(source, true),
    ],
    [
      "uninstall",
      () => manager.uninstall(source),
      () => manager.install(source),
    ],
  ] as const) {
    it(`loads updated code while cleanup from ${action} is pending`, async () => {
      const started = deferred();
      const resume = deferred();
      let deployed: MolvisPluginModule = {
        id: manifest.id,
        activate: (api) => contribute(api, "Old"),
        async deactivate() {
          started.resolve();
          await resume.promise;
        },
      };
      // As in rewriteModuleGraph, an entry URL hits the cache until released.
      const cache = new Map<string, MolvisPluginModule>();
      const load = async (url: string) => {
        const mod = cache.get(url) ?? deployed;
        cache.set(url, mod);
        return mod;
      };
      rstest
        .mocked(loadPluginModule)
        .mockImplementationOnce(load)
        .mockImplementationOnce(load);
      rstest.mocked(releasePluginModuleGraph).mockImplementationOnce((url) => {
        cache.delete(url);
      });
      await manager.install(source);
      expect(commands.execute(command, app, {})).toBe("Old");
      deployed = {
        id: manifest.id,
        activate: (api) => contribute(api, "Updated"),
      };
      rstest.mocked(fetchPluginManifest).mockResolvedValue({
        ...manifest,
        version: "2.0.0",
      });
      const pending = stop();
      await started.promise;
      const replacement = replace();
      // Drain the mock loader's microtasks without requiring the replacement
      // to finish before the pending hook is allowed to return.
      await new Promise<void>((done) => setTimeout(done, 0));
      resume.resolve();
      await Promise.all([pending, replacement]);
      expect(manager.list()[0]).toMatchObject({
        status: "active",
        version: "2.0.0",
      });
      expect(commands.execute(command, app, {})).toBe("Updated");
      expect(listBottomPanels().map((p) => p.title)).toEqual(["Updated"]);
    });
  }

  it("disposes once across overlapping reloads even if the old hook rejects", async () => {
    const started = deferred();
    const resume = deferred();
    const deactivate = rstest.fn(async () => {
      started.resolve();
      await resume.promise;
      throw new Error("Cleanup failed");
    });
    rstest
      .mocked(loadPluginModule)
      .mockResolvedValueOnce({
        id: manifest.id,
        activate: (api) => contribute(api, "First"),
        deactivate,
      })
      .mockResolvedValueOnce({
        id: manifest.id,
        activate: (api) => contribute(api, "Second"),
      });
    await manager.install(source);
    const pending = manager.reload(source);
    await started.promise;
    const latest = manager.reload(source);
    resume.resolve();
    await Promise.all([pending, latest]);
    expect(deactivate).toHaveBeenCalledTimes(1);
    expect(releasePluginModuleGraph).toHaveBeenCalledTimes(1);
    expect(loadPluginModule).toHaveBeenCalledTimes(2);
    expect(commands.execute(command, app, {})).toBe("Second");
    expect(manager.list()[0].status).toBe("active");
  });
});
