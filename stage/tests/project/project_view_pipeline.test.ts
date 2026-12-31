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
import { AssignColorModifier } from "../../src/modifiers/AssignColorModifier";
import { CenterOfMassModifier } from "../../src/modifiers/CenterOfMassModifier";
import { ColorByPropertyModifier } from "../../src/modifiers/ColorByPropertyModifier";
import { RadiusOfGyrationModifier } from "../../src/modifiers/RadiusOfGyrationModifier";
import { SolidLiquidModifier } from "../../src/modifiers/SolidLiquidModifier";
import { SteinhardtOrderModifier } from "../../src/modifiers/SteinhardtOrderModifier";
import { TrajectoryLinesModifier } from "../../src/modifiers/TrajectoryLinesModifier";
import { VectorFieldModifier } from "../../src/modifiers/VectorFieldModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { IsosurfaceModifier } from "../../src/pipeline/isosurface";
import type { Modifier } from "../../src/pipeline/modifier";
import { VolumeCloudModifier } from "../../src/pipeline/volume_cloud";
import { hydrateProject } from "../../src/project/hydrate";
import { carriesProjectParams } from "../../src/project/params";
import { serializeProject } from "../../src/project/serialize";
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
    modifierPipeline: {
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

describe("project color, structure and visual steps", () => {
  it("restores all ten configured steps from project JSON on an argon frame", async () => {
    const property = new ColorByPropertyModifier();
    property.columnName = "cluster_1";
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
    saved.entries.push(
      new MemoryDataSource(frame, { filename: "ar" }),
      property,
      assign,
      order,
      solid,
      vectors,
      lines,
      iso,
      cloud,
      center,
      gyration,
    );
    const project = JSON.parse(
      JSON.stringify(await serializeProject(saved.app)),
    );
    const loaded = fakeApp();
    await hydrateProject(loaded.app, project);
    expect(
      loaded.added.map(
        (mod) => carriesProjectParams(mod) && mod.toProjectParams(),
      ),
    ).toEqual([
      {
        columnName: "cluster_1",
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
      {
        onlySelection: false,
        maxAtoms: 50,
        frameStride: 3,
        color: "#ff22bb",
        opacity: 0.25,
      },
      { channel: "diff", isovalue: 0.03, showNegative: true },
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
      new TrajectoryLinesModifier(),
      new IsosurfaceModifier(),
      new VolumeCloudModifier(),
      new CenterOfMassModifier(),
      new RadiusOfGyrationModifier(),
    ];
    const { app, added } = fakeApp();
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
      categorical: "false",
    });
    expect(property.range).toEqual({ min: -1, max: 2 });
    expect(property.columnName).toBe("x");
    expect(property.categorical).toBe(false);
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
