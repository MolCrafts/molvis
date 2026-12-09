import { ArcRotateCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { StyleManager } from "../../src/artist/style_manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import type { SceneServices } from "../../src/scene/molecular_object";
import { DEFAULT_SETTING } from "../../src/settings";

/** Shared services over a NullEngine scene. */
export function services(): SceneServices {
  const scene = new Scene(new NullEngine());
  const camera = new ArcRotateCamera("cam", 0, 1, 20, Vector3.Zero(), scene);
  return {
    world: { scene, camera, renderOnce() {} },
    styleManager: new StyleManager(scene),
    events: new EventEmitter<MolvisEventMap>(),
    overlayManager: new OverlayManager(scene),
    settings: {
      getLighting: () => DEFAULT_SETTING.lighting,
      getEffects: () => DEFAULT_SETTING.effects,
    },
    config: { useRightHandedSystem: false },
  };
}

/** `n` atoms of `element` along x, 1.5 Å apart. */
export function chain(n: number, element = "C"): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", Array<string>(n).fill(element));
  atoms.set(
    "x",
    Float64Array.from({ length: n }, (_, i) => 1.5 * i),
  );
  atoms.set("y", new Float64Array(n));
  atoms.set("z", new Float64Array(n));
  frame.set("atoms", atoms);
  return frame;
}
