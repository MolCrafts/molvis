import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import {
  getCameraProjection,
  setCameraProjection,
} from "../../src/camera/control";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { addArgon, fakeApp, modifiers, v3Project } from "./project_fixture";

afterEach(() => {
  rstest.restoreAllMocks();
});

describe("project named selections", () => {
  it("saves the primary object's named selections and restores them", async () => {
    const saved = fakeApp();
    addArgon(saved.app);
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

  it("loads a project with no named selections with none", async () => {
    const { app } = fakeApp();
    app.primary.selections.create("stale", { kind: "atoms", atoms: [] });
    await hydrateProject(app, v3Project());
    expect(app.primary.selections.list()).toEqual([]);
  });
});

describe("project camera projection", () => {
  it("saves the orthographic projection and restores it on load", async () => {
    const saved = fakeApp();
    addArgon(saved.app);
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
    await hydrateProject(app, v3Project());
    expect(getCameraProjection(app)).toBe("perspective");
  });

  it("ignores an unknown projection with a warning, loading perspective", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp();
    setCameraProjection(app, "orthographic");
    const project = v3Project();
    project.view.projection = "fisheye";
    await hydrateProject(app, project);
    expect(getCameraProjection(app)).toBe("perspective");
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /view\.projection.*fisheye/,
    );
  });
});

describe("project modifier parameters", () => {
  it("restores saved parameters, keeping the default for a broken field", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp();
    await hydrateProject(
      app,
      v3Project([
        {
          id: "cut",
          type: "slice",
          name: "Slice",
          enabled: true,
          selection_scope_id: null,
          source_owner_id: null,
          highlightColor: "#ff0000",
          params: { offset: 4, slabThickness: -2 },
        },
      ]),
    );
    const slice = modifiers(app).find(
      (m) => m instanceof SliceModifier,
    ) as SliceModifier;
    expect(slice.offset).toBe(4);
    expect(slice.slabThickness).toBe(5);
    expect(slice.highlightColor).toBe("#ff0000");
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /Slice: kept the default for slabThickness: must be >= 0/,
    );
  });

  it("saves every declared parameter of a modifier", async () => {
    const { app } = fakeApp();
    addArgon(app);
    const slice = new SliceModifier("cut");
    slice.setParams({ offset: 2, invert: true });
    app.modifierPipeline.addModifier(slice, { attachDraw: false });
    const project = await serializeProject(app);
    expect(
      project.objects[0].pipeline.find((e) => e.id === slice.id)?.params,
    ).toEqual(slice.params());
  });
});
