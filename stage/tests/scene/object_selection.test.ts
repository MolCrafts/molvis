import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { PICK_TARGET, PickLayers } from "../../src/scene/pick_layers";
import { chain, services } from "./scene_fixture";

async function twoObjects() {
  const scene = new MolecularScene(services());
  const protein = await scene.load("protein", new MemoryDataSource(chain(3)));
  const ligand = await scene.load(
    "ligand",
    new MemoryDataSource(chain(2, "O")),
  );
  return { scene, protein, ligand };
}

function color(object: MolecularObject, slot: number): number[] {
  const state = object.sceneIndex.meshRegistry.getAtomState();
  const data = state?.buffers.get("instanceColor")?.data;
  if (!data) throw new Error("no atom colors");
  return Array.from(data.subarray(slot * 4, slot * 4 + 4));
}

describe("selection keyed by object and atom", () => {
  it("selects atoms in the object that owns them", async () => {
    const { scene, protein, ligand } = await twoObjects();
    scene.select([{ objectId: ligand.id, atomId: 1 }]);

    expect([...ligand.selection.getSelectedAtomIds()]).toEqual([1]);
    expect(protein.selection.getSelectedAtomIds().size).toBe(0);
    expect(scene.selectedAtoms()).toEqual([{ objectId: ligand.id, atomId: 1 }]);
  });

  it("highlights only the owning object's layer", async () => {
    const { scene, protein, ligand } = await twoObjects();
    const proteinBefore = color(protein, 1);
    const ligandBefore = color(ligand, 1);
    scene.select([{ objectId: ligand.id, atomId: 1 }]);

    expect(color(protein, 1)).toEqual(proteinBefore);
    expect(color(ligand, 1)).not.toEqual(ligandBefore);
  });

  it("replaces the selection across objects", async () => {
    const { scene, protein, ligand } = await twoObjects();
    scene.select([{ objectId: ligand.id, atomId: 0 }]);
    scene.select([
      { objectId: protein.id, atomId: 2 },
      { objectId: protein.id, atomId: 0 },
    ]);

    expect(ligand.selection.getSelectedAtomIds().size).toBe(0);
    expect(scene.selectedAtoms()).toEqual([
      { objectId: protein.id, atomId: 0 },
      { objectId: protein.id, atomId: 2 },
    ]);
  });

  it("rejects an atom of an object that is not in the scene", async () => {
    const { scene } = await twoObjects();
    expect(() => scene.select([{ objectId: "nope", atomId: 0 }])).toThrow(
      /nope/,
    );
  });
});

describe("pick layers", () => {
  it("gives every object's atom and bond layer its own id range", async () => {
    const { scene, protein, ligand } = await twoObjects();
    const layers = new PickLayers();
    const assigned = layers.assign(scene.objects);

    // Ranges are contiguous and disjoint: each starts where the last ends.
    let next = 0;
    for (const layer of assigned) {
      expect(layer.base).toBe(next);
      expect(layer.count).toBe(layer.mesh.forcedInstanceCount);
      next += layer.count;
    }

    const ligandAtoms = assigned.find(
      (l) => l.object === ligand && l.target === PICK_TARGET.atom,
    );
    if (!ligandAtoms) throw new Error("no ligand atom layer");
    expect(ligandAtoms.mesh).toBe(ligand.artist.atomMesh);
    // The shader writes base + instance + 1; 0 is the cleared background.
    const hit = layers.resolve(ligandAtoms.base + 1 + 1);
    expect(hit?.layer).toBe(ligandAtoms);
    expect(hit?.instance).toBe(1);
    expect(
      assigned.some(
        (l) => l.object === protein && l.target === PICK_TARGET.bond,
      ),
    ).toBe(true);
    expect(layers.resolve(0)).toBeUndefined();
    expect(layers.resolve(next + 1)).toBeUndefined();
  });

  it("skips hidden objects", async () => {
    const { scene, protein } = await twoObjects();
    protein.visible = false;
    const assigned = new PickLayers().assign(scene.objects);
    expect(assigned.some((l) => l.object === protein)).toBe(false);
  });
});
