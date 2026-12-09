import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { hexToLinearRgb } from "../../src/artist/palette";
import {
  COLOR_OVERRIDE_B,
  COLOR_OVERRIDE_G,
  COLOR_OVERRIDE_R,
} from "../../src/color_override_keys";
import { SolidLiquidModifier } from "../../src/modifiers/SolidLiquidModifier";
import { SteinhardtOrderModifier } from "../../src/modifiers/SteinhardtOrderModifier";
import {
  applyColumnColors,
  SOLID_LIQUID_COLUMN,
  SOLID_LIQUID_N_BONDS_COLUMN,
  steinhardtQColumn,
  writeAtomF64Column,
} from "../../src/modifiers/structure_order_shared";
import type { PipelineContext } from "../../src/pipeline/types";
import { createDefaultContext } from "../../src/pipeline/types";

/** Simple cubic lattice with enough neighbors for Steinhardt at cutoff ~1.5. */
function scLattice(n = 3, spacing = 1.0): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < n; k++) {
        xs.push(i * spacing);
        ys.push(j * spacing);
        zs.push(k * spacing);
      }
    }
  }
  atoms.set("x", Float64Array.from(xs));
  atoms.set("y", Float64Array.from(ys));
  atoms.set("z", Float64Array.from(zs));
  const L = (n - 1) * spacing + 2;
  frame.box = new Box(
    Cell.lengths(new Float64Array([L, L, L])),
    new Float64Array(3),
    [true, true, true],
  );
  return frame;
}

function dummyCtx(frame: Frame): PipelineContext {
  return createDefaultContext(frame, {} as never);
}

describe("SteinhardtOrderModifier", () => {
  it("writes steinhardt_q6 and color overrides when colorScene is on", () => {
    const frame = scLattice();
    const mod = new SteinhardtOrderModifier();
    mod.setLValues([6]);
    mod.setCutoff(1.5);
    mod.setColorScene(true);
    mod.setColorL(6);

    const out = mod.apply(frame, dummyCtx(frame));
    const atoms = out.has("atoms") ? out.get("atoms") : undefined;
    expect(atoms).toBeTruthy();
    expect(atoms?.dtype(steinhardtQColumn(6))).toBe("f64");
    const ql = atoms?.view(steinhardtQColumn(6)) as Float64Array;
    expect(ql?.length).toBe(27);
    // Colors injected for scene path
    expect(atoms?.dtype(COLOR_OVERRIDE_R)).toBe("f64");

    if (out !== frame) out.free();
    frame.free();
  });

  it("writes columns without colors when colorScene is off", () => {
    const frame = scLattice();
    const mod = new SteinhardtOrderModifier();
    mod.setColorScene(false);
    const out = mod.apply(frame, dummyCtx(frame));
    const atoms = out.has("atoms") ? out.get("atoms") : undefined;
    expect(atoms?.dtype(steinhardtQColumn(6))).toBe("f64");
    expect(atoms?.has(COLOR_OVERRIDE_R)).toBe(false);
    if (out !== frame) out.free();
    frame.free();
  });

  it("refuses a color ℓ outside the computed ℓ values", () => {
    const mod = new SteinhardtOrderModifier();
    mod.setParams({ lValues: [4, 6], colorL: 4 });
    expect(mod.params()).toMatchObject({ lValues: [4, 6], colorL: 4 });
    expect(() => mod.setParams({ colorL: 8 })).toThrow(/colorL/);
    expect(() => mod.setParams({ lValues: [] })).toThrow(/lValues/);
    // A saved colorL outside the saved lValues falls back to the first ℓ.
    expect(mod.restoreParams({ lValues: [6], colorL: 4 })).toHaveLength(1);
    expect(mod.params()).toMatchObject({ lValues: [6], colorL: 6 });
  });
});

describe("applyColumnColors", () => {
  it("writes explicit category→RGB without viridis", () => {
    const frame = new Frame();
    const atoms = frame.createBlock("atoms");
    writeAtomF64Column(atoms, "flag", [0, 1]);
    applyColumnColors(atoms, "flag", {
      categorical: true,
      categoryColors: {
        "0": [0.1, 0.2, 0.3],
        "1": [0.4, 0.5, 0.6],
      },
    });
    expect(
      Array.from((atoms.view(COLOR_OVERRIDE_R) as Float64Array) ?? []),
    ).toEqual([0.1, 0.4]);
    expect(
      Array.from((atoms.view(COLOR_OVERRIDE_G) as Float64Array) ?? []),
    ).toEqual([0.2, 0.5]);
    expect(
      Array.from((atoms.view(COLOR_OVERRIDE_B) as Float64Array) ?? []),
    ).toEqual([0.3, 0.6]);
    frame.free();
  });
});

