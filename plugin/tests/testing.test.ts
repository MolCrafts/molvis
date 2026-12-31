import { describe, expect, it } from "@rstest/core";
import type { PluginAPI } from "../src/contract";
import { fakePluginAPI, mapStorage, recordingPluginAPI } from "../src/testing";

describe("mapStorage", () => {
  it("round-trips get/set/remove", () => {
    const backing = new Map<string, string>();
    const storage = mapStorage(backing);
    expect(storage.getItem("k")).toBeNull();
    storage.setItem("k", "v");
    expect(storage.getItem("k")).toBe("v");
    expect(backing.get("k")).toBe("v");
    storage.removeItem("k");
    expect(storage.getItem("k")).toBeNull();
  });
});

describe("fakePluginAPI", () => {
  it("exposes every PluginAPI domain", () => {
    const api = fakePluginAPI();
    for (const key of [
      "app",
      "pluginId",
      "log",
      "storage",
      "modifiers",
      "modes",
      "analysis",
      "commands",
      "dialogs",
      "panels",
      "overlays",
      "settings",
      "caches",
      "rpc",
    ] as const) {
      expect(api[key]).toBeDefined();
    }
  });

  it("keeps other domains when one override is supplied", () => {
    const api = fakePluginAPI({ pluginId: "com.example.over" });
    expect(api.pluginId).toBe("com.example.over");
    expect(typeof api.commands.register).toBe("function");
    expect(typeof api.modifiers.register).toBe("function");
  });
});

describe("recordingPluginAPI", () => {
  it("records every domain in call order without running factories or changing local ids", () => {
    const { api, contributions } = recordingPluginAPI({ pluginId: "org.lab" });
    const panel = { id: "plot.data", title: "Data", render: () => null };
    const factory = () => {
      throw new Error("registration must be lazy");
    };
    api.settings.registerSection({ ...panel, id: "settings.about" });
    api.modifiers.register("scale", "Modification", factory);
    api.modes.register("inspect", factory, { panel });
    api.commands.register("io.load", () => 1, { toolbar: { label: "Load" } });
    api.modes.registerToolsPanel("view", panel);
    api.panels.register({ ...panel, position: "bottom" });
    api.analysis.register({
      id: "mass",
      label: "Mass",
      params: [],
      run: () => ({ data: 1 }),
    });
    api.dialogs.register({ ...panel, id: "help" });
    api.overlays.add({
      id: "origin",
      type: "label",
      visible: true,
      dispose() {},
    });
    api.rpc.registerMethod("plugin.org.lab.io.save", () => true);
    api.caches.register({ id: "files", label: "Files", clear() {} });

    expect(contributions.map(({ domain, id }) => [domain, id])).toEqual([
      ["settings", "plugin.org.lab.settings.about"],
      ["modifiers", "plugin.org.lab.scale"],
      ["modes", "plugin.org.lab.inspect"],
      ["commands", "plugin.org.lab.io.load"],
      ["modes", "plugin.org.lab.plot.data"],
      ["panels", "plugin.org.lab.plot.data"],
      ["analysis", "plugin.org.lab.mass"],
      ["dialogs", "plugin.org.lab.help"],
      ["overlays", "plugin.org.lab.origin"],
      ["rpc", "plugin.org.lab.io.save"],
      ["caches", "plugin.org.lab.files"],
    ]);
    expect(contributions[3].args[2]).toEqual({ toolbar: { label: "Load" } });
    expect(contributions[4].method).toBe("registerToolsPanel");
    expect(contributions[4].args).toEqual(["view", panel]);
    expect(panel.id).toBe("plot.data");
  });

  it("rejects unsupported panel positions before recording them", () => {
    const { api, contributions } = recordingPluginAPI();
    expect(() =>
      api.panels.register({
        id: "plot",
        // @ts-expect-error JS plugins can still pass unsupported positions.
        position: "left",
        title: "Plot",
        render: () => null,
      }),
    ).toThrow(
      "Plugin panel position 'left' is not supported (v1: bottom only)",
    );
    expect(contributions).toEqual([]);
  });

  it("invokes the matching handler with the app, arguments and binary buffers", async () => {
    const app = {} as PluginAPI["app"];
    const host = recordingPluginAPI({ app });
    const { api } = host;
    const bytes = new DataView(Uint8Array.of(6, 8).buffer);
    api.commands.register("atoms.read", (owner, args: { index: number }) => {
      expect(owner).toBe(app);
      return args.index;
    });
    api.analysis.register({
      id: "atoms.read",
      label: "Read",
      params: [],
      run: async (ctx) => {
        expect(ctx.app).toBe(app);
        return { data: ctx.params.symbol };
      },
    });
    api.rpc.registerMethod("atoms.read", ({ index }, ctx) => {
      expect(ctx.app).toBe(app);
      return ctx.buffers[0].getUint8(Number(index));
    });
    expect(host.runCommand("atoms.read", { index: 0 })).toBe(0);
    expect(await host.runAnalysis("atoms.read", { symbol: "C" })).toEqual({
      data: "C",
    });
    expect(host.callRpc("atoms.read", { index: 1 }, [bytes])).toBe(8);
  });

  it("keeps each registered analysis handler when a plugin reuses its spec", async () => {
    const host = recordingPluginAPI({ pluginId: "org.lab" });
    const spec = {
      id: "cell.a",
      label: "Cell length",
      params: [],
      run() {
        return { data: [this.id, 3] };
      },
    };
    host.api.analysis.register(spec);
    spec.id = "cell.b";
    spec.run = function () {
      return { data: [this.id, 5] };
    };
    host.api.analysis.register(spec);

    expect(spec.id).toBe("cell.b");
    expect(() => host.runAnalysis("cell.c")).toThrow("cell.a, cell.b");
    expect([
      await host.runAnalysis("cell.a"),
      await host.runAnalysis("cell.b"),
    ]).toEqual([
      { data: ["plugin.org.lab.cell.a", 3] },
      { data: ["plugin.org.lab.cell.b", 5] },
    ]);
  });

  it("lists known names per domain and clears both registrations and handlers on disposal", () => {
    const host = recordingPluginAPI();
    const { api, contributions } = host;
    api.commands.register("io.open", () => 1);
    api.commands.register("io.save", () => 2);
    api.commands.register("io.open", () => 3);
    api.rpc.registerMethod("ping", () => "pong");
    api.analysis.register({
      id: "sum",
      label: "Sum",
      params: [],
      run: () => ({ data: 0 }),
    });
    expect(host.runCommand("io.open")).toBe(3);
    expect(() => host.runCommand("load")).toThrow(
      /Unknown command 'load'. Known: io.open, io.save$/,
    );
    expect(() => host.runAnalysis("ping")).toThrow(
      /Unknown analysis 'ping'. Known: sum$/,
    );
    expect(() => host.callRpc("sum")).toThrow(
      /Unknown RPC method 'sum'. Known: ping$/,
    );

    host.disposeAll();
    expect(contributions).toEqual([]);
    expect(() => host.runCommand("io.open")).toThrow("Known: (none)");
    expect(() => host.runAnalysis("sum")).toThrow("Known: (none)");
    expect(() => host.callRpc("ping")).toThrow("Known: (none)");
  });
});
