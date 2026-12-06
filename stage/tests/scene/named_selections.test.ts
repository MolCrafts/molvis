import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { BALL_AND_STICK } from "../../src/artist/representation";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { NamedSelections } from "../../src/scene/named_selections";
import { services } from "./scene_fixture";

/** O C O C along x. */
function frame(): Frame {
  const f = new Frame();
  const atoms = new Block();
  atoms.set("element", ["O", "C", "O", "C"]);
  atoms.set("x", new Float64Array([0, 1, 2, 3]));
  atoms.set("y", new Float64Array(4));
  atoms.set("z", new Float64Array(4));
  f.set("atoms", atoms);
  return f;
}

function indices(selections: NamedSelections, f: Frame, name: string) {
  return selections.masks(f).get(name)?.getIndices();
}

async function loaded(): Promise<MolecularObject> {
  const scene = new MolecularScene(services());
  return scene.load("m", new MemoryDataSource(frame()));
}

describe("named selections", () => {
  it("resolves expression and atom-list selections on a frame", () => {
    const selections = new NamedSelections();
    selections.create("oxygens", {
      kind: "expression",
      expression: "element O",
    });
    selections.create("ends", { kind: "atoms", atoms: [0, 3] });
    const f = frame();
    expect(indices(selections, f, "oxygens")).toEqual([0, 2]);
    expect(indices(selections, f, "ends")).toEqual([0, 3]);
  });

  it("lets one selection refer to another by $name", () => {
    const selections = new NamedSelections();
    selections.create("oxygens", {
      kind: "expression",
      expression: "element O",
    });
    selections.create("left_oxygens", {
      kind: "expression",
      expression: "$oxygens and x < 1",
    });
    expect(indices(selections, frame(), "left_oxygens")).toEqual([0]);
  });

  it("renames a selection and every $reference to it", () => {
    const selections = new NamedSelections();
    const ox = selections.create("ox", {
      kind: "expression",
      expression: "element O",
    });
    const left = selections.create("left", {
      kind: "expression",
      expression: "$ox and x < 1",
    });
    selections.rename(ox.id, "oxygen");

    expect(selections.get(left.id)?.definition).toEqual({
      kind: "expression",
      expression: "$oxygen and x < 1",
    });
    const masks = selections.masks(frame());
    expect(masks.has("ox")).toBe(false);
    expect(masks.get("left")?.getIndices()).toEqual([0]);
  });

  it("refuses duplicate names, bad names and dangling references", () => {
    const selections = new NamedSelections();
    const ox = selections.create("ox", {
      kind: "expression",
      expression: "element O",
    });
    expect(() => selections.create("ox", { kind: "atoms", atoms: [] })).toThrow(
      /already/,
    );
    expect(() =>
      selections.create("two words", { kind: "atoms", atoms: [] }),
    ).toThrow(/name/);
    expect(() =>
      selections.create("bad", { kind: "expression", expression: "x <" }),
    ).toThrow(/x </);
    selections.create("uses", { kind: "expression", expression: "$ox" });
    expect(() => selections.remove(ox.id)).toThrow(/uses/);
  });

  it("round-trips through its saved form", () => {
    const selections = new NamedSelections();
    selections.create("ox", { kind: "expression", expression: "element O" });
    selections.create("ends", { kind: "atoms", atoms: [0, 3] });
    const restored = new NamedSelections();
    restored.restore(JSON.parse(JSON.stringify(selections.toSaved())));
    expect(restored.list().map((s) => [s.name, s.definition])).toEqual(
      selections.list().map((s) => [s.name, s.definition]),
    );
  });

  it("rejects a saved form that is not a list of selections", () => {
    expect(() => new NamedSelections().restore({ ox: "element O" })).toThrow(
      /selections/,
    );
  });

  it("is referred to by the object's layers and pipeline", async () => {
    const object = await loaded();
    object.selections.create("oxygens", {
      kind: "expression",
      expression: "element O",
    });
    const layer = object.layers.add({
      name: "ox",
      selection: "$oxygens",
      representation: BALL_AND_STICK,
    });
    const step = new ExpressionSelectionModifier("step", "$oxygens");
    object.pipeline.addModifier(step);
    const { context } = await object.render();

    expect(context.outputs.selections.get(step.id)?.getIndices()).toEqual([
      0, 2,
    ]);
    expect(
      object.layerDrawing(layer.id)?.artist.atomMesh.forcedInstanceCount,
    ).toBe(2);
  });

  it("renaming keeps a layer's reference", async () => {
    const object = await loaded();
    const ox = object.selections.create("ox", {
      kind: "expression",
      expression: "element O",
    });
    const layer = object.layers.add({
      name: "ox",
      selection: "$ox and x > 1",
      representation: BALL_AND_STICK,
    });
    object.renameSelection(ox.id, "oxygen");
    expect(object.layers.get(layer.id)?.selection).toBe("$oxygen and x > 1");
  });
});
