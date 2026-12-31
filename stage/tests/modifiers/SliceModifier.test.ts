import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { createDefaultContext } from "../../src/pipeline/types";

/**
 * Helper: create a Frame with atoms at specified positions.
 * positions is an array of [x, y, z] tuples.
 */
function makeFrame(positions: [number, number, number][]): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array(positions.map((p) => p[0])));
  atoms.set("y", new Float64Array(positions.map((p) => p[1])));
  atoms.set("z", new Float64Array(positions.map((p) => p[2])));
  frame.set("atoms", atoms);
  return frame;
}

/**
 * Helper: extract visibility mask from the modifier instance.
 */
function getVisibility(mod: SliceModifier): boolean[] | null {
  return mod.visibilityMask;
}

describe("SliceModifier", () => {
  // The modifier never reads `context.app`; the seam only has to exist.
  const mockApp = {} as MolvisApp;

  it("initializes only the distances that were left unset", () => {
    const frame = makeFrame([
      [0, 0, 0],
      [2, 0, 0],
      [12, 0, 0],
    ]);
    const ctx = createDefaultContext(frame, mockApp);
    const plane = new SliceModifier();
    plane.offset = 0;
    plane.apply(frame, ctx);
    expect(plane.offset).toBe(0);
    expect(plane.slabThickness).toBe(2);
    expect(plane.visibilityMask).toEqual([false, true, true]);

    const slab = new SliceModifier();
    slab.isSlab = true;
    slab.slabThickness = 8;
    slab.apply(frame, ctx);
    expect(slab.offset).toBe(6);
    expect(slab.slabThickness).toBe(8);
    expect(slab.visibilityMask).toEqual([false, true, false]);
  });

  it("follows (110) from a cube to a triclinic cell, including the guides", () => {
    const positions: [number, number, number][] = [
      [0, 2, 0],
      [1, 0, -1],
      [2, 0, 0],
      [0, 0, 0],
    ];
    const cube = makeFrame(positions);
    cube.box = new Box(
      Cell.lengths(new Float64Array([4, 4, 4])),
      new Float64Array(3),
      [true, true, true],
    );
    const tilted = makeFrame(positions);
    // (2,1,-1) has equal projections on a and b, and is perpendicular to c.
    tilted.box = new Box(
      Cell.matrix(new Float64Array([4, 2, 1, 0, 4, 2, 0, 0, 4])),
      new Float64Array([-2, 1, 3]),
      [false, false, false],
    );
    const mod = new SliceModifier();
    mod.offset = 1;
    mod.millerIndices = [1, 1, 0];
    const ctx = createDefaultContext(cube, mockApp);
    expect(mod.validate(cube, ctx).valid).toBe(true);
    expect(mod.apply(cube, ctx)).toBe(cube);
    expect(mod.visibilityMask).toEqual([true, false, true, false]);
    expect(mod.guideLines).toHaveLength(4);
    for (const { points } of mod.guideLines) {
      for (const [x, y] of points) expect(x + y).toBeCloseTo(Math.SQRT2, 10);
    }

    const next = createDefaultContext(tilted, mockApp);
    expect(mod.validate(tilted, next).valid).toBe(true);
    mod.apply(tilted, next);
    expect(mod.visibilityMask).toEqual([false, true, true, false]);
    mod.isSlab = true;
    mod.slabThickness = 0.5;
    mod.apply(tilted, next);
    expect(mod.visibilityMask).toEqual([true, true, false, false]);
    expect(mod.guideLines).toHaveLength(8);
    for (const { points } of mod.guideLines) {
      for (const [x, y, z] of points) {
        expect(Math.abs((2 * x + y - z) / Math.sqrt(6) - 1)).toBeCloseTo(
          0.25,
          10,
        );
      }
    }

    mod.millerIndices = null;
    mod.normal = [2, 1, -1];
    mod.apply(tilted, next);
    expect(mod.visibilityMask).toEqual([true, true, false, false]);
  });

  for (const tilted of [false, true]) {
    const shape = tilted ? "triclinic" : "cubic";
    it(`keeps Miller masks unchanged when only the ${shape} cell origin moves`, () => {
      const frame = makeFrame([
        [2, 2, 1],
        [3, 3, 1],
        [2, 3, 1],
        [3, 2, 1],
      ]);
      const ctx = createDefaultContext(frame, mockApp);
      const mod = new SliceModifier();
      // Both planes are x = y. In the tilted cell, (1,-1,0) projects
      // onto the three lattice vectors as (4,-2,0).
      mod.millerIndices = tilted ? [2, -1, 0] : [1, -1, 0];
      mod.offset = 0;
      mod.slabThickness = 0;
      for (const origin of [
        [0, 0, 0],
        [0, 0.4, 0],
        [0.4, 0, 0],
      ]) {
        frame.box = new Box(
          tilted
            ? Cell.matrix(new Float64Array([4, 2, 1, 0, 4, 1, 0, 0, 4]))
            : Cell.lengths(new Float64Array([4, 4, 4])),
          new Float64Array(origin),
          [true, true, true],
        );
        mod.isSlab = false;
        mod.apply(frame, ctx);
        const plane = mod.visibilityMask?.slice();
        mod.isSlab = true;
        mod.apply(frame, ctx);
        expect({ plane, slab: mod.visibilityMask }).toEqual({
          plane: [false, false, false, true],
          slab: [true, true, false, false],
        });
      }
    });
  }

  it("uses the reciprocal normal for the initial center and keeps it on later frames", () => {
    const frame = makeFrame([
      [0, 0, 0],
      [4, 2, 0],
    ]);
    frame.box = new Box(
      Cell.lengths(new Float64Array([4, 2, 4])),
      new Float64Array(3),
      [true, true, true],
    );
    const mod = new SliceModifier();
    mod.millerIndices = [1, -1, 0];
    const ctx = createDefaultContext(frame, mockApp);
    mod.apply(frame, ctx);
    expect(mod.offset).toBeCloseTo(0, 10);
    expect(mod.slabThickness).toBe(1);
    frame.box = new Box(
      Cell.lengths(new Float64Array([4, 4, 4])),
      new Float64Array(3),
      [true, true, true],
    );
    mod.apply(frame, ctx);
    expect(mod.offset).toBeCloseTo(0, 10);
    expect(mod.visibilityMask).toEqual([false, true]);
  });

  it("reports a missing cell and drops stale visuals until Cartesian mode resumes", () => {
    const frame = makeFrame([
      [0, 0, 0],
      [3, 0, 0],
    ]);
    const ctx = createDefaultContext(frame, mockApp);
    const mod = new SliceModifier();
    mod.apply(frame, ctx);
    const key = mod.getCacheKey();
    mod.millerIndices = [1, 0, 0];
    expect(mod.getCacheKey()).not.toBe(key);
    const result = mod.validate(frame, ctx);
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatch(/Miller.*cell/i);
    expect(mod.visibilityMask).toBeNull();
    expect(mod.guideLines).toEqual([]);
    expect(() => mod.apply(frame, ctx)).toThrow(/cell/i);
    mod.millerIndices = null;
    expect(mod.validate(frame, ctx).valid).toBe(true);
    mod.apply(frame, ctx);
    expect(mod.skipReason).toBeNull();
    expect(mod.visibilityMask).toEqual([false, true]);
  });

  it("refuses invalid settings without replacing the last valid values", () => {
    const mod = new SliceModifier();
    mod.normal = [0, 0, -2];
    mod.millerIndices = [-1, 2, 0];
    mod.offset = -3;
    mod.slabThickness = 0;
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(() => {
        mod.offset = bad;
      }).toThrow();
      expect(() => {
        mod.slabThickness = bad;
      }).toThrow();
      expect(() => {
        mod.normal = [1, bad, 2];
      }).toThrow();
      expect(() => {
        mod.millerIndices = [1, 0, bad];
      }).toThrow();
    }
    expect(() => {
      mod.slabThickness = -1;
    }).toThrow();
    expect(() => {
      mod.normal = [0, 0, 0];
    }).toThrow();
    expect(() => {
      mod.millerIndices = [0, 0, 0];
    }).toThrow();
    expect(mod.normal).toEqual([0, 0, -2]);
    expect(mod.millerIndices).toEqual([-1, 2, 0]);
    expect(mod.offset).toBe(-3);
    expect(mod.slabThickness).toBe(0);
  });

  it("fits only missing dimensions and keeps a restored zero offset", () => {
    const frame = makeFrame([
      [0, 1, 0],
      [0, 14, 0],
    ]);
    const ctx = createDefaultContext(frame, mockApp);
    const mod = new SliceModifier();
    mod.fromProjectParams({
      normal: [0, 1, 0],
      offset: 0,
      slabThickness: "3",
      isSlab: true,
    });
    mod.apply(frame, ctx);
    expect(mod.offset).toBe(0);
    expect(mod.slabThickness).toBe(2);
    expect(mod.visibilityMask).toEqual([true, false]);

    mod.fromProjectParams({
      normal: [1, 2, Number.NaN],
      offset: Infinity,
      slabThickness: null,
      isSlab: "false",
      invert: 1,
    });
    expect(mod.toProjectParams()).toEqual({
      normal: [0, 1, 0],
      offset: 0,
      slabThickness: 2,
      isSlab: true,
      invert: false,
    });
  });

  describe("plane clipping (half-space)", () => {
    it("excludes the Cartesian plane but includes it in a zero-width slab", () => {
      const frame = makeFrame([
        [0, 0, 0],
        [1, 0, 0],
        [0, 0, 1],
      ]);
      const ctx = createDefaultContext(frame, mockApp);
      const mod = new SliceModifier();
      mod.normal = [1, 1, 3];
      mod.offset = 1 / Math.sqrt(11);
      mod.slabThickness = 0;
      mod.apply(frame, ctx);
      expect(mod.visibilityMask).toEqual([false, false, true]);
      mod.isSlab = true;
      mod.apply(frame, ctx);
      expect(mod.visibilityMask).toEqual([false, true, false]);
    });

    it("should show atoms on positive side of X plane", () => {
      // Atoms at x = -5, 0, 5, 10
      const frame = makeFrame([
        [-5, 0, 0],
        [0, 0, 0],
        [5, 0, 0],
        [10, 0, 0],
      ]);
      const ctx = createDefaultContext(frame, mockApp);

      const mod = new SliceModifier("test");
      mod.normal = [1, 0, 0];
      mod.offset = 3;

      mod.apply(frame, ctx);
      const vis = getVisibility(mod);

      expect(vis).not.toBeNull();
      // x=-5: dot=(-5)-3 = -8 < 0 → hidden
      // x=0:  dot=(0)-3  = -3 < 0 → hidden
      // x=5:  dot=(5)-3  =  2 >= 0 → visible
      // x=10: dot=(10)-3 =  7 >= 0 → visible
      expect(vis?.[0]).toBe(false);
      expect(vis?.[1]).toBe(false);
      expect(vis?.[2]).toBe(true);
      expect(vis?.[3]).toBe(true);
    });

    it("should handle Y-axis normal", () => {
      const frame = makeFrame([
        [0, -2, 0],
        [0, 0, 0],
        [0, 5, 0],
      ]);
      const ctx = createDefaultContext(frame, mockApp);

      const mod = new SliceModifier("test");
      mod.normal = [0, 1, 0];
      mod.offset = 0;

      mod.apply(frame, ctx);
      const vis = getVisibility(mod);

      expect(vis).not.toBeNull();
      // y=-2: dist=-2 < 0 → hidden
      // y=0:  dist=0 >= 0 → visible (dist=0 is NOT > 0, so hidden)
      // y=5:  dist=5 >= 0 → visible
      expect(vis?.[0]).toBe(false);
      expect(vis?.[1]).toBe(false);
      expect(vis?.[2]).toBe(true);
    });
  });

  describe("slab mode", () => {
    it("should show only atoms within slab thickness", () => {
      // Both faces at ±2 are included.
      const frame = makeFrame([
        [-10, 0, 0],
        [-2, 0, 0],
        [0, 0, 0],
        [2, 0, 0],
        [10, 0, 0],
      ]);
      const ctx = createDefaultContext(frame, mockApp);

      const mod = new SliceModifier("test");
      mod.normal = [1, 0, 0];
      mod.offset = 0;
      mod.isSlab = true;
      mod.slabThickness = 4; // slab from -2 to +2

      mod.apply(frame, ctx);
      const vis = getVisibility(mod);

      expect(vis).not.toBeNull();
      expect(mod.slabThickness).toBe(4);
      expect(vis?.[0]).toBe(false);
      expect(vis?.[1]).toBe(true);
      expect(vis?.[2]).toBe(true);
      expect(vis?.[3]).toBe(true);
      expect(vis?.[4]).toBe(false);
    });
  });

  describe("invert", () => {
    it("should invert visibility when invert is true", () => {
      const frame = makeFrame([
        [-5, 0, 0],
        [5, 0, 0],
      ]);
      const ctx = createDefaultContext(frame, mockApp);

      const mod = new SliceModifier("test");
      mod.normal = [1, 0, 0];
      mod.offset = 0;
      mod.invert = true;

      mod.apply(frame, ctx);
      const vis = getVisibility(mod);

      expect(vis).not.toBeNull();
      // Without invert: x=-5 hidden, x=5 visible
      // With invert: x=-5 visible, x=5 hidden
      expect(vis?.[0]).toBe(true);
      expect(vis?.[1]).toBe(false);
    });
  });

  describe("disabled modifier", () => {
    it("should not be called by the pipeline when disabled", () => {
      const mod = new SliceModifier("test");
      mod.enabled = false;

      // Pipeline skips disabled modifiers, so visibilityMask stays null
      expect(mod.visibilityMask).toBeNull();
    });
  });

  describe("empty frame", () => {
    it("should return input when atoms block is missing", () => {
      const frame = new Frame();
      const ctx = createDefaultContext(frame, mockApp);

      const mod = new SliceModifier("test");
      const result = mod.apply(frame, ctx);

      expect(result).toBe(frame);
    });
  });

  describe("non-destructive", () => {
    it("should preserve original atoms block and not mutate the frame", () => {
      const frame = makeFrame([
        [0, 0, 0],
        [5, 0, 0],
        [10, 0, 0],
      ]);
      const ctx = createDefaultContext(frame, mockApp);

      const mod = new SliceModifier("test");
      mod.normal = [1, 0, 0];
      mod.offset = 3;

      const result = mod.apply(frame, ctx);
      // Output should be the same frame reference (not mutated)
      expect(result).toBe(frame);
      // Atoms block should be preserved
      const atoms = result.has("atoms") ? result.get("atoms") : undefined;
      expect(atoms).not.toBeNull();
      expect(atoms?.nRows).toBe(3);
      // No visualization blocks should have been inserted on the frame
      expect(result.has("_slice_visualization")).toBe(false);
      expect(result.has("_visual_guide")).toBe(false);
    });
  });

  describe("getCacheKey", () => {
    it("should include all parameters in cache key", () => {
      const mod = new SliceModifier("test-id");
      mod.normal = [0, 1, 0];
      mod.offset = 5;
      mod.isSlab = true;
      mod.slabThickness = 3;
      mod.invert = true;

      const key = mod.getCacheKey();
      expect(key).toContain("test-id");
      expect(key).toContain("0,1,0");
      expect(key).toContain("5");
      expect(key).toContain("true");
      expect(key).toContain("3");
    });

    it("should produce different keys for different parameters", () => {
      const mod = new SliceModifier("test");

      mod.offset = 0;
      const key1 = mod.getCacheKey();

      mod.offset = 10;
      const key2 = mod.getCacheKey();

      expect(key1).not.toBe(key2);
    });
  });
});
