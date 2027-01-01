import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { readAtomTypeKeys } from "../../src/atom_type";
import { readFrames } from "../../src/io/reader";
import { EditTypesModifier } from "../../src/modifiers/EditTypesModifier";
import { SelectTypeModifier } from "../../src/modifiers/SelectTypeModifier";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

function selectMiddle(frame: Frame) {
  const ctx = createDefaultContext(frame, {} as MolecularObject);
  ctx.currentSelection = SelectionMask.fromIndices(3, [1]);
  return ctx;
}

function typeIds(frame: Frame) {
  return Array.from(frame.get("atoms").copy("type_id") as BigUint64Array);
}

describe("EditTypesModifier", () => {
  test("sets element on selection only", () => {
    const frame = new Frame();
    frame.createBlock("atoms").set("element", ["H", "C", "H"]);
    frame.get("atoms").set("atomic_number", new BigUint64Array([1n, 6n, 1n]));
    const mod = new EditTypesModifier();
    mod.setElement("N");
    const out = mod.apply(frame, selectMiddle(frame));
    expect(Array.from(out.get("atoms").copy("element") as string[])).toEqual([
      "H",
      "N",
      "H",
    ]);
    expect(
      Array.from(out.get("atoms").copy("atomic_number") as BigUint64Array),
    ).toEqual([1n, 7n, 1n]);
    expect(Array.from(frame.get("atoms").copy("element") as string[])).toEqual([
      "H",
      "C",
      "H",
    ]);
  });

  test("edits LAMMPS type_id to 3 and Select Type finds only rows 0 and 2", () => {
    const [frame] = readFrames(
      `ITEM: TIMESTEP
120
ITEM: NUMBER OF ATOMS
3
ITEM: BOX BOUNDS pp pp pp
0 10
0 12
0 14
ITEM: ATOMS id type x y z
1 1 1 2 3
2 2 4 5 6
3 1 7 8 9
`,
      "atoms.lammpstrj",
    );
    frame.setMeta("energy", -12);
    frame.createBlock("forces").set("fx", new Float64Array([2, 3, 4]));
    const ctx = createDefaultContext(frame, {} as MolecularObject);
    ctx.currentSelection = SelectionMask.fromIndices(3, [0, 2]);
    const edit = new EditTypesModifier();
    edit.setElement(null);
    edit.setTypeValue("3");
    const out = edit.apply(frame, ctx);
    expect(out.get("atoms").has("type")).toBe(false);
    expect(out.get("atoms").dtype("type_id")).toBe("u64");
    expect(typeIds(out)).toEqual([3n, 2n, 3n]);
    const select = new SelectTypeModifier();
    select.types = ["3"];
    ctx.currentSelection = SelectionMask.none(3);
    select.apply(out, ctx);
    expect(ctx.currentSelection.getIndices()).toEqual([0, 2]);

    expect(typeIds(frame)).toEqual([1n, 2n, 1n]);
    expect(out.get("atoms").copy("id")).toEqual(frame.get("atoms").copy("id"));
    expect(out.getMeta("energy")).toBe(-12);
    expect(Array.from(out.get("forces").copy("fx") as Float64Array)).toEqual([
      2, 3, 4,
    ]);
    expect(out.box?.lengths().toCopy()).toEqual(new Float64Array([10, 12, 14]));
  });

  test("keeps numeric-looking labels as text when both columns exist", () => {
    const frame = new Frame();
    const ids = new BigUint64Array([1n, 2n, 1n]);
    frame.createBlock("atoms").set("type_id", ids);
    frame.get("atoms").set("type", ["HA", "CT", "HA"]);
    const edit = new EditTypesModifier();
    edit.setElement(null);
    edit.setTypeValue("003");
    const out = edit.apply(frame, selectMiddle(frame));
    expect(readAtomTypeKeys(out.get("atoms"))).toEqual(["HA", "003", "HA"]);
    expect(typeIds(out)).toEqual(Array.from(ids));
    expect(readAtomTypeKeys(frame.get("atoms"))).toEqual(["HA", "CT", "HA"]);
  });

  test("leaves unselected labels blank when creating a type column", () => {
    const frame = new Frame();
    frame.createBlock("atoms").set("element", ["H", "C", "H"]);
    const edit = new EditTypesModifier();
    edit.setElement(null);
    edit.setTypeValue("3");
    const out = edit.apply(frame, selectMiddle(frame));
    expect(readAtomTypeKeys(out.get("atoms"))).toEqual(["", "3", ""]);
    expect(frame.get("atoms").has("type")).toBe(false);
  });

  test("accepts the full u64 range and names invalid type IDs", () => {
    const frame = new Frame();
    const ids = new BigUint64Array([1n, 2n, 1n]);
    frame.createBlock("atoms").set("type_id", ids);
    const edit = new EditTypesModifier();
    edit.setElement(null);
    const ctx = selectMiddle(frame);
    for (const value of ["CA", "-1", "1.5", "18446744073709551616"]) {
      edit.setTypeValue(value);
      expect(() => edit.apply(frame, ctx)).toThrow(value);
    }
    for (const id of [0n, 18446744073709551615n]) {
      edit.setTypeValue(String(id));
      expect(typeIds(edit.apply(frame, ctx))).toEqual([1n, id, 1n]);
    }
    expect(typeIds(frame)).toEqual(Array.from(ids));
  });

  test("names an unknown element without changing the input", () => {
    const frame = new Frame();
    frame.createBlock("atoms").set("element", ["H", "C", "H"]);
    const edit = new EditTypesModifier();
    edit.setElement("Xyz");
    expect(() => edit.apply(frame, selectMiddle(frame))).toThrow("Xyz");
    expect(Array.from(frame.get("atoms").copy("element") as string[])).toEqual([
      "H",
      "C",
      "H",
    ]);
  });

  test("params carry a blank field as null and check the element", () => {
    const mod = new EditTypesModifier();
    mod.setParams({ element: "zr", typeValue: null });
    expect(mod.element).toBe("Zr");
    expect(mod.typeValue).toBeNull();
    mod.setParams({ element: null });
    expect(mod.params()).toEqual({ element: null, typeValue: null });
    expect(() => mod.setParams({ element: "Qq" })).toThrow(/element/);
    expect(() => mod.setParams({ element: "" })).toThrow(/element/);
  });
});
