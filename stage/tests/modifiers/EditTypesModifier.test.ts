import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { EditTypesModifier } from "../../src/modifiers/EditTypesModifier";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

describe("EditTypesModifier", () => {
  test("sets element on selection only", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1, 2]));
    atoms.set("y", new Float64Array([0, 0, 0]));
    atoms.set("z", new Float64Array([0, 0, 0]));
    atoms.set("element", ["H", "C", "H"]);
    frame.set("atoms", atoms);
    const ctx = createDefaultContext(frame, {} as MolecularObject);
    ctx.currentSelection = SelectionMask.fromIndices(3, [1]);
    const mod = new EditTypesModifier();
    mod.setElement("N");
    const out = mod.apply(frame, ctx);
    const els = out.get("atoms").copy("element") as string[] as string[];
    expect(els[0]).toBe("H");
    expect(els[1]).toBe("N");
    expect(els[2]).toBe("H");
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
