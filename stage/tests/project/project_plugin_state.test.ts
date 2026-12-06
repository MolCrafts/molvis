import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { hydrateProject } from "../../src/project/hydrate";
import {
  listProjectStates,
  registerProjectState,
} from "../../src/project/plugin_state";
import { serializeProject } from "../../src/project/serialize";
import { addArgon, emptyProject, fakeApp, v3Project } from "./project_fixture";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  rstest.restoreAllMocks();
});

/** A provider holding one value, as a plugin's state would. */
function counter(id: string, value: unknown) {
  const state = { value, restored: [] as unknown[] };
  disposers.push(
    registerProjectState({
      id,
      save: () => state.value,
      restore: (saved) => {
        state.restored.push(saved);
        state.value = saved;
      },
    }),
  );
  return state;
}

describe("project plugin state", () => {
  it("saves each provider's state by its id and hands it back on load", async () => {
    const a = counter("plugin.acme.notes", { text: "hi", pins: [1, 2] });
    counter("plugin.acme.empty", undefined);
    const { app } = fakeApp();
    addArgon(app);
    const project = JSON.parse(JSON.stringify(await serializeProject(app)));
    expect(project.plugins).toEqual({
      "plugin.acme.notes": { text: "hi", pins: [1, 2] },
    });

    a.value = "changed";
    await hydrateProject(app, project);
    expect(a.restored).toEqual([{ text: "hi", pins: [1, 2] }]);
  });

  it("restores a provider the project has nothing for with undefined", async () => {
    const a = counter("plugin.acme.notes", "stale");
    const { app } = fakeApp();
    await hydrateProject(app, emptyProject());
    expect(a.restored).toEqual([undefined]);
  });

  it("warns about state whose plugin is not loaded", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp();
    await hydrateProject(app, {
      ...v3Project(),
      plugins: { "plugin.gone.notes": 1 },
    });
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /"plugin\.gone\.notes".*not loaded/,
    );
  });

  it("refuses a second provider with the same id; unregistering frees it", () => {
    const dispose = registerProjectState({
      id: "plugin.acme.x",
      save: () => 1,
      restore: () => {},
    });
    expect(() =>
      registerProjectState({
        id: "plugin.acme.x",
        save: () => 2,
        restore: () => {},
      }),
    ).toThrow(/already registered/);
    dispose();
    expect(listProjectStates().map((p) => p.id)).not.toContain("plugin.acme.x");
  });

  it("refuses a plugins section that is not an object", async () => {
    const { app } = fakeApp();
    await expect(
      hydrateProject(app, { ...v3Project(), plugins: [] }),
    ).rejects.toThrow(/plugins must be an object/);
  });
});
