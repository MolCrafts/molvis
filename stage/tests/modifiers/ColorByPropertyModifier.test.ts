import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  COLOR_OVERRIDE_B,
  COLOR_OVERRIDE_G,
  COLOR_OVERRIDE_R,
} from "../../src/color_override_keys";
import { ColorByPropertyModifier } from "../../src/modifiers/ColorByPropertyModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

function makeFrame(types: string[]): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array(types.length));
  atoms.set("y", new Float64Array(types.length));
  atoms.set("z", new Float64Array(types.length));
  atoms.set("type", types);
  frame.set("atoms", atoms);
  return frame;
}

function extractTypeColors(
  frame: Frame,
): Map<string, [number, number, number]> {
  const atoms = frame.get("atoms");
  const types = (atoms.copy("type") as string[])!;
  const r = (atoms.view(COLOR_OVERRIDE_R) as Float64Array)!;
  const g = (atoms.view(COLOR_OVERRIDE_G) as Float64Array)!;
  const b = (atoms.view(COLOR_OVERRIDE_B) as Float64Array)!;
  const colors = new Map<string, [number, number, number]>();

  for (let i = 0; i < types.length; i++) {
    colors.set(types[i], [r[i], g[i], b[i]]);
  }
  return colors;
}

function colorDistance(
  a: [number, number, number],
  b: [number, number, number],
) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

const mockApp = {} as MolecularObject;

describe("ColorByPropertyModifier", () => {
  it("uses dataset-level categorical colors for string columns", () => {
    const mod = new ColorByPropertyModifier();
    mod.columnName = "type";

    const frameA = makeFrame(["opls_146", "opls_145", "opls_147"]);
    const frameB = makeFrame(["opls_147", "opls_145", "opls_146"]);

    const resultA = mod.apply(frameA, createDefaultContext(frameA, mockApp));
    const resultB = mod.apply(frameB, createDefaultContext(frameB, mockApp));

    const colorsA = extractTypeColors(resultA);
    const colorsB = extractTypeColors(resultB);

    expect(colorsA.get("opls_145")).toEqual(colorsB.get("opls_145"));
    expect(colorsA.get("opls_146")).toEqual(colorsB.get("opls_146"));
    expect(colorsA.get("opls_147")).toEqual(colorsB.get("opls_147"));
  });

  it("assigns clearly different colors to neighboring opls types", () => {
    const mod = new ColorByPropertyModifier();
    mod.columnName = "type";

    const frame = makeFrame(["opls_145", "opls_146", "opls_147"]);
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    const colors = extractTypeColors(result);

    const diff145_146 = colorDistance(
      colors.get("opls_145")!,
      colors.get("opls_146")!,
    );
    const diff146_147 = colorDistance(
      colors.get("opls_146")!,
      colors.get("opls_147")!,
    );

    expect(diff145_146).toBeGreaterThan(0.1);
    expect(diff146_147).toBeGreaterThan(0.1);
  });

  it("keeps a manual range as params and refuses an inverted one", () => {
    const mod = new ColorByPropertyModifier();
    mod.setParams({ columnName: "charge", autoRange: false, rangeMin: -1 });
    expect(mod.range).toEqual({ min: -1, max: 1 });
    mod.range = null;
    // The last manual range is kept while the range is automatic.
    expect(mod.params()).toMatchObject({ autoRange: true, rangeMin: -1 });
    expect(() =>
      mod.setParams({ autoRange: false, rangeMin: 2, rangeMax: 1 }),
    ).toThrow(/rangeMin/);
    expect(mod.range).toBeNull();
  });
});
