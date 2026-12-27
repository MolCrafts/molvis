import type { Molvis, PluginModeFactory } from "@molcrafts/molvis-stage";
import { describe, expect, it } from "@rstest/core";
import { PluginModes } from "../../src/plugins/contributions/plugin_modes";

function fakeApp() {
  const modes = new Set<string>();
  const app = {
    modeManager: {
      registerPluginMode(id: string) {
        modes.add(id);
        return () => modes.delete(id);
      },
    },
  } as unknown as Molvis;
  return { app, modes };
}
const factory = (() => null) as unknown as PluginModeFactory;

describe("PluginModes", () => {
  it("gives a plugin's mode to every open structure, whichever came first", () => {
    const plugins = new PluginModes();
    const early = fakeApp();
    const late = fakeApp();
    plugins.addApp(early.app);
    const unload = plugins.register("plugin.a.draw", factory);
    const close = plugins.addApp(late.app);
    expect([...early.modes]).toEqual(["plugin.a.draw"]);
    expect([...late.modes]).toEqual(["plugin.a.draw"]);

    close();
    expect([...late.modes]).toEqual([]);
    unload();
    expect([...early.modes]).toEqual([]);
    // A mode that left is not handed to structures opened afterwards.
    const after = fakeApp();
    plugins.addApp(after.app);
    expect([...after.modes]).toEqual([]);
  });
});
