import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { MolecularObject } from "../../src/scene/molecular_object";
import { services } from "../scene/scene_fixture";

/**
 * Rows 0 and 1 share the origin — no position — so the layer draws rows 2..4
 * in slots 0..2: any writer that takes a slot for a row lands two atoms off.
 */
async function shifted(): Promise<MolecularObject> {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["C", "C", "O", "C", "O"]);
  atoms.set("x", Float64Array.of(0, 0, 1.5, 3, 4.5));
  atoms.set("y", new Float64Array(5));
  atoms.set("z", new Float64Array(5));
  frame.set("atoms", atoms);
  const object = new MolecularObject("m", "m", services());
  await object.addSource(new MemoryDataSource(frame));
  await object.render();
  return object;
}

function alphas(object: MolecularObject): number[] {
  const state = object.sceneIndex.meshRegistry.getAtomState();
  const color = state?.buffers.get("instanceColor")?.data ?? new Float32Array();
  return [0, 1, 2].map((slot) => +color[slot * 4 + 3].toFixed(2));
}

describe("Artist writes atom rows into their slots", () => {
  it("sets opacity on the atoms named by row", async () => {
    const object = await shifted();
    expect(object.sceneIndex.meshRegistry.getAtomState()?.getIndex(3)).toBe(1);
    object.artist.setAtomOpacity([3], 0.5);
    expect(alphas(object)).toEqual([1, 0.5, 1]);
  });

  it("hides the rows a slice mask hides", async () => {
    const object = await shifted();
    const slice = new SliceModifier();
    slice.visibilityMask = [true, true, true, false, true];
    object.pipeline.addModifier(slice);
    object.artist.applySliceMaskIfPresent(new Frame());
    expect(alphas(object)).toEqual([1, 0, 1]);
  });

  it("recolors each slot from its own row's element", async () => {
    const object = await shifted();
    const state = object.sceneIndex.meshRegistry.getAtomState();
    const color =
      state?.buffers.get("instanceColor")?.data ?? new Float32Array();
    const before = [0, 1, 2].map((slot) => color.slice(slot * 4, slot * 4 + 3));
    color.fill(0);
    object.artist.recolorFromTheme();
    const after = [0, 1, 2].map((slot) => color.slice(slot * 4, slot * 4 + 3));
    expect(after).toEqual(before);
    // O, C, O: not one color for all.
    expect(after[0]).not.toEqual(after[1]);
  });
});
