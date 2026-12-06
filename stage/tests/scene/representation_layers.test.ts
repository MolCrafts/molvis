import { Color3 } from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { BALL_AND_STICK, SPACEFILL } from "../../src/artist/representation";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { getVanDerWaalsRadius } from "../../src/system/elements";
import { services } from "./scene_fixture";

/** C–O–C along x with both bonds. */
function ether(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["C", "O", "C"]);
  atoms.set("x", new Float64Array([0, 1.4, 2.8]));
  atoms.set("y", new Float64Array(3));
  atoms.set("z", new Float64Array(3));
  frame.set("atoms", atoms);
  const bonds = new Block();
  bonds.set("atomi", toDomainUint([0, 1]));
  bonds.set("atomj", toDomainUint([1, 2]));
  frame.set("bonds", bonds);
  return frame;
}

async function loaded(): Promise<MolecularObject> {
  const scene = new MolecularScene(services());
  return scene.load("ether", new MemoryDataSource(ether()));
}

function radii(object: MolecularObject, layerId: string): number[] {
  const drawing = object.layerDrawing(layerId);
  const state = drawing?.artist.atomMesh;
  const data = drawing?.sceneIndex.meshRegistry
    .getAtomState()
    ?.buffers.get("instanceData")?.data;
  if (!state || !data) throw new Error(`layer ${layerId} drew no atoms`);
  const count = state.forcedInstanceCount;
  return Array.from({ length: count }, (_, i) => data[i * 4 + 3]);
}

describe("representation layers", () => {
  it("starts with no layer beyond the pipeline's default drawing", async () => {
    const object = await loaded();
    expect(object.layers.list()).toEqual([]);
    expect(object.sceneIndex.meshRegistry.getAtomState()?.frameOffset).toBe(3);
  });

  it("draws an atom in every layer that selects it", async () => {
    const object = await loaded();
    const oxygens = object.layers.add({
      name: "oxygen",
      selection: "element O",
      representation: SPACEFILL,
    });
    await object.render();

    // The default layer still draws all three atoms…
    expect(object.sceneIndex.meshRegistry.getAtomState()?.frameOffset).toBe(3);
    // …and the layer draws the oxygen again, at its own (vdW) radius.
    expect(radii(object, oxygens.id)).toEqual([
      Math.fround(getVanDerWaalsRadius("O")),
    ]);
    expect(object.layerDrawing(oxygens.id)?.artist.atomMesh.parent).toBe(
      object.root,
    );
  });

  it("keeps only the bonds between a layer's atoms", async () => {
    const object = await loaded();
    const left = object.layers.add({
      name: "left",
      selection: "x < 2",
      representation: BALL_AND_STICK,
    });
    await object.render();
    expect(
      object.layerDrawing(left.id)?.artist.bondMesh.forcedInstanceCount,
    ).toBe(1);
  });

  it("paints a layer in its own colour", async () => {
    const object = await loaded();
    const red = object.layers.add({
      name: "red",
      selection: null,
      representation: BALL_AND_STICK,
      style: { color: "#ff0000" },
    });
    await object.render();
    const colors = object
      .layerDrawing(red.id)
      ?.sceneIndex.meshRegistry.getAtomState()
      ?.buffers.get("instanceColor")?.data;
    const linear = Color3.FromHexString("#ff0000").toLinearSpace();
    expect(Array.from(colors?.subarray(4, 7) ?? [])).toEqual([
      Math.fround(linear.r),
      Math.fround(linear.g),
      Math.fround(linear.b),
    ]);
  });

  it("updates, hides and removes a layer", async () => {
    const object = await loaded();
    const layer = object.layers.add({
      name: "all",
      selection: null,
      representation: BALL_AND_STICK,
    });
    await object.render();
    const mesh = object.layerDrawing(layer.id)?.artist.atomMesh;

    object.layers.update(layer.id, { visible: false });
    await object.render();
    expect(object.layerDrawing(layer.id)?.artist.atomMesh.isEnabled()).toBe(
      false,
    );

    expect(object.layers.remove(layer.id)).toBe(true);
    await object.render();
    expect(object.layerDrawing(layer.id)).toBeUndefined();
    expect(mesh?.isDisposed()).toBe(true);
  });

  it("rejects a selection molrs cannot parse", async () => {
    const object = await loaded();
    expect(() =>
      object.layers.add({
        name: "bad",
        selection: "element ==",
        representation: BALL_AND_STICK,
      }),
    ).toThrow(/element ==/);
  });
});