describe("SolidLiquidModifier", () => {
  it("defaults liquid/solid to Tab10 hex and accepts new colors", () => {
    const mod = new SolidLiquidModifier();
    expect(mod.liquidColor).toBe("#4E79A7");
    expect(mod.solidColor).toBe("#E15759");
    mod.setLiquidColor("#00FF00");
    mod.setSolidColor("#0000FF");
    expect(mod.liquidColor).toBe("#00FF00");
    expect(mod.solidColor).toBe("#0000FF");
  });

  it("writes solid_liquid and Tab10 linear RGB when colorScene is on", () => {
    const frame = scLattice();
    const mod = new SolidLiquidModifier();
    mod.setCutoff(1.5);
    mod.setColorScene(true);

    const out = mod.apply(frame, dummyCtx(frame));
    const atoms = out.has("atoms") ? out.get("atoms") : undefined;
    expect(atoms?.dtype(SOLID_LIQUID_COLUMN)).toBe("f64");
    expect(atoms?.dtype(SOLID_LIQUID_N_BONDS_COLUMN)).toBe("f64");
    const solid = atoms?.view(SOLID_LIQUID_COLUMN) as Float64Array;
    expect(solid?.length).toBe(27);
    const r = atoms?.view(COLOR_OVERRIDE_R) as Float64Array;
    const g = atoms?.view(COLOR_OVERRIDE_G) as Float64Array;
    const b = atoms?.view(COLOR_OVERRIDE_B) as Float64Array;
    expect(r?.length).toBe(27);
    const liquidRgb = hexToLinearRgb("#4E79A7");
    const solidRgb = hexToLinearRgb("#E15759");
    for (let i = 0; i < (solid?.length ?? 0); i++) {
      expect(solid![i] === 0 || solid![i] === 1).toBe(true);
      const want = solid![i] === 0 ? liquidRgb : solidRgb;
      expect(r![i]).toBeCloseTo(want[0], 5);
      expect(g![i]).toBeCloseTo(want[1], 5);
      expect(b![i]).toBeCloseTo(want[2], 5);
    }

    if (out !== frame) out.free();
    frame.free();
  });

  it("rewrites overrides after setLiquidColor/setSolidColor", () => {
    const frame = scLattice();
    const mod = new SolidLiquidModifier();
    mod.setCutoff(1.5);
    mod.setColorScene(true);
    mod.setLiquidColor("#00FF00");
    mod.setSolidColor("#0000FF");

    const out = mod.apply(frame, dummyCtx(frame));
    const atoms = out.has("atoms") ? out.get("atoms") : undefined;
    const solid = atoms?.view(SOLID_LIQUID_COLUMN) as Float64Array;
    const r = atoms?.view(COLOR_OVERRIDE_R) as Float64Array;
    const g = atoms?.view(COLOR_OVERRIDE_G) as Float64Array;
    const b = atoms?.view(COLOR_OVERRIDE_B) as Float64Array;
    const liquidRgb = hexToLinearRgb("#00FF00");
    const solidRgb = hexToLinearRgb("#0000FF");
    expect(liquidRgb).toEqual([0, 1, 0]);
    expect(solidRgb).toEqual([0, 0, 1]);
    for (let i = 0; i < (solid?.length ?? 0); i++) {
      const want = solid![i] === 0 ? liquidRgb : solidRgb;
      expect(r![i]).toBeCloseTo(want[0], 5);
      expect(g![i]).toBeCloseTo(want[1], 5);
      expect(b![i]).toBeCloseTo(want[2], 5);
    }

    if (out !== frame) out.free();
    frame.free();
  });

  it("writes columns without colors when colorScene is off", () => {
    const frame = scLattice();
    const mod = new SolidLiquidModifier();
    mod.setCutoff(1.5);
    mod.setColorScene(false);
    const out = mod.apply(frame, dummyCtx(frame));
    const atoms = out.has("atoms") ? out.get("atoms") : undefined;
    expect(atoms?.dtype(SOLID_LIQUID_COLUMN)).toBe("f64");
    expect(atoms?.dtype(SOLID_LIQUID_N_BONDS_COLUMN)).toBe("f64");
    expect(atoms?.has(COLOR_OVERRIDE_R)).toBe(false);
    if (out !== frame) out.free();
    frame.free();
  });
});
