import { NullEngine, Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import type { AdvancedDynamicTexture, TextBlock } from "@babylonjs/gui";
import { afterEach } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import type { AtomAnchored, OverlayEventMap } from "../../src/overlays/types";
import { SceneIndex } from "../../src/scene_index";

let engine: NullEngine;
afterEach(() => engine.dispose());

/** Stage history with a real scene and canvas IDs, without the browser GUI. */
export function overlayHost() {
  engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new UniversalCamera("camera", new Vector3(1, 2, -2), scene);
  scene.setTransformMatrix(
    camera.getViewMatrix(),
    camera.getProjectionMatrix(),
  );
  const labels = new Set<TextBlock>();
  const texture = {
    addControl: (label: TextBlock) => labels.add(label),
    removeControl: (label: TextBlock) => labels.delete(label),
  };
  class TestOverlays extends OverlayManager {
    override get labelTexture() {
      return texture as unknown as AdvancedDynamicTexture;
    }
  }
  const overlays = new TestOverlays(scene);
  const sceneIndex = new SceneIndex();
  const { atoms } = sceneIndex.metaRegistry;
  function place(atomId: number, x: number) {
    atoms.setEdit(atomId, {
      type: "atom",
      atomId,
      element: "C",
      position: { x, y: 2, z: 3 },
    });
  }
  place(7, 1);
  place(9, 4);
  const events = new EventEmitter<MolvisEventMap>();
  function record(source: EventEmitter<OverlayEventMap>) {
    const log: string[] = [];
    source.on("overlay-added", ({ overlay }) => log.push(`+${overlay.id}`));
    source.on("overlay-removed", ({ id }) => log.push(`-${id}`));
    source.on("overlay-changed", ({ overlay }) => log.push(`~${overlay.id}`));
    return log;
  }
  const app = {
    scene,
    world: { scene, sceneIndex },
    overlayManager: overlays,
    events,
    styleManager: { getAtomStyle: () => ({ radius: 0.8 }) },
    syncAnchoredOverlay(overlay: Partial<AtomAnchored>) {
      const id = overlay.getAnchorAtomId?.() ?? -1;
      if (id < 0) return;
      const meta = atoms.getMeta(id);
      if (!meta) throw new Error("Missing canvas atom");
      const { x, y, z } = meta.position;
      overlay.syncToAtomPosition?.(x, y, z);
    },
  } as unknown as MolvisApp;
  return {
    app,
    scene,
    overlays,
    history: new CommandManager(app),
    labels,
    place,
    changes: record(events),
    registryChanges: record(overlays),
  };
}
