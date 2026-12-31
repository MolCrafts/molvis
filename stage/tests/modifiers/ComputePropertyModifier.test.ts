import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { createDefaultContext } from "../../src/pipeline/types";

describe("ComputePropertyModifier", () => {
  test("project formulas allow signed arithmetic but reject updates to shared Math functions", () => {
    const frame = new Frame();
    const ctx = createDefaultContext(frame, {} as MolvisApp);
    const mod = new ComputePropertyModifier();
    // Only validate. Evaluating an accepted update would change Math for other steps.
    const accepts = (expression: string) => {
      mod.fromProjectParams({ expression });
      expect(mod.expression).toBe(expression);
      return mod.validate(frame, ctx).valid;
    };
    expect(accepts("x + +Math.abs(y)")).toBe(true);
    expect(accepts("x - -Math.sqrt(z)")).toBe(true);
    expect(
      ["++Math.abs", "Math.abs++", "--Math.sqrt", "Math.sqrt--"].filter(
        accepts,
      ),
    ).toEqual([]);
  });

  test("keeps imported formulas editable without running arbitrary JavaScript on open", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["Si"]);
    for (const axis of ["x", "y", "z"]) atoms.set(axis, new Float64Array([3]));
    frame.set("atoms", atoms);
    const ctx = createDefaultContext(frame, {} as MolvisApp);
    const mod = new ComputePropertyModifier();
    mod.fromProjectParams({ expression: "Date.now()", outputColumn: "value" });
    mod.fromProjectParams({ expression: 42, outputColumn: false });
    expect(mod.expression).toBe("Date.now()");
    expect(mod.outputColumn).toBe("value");
    expect(mod.validate(frame, ctx).valid).toBe(false);
    expect(mod.apply(frame, ctx)).toBe(frame);

    mod.fromProjectParams({
      expression: 'element === "Si" ? Math.hypot(atom.x, y, z) / 2 : 0',
    });
    expect(mod.validate(frame, ctx).valid).toBe(true);
    const output = mod.apply(frame, ctx);
    expect((output.get("atoms").view("value") as Float64Array)[0]).toBeCloseTo(
      Math.sqrt(27) / 2,
    );
  });

  test("writes x + 1 column", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1, 2]));
    atoms.set("y", new Float64Array([0, 0, 0]));
    atoms.set("z", new Float64Array([0, 0, 0]));
    atoms.set("element", ["H", "C", "H"]);
    frame.set("atoms", atoms);
    const mod = new ComputePropertyModifier();
    mod.setExpression("x + 1");
    mod.setOutputColumn("Compute");
    const out = mod.apply(frame, createDefaultContext(frame, {} as MolvisApp));
    const col = out.get("atoms").view("Compute") as Float64Array;
    expect(col?.[0]).toBeCloseTo(1, 6);
    expect(col?.[1]).toBeCloseTo(2, 6);
    expect(col?.[2]).toBeCloseTo(3, 6);
  });
});
