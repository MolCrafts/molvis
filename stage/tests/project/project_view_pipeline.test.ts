import { readFileSync } from "node:fs";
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
import { AffineTransformationModifier } from "../../src/modifiers/AffineTransformationModifier";
import { AssignColorModifier } from "../../src/modifiers/AssignColorModifier";
import { BoundaryModifier } from "../../src/modifiers/BoundaryModifier";
import { CenterOfMassModifier } from "../../src/modifiers/CenterOfMassModifier";
import { ClusterModifier } from "../../src/modifiers/ClusterModifier";
import { ColorByPropertyModifier } from "../../src/modifiers/ColorByPropertyModifier";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { EditTypesModifier } from "../../src/modifiers/EditTypesModifier";
import { ExpandSelectionModifier } from "../../src/modifiers/ExpandSelectionModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { FreezePropertyModifier } from "../../src/modifiers/FreezePropertyModifier";
import { RadiusOfGyrationModifier } from "../../src/modifiers/RadiusOfGyrationModifier";
import { ReplicateModifier } from "../../src/modifiers/ReplicateModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { SelectOverlappingModifier } from "../../src/modifiers/SelectOverlappingModifier";
import { SelectTypeModifier } from "../../src/modifiers/SelectTypeModifier";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { SolidLiquidModifier } from "../../src/modifiers/SolidLiquidModifier";
import { SteinhardtOrderModifier } from "../../src/modifiers/SteinhardtOrderModifier";
import { TrajectoryLinesModifier } from "../../src/modifiers/TrajectoryLinesModifier";
import { UnwrapTrajectoriesModifier } from "../../src/modifiers/UnwrapTrajectoriesModifier";
import { VectorFieldModifier } from "../../src/modifiers/VectorFieldModifier";
import {
  FileDataSource,
  MemoryDataSource,
} from "../../src/pipeline/data_source";
import { DrawAtomModifier } from "../../src/pipeline/draw_atom";
import { IsosurfaceModifier } from "../../src/pipeline/isosurface";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext } from "../../src/pipeline/types";
import { VolumeCloudModifier } from "../../src/pipeline/volume_cloud";
import { hydrateProject } from "../../src/project/hydrate";
import { carriesProjectParams } from "../../src/project/params";
import {
  serializeProject,
  serializeProjectJson,
} from "../../src/project/serialize";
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

