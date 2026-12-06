import { ArcRotateCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { StyleManager } from "../../src/artist/style_manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import type { SceneServices } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { DEFAULT_SETTING } from "../../src/settings";

function services(): SceneServices {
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

function atom(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["O"]);
  atoms.set("x", new Float64Array([0]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  frame.set("atoms", atoms);
  return frame;
}

describe("MolecularScene", () => {
  it("creates objects with distinct ids in insertion order", () => {
    const scene = new MolecularScene(services());
    const protein = scene.create("protein");
    const ligand = scene.create("ligand");
    expect(protein.id).not.toBe(ligand.id);
    expect(scene.objects.map((o) => o.name)).toEqual(["protein", "ligand"]);
    expect(scene.get(ligand.id)).toBe(ligand);
  });

  it("loads a source into a new object and draws it", async () => {
    const scene = new MolecularScene(services());
    const ligand = await scene.load("ligand", new MemoryDataSource(atom()));
    expect(ligand.sceneIndex.meshRegistry.getAtomState()?.frameOffset).toBe(1);
  });

  it("removing an object disposes its layers and forgets it", async () => {
    const scene = new MolecularScene(services());
    const ligand = await scene.load("ligand", new MemoryDataSource(atom()));
    const mesh = ligand.artist.atomMesh;
    expect(scene.remove(ligand.id)).toBe(true);
    expect(scene.get(ligand.id)).toBeUndefined();
    expect(ligand.root.isDisposed()).toBe(true);
    expect(mesh.isDisposed()).toBe(true);
    expect(scene.remove(ligand.id)).toBe(false);
  });

  it("adopts an existing object", () => {
    const shared = services();
    const scene = new MolecularScene(shared);
    const primary = scene.create("primary");
    const other = new MolecularScene(shared);
    other.adopt(primary);
    expect(other.get(primary.id)).toBe(primary);
    expect(() => other.adopt(primary)).toThrow(/already/);
  });
});
