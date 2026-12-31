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
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { readFrames } from "../../src/io/reader";
import { AffineTransformationModifier } from "../../src/modifiers/AffineTransformationModifier";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { EditTypesModifier } from "../../src/modifiers/EditTypesModifier";
import { FreezePropertyModifier } from "../../src/modifiers/FreezePropertyModifier";
import { ReplicateModifier } from "../../src/modifiers/ReplicateModifier";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { UnwrapTrajectoriesModifier } from "../../src/modifiers/UnwrapTrajectoriesModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import type { Modifier } from "../../src/pipeline/modifier";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext } from "../../src/pipeline/types";
import { hydrateProject } from "../../src/project/hydrate";
import {
  serializeProject,
  serializeProjectJson,
} from "../../src/project/serialize";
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
function fakeApp(pipeline?: ModifierPipeline) {
  const scene = new Scene(new NullEngine());
  const camera = new ArcRotateCamera("cam", 0, 1, 20, Vector3.Zero(), scene);
  const entries: unknown[] = [];
  const added: Modifier[] = [];
  const app = {
    events: new EventEmitter<MolvisEventMap>(),
    system: { resetToEmpty() {}, trajectory: null },
    world: {
      camera,
      scene,
      viewportSettings: new ViewportSettings(scene, camera),
      renderOnce() {},
    },
    modifierPipeline: pipeline ?? {
      getEntries: () => entries,
      clear: () => {
        entries.length = 0;
      },
      addSource: (ds: unknown) => entries.push(ds),
      addModifier: (mod: Modifier) => {
        entries.push(mod);
        added.push(mod);
      },
    },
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
    addDataSource: async (ds: unknown) => entries.push(ds),
  } as unknown as MolvisApp;
  return { app, entries, added };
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
    saved.entries.push(
      new MemoryDataSource(cell, { filename }),
      slice,
      affine,
      replicate,
      compute,
      freeze,
      edit,
      unwrap,
    );

    const pipeline = new ModifierPipeline();
    const { app } = fakeApp(pipeline);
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
    const { app, added } = fakeApp();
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
