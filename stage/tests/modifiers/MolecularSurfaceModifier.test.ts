/**
 * MolecularSurfaceModifier tests.
 *
 * Field math lives in `tests/algo/surface/`; this file covers the modifier
 * contract — gating, the algorithm discriminant, per-algorithm parameter
 * isolation, and the cache key.
 *
 * Absorbs the gating and cache-key coverage of the deleted
 * `gaussian_density_surface.test.ts`.
 */

import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import {
  isMeshAlgorithm,
  MolecularSurfaceModifier,
} from "../../src/modifiers/MolecularSurfaceModifier";
import { DrawSurfaceModifier } from "../../src/pipeline/draw_surface";
import { ModifierCapability } from "../../src/pipeline/modifier";
import { type PipelineContext, SelectionMask } from "../../src/pipeline/types";

function atomsInBox(): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([1, 2, 3]));
  atoms.set("y", new Float64Array([1, 2, 3]));
  atoms.set("z", new Float64Array([1, 2, 3]));
  atoms.set("element", ["C", "C", "O"]);
  frame.box = new Box(
    Cell.lengths(new Float64Array([10, 10, 10])),
    new Float64Array(3),
    [true, true, true],
  );
  return frame;
}

describe("MolecularSurfaceModifier", () => {
  it("never auto-attaches — a surface is opt-in Visualization", () => {
    const mod = new MolecularSurfaceModifier();
    const frame = atomsInBox();
    expect(mod.matches(frame)).toBe(false);
    expect(mod.isApplicable(frame)).toBe(true);
    frame.free();
  });

  it("is not applicable without atoms", () => {
    const mod = new MolecularSurfaceModifier();
    const frame = new Frame();
    expect(mod.isApplicable(frame)).toBe(false);
    frame.free();
  });

  it("is applicable with atoms only — the box is not required", () => {
    const mod = new MolecularSurfaceModifier();
    const frame = new Frame();
    const atoms = frame.createBlock("atoms");
    atoms.set("x", new Float64Array([1]));
    atoms.set("y", new Float64Array([2]));
    atoms.set("z", new Float64Array([3]));
    expect(mod.isApplicable(frame)).toBe(true);
    expect(mod.matches(frame)).toBe(false);
    frame.free();
  });

  it("defaults to the solvent-excluded surface", () => {
    expect(new MolecularSurfaceModifier().algorithm).toBe("ses");
  });

  it("switching algorithm keeps every algorithm's own parameters", () => {
    const mod = new MolecularSurfaceModifier();
    mod.setSolventParams({ probeRadius: 1.8 });
    mod.setAlgorithm("gaussian");
    mod.setGaussianParams({ sigma: 2.5 });
    mod.setAlgorithm("sas");

    expect(mod.solventParams.probeRadius).toBe(1.8);
    expect(mod.gaussianParams.sigma).toBe(2.5);
  });

  it("parameter setters patch rather than replace the record", () => {
    const mod = new MolecularSurfaceModifier();
    const before = mod.solventParams.radiusScale;
    mod.setSolventParams({ probeRadius: 2 });
    expect(mod.solventParams.radiusScale).toBe(before);
  });

  it("cache key changes with the algorithm", () => {
    const mod = new MolecularSurfaceModifier();
    const ses = mod.getCacheKey();
    mod.setAlgorithm("vdw");
    expect(mod.getCacheKey()).not.toBe(ses);
  });

  it("cache key tracks the active algorithm's parameters", () => {
    const mod = new MolecularSurfaceModifier();
    mod.setAlgorithm("gaussian");
    const before = mod.getCacheKey();
    mod.setGaussianParams({ sigma: 2 });
    expect(mod.getCacheKey()).not.toBe(before);
  });

  it("cache key ignores parameters of inactive algorithms", () => {
    // Otherwise editing a hidden arm would force a pointless recompute.
    const mod = new MolecularSurfaceModifier();
    mod.setAlgorithm("vdw");
    const before = mod.getCacheKey();
    mod.setGaussianParams({ sigma: 3.7 });
    expect(mod.getCacheKey()).toBe(before);
  });

  it("classifies which algorithms bypass the grid entirely", () => {
    for (const mesh of ["hull", "alpha"] as const) {
      expect(isMeshAlgorithm(mesh)).toBe(true);
    }
    for (const field of ["vdw", "sas", "ses", "gaussian"] as const) {
      expect(isMeshAlgorithm(field)).toBe(false);
    }
  });

  it("alpha shape keeps its own probe radius, separate from SAS/SES", () => {
    // Both are called "probe radius" but they mean different things: one
    // rolls a solvent ball over spheres, the other filters circumradii.
    const mod = new MolecularSurfaceModifier();
    mod.setSolventParams({ probeRadius: 1.4 });
    mod.setAlgorithm("alpha");
    mod.setAlphaParams({ probeRadius: 4 });

    expect(mod.alphaParams.probeRadius).toBe(4);
    expect(mod.solventParams.probeRadius).toBe(1.4);
  });

  it("cache key tracks alpha parameters when alpha is active", () => {
    const mod = new MolecularSurfaceModifier();
    mod.setAlgorithm("alpha");
    const before = mod.getCacheKey();
    mod.setAlphaParams({ smoothing: 5 });
    expect(mod.getCacheKey()).not.toBe(before);
  });

  it("convex hull shares the solvent radius scale", () => {
    // Both read van der Waals radii, so a scale set in one arm should still
    // be in force after switching to the other.
    const mod = new MolecularSurfaceModifier();
    mod.setSolventParams({ radiusScale: 1.3 });
    mod.setAlgorithm("hull");
    expect(mod.solventParams.radiusScale).toBe(1.3);
  });

  it("round-trips every arm through project params", () => {
    // Project save, backend state-sync, and RPC all rebuild modifiers from
    // the registry with default params — a surface saved as SES must not
    // come back as the default algorithm.
    const saved = new MolecularSurfaceModifier();
    saved.setAlgorithm("sas");
    saved.setSolventParams({
      resolution: 0.25,
      probeRadius: 1.8,
      radiusScale: 1.1,
    });
    saved.setGaussianParams({ sigma: 2.2, cutoff: 6 });
    saved.setAlphaParams({ probeRadius: 4.5, smoothing: 7 });

    const restored = new MolecularSurfaceModifier();
    restored.fromProjectParams(saved.toProjectParams());

    expect(restored.algorithm).toBe("sas");
    expect(restored.solventParams).toEqual(saved.solventParams);
    expect(restored.gaussianParams).toEqual(saved.gaussianParams);
    expect(restored.alphaParams).toEqual(saved.alphaParams);
  });

  it("ignores junk in a persisted record instead of adopting it", () => {
    // Project files come off disk and may be older or hand-edited.
    const mod = new MolecularSurfaceModifier();
    const defaults = mod.solventParams;
    mod.fromProjectParams({
      algorithm: "not-an-algorithm",
      solvent: "nonsense",
      gaussian: null,
      alpha: 42,
    });

    expect(mod.algorithm).toBe("ses");
    expect(mod.solventParams).toEqual(defaults);
  });

  it("an unpinned isovalue stays automatic across a round trip", () => {
    // Isovalue is a Gaussian *compute* parameter — it moves the geometry —
    // so it persists with the algorithm, not with the appearance.
    const saved = new MolecularSurfaceModifier();
    expect(saved.gaussianParams.isovalue).toBeNull();

    saved.setGaussianParams({ isovalue: 0.42 });
    const restored = new MolecularSurfaceModifier();
    restored.fromProjectParams(saved.toProjectParams());
    expect(restored.gaussianParams.isovalue).toBeCloseTo(0.42, 6);
  });

  it("computes geometry rather than drawing it", () => {
    // Appearance belongs to the paired Draw surface, so restyling a surface
    // never re-runs marching cubes — or a Delaunay tetrahedralisation.
    const mod = new MolecularSurfaceModifier();
    expect(mod.capabilities.has(ModifierCapability.ProducesGeometry)).toBe(
      true,
    );
    expect(mod.capabilities.has(ModifierCapability.Draws)).toBe(false);
  });

  it("brings a Draw surface bound to itself", () => {
    const mod = new MolecularSurfaceModifier("surface-1");
    const draw = mod.createDraw();
    expect(draw).toBeInstanceOf(DrawSurfaceModifier);
    expect(draw.producerId).toBe("surface-1");
  });

  it("domain round-trips with the solvent parameters", () => {
    const saved = new MolecularSurfaceModifier();
    saved.setSolventParams({ domain: "cell", caps: false, radiusSet: "bondi" });
    const restored = new MolecularSurfaceModifier();
    restored.fromProjectParams(saved.toProjectParams());
    expect(restored.solventParams.domain).toBe("cell");
    expect(restored.solventParams.caps).toBe(false);
    expect(restored.solventParams.radiusSet).toBe("bondi");
  });

  it("a cell surface lies in the cell, and caps add the cut faces", () => {
    const frame = slabFrame([true, true, true]);
    const open = surfaceOf(frame, { caps: false });
    const capped = surfaceOf(frame, { caps: true });
    expect(open.length).toBeGreaterThan(0);
    expect(capped.length).toBeGreaterThan(open.length);
    for (let i = 0; i < capped.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        expect(capped[i + k]).toBeGreaterThanOrEqual(-1e-4);
        expect(capped[i + k]).toBeLessThanOrEqual(8 + 1e-4);
      }
    }
    frame.free();
  });

  it("with a selection scope only the selected atoms build the surface", () => {
    const frame = slabFrame([true, true, true]);
    const all = surfaceOf(frame, { caps: false });
    const none = surfaceOf(frame, { caps: false }, []);
    const two = surfaceOf(frame, { caps: false }, [0, 1]);
    expect(none.length).toBe(0);
    expect(two.length).toBeGreaterThan(0);
    expect(two.length).toBeLessThan(all.length);
    frame.free();
  });

  it("a cell surface is refused on a box that is not periodic", () => {
    const frame = slabFrame([true, true, false]);
    expect(surfaceOf(frame, { caps: true }).length).toBe(0);
    frame.free();
  });
});

