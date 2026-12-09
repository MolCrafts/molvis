import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { chain, services } from "./scene_fixture";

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
    const ligand = await scene.load(
      "ligand",
      new MemoryDataSource(chain(1, "O")),
    );
    expect(ligand.sceneIndex.meshRegistry.getAtomState()?.frameOffset).toBe(1);
  });

  it("removing an object disposes its layers and forgets it", async () => {
    const scene = new MolecularScene(services());
    const ligand = await scene.load(
      "ligand",
      new MemoryDataSource(chain(1, "O")),
    );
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