it("reopens COD 9011998 silicon with its cell and symmetry for Boundary", async () => {
  const file = new URL("../fixtures/si_cod_9011998.cif", import.meta.url);
  const [cell] = readFrames(readFileSync(file, "utf8"), "silicon.cif");
  const saved = fakeApp();
  saved.modifierPipeline.addSource(
    new MemoryDataSource(cell, { filename: "silicon.cif" }),
  );
  const project = JSON.parse(JSON.stringify(await serializeProject(saved.app)));
  const loaded = fakeApp();
  await hydrateProject(loaded.app, project);

  const restored = await loaded.app.system.trajectory.frame(0);
  expect(restored.getMeta("symops")).toEqual(cell.getMeta("symops"));
  expect(restored.box?.h().toCopy()).toEqual(cell.box?.h().toCopy());
  expect(restored.box?.origin().toCopy()).toEqual(cell.box?.origin().toCopy());
  expect(restored.box?.pbc()).toEqual(cell.box?.pbc());
  expect(restored.get("atoms").nRows).toBe(8);
  expect(new BoundaryModifier().matches(restored)).toBe(true);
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

describe("project modification steps", () => {
  it("reopens the silicon CIF with all seven steps and computes the saved 2 × 3 × 4 supercell", async () => {
    const filename = "si_cod_9011998.cif";
    const [cell] = readFrames(
      readFileSync(
        new URL("../fixtures/si_cod_9011998.cif", import.meta.url),
        "utf8",
      ),
      filename,
    );
    const saved = fakeApp();
    const slice = new SliceModifier();
    slice.apply(cell, createDefaultContext(cell, saved.app));
    slice.normal = [0, 1, 0];
    slice.offset = 0.25;
    slice.slabThickness = 0.75;
    slice.isSlab = true;
    slice.invert = true;
    const affine = new AffineTransformationModifier();
    affine.setMatrix([1, 0.5, 0, 0, 2, 0, 0, 0, 1]);
    affine.setTranslation([-1, 2, 3]);
    affine.setTransformCell(false);
    const replicate = new ReplicateModifier();
    replicate.setCounts(2, 3, 4);
    replicate.setAdjustBox(false);
    const compute = new ComputePropertyModifier();
    compute.setExpression("Math.sqrt(x*x + y*y + z*z)");
    compute.setOutputColumn("radius");
    const freeze = new FreezePropertyModifier();
    freeze.setColumn("radius");
    const edit = new EditTypesModifier();
    edit.setElement(null);
    edit.setTypeValue("Si1");
    const unwrap = new UnwrapTrajectoriesModifier();
    unwrap.setMoleculeAware(false);
    saved.modifierPipeline.addSource(new MemoryDataSource(cell, { filename }));
    const modifiers = [slice, affine, replicate, compute, freeze, edit, unwrap];
    for (const modifier of modifiers) {
      saved.modifierPipeline.addModifier(modifier);
    }

    const { app, modifierPipeline: pipeline } = fakeApp();
    await hydrateProject(
      app,
      JSON.parse(await serializeProjectJson(saved.app)),
    );
    const output = await pipeline.compute(0, app);
    const steps = pipeline.modifiers();
    expect(steps).toMatchObject([
      {
        normal: [0, 1, 0],
        offset: 0.25,
        slabThickness: 0.75,
        isSlab: true,
        invert: true,
      },
      {
        matrix: [1, 0.5, 0, 0, 2, 0, 0, 0, 1],
        translation: [-1, 2, 3],
        transformCell: false,
      },
      { nx: 2, ny: 3, nz: 4, adjustBox: false },
      { expression: "Math.sqrt(x*x + y*y + z*z)", outputColumn: "radius" },
      { column: "radius" },
      { element: null, typeValue: "Si1" },
      { moleculeAware: false },
    ]);
    expect(
      (steps[0] as SliceModifier).visibilityMask?.filter(Boolean),
    ).toHaveLength(6);
    const atoms = output.get("atoms");
    expect(atoms.nRows).toBe(8 * 2 * 3 * 4);
    expect((atoms.view("radius") as Float64Array)[0]).toBeCloseTo(
      Math.sqrt(14),
    );
    expect((atoms.copy("type") as string[])[0]).toBe("Si1");
  });

  it("uses the default counts and centers a slice for entries without params", async () => {
    const { app, modifierPipeline } = fakeApp();
    await hydrateProject(
      app,
      emptyProject(
        ["Slice", "Replicate"].map((type) => ({
          type,
          id: type,
          enabled: true,
          selection_scope_id: null,
          source_owner_id: null,
        })),
      ),
    );
    const added = modifierPipeline.modifiers();
    const frame = argonFrame();
    frame.get("atoms").set("x", new Float64Array([7]));
    await added[0].apply(frame, createDefaultContext(frame, app));
    expect(added[0]).toMatchObject({ offset: 7, slabThickness: 0 });
    expect(added[1]).toMatchObject({ nx: 1, ny: 1, nz: 1, adjustBox: true });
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

describe("project color, structure and visual steps", () => {
  it("restores all ten configured steps from project JSON on an argon frame", async () => {
    const property = new ColorByPropertyModifier();
    property.columnName = "cluster_1";
    property.colorMap = "grayscale";
    property.reverse = true;
    property.range = { min: -1, max: 4 };
    property.clampOutOfRange = false;
    property.categorical = true;
    const assign = new AssignColorModifier();
    assign.setPrimaryColor("#aBc123");

    const order = new SteinhardtOrderModifier();
    order.setLValues([4, 8]);
    order.setColorL(8);
    order.setCutoff(2.5);
    order.setAverage(true);
    order.setWl(true);
    order.setWlNormalize(true);
    order.setColorScene(false);
    const solid = new SolidLiquidModifier();
    solid.setL(4);
    solid.setCutoff(4.5);
    solid.setQThreshold(0.65);
    solid.setNThreshold(5);
    solid.setNormalizeQ(false);
    solid.setColorScene(false);
    solid.setSolidColor("#119944");
    solid.setLiquidColor("#eebb33");

    const vectors = new VectorFieldModifier("velocities", {
      xCol: "xu",
      yCol: "yu",
      zCol: "zu",
      vxCol: "vx",
      vyCol: "vy",
      vzCol: "vz",
      scale: 0.2,
      colorMode: "uniform",
      color: "#2233aa",
      maxArrows: 250,
      shaftRadius: 0.04,
    });
    const lines = new TrajectoryLinesModifier();
    lines.setOnlySelection(false);
    lines.setMaxAtoms(50);
    lines.setFrameStride(3);
    lines.setColor("#ff22bb");
    lines.setOpacity(0.25);

    const iso = new IsosurfaceModifier();
    iso.setChannel("diff");
    iso.setIsovalue(0.03);
    iso.setShowNegative(true);
    const cloud = new VolumeCloudModifier();
    cloud.setChannel("total");
    cloud.setStyle({
      color: [0.1, 0.7, 0.5],
      opacity: 0.3,
      threshold: 0.15,
      stride: 2,
      showPbcImages: true,
    });
    const center = new CenterOfMassModifier();
    const gyration = new RadiusOfGyrationModifier();
    for (const mod of [center, gyration]) {
      mod.setMaskColumn("cluster_1");
      mod.setUseMassColumn(false);
      mod.setMarkerRadius(0.2);
    }
    gyration.setShowCenters(false);
    gyration.setWireOpacity(0.8);

    const saved = fakeApp();
    const frame = argonFrame();
    frame.get("atoms").set("cluster_1", new Int32Array([1]));
    saved.modifierPipeline.addSource(
      new MemoryDataSource(frame, { filename: "ar" }),
    );
    for (const modifier of [
      property,
      assign,
      order,
      solid,
      vectors,
      iso,
      lines,
      cloud,
      center,
      gyration,
    ]) {
      saved.modifierPipeline.addModifier(modifier, { attachDraw: false });
    }
    const project = JSON.parse(
      JSON.stringify(await serializeProject(saved.app)),
    );
    const loaded = fakeApp();
    await hydrateProject(loaded.app, project);
    const added = loaded.modifierPipeline.modifiers();
    expect(
      added.map((mod) => carriesProjectParams(mod) && mod.toProjectParams()),
    ).toEqual([
      {
        columnName: "cluster_1",
        colorMap: "grayscale",
        reverse: true,
        range: { min: -1, max: 4 },
        clampOutOfRange: false,
        categorical: true,
      },
      { primaryColor: "#aBc123" },
      {
        lValues: [4, 8],
        colorL: 8,
        cutoff: 2.5,
        average: true,
        wl: true,
        wlNormalize: true,
        colorScene: false,
      },
      {
        l: 4,
        cutoff: 4.5,
        qThreshold: 0.65,
        nThreshold: 5,
        normalizeQ: false,
        colorScene: false,
        solidColor: "#119944",
        liquidColor: "#eebb33",
      },
      vectors.config,
      { channel: "diff", isovalue: 0.03, showNegative: true },
      {
        onlySelection: false,
        maxAtoms: 50,
        frameStride: 3,
        color: "#ff22bb",
        opacity: 0.25,
      },
      { channel: "total", ...cloud.style },
      { maskColumn: "cluster_1", useMassColumn: false, markerRadius: 0.2 },
      {
        maskColumn: "cluster_1",
        useMassColumn: false,
        markerRadius: 0.2,
        showCenters: false,
        wireOpacity: 0.8,
      },
    ]);
  });

  it("opens older entries without params with the factory defaults", async () => {
    const defaults = [
      new ColorByPropertyModifier(),
      new AssignColorModifier(),
      new SteinhardtOrderModifier(),
      new SolidLiquidModifier(),
      new VectorFieldModifier(),
      new IsosurfaceModifier(),
      new TrajectoryLinesModifier(),
      new VolumeCloudModifier(),
      new CenterOfMassModifier(),
      new RadiusOfGyrationModifier(),
    ];
    const { app, modifierPipeline } = fakeApp();
    await hydrateProject(
      app,
      emptyProject(
        defaults.map((mod) => ({
          id: mod.id,
          type: mod.name,
          enabled: true,
          selection_scope_id: null,
          source_owner_id: null,
        })),
      ),
    );
    const added = modifierPipeline.modifiers();
    expect(
      added.map((mod) => carriesProjectParams(mod) && mod.toProjectParams()),
    ).toEqual(defaults.map((mod) => mod.toProjectParams()));
  });

  it("distinguishes automatic limits and thresholds from invalid input and zero", () => {
    const property = new ColorByPropertyModifier();
    property.columnName = "x";
    const frame = argonFrame();
    property.inspect(frame);
    expect(property.detectedRange).toEqual({ min: 0, max: 0 });
    const automatic = JSON.parse(JSON.stringify(property.toProjectParams()));
    property.range = { min: -1, max: 2 };
    property.fromProjectParams({
      range: { min: 0, max: Infinity },
      columnName: 42,
      colorMap: "unknown",
      reverse: "true",
      categorical: "false",
    });
    expect(property.range).toEqual({ min: -1, max: 2 });
    expect(property.columnName).toBe("x");
    expect(property.categorical).toBe(false);
    expect(property.colorMap).toBe("viridis");
    expect(property.reverse).toBe(false);
    property.fromProjectParams(automatic);
    expect(property.range).toBeNull();
    frame.free();

    const solid = new SolidLiquidModifier();
    const defaults = JSON.parse(JSON.stringify(solid.toProjectParams()));
    solid.fromProjectParams({
      qThreshold: 0,
      nThreshold: 0,
      solidColor: "#AABBCC",
    });
    solid.fromProjectParams({
      qThreshold: "0.4",
      nThreshold: NaN,
      solidColor: "#gggggg",
    });
    expect(solid.qThreshold).toBe(0);
    expect(solid.nThreshold).toBe(0);
    expect(solid.solidColor).toBe("#AABBCC");
    solid.fromProjectParams(defaults);
    expect(solid.qThreshold).toBeNull();
    expect(solid.nThreshold).toBeNull();
  });

  it("ignores malformed fields independently on already configured steps", () => {
    const vectors = new VectorFieldModifier("forces", {
      colorMode: "direction",
      scale: 3,
    });
    vectors.fromProjectParams({
      vxCol: false,
      colorMode: "rainbow",
      scale: Infinity,
      color: "#zzz",
      maxArrows: 12,
    });
    expect(vectors.config).toMatchObject({
      vxCol: "fx",
      colorMode: "direction",
      scale: 3,
      color: "#4488ff",
      maxArrows: 12,
    });
    const order = new SteinhardtOrderModifier();
    order.setLValues([4, 8]);
    order.fromProjectParams({
      lValues: [6, "8"],
      colorL: "8",
      cutoff: NaN,
      average: "true",
    });
    expect(order.lValues).toEqual([4, 8]);
    expect(order.colorL).toBe(4);
    expect(order.cutoff).toBe(3);
    expect(order.average).toBe(false);
    const assign = new AssignColorModifier();
    assign.setPrimaryColor("#123456");
    assign.fromProjectParams({ primaryColor: ["#00AAFF"] });
    expect(assign.primaryColor).toBe("#123456");
    const cloud = new VolumeCloudModifier();
    cloud.setStyle({ color: [1, 0, 0] });
    for (const color of [
      [0, 1],
      [1, 2, 3],
      [0, "1", 0],
      [NaN, 0, 1],
      "#000000",
    ]) {
      cloud.fromProjectParams({ color });
      expect(cloud.style.color).toEqual([1, 0, 0]);
    }
  });
});
