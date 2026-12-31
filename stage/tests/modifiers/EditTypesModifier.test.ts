import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { EditTypesModifier } from "../../src/modifiers/EditTypesModifier";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";

describe("EditTypesModifier", () => {
  test("restores explicit nulls and ignores non-string type edits", () => {
    const mod = new EditTypesModifier();
    mod.setTypeValue("7");
    mod.fromProjectParams({ element: "Ge", typeValue: 3 });
    expect(mod.toProjectParams()).toEqual({ element: "Ge", typeValue: "7" });
    mod.fromProjectParams({ element: false, typeValue: null });
    expect(mod.toProjectParams()).toEqual({ element: "Ge", typeValue: null });
  });

  test("sets element on selection only", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1, 2]));
    atoms.set("y", new Float64Array([0, 0, 0]));
    atoms.set("z", new Float64Array([0, 0, 0]));
    atoms.set("element", ["H", "C", "H"]);
    frame.set("atoms", atoms);
    const ctx = createDefaultContext(frame, {} as MolvisApp);
    ctx.currentSelection = SelectionMask.fromIndices(3, [1]);
    const mod = new EditTypesModifier();
    mod.setElement("N");
    const out = mod.apply(frame, ctx);
    const els = out.get("atoms").copy("element") as string[] as string[];
    expect(els[0]).toBe("H");
    expect(els[1]).toBe("N");
    expect(els[2]).toBe("H");
  });
});
