import { ArcRotateCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { StyleManager } from "../../src/artist/style_manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import {
  MolecularObject,
  type SceneServices,
} from "../../src/scene/molecular_object";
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

/** `n` carbon atoms along x, 1.5 Å apart. */
function chain(n: number): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", Array<string>(n).fill("C"));
  atoms.set(
    "x",
    Float64Array.from({ length: n }, (_, i) => 1.5 * i),
  );
  atoms.set("y", new Float64Array(n));
  atoms.set("z", new Float64Array(n));
  frame.set("atoms", atoms);
  return frame;
}

async function loaded(
  shared: SceneServices,
  id: string,
  atoms: number,
): Promise<MolecularObject> {
  const object = new MolecularObject(id, id, shared);
  await object.addSource(new MemoryDataSource(chain(atoms)));
  await object.render();
  return object;
}

describe("MolecularObject", () => {
  it("draws each object from its own source into its own layers", async () => {
    const shared = services();
    const protein = await loaded(shared, "protein", 3);
    const ligand = await loaded(shared, "ligand", 2);

    const proteinAtoms = protein.sceneIndex.meshRegistry.getAtomState();
    const ligandAtoms = ligand.sceneIndex.meshRegistry.getAtomState();
    expect(proteinAtoms?.frameOffset).toBe(3);
    expect(ligandAtoms?.frameOffset).toBe(2);
    expect(protein.artist.atomMesh).not.toBe(ligand.artist.atomMesh);
    expect(protein.pipeline).not.toBe(ligand.pipeline);
  });

  it("hangs its layers under its own transform node", async () => {
    const shared = services();
    const protein = await loaded(shared, "protein", 3);
    expect(protein.artist.atomMesh.parent).toBe(protein.root);
    expect(protein.artist.bondMesh.parent).toBe(protein.root);

    protein.root.position = new Vector3(5, 0, 0);
    protein.root.computeWorldMatrix(true);
    protein.artist.atomMesh.computeWorldMatrix(true);
    expect(protein.artist.atomMesh.getWorldMatrix().m[12]).toBeCloseTo(5);
  });

  it("hides and shows one object without touching another", async () => {
    const shared = services();
    const protein = await loaded(shared, "protein", 3);
    const ligand = await loaded(shared, "ligand", 2);

    protein.visible = false;
    expect(protein.root.isEnabled()).toBe(false);
    expect(ligand.root.isEnabled()).toBe(true);
    protein.visible = true;
    expect(protein.root.isEnabled()).toBe(true);
  });
});