/** A periodic 8 Å cube with a row of carbons through it along x. */
function slabFrame(pbc: [boolean, boolean, boolean]): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  const n = 6;
  atoms.set(
    "x",
    Float64Array.from({ length: n }, (_, i) => i * 1.4),
  );
  atoms.set("y", new Float64Array(n).fill(4));
  atoms.set("z", new Float64Array(n).fill(4));
  atoms.set(
    "element",
    Array.from({ length: n }, () => "C"),
  );
  frame.box = new Box(
    Cell.lengths(new Float64Array([8, 8, 8])),
    new Float64Array(3),
    pbc,
  );
  return frame;
}

/** Vertex positions the modifier publishes for `frame` on its cell. */
function surfaceOf(
  frame: Frame,
  opts: { caps: boolean },
  selected?: number[],
): Float32Array {
  const mod = new MolecularSurfaceModifier("cell-surface");
  if (selected) mod.selectionScopeId = "mask";
  mod.setAlgorithm("ses");
  mod.setSolventParams({
    domain: "cell",
    radiusSet: "bondi",
    resolution: 0.25,
    ...opts,
  });
  const ctx = {
    selectionSet: new Map(),
    currentSelection: selected
      ? SelectionMask.fromIndices(6, selected)
      : SelectionMask.none(0),
    selectedBondIds: [],
    suppressHighlight: false,
    postRenderEffects: [],
    selectionCache: new Map(),
    surfaces: new Map(),
    polyhedra: new Map(),
    frameIndex: 0,
    app: undefined as never,
    changeKind: "full",
  } as PipelineContext;
  mod.apply(frame, ctx);
  const parts = ctx.surfaces.get("cell-surface") ?? [];
  return parts.length > 0 ? parts[0].mesh.positions : new Float32Array(0);
}

