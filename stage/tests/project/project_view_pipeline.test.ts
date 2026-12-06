import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import {
  getCameraProjection,
  setCameraProjection,
} from "../../src/camera/control";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { argonFrame, emptyProject, fakeApp } from "./project_fixture";

afterEach(() => {
  rstest.restoreAllMocks();
});

describe("project named selections", () => {
  it("saves the primary object's named selections and restores them", async () => {
    const saved = fakeApp();
    saved.entries.push(new MemoryDataSource(argonFrame(), { filename: "ar" }));
    saved.app.primary.selections.create("argon", {
      kind: "expression",
      expression: "element Ar",
    });
    saved.app.primary.selections.create("first", { kind: "atoms", atoms: [0] });
    const project = JSON.parse(
      JSON.stringify(await serializeProject(saved.app)),
    );

    const loaded = fakeApp();
    loaded.app.primary.selections.create("stale", { kind: "atoms", atoms: [] });
    await hydrateProject(loaded.app, project);
    expect(
      loaded.app.primary.selections.list().map((s) => [s.name, s.definition]),
    ).toEqual([
      ["argon", { kind: "expression", expression: "element Ar" }],
      ["first", { kind: "atoms", atoms: [0] }],
    ]);
  });

  it("loads a project saved without named selections with none", async () => {
    const { app } = fakeApp();
    app.primary.selections.create("stale", { kind: "atoms", atoms: [] });
    await hydrateProject(app, emptyProject());
    expect(app.primary.selections.list()).toEqual([]);
  });
});

describe("project camera projection", () => {
  it("saves the orthographic projection and restores it on load", async () => {
    const saved = fakeApp();
    saved.entries.push(new MemoryDataSource(argonFrame(), { filename: "ar" }));
    setCameraProjection(saved.app, "orthographic");
    const project = JSON.parse(
      JSON.stringify(await serializeProject(saved.app)),
    );
    expect(project.view.projection).toBe("orthographic");

    const loaded = fakeApp();
    expect(getCameraProjection(loaded.app)).toBe("perspective");
    await hydrateProject(loaded.app, project);
    expect(getCameraProjection(loaded.app)).toBe("orthographic");
  });

  it("loads a project saved without a projection as perspective", async () => {
    const { app } = fakeApp();
    setCameraProjection(app, "orthographic");
    await hydrateProject(app, emptyProject());
    expect(getCameraProjection(app)).toBe("perspective");
  });

  it("ignores an unknown projection with a warning, loading perspective", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp();
    setCameraProjection(app, "orthographic");
    const project = emptyProject();
    project.view.projection = "fisheye";
    await hydrateProject(app, project);
    expect(getCameraProjection(app)).toBe("perspective");
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /view\.projection.*fisheye/,
    );
  });
});

describe("project Coordination polyhedra entry", () => {
  const entry = (id: string, type: string, owner: string | null = null) => ({
    id,
    type,
    enabled: true,
    selection_scope_id: null,
    source_owner_id: owner,
  });

  it("warns that a standalone entry from an older MolVis draws nothing", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app, added } = fakeApp();
    await hydrateProject(
      app,
      emptyProject([entry("old-cp", "Coordination polyhedra")]),
    );
    expect(added.map((m) => m.name)).toEqual(["Coordination polyhedra"]);
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /Coordination polyhedra.*no "Create bonds" step and draws nothing/,
    );
  });

  it("stays quiet for the companion of a Create bonds step", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app, added } = fakeApp();
    await hydrateProject(
      app,
      emptyProject([
        entry("bonds", "Create bonds"),
        entry("cp", "Coordination polyhedra", "bonds"),
      ]),
    );
    expect(added.map((m) => m.name)).toEqual([
      "Create bonds",
      "Coordination polyhedra",
    ]);
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/draws nothing/);
  });
});

describe("project modifier parameters", () => {
  it("restores saved parameters, keeping the default for a broken field", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app, added } = fakeApp();
    await hydrateProject(
      app,
      emptyProject([
        {
          id: "cut",
          type: "Slice",
          enabled: true,
          selection_scope_id: null,
          source_owner_id: null,
          params: { offset: 4, slabThickness: -2, highlightColor: "#ff0000" },
        },
      ]),
    );
    const slice = added.find(
      (m) => m instanceof SliceModifier,
    ) as SliceModifier;
    expect(slice.offset).toBe(4);
    expect(slice.slabThickness).toBe(5);
    expect(slice.highlightColor).toBe("#ff0000");
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /Slice: kept the default for slabThickness: must be > 0/,
    );
  });

  it("saves every declared parameter of a modifier", async () => {
    const { app, entries } = fakeApp();
    entries.push(new MemoryDataSource(argonFrame(), { filename: "ar" }));
    const slice = new SliceModifier("cut");
    slice.setParams({ offset: 2, invert: true });
    entries.push(slice);
    const project = await serializeProject(app);
    expect(project.pipeline.find((e) => e.id === "cut")?.params).toEqual(
      slice.params(),
    );
  });
});
