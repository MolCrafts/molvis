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
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { viewAtomCoords } from "../../src/io/atom_coords";
import { readFrames } from "../../src/io/reader";
import {
  FileDataSource,
  MemoryDataSource,
} from "../../src/pipeline/data_source";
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
