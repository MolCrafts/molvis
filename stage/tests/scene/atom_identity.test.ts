import { toDomainUint, toRowIndex } from "@molcrafts/molvis-core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { BALL_AND_STICK } from "../../src/artist/representation";
import { DeleteSelectedModifier } from "../../src/modifiers/DeleteSelectedModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { HideSelectionModifier } from "../../src/modifiers/HideSelectionModifier";
import {
  atomIdentities,
  rowsOfIdentities,
} from "../../src/pipeline/atom_identity";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { NamedSelections } from "../../src/scene/named_selections";
import { services } from "./scene_fixture";

/** O C O C along x; with `ids`, an `id` column. */
function frame(ids?: number[]): Frame {
  const f = new Frame();
  const atoms = new Block();
  atoms.set("element", ["O", "C", "O", "C"]);
  atoms.set("x", new Float64Array([0, 1, 2, 3]));
  atoms.set("y", new Float64Array(4));
  atoms.set("z", new Float64Array(4));
  if (ids) atoms.set("id", toDomainUint(ids));
  f.set("atoms", atoms);
  return f;
}

async function loaded(source = frame()): Promise<MolecularObject> {
  const scene = new MolecularScene(services());
  return scene.load("m", new MemoryDataSource(source));
}

/** Drop the atom at x == 1 (the first carbon) with `Filter`. */
async function dropFirstCarbon(
  object: MolecularObject,
  Filter: typeof DeleteSelectedModifier | typeof HideSelectionModifier,
): Promise<Frame> {
  const filter = new Filter("drop");
  const pick = new ExpressionSelectionModifier("pick", "x > 0.5 and x < 1.5");
  object.pipeline.addModifier(filter);
  object.pipeline.addModifier(pick);
  object.pipeline.setSelectionScope(filter.id, pick.id);
  const { frame: out } = await object.render();
  return out;
}

function elementsOf(object: MolecularObject, layerId: string): string[] {
  const atoms = object.layerDrawing(layerId)?.sceneIndex.metaRegistry.atoms;
  if (!atoms) throw new Error("layer drew nothing");
  return [...atoms.getAllIds()].map((id) => atoms.getMeta(id)?.element ?? "?");
}

describe("atom identity", () => {
  it("is the id column, else the row", () => {
    expect(atomIdentities(frame([7, 8, 9, 10]).get("atoms"))).toEqual([
      7, 8, 9, 10,
    ]);
    expect(atomIdentities(frame().get("atoms"))).toEqual([0, 1, 2, 3]);
    expect(
      rowsOfIdentities(frame([7, 8, 9, 10]).get("atoms"), [9, 99, 7]),
    ).toEqual([2, 0]);
  });

  for (const Filter of [DeleteSelectedModifier, HideSelectionModifier]) {
    it(`survives ${Filter.name}: the kept atoms keep their identity`, async () => {
      const object = await loaded();
      const out = await dropFirstCarbon(object, Filter);
      const ids = out.get("atoms").copy("id") as BigUint64Array;
      expect(Array.from(ids, toRowIndex)).toEqual([0, 2, 3]);
    });
  }

  it("keeps a source's own ids through a delete", async () => {
    const object = await loaded(frame([7, 8, 9, 10]));
    const out = await dropFirstCarbon(object, DeleteSelectedModifier);
    const ids = out.get("atoms").copy("id") as BigUint64Array;
    expect(Array.from(ids, toRowIndex)).toEqual([7, 9, 10]);
  });

  it("keeps a named atom selection on its atoms after a delete", async () => {
    const object = await loaded();
    object.selections.create("oxygens", { kind: "atoms", atoms: [0, 2] });
    const layer = object.layers.add({
      name: "ox",
      selection: "$oxygens",
      representation: BALL_AND_STICK,
    });
    await dropFirstCarbon(object, DeleteSelectedModifier);
    expect(elementsOf(object, layer.id)).toEqual(["O", "O"]);
  });

  it("resolves $name on the frame a pipeline step sees, rows shifted", () => {
    const object = {
      selections: new NamedSelections(),
    } as unknown as MolecularObject;
    object.selections.create("oxygens", { kind: "atoms", atoms: [0, 2] });
    // The frame after the first carbon (identity 1) was dropped upstream.
    const shifted = new Frame();
    const atoms = new Block();
    atoms.set("element", ["O", "O", "C"]);
    atoms.set("x", new Float64Array([0, 2, 3]));
    atoms.set("y", new Float64Array(3));
    atoms.set("z", new Float64Array(3));
    atoms.set("id", toDomainUint([0, 2, 3]));
    shifted.set("atoms", atoms);
    const context = createDefaultContext(shifted, object);
    const step = new ExpressionSelectionModifier("step", "$oxygens");
    expect(step.validate(shifted, context).valid).toBe(true);
    step.apply(shifted, context);
    expect(context.currentSelection.getIndices()).toEqual([0, 1]);
  });

  it("names the current selection by the atoms' identity", async () => {
    const object = await loaded();
    await dropFirstCarbon(object, DeleteSelectedModifier);
    // Drawn rows 1 and 2 are the source's atoms 2 (O) and 3 (C).
    object.selection.replaceAtomsByIds([1, 2]);
    const named = object.nameSelection("picked");
    expect(named.definition).toEqual({ kind: "atoms", atoms: [2, 3] });
  });

  it("keeps the selection on its atoms across a structural change", async () => {
    const object = await loaded();
    await object.render();
    // The second oxygen and the last carbon.
    object.selection.replaceAtomsByIds([2, 3]);
    const snapshot = object.captureSelection();
    await dropFirstCarbon(object, DeleteSelectedModifier);
    object.restoreSelection(snapshot);
    expect([...object.selection.getSelectedAtomIds()].sort()).toEqual([1, 2]);
  });
});