describe("MolecularSurfaceModifier — void phase", () => {
  it("meshes the probe-occupiable void, labels its pores and reports them", () => {
    const frame = slabFrame([true, true, true]);
    const mod = new MolecularSurfaceModifier("void-surface");
    mod.setAlgorithm("ses");
    mod.setSolventParams({
      domain: "cell",
      radiusSet: "bondi",
      resolution: 0.25,
      caps: true,
      phase: "void",
      colorBy: "spanning",
    });
    const ctx = {
      selectionSet: new Map(),
      currentSelection: SelectionMask.none(0),
      selectedBondIds: [],
      suppressHighlight: false,
      postRenderEffects: [],
      selectionCache: new Map(),
      surfaces: new Map(),
      polyhedra: new Map(),
      frameIndex: 0,
      app: undefined as never,
      changeKind: "full",
    } as PipelineContext;
    mod.apply(frame, ctx);
    const mesh = (ctx.surfaces.get("void-surface") ?? [])[0]?.mesh;
    expect(mesh).toBeDefined();
    // Everything around one rod is one pore, wrapping in all three axes.
    const pores = mod.report?.pores;
    expect(pores?.count).toBe(1);
    expect(pores?.largestDimension).toBe(3);
    expect(pores?.largestShareOfAccessible).toBeCloseTo(1, 12);
    expect(pores?.accessibleFraction).toBeLessThan(pores?.voidFraction ?? 0);
    expect(pores?.voidFraction).toBeGreaterThan(0.5);
    expect(pores?.voidFraction).toBeLessThan(1);
    expect(mesh?.classes?.length).toBe((mesh?.positions.length ?? 0) / 3);
    expect(Array.from(mesh?.classes ?? []).every((c) => c === 0)).toBe(true);
    // Smooth normals are unit length.
    const n = mesh?.normals ?? new Float32Array(0);
    for (let v = 0; v < n.length; v += 3) {
      expect(Math.hypot(n[v], n[v + 1], n[v + 2])).toBeCloseTo(1, 4);
    }
    frame.free();
  });

  it("phase and colorBy round-trip and enter the cache key", () => {
    const a = new MolecularSurfaceModifier("a");
    const key = a.getCacheKey();
    a.setSolventParams({ phase: "void", colorBy: "spanning" });
    expect(a.getCacheKey()).not.toBe(key);
    const b = new MolecularSurfaceModifier("b");
    b.fromProjectParams(a.toProjectParams());
    expect(b.solventParams.phase).toBe("void");
    expect(b.solventParams.colorBy).toBe("spanning");
  });
});
