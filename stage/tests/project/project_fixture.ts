import { ArcRotateCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../../src/app";
import { BALL_AND_STICK } from "../../src/artist/representation";
import { StyleManager } from "../../src/artist/style_manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { Measurements } from "../../src/measure/measurements";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import type { Modifier } from "../../src/pipeline/modifier";
import {
  MolecularObject,
  type SceneServices,
} from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { DEFAULT_SETTING, Settings } from "../../src/settings";
import { ViewportSettings } from "../../src/viewport_settings";

const LIGHTING = { lightDir: [0, 0, -1], ambient: 0.3, diffuse: 0.5 };
const EFFECTS = {
  outlineEnabled: true,
  atomOutline: 0.1,
  bondOutline: 0.2,
  ssao: false,
  shadows: false,
  dof: false,
};

export function argonFrame(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["Ar"]);
  atoms.set("x", new Float64Array([0]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  frame.set("atoms", atoms);
  return frame;
}

/**
 * Enough of an app for serialize → hydrate: real objects, pipelines and
 * style around a NullEngine scene; settings and background kept as values.
 */
export function fakeApp() {
  const scene = new Scene(new NullEngine());
  const camera = new ArcRotateCamera("cam", 0, 1, 20, Vector3.Zero(), scene);
  const values = {
    lighting: LIGHTING,
    effects: EFFECTS,
    grid: DEFAULT_SETTING.grid,
    background: "#000000",
  };
  const services = {
    events: new EventEmitter<MolvisEventMap>(),
    world: {
      camera,
      scene,
      viewportSettings: new ViewportSettings(scene, camera),
      renderOnce() {},
    },
    styleManager: new StyleManager(scene),
    overlayManager: new OverlayManager(scene),
    config: { useRightHandedSystem: false },
    settings: {
      getLighting: () => values.lighting,
      getEffects: () => values.effects,
      getGrid: () => values.grid,
      setLighting(next: typeof LIGHTING) {
        values.lighting = next;
      },
      setEffects(next: typeof EFFECTS) {
        values.effects = next;
      },
      setGrid(next: typeof values.grid) {
        values.grid = Settings.resolveGrid(next, values.grid);
      },
    },
  };
  const primary = new MolecularObject(
    "primary",
    "Molecule",
    services as unknown as SceneServices,
  );
  const objects = new MolecularScene(services as unknown as SceneServices);
  objects.adopt(primary);
  const app = {
    ...services,
    world: { ...services.world, sceneIndex: primary.sceneIndex },
    scene,
    primary,
    objects,
    syncAnchoredOverlay() {},
    measurements: new Measurements(services.events, (atomId) => {
      const meta = primary.sceneIndex.metaRegistry.atoms.getMeta(atomId);
      return meta
        ? new Vector3(meta.position.x, meta.position.y, meta.position.z)
        : null;
    }),
    system: primary.system,
    modifierPipeline: primary.pipeline,
    getBackgroundColor: () => values.background,
    setBackgroundColor(color: string) {
      values.background = color;
    },
    applyPipeline: async () => {
      await primary.render();
    },
  } as unknown as MolvisApp;
  return { app, values };
}

/** The modifiers of `app`'s primary pipeline, in order. */
export function modifiers(app: MolvisApp): Modifier[] {
  return [...app.modifierPipeline.modifiers()];
}

/** Put an argon source in `app`'s primary pipeline. */
export function addArgon(app: MolvisApp): MemoryDataSource {
  const source = new MemoryDataSource(argonFrame(), { filename: "ar" });
  app.modifierPipeline.addSource(source);
  return source;
}

export function emptyProject(pipeline: unknown[] = []) {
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

/** A v3 document of one object holding `pipeline`, on {@link emptyProject}'s view. */
export function v3Project(pipeline: unknown[] = [], object = {}) {
  const { pipeline: _, ...head } = emptyProject();
  return {
    ...head,
    format: "molvis.project/v3",
    version: 3,
    settings: { grid: {} },
    overlays: [],
    measurements: {
      format: { distanceUnit: "angstrom", angleUnit: "degrees", precision: 2 },
      items: [],
    },
    plugins: {},
    objects: [
      {
        id: "primary",
        name: "Molecule",
        visible: true,
        transform: {
          position: [0, 0, 0],
          rotation: [0, 0, 0, 1],
          scaling: [1, 1, 1],
        },
        pipeline,
        selections: [],
        layers: [],
        frame: 0,
        wrap: false,
        ...object,
      },
    ],
  };
}
