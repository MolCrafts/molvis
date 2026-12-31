import { ArcRotateCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../../src/app";
import { BALL_AND_STICK } from "../../src/artist/representation";
import {
  getCameraProjection,
  setCameraProjection,
} from "../../src/camera/control";
import { COLOR_OVERRIDE_R } from "../../src/color_override_keys";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { viewAtomCoords } from "../../src/io/atom_coords";
import { loadTextTrajectory, readFrames } from "../../src/io/reader";
import { AssignColorModifier } from "../../src/modifiers/AssignColorModifier";
import { ClusterModifier } from "../../src/modifiers/ClusterModifier";
import { ExpandSelectionModifier } from "../../src/modifiers/ExpandSelectionModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { SelectOverlappingModifier } from "../../src/modifiers/SelectOverlappingModifier";
import { SelectTypeModifier } from "../../src/modifiers/SelectTypeModifier";
import {
  FileDataSource,
  MemoryDataSource,
} from "../../src/pipeline/data_source";
import { DrawAtomModifier } from "../../src/pipeline/draw_atom";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { SceneSession } from "../../src/scene_session";
import { System } from "../../src/system";
import { Trajectory } from "../../src/system/trajectory";
import { ViewportSettings } from "../../src/viewport_settings";

const LIGHTING = { lightDir: [0, 0, -1], ambient: 0.3, diffuse: 0.5 };
const EFFECTS = {
  outlineEnabled: true,
  atomOutline: 0.1,
  bondOutline: 0.2,
  ssao: false,
  dof: false,
};

function argonFrame(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["Ar"]);
  atoms.set("x", new Float64Array([0]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  frame.set("atoms", atoms);
  return frame;
}

/** Enough of an app for serialize → hydrate, around a real camera. */
function fakeApp() {
  const scene = new Scene(new NullEngine());
  const camera = new ArcRotateCamera("cam", 0, 1, 20, Vector3.Zero(), scene);
  const events = new EventEmitter<MolvisEventMap>();
  const system = new System(events);
  const modifierPipeline = new ModifierPipeline();
  const app = {
    events,
    system,
    world: {
      camera,
      scene,
      viewportSettings: new ViewportSettings(scene, camera),
      renderOnce() {},
    },
    modifierPipeline,
    styleManager: {
      getRepresentation: () => BALL_AND_STICK,
      getShowBox: () => false,
      getCategoricalTheme: () => "ovito",
      getBondColorMode: () => "theme",
      getElementPalette: () => "ovito",
      getElementColors: () => ({}),
      getMaterial: () => ({ shading: "lit", specular: 0, specularPower: 4 }),
      setRepresentation() {},
      setMaterial() {},
      setCategoricalTheme() {},
      setBondColorMode() {},
      setElementPalette() {},
      setElementColors() {},
      setShowBox() {},
    },
    settings: {
      getLighting: () => LIGHTING,
      getEffects: () => EFFECTS,
      setLighting() {},
      setEffects() {},
    },
    getBackgroundColor: () => "#000000",
    setBackgroundColor() {},
    applyPipeline: async () => {},
  } as unknown as MolvisApp;
  return { app, modifierPipeline };
}

function emptyProject(pipeline: unknown[] = []) {
  return {
    format: "molvis.project/v2",
    version: 2,
    createdAt: "2026-12-01T00:00:00Z",
    pipeline,
    view: {
      camera: {
        alpha: 0,
        beta: 1,
        radius: 10,
        target: [0, 0, 0],
        position: [0, 0, 10],
        up: [0, 1, 0],
      },
      representation: BALL_AND_STICK,
      showBox: false,
      coloring: { categoricalTheme: "ovito", bondColorMode: "theme" },
      materials: {
        atom: { shading: "lit", specular: 0, specularPower: 4 },
        bond: { shading: "flat", specular: 0, specularPower: 4 },
      },
      lighting: LIGHTING,
      effects: EFFECTS,
      background: "#000000",
    } as Record<string, unknown>,
  };
}

afterEach(() => {
  rstest.restoreAllMocks();
});

describe("project trajectory and Wrap PBC", () => {
  async function argonTrajectory({ app, modifierPipeline } = fakeApp()) {
    const frames = readFrames(
      `1
Lattice="10 0 0 0 10 0 0 0 10" Properties=species:S:1:pos:R:3 pbc="T T T"
Ar 1 0 0
1
Lattice="10 0 0 0 10 0 0 0 10" Properties=species:S:1:pos:R:3 pbc="T T T"
Ar 13 0 0
1
Lattice="10 0 0 0 10 0 0 0 10" Properties=species:S:1:pos:R:3 pbc="T T T"
Ar 24 0 0
`,
      "argon.xyz",
    );
    app.system.trajectory = new Trajectory(frames);
    modifierPipeline.addSource(new FileDataSource(app.system.trajectory));
    modifierPipeline.setWrapEnabled(true);
    await app.system.seekFrame(1);
    return app;
  }

  it("reopens periodic XYZ at frame 1 with x = 13 wrapped to 3 on the first draw", async () => {
    const saved = await argonTrajectory();
    const project = JSON.parse(JSON.stringify(await serializeProject(saved)));
    const { app, modifierPipeline } = fakeApp();
    const draw = rstest
      .spyOn(app, "applyPipeline")
      .mockImplementation(async () => {
        const frame = await modifierPipeline.composeHead(
          app.system.trajectory.currentIndex,
        );
        expect(viewAtomCoords(frame.get("atoms"))?.x[0]).toBeCloseTo(3);
        return frame;
      });
    await hydrateProject(app, project);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(modifierPipeline.wrapEnabled).toBe(true);
    expect(app.system.trajectory.currentIndex).toBe(1);
    expect(viewAtomCoords(app.system.frame.get("atoms"))?.x[0]).toBe(13);
  });

  it("uses the timeline of a later source and restores explicit wrap off", async () => {
    const saved = fakeApp();
    saved.modifierPipeline.addSource(new MemoryDataSource(argonFrame()));
    await argonTrajectory(saved);
    await saved.app.system.seekFrame(2);
    saved.modifierPipeline.setWrapEnabled(false);
    const project = await serializeProject(saved.app);

    const { app, modifierPipeline } = fakeApp();
    modifierPipeline.setWrapEnabled(true);
    const session = new SceneSession({
      artist: app.artist,
      commandManager: app.commandManager,
      system: app.system,
      pipeline: modifierPipeline,
      setFrameIndex() {},
      clearLastRenderedFrame() {},
      renderActiveTrajectoryFrame: async () => {},
      applyPipeline: app.applyPipeline,
      isRunning: () => false,
    });
    app.addDataSource = (ds) => session.addDataSource(ds);
    await hydrateProject(app, project);
    expect(app.system.trajectory.currentIndex).toBe(2);
    expect(modifierPipeline.wrapEnabled).toBe(false);
  });

  it.each([
    0, 1, 2,
  ])("reopens a running scene with a structure matching frame %i of a variable-size trajectory", async (index) => {
    const { app, modifierPipeline } = fakeApp();
    app.applyPipeline = () =>
      modifierPipeline.composeHead(app.system.trajectory.currentIndex);
    const session = new SceneSession({
      artist: app.artist,
      commandManager: app.commandManager,
      system: app.system,
      pipeline: modifierPipeline,
      setFrameIndex() {},
      clearLastRenderedFrame() {},
      renderActiveTrajectoryFrame: async () => {},
      applyPipeline: app.applyPipeline,
      isRunning: () => true,
    });
    app.addDataSource = (ds) => session.addDataSource(ds);

    // A one-atom structure can be added at the active one-atom frame.
    const xyz = [0, 1, 2]
      .map((i) =>
        i === index
          ? '1\nLattice="10 0 0 0 10 0 0 0 10" pbc="T T T"\nAr 13 0 0\n'
          : "2\nother frame\nAr 1 0 0\nAr 2 0 0\n",
      )
      .join("");
    app.system.trajectory = new Trajectory(readFrames(xyz, "varying.xyz"));
    modifierPipeline.addSource(new FileDataSource(app.system.trajectory));
    modifierPipeline.setWrapEnabled(true);
    await app.system.seekFrame(index);
    await app.addDataSource(new MemoryDataSource(argonFrame()));
    const project = await serializeProject(app);

    await hydrateProject(app, project);
    expect(app.system.trajectory.currentIndex).toBe(index);
    expect(modifierPipeline.wrapEnabled).toBe(true);
    const frame = await modifierPipeline.composeHead(index);
    expect(viewAtomCoords(frame.get("atoms"))?.x[0]).toBeCloseTo(3);
  });

  it("resets both settings silently when opening an older document", async () => {
    const app = await argonTrajectory();
    const { pipeline, view } = await serializeProject(app);
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    await hydrateProject(app, { ...emptyProject(pipeline), view });
    expect(app.system.trajectory.currentIndex).toBe(0);
    expect(app.modifierPipeline.wrapEnabled).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    -1,
    0.5,
    "1",
    NaN,
    null,
    3,
  ])("warns and uses frame 0 for index %s", async (frameIndex) => {
    const app = await argonTrajectory();
    const project = await serializeProject(app);
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    await hydrateProject(app, { ...project, frameIndex });
    expect(app.system.trajectory.currentIndex).toBe(0);
    expect(app.modifierPipeline.wrapEnabled).toBe(true);
    expect(warn.mock.calls.flat().map(String).join(" ")).toContain(
      `frameIndex ${String(frameIndex)}`,
    );
  });

  it("warns and disables invalid wrapping without losing the saved frame", async () => {
    const app = await argonTrajectory();
    const project = await serializeProject(app);
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    await hydrateProject(app, { ...project, wrapEnabled: "yes" });
    expect(app.modifierPipeline.wrapEnabled).toBe(false);
    expect(app.system.trajectory.currentIndex).toBe(1);
    expect(warn.mock.calls.flat().join(" ")).toMatch(/wrapEnabled.*yes/);
  });
});

describe("project camera projection", () => {
  it("saves the orthographic projection and restores it on load", async () => {
    const saved = fakeApp();
    saved.modifierPipeline.addSource(
      new MemoryDataSource(argonFrame(), { filename: "ar" }),
    );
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

describe("project selections", () => {
  it("colours and clusters only oxygen in water.xyz before and after reopening a forward scope", async () => {
    const { app, modifierPipeline: pipeline } = fakeApp();
    const water = loadTextTrajectory(
      '3\nname=water Connct="[0,1,0,2]"\nO 0 0 0\nH 0.9572 0 0\nH -0.239 0.927 0\n',
      "water.xyz",
    );
    const colours: boolean[][] = [];
    const masks: number[][] = [];
    Object.assign(app, {
      async applyPipeline() {
        const frame = await pipeline.compute(0, app);
        const red = frame.get("atoms").copy(COLOR_OVERRIDE_R) as Float64Array;
        colours.push(Array.from(red, Number.isFinite));
        masks.push(
          Array.from(frame.get("atoms").copy("cluster_4") as Int32Array),
        );
      },
    });
    pipeline.addSource(
      new FileDataSource(water.trajectory, { filename: "water.xyz" }),
    );
    // Transforms are inserted before Particles, selections after it.
    const particles = new DrawAtomModifier();
    particles.enabled = false;
    pipeline.addModifier(particles);
    const oxygen = new ExpressionSelectionModifier(
      "sel",
      "element === 'O' && Math.abs(x) < 1",
      "DataSource",
    );
    pipeline.addModifier(oxygen);
    const paint = new AssignColorModifier();
    paint.selectionScopeId = oxygen.id;
    pipeline.addModifier(paint);
    const cluster = new ClusterModifier("cluster", 4);
    cluster.setMode("bonds");
    cluster.setColorScene(false);
    cluster.selectionScopeId = oxygen.id;
    pipeline.addModifier(cluster);
    await app.applyPipeline();

    const project = JSON.parse(JSON.stringify(await serializeProject(app)));
    await hydrateProject(app, project);
    expect(colours).toEqual([
      [true, false, false],
      [true, false, false],
    ]);
    expect(masks).toEqual([
      [0, -1, -1],
      [0, -1, -1],
    ]);
    const restored = pipeline
      .modifiers()
      .find((m) => m instanceof ExpressionSelectionModifier);
    expect(restored?.name).toBe("DataSource");
    expect(restored?.expression).toBe(oxygen.expression);
    expect(restored?.id).not.toBe(oxygen.id);
    expect(
      pipeline.modifiers().find((m) => m instanceof AssignColorModifier)
        ?.selectionScopeId,
    ).toBe(restored?.id);
    pipeline.clear();
  });

  it("does not repaint a different selection when a skipped producer's ID is reused", async () => {
    const { app, modifierPipeline: pipeline } = fakeApp();
    pipeline.addSource(new MemoryDataSource(argonFrame()));
    const removed = new SelectModifier("old", []);
    pipeline.addModifier(removed);
    pipeline.addModifier(new SelectModifier("other", [0]));
    const paint = new AssignColorModifier();
    paint.selectionScopeId = removed.id;
    pipeline.addModifier(paint);
    const project = await serializeProject(app);
    project.pipeline[1].type = "Unknown selection";
    await hydrateProject(app, project);
    expect(pipeline.modifiers()[0].id).toBe(removed.id);
    const frame = await pipeline.compute(0, app);
    expect(frame.get("atoms").has(COLOR_OVERRIDE_R)).toBe(false);
    pipeline.clear();
  });

  it("round-trips manual picks, type filters, expansion, overlaps and cluster settings", async () => {
    const saved = fakeApp();
    const manual = new SelectModifier("pick", [0, 2], "toggle", [1]);
    manual.highlight = false;
    manual.highlightColor = "#112233";
    const types = new SelectTypeModifier();
    types.elements = ["C", "O"];
    types.types = ["12", "Ow"];
    const expand = new ExpandSelectionModifier();
    expand.mode = "both";
    expand.cutoff = 2.1;
    const overlap = new SelectOverlappingModifier();
    overlap.setCutoff(0.8);
    const cluster = new ClusterModifier("group", 4);
    cluster.setMode("bonds");
    cluster.setRMax(1.6);
    cluster.setColorScene(false);
    const expression = new SelectModifier(
      "expr",
      "index % 2 === 0 && atom.x / 2 > -1e-3",
      "remove",
    );
    saved.modifierPipeline.addSource(new MemoryDataSource(argonFrame()));
    const modifiers = [manual, types, expand, overlap, cluster, expression];
    for (const modifier of modifiers) {
      saved.modifierPipeline.addModifier(modifier);
    }
    expand.selectionScopeId = manual.id;
    cluster.selectionScopeId = expand.id;
    const project = await serializeProject(saved.app);
    manual.setManualSelection([]);
    const { app, modifierPipeline } = fakeApp();
    await hydrateProject(app, JSON.parse(JSON.stringify(project)));
    const added = modifierPipeline.modifiers();
    expect(added).toHaveLength(6);
    expect(added[0]).toBeInstanceOf(SelectModifier);
    expect(added[0]).toMatchObject({
      selectionSource: [0, 2],
      selectedBondIds: [1],
      mode: "toggle",
      highlight: false,
      highlightColor: "#112233",
    });
    expect(added[1]).toMatchObject({
      elements: ["C", "O"],
      types: ["12", "Ow"],
    });
    expect(added[2]).toMatchObject({
      mode: "both",
      cutoff: 2.1,
      selectionScopeId: added[0].id,
    });
    expect(added[3]).toMatchObject({ cutoff: 0.8 });
    expect(added[4]).toMatchObject({
      name: "Cluster 4",
      slot: 4,
      mode: "bonds",
      rMax: 1.6,
      colorScene: false,
      selectionScopeId: added[2].id,
    });
    expect(added[5]).toMatchObject({
      selectionSource: expression.selectionSource,
      mode: "remove",
    });
  });

  it("keeps defaults for invalid parameters and reports all unknown types once", async () => {
    const { app, modifierPipeline } = fakeApp();
    const warnings: string[] = [];
    app.events.on("status-message", ({ type, text }) => {
      if (type === "warning") warnings.push(text);
    });
    await hydrateProject(
      app,
      emptyProject(
        [
          {
            type: "Expression Select",
            params: { expression: "element ==", selectionName: 7 },
          },
          { type: "Missing plugin" },
          {
            type: "Manual Select",
            params: {
              selectionSource: [-1],
              bondIds: [1.5],
              mode: "merge",
              highlight: "yes",
            },
          },
          { type: "Select Type", params: { elements: ["H", 2], types: "A" } },
          { type: "Expand Selection", params: { mode: "near", cutoff: 0 } },
          { type: "Select overlapping", params: { cutoff: -1 } },
          { type: "Missing plugin" },
          { type: "Future step" },
          {
            type: "Cluster",
            params: { slot: 2.5, mode: "all", rMax: "2", colorScene: 0 },
          },
          {
            type: "Expression Select",
            params: { expression: "globalThis.someFunction()" },
          },
          {
            type: "Manual Select",
            params: { selectionSource: "atom.constructor()" },
          },
        ].map((entry, i) => ({ ...entry, id: String(i), enabled: true })),
      ),
    );
    const added = modifierPipeline.modifiers();
    expect(added).toHaveLength(8);
    expect(added[0]).toMatchObject({
      expression: "",
      selectionName: undefined,
    });
    expect(added[1]).toMatchObject({
      selectionSource: [],
      selectedBondIds: [],
      mode: "replace",
      highlight: true,
    });
    expect(added[2]).toMatchObject({ elements: [], types: [] });
    expect(added[3]).toMatchObject({ mode: "cutoff", cutoff: 3 });
    expect(added[4]).toMatchObject({ cutoff: 0.5 });
    expect(added[5]).toMatchObject({
      slot: 1,
      mode: "cutoff",
      rMax: 3.2,
      colorScene: true,
    });
    expect(added[6]).toMatchObject({ expression: "" });
    expect(added[7]).toMatchObject({ selectionSource: [] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Missing plugin.*Future step/);
    expect(warnings[0].match(/Missing plugin/g)).toHaveLength(1);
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
    const { app, modifierPipeline } = fakeApp();
    await hydrateProject(
      app,
      emptyProject([entry("old-cp", "Coordination polyhedra")]),
    );
    expect(modifierPipeline.modifiers().map((m) => m.name)).toEqual([
      "Coordination polyhedra",
    ]);
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /Coordination polyhedra.*no "Create bonds" step and draws nothing/,
    );
  });

  it("stays quiet for the companion of a Create bonds step", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app, modifierPipeline } = fakeApp();
    await hydrateProject(
      app,
      emptyProject([
        entry("bonds", "Create bonds"),
        entry("cp", "Coordination polyhedra", "bonds"),
      ]),
    );
    expect(modifierPipeline.modifiers().map((m) => m.name)).toEqual([
      "Create bonds",
      "Coordination polyhedra",
    ]);
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/draws nothing/);
  });
});
