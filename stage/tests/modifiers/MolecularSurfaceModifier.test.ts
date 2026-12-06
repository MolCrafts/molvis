/**
 * MolecularSurfaceModifier tests.
 *
 * Field math lives in molrs `surface` (Rust tests); this file covers the modifier
 * contract — gating, the algorithm discriminant, per-algorithm parameter
 * isolation, and the cache key.
 *
 * Absorbs the gating and cache-key coverage of the deleted
 * `gaussian_density_surface.test.ts`.
 */

import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import { setComputeRuntimeForTests } from "../../src/compute/runtime";
import {
  isMeshAlgorithm,
  MolecularSurfaceModifier,
} from "../../src/modifiers/MolecularSurfaceModifier";
import { DrawSurfaceModifier } from "../../src/pipeline/draw_surface";
import { ModifierCapability } from "../../src/pipeline/modifier";
import { PipelineOutputs } from "../../src/pipeline/outputs";
import { type PipelineContext, SelectionMask } from "../../src/pipeline/types";
import { installInProcessSurfaceHost } from "../workload_test_helpers";

beforeEach(() => {
  installInProcessSurfaceHost();
});
afterEach(() => setComputeRuntimeForTests(null));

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
  it("never auto-attaches — a surface is opt-in Visualization", async () => {
    const mod = new MolecularSurfaceModifier();
    const frame = atomsInBox();
    expect(mod.matches(frame)).toBe(false);
    expect(mod.isApplicable(frame)).toBe(true);
    frame.free();
  });

  it("is not applicable without atoms", async () => {
    const mod = new MolecularSurfaceModifier();
    const frame = new Frame();
    expect(mod.isApplicable(frame)).toBe(false);
    frame.free();
  });

  it("is applicable with atoms only — the box is not required", async () => {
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

  it("defaults to the solvent-excluded surface", async () => {
    expect(new MolecularSurfaceModifier().algorithm).toBe("ses");
  });

  it("switching algorithm keeps every algorithm's own parameters", async () => {
    const mod = new MolecularSurfaceModifier();
    mod.setSolventParams({ probeRadius: 1.8 });
    mod.setAlgorithm("gaussian");
    mod.setGaussianParams({ sigma: 2.5 });
    mod.setAlgorithm("sas");

    expect(mod.solventParams.probeRadius).toBe(1.8);
    expect(mod.gaussianParams.sigma).toBe(2.5);
  });

  it("parameter setters patch rather than replace the record", async () => {
    const mod = new MolecularSurfaceModifier();
    const before = mod.solventParams.radiusScale;
    mod.setSolventParams({ probeRadius: 2 });
    expect(mod.solventParams.radiusScale).toBe(before);
  });

  it("classifies which algorithms bypass the grid entirely", async () => {
    for (const mesh of ["hull", "alpha"] as const) {
      expect(isMeshAlgorithm(mesh)).toBe(true);
    }
    for (const field of ["vdw", "sas", "ses", "gaussian"] as const) {
      expect(isMeshAlgorithm(field)).toBe(false);
    }
  });

  it("alpha shape keeps its own probe radius, separate from SAS/SES", async () => {
    // Both are called "probe radius" but they mean different things: one
    // rolls a solvent ball over spheres, the other filters circumradii.
    const mod = new MolecularSurfaceModifier();
    mod.setSolventParams({ probeRadius: 1.4 });
    mod.setAlgorithm("alpha");
    mod.setAlphaParams({ probeRadius: 4 });

    expect(mod.alphaParams.probeRadius).toBe(4);
    expect(mod.solventParams.probeRadius).toBe(1.4);
  });

  it("convex hull shares the solvent radius scale", async () => {
    // Both read van der Waals radii, so a scale set in one arm should still
    // be in force after switching to the other.
    const mod = new MolecularSurfaceModifier();
    mod.setSolventParams({ radiusScale: 1.3 });
    mod.setAlgorithm("hull");
    expect(mod.solventParams.radiusScale).toBe(1.3);
  });

  it("round-trips every arm through project params", async () => {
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
    expect(
      restored.restoreParams(JSON.parse(JSON.stringify(saved.params()))),
    ).toEqual([]);

    expect(restored.algorithm).toBe("sas");
    expect(restored.solventParams).toEqual(saved.solventParams);
    expect(restored.gaussianParams).toEqual(saved.gaussianParams);
    expect(restored.alphaParams).toEqual(saved.alphaParams);
  });

  it("ignores junk in a persisted record instead of adopting it", async () => {
    // Project files come off disk and may be older or hand-edited.
    const mod = new MolecularSurfaceModifier();
    const defaults = mod.solventParams;
    const dropped = mod.restoreParams({
      algorithm: "not-an-algorithm",
      solvent: "nonsense",
      gaussian: null,
      alpha: 42,
    });

    expect(dropped).toHaveLength(4);
    expect(mod.algorithm).toBe("ses");
    expect(mod.solventParams).toEqual(defaults);
  });

  it("an unpinned isovalue stays automatic across a round trip", async () => {
    // Isovalue is a Gaussian *compute* parameter — it moves the geometry —
    // so it persists with the algorithm, not with the appearance.
    const saved = new MolecularSurfaceModifier();
    expect(saved.gaussianParams.isovalue).toBeNull();

    saved.setGaussianParams({ isovalue: 0.42 });
    const restored = new MolecularSurfaceModifier();
    expect(
      restored.restoreParams(JSON.parse(JSON.stringify(saved.params()))),
    ).toEqual([]);
    expect(restored.gaussianParams.isovalue).toBeCloseTo(0.42, 6);

    const automatic = new MolecularSurfaceModifier();
    expect(
      automatic.restoreParams(
        JSON.parse(JSON.stringify(new MolecularSurfaceModifier().params())),
      ),
    ).toEqual([]);
    expect(automatic.gaussianParams.isovalue).toBeNull();
    expect(automatic.gaussianParams.cutoff).toBeNull();
  });

  it("loads a project that saved an automatic value as null", async () => {
    // Saved before the schema: `null` stood for "molrs chooses".
    const mod = new MolecularSurfaceModifier();
    expect(
      mod.restoreParams({
        algorithm: "gaussian",
        gaussian: { resolution: 0.6, sigma: 1, cutoff: null, isovalue: null },
      }),
    ).toEqual([]);
    expect(mod.gaussianParams).toEqual({
      resolution: 0.6,
      sigma: 1,
      cutoff: null,
      isovalue: null,
    });
  });

  it("refuses a strict patch that breaks a nested field", async () => {
    const mod = new MolecularSurfaceModifier();
    expect(() => mod.setParams({ solvent: { resolution: 0 } })).toThrow(
      /solvent.resolution: must be > 0/,
    );
    mod.setParams({ solvent: { probeRadius: 2 } });
    expect(mod.solventParams.probeRadius).toBe(2);
    expect(mod.solventParams.resolution).toBe(0.5);
  });

  it("computes geometry rather than drawing it", async () => {
    // Appearance belongs to the paired Draw surface, so restyling a surface
    // never re-runs marching cubes — or a Delaunay tetrahedralisation.
    const mod = new MolecularSurfaceModifier();
    expect(mod.capabilities.has(ModifierCapability.ProducesGeometry)).toBe(
      true,
    );
    expect(mod.capabilities.has(ModifierCapability.Draws)).toBe(false);
  });

  it("brings a Draw surface bound to itself", async () => {
    const mod = new MolecularSurfaceModifier("surface-1");
    const draw = mod.createDraw();
    expect(draw).toBeInstanceOf(DrawSurfaceModifier);
    expect(draw.producerId).toBe("surface-1");
  });

  it("domain round-trips with the solvent parameters", async () => {
    const saved = new MolecularSurfaceModifier();
    saved.setSolventParams({ domain: "cell", caps: false, radiusSet: "bondi" });
    const restored = new MolecularSurfaceModifier();
    expect(
      restored.restoreParams(JSON.parse(JSON.stringify(saved.params()))),
    ).toEqual([]);
    expect(restored.solventParams.domain).toBe("cell");
    expect(restored.solventParams.caps).toBe(false);
    expect(restored.solventParams.radiusSet).toBe("bondi");
  });

  it("a cell surface lies in the cell, and caps add the cut faces", async () => {
    const frame = slabFrame([true, true, true]);
    const open = await surfaceOf(frame, { caps: false });
    const capped = await surfaceOf(frame, { caps: true });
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

  it("with a selection scope only the selected atoms build the surface", async () => {
    const frame = slabFrame([true, true, true]);
    const all = await surfaceOf(frame, { caps: false });
    const none = await surfaceOf(frame, { caps: false }, []);
    const two = await surfaceOf(frame, { caps: false }, [0, 1]);
    expect(none.length).toBe(0);
    expect(two.length).toBeGreaterThan(0);
    expect(two.length).toBeLessThan(all.length);
    frame.free();
  });

  it("a cell surface is refused on a box that is not periodic", async () => {
    const frame = slabFrame([true, true, false]);
    expect((await surfaceOf(frame, { caps: true })).length).toBe(0);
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
async function surfaceOf(
  frame: Frame,
  opts: { caps: boolean },
  selected?: number[],
): Promise<Float32Array> {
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
    currentSelection: selected
      ? SelectionMask.fromIndices(6, selected)
      : SelectionMask.none(0),
    postRenderEffects: [],
    outputs: new PipelineOutputs(),
    signal: new AbortController().signal,
    upstreamAt: () => Promise.reject(new Error("no upstream")),
    frameIndex: 0,
    object: undefined as never,
    changeKind: "full",
  } as PipelineContext;
  await mod.apply(frame, ctx);
  const parts = ctx.outputs.surfaces.get("cell-surface") ?? [];
  return parts.length > 0 ? parts[0].mesh.positions : new Float32Array(0);
}

describe("MolecularSurfaceModifier — void phase", () => {
  it("meshes the probe-occupiable void, labels its pores and reports them", async () => {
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
      currentSelection: SelectionMask.none(0),
      postRenderEffects: [],
      outputs: new PipelineOutputs(),
      signal: new AbortController().signal,
      upstreamAt: () => Promise.reject(new Error("no upstream")),
      frameIndex: 0,
      object: undefined as never,
      changeKind: "full",
    } as PipelineContext;
    await mod.apply(frame, ctx);
    const mesh = (ctx.outputs.surfaces.get("void-surface") ?? [])[0]?.mesh;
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

  it("phase and colorBy round-trip through project params", async () => {
    const a = new MolecularSurfaceModifier("a");
    a.setSolventParams({ phase: "void", colorBy: "spanning" });
    const b = new MolecularSurfaceModifier("b");
    expect(b.restoreParams(JSON.parse(JSON.stringify(a.params())))).toEqual([]);
    expect(b.solventParams.phase).toBe("void");
    expect(b.solventParams.colorBy).toBe("spanning");
  });
});

function emptyContext(): PipelineContext {
  return {
    currentSelection: SelectionMask.none(0),
    postRenderEffects: [],
    outputs: new PipelineOutputs(),
    signal: new AbortController().signal,
    upstreamAt: () => Promise.reject(new Error("no upstream")),
    frameIndex: 0,
    object: undefined as never,
    changeKind: "full",
  } as PipelineContext;
}

/** Two atoms 1.4 Å apart along x, a C and one of `second`. */
function pair(second = "O"): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([0, 1.4]));
  atoms.set("y", new Float64Array([0, 0]));
  atoms.set("z", new Float64Array([0, 0]));
  atoms.set("element", ["C", second]);
  return frame;
}

async function moleculeSurface(
  frame: Frame,
  configure: (mod: MolecularSurfaceModifier) => void,
) {
  const mod = new MolecularSurfaceModifier("molecule-surface");
  configure(mod);
  const ctx = emptyContext();
  await mod.apply(frame, ctx);
  const parts = ctx.outputs.surfaces.get("molecule-surface") ?? [];
  return {
    mesh: parts[0]?.mesh,
    report: mod.report,
  };
}

/** Largest |x| of a mesh's vertices. */
function reach(positions: Float32Array): number {
  let max = 0;
  for (let i = 0; i < positions.length; i += 3) {
    max = Math.max(max, Math.abs(positions[i]));
  }
  return max;
}

describe("MolecularSurfaceModifier — molecule surfaces", () => {
  it("every algorithm draws a closed-looking mesh around two atoms", async () => {
    for (const algorithm of [
      "vdw",
      "sas",
      "ses",
      "gaussian",
      "hull",
    ] as const) {
      const frame = pair();
      const { mesh, report } = await moleculeSurface(frame, (mod) =>
        mod.setAlgorithm(algorithm),
      );
      expect(mesh, algorithm).toBeDefined();
      expect(mesh!.indices.length % 3).toBe(0);
      expect(mesh!.positions.length).toBe(mesh!.normals.length);
      expect(report?.degenerate, algorithm).toBe(false);
      frame.free();
    }
  });

  it("the accessible surface lies one probe radius outside the vdW one", async () => {
    const frame = pair();
    const vdw = (await moleculeSurface(frame, (mod) => mod.setAlgorithm("vdw")))
      .mesh!;
    const sas = (
      await moleculeSurface(frame, (mod) => {
        mod.setAlgorithm("sas");
        mod.setSolventParams({ probeRadius: 1.4 });
      })
    ).mesh!;
    // Along x the envelope reaches 1.4 (O's centre) + its radius; the probe
    // adds 1.4 Å, within a voxel.
    expect(reach(sas.positions) - reach(vdw.positions)).toBeCloseTo(1.4, 0);
    frame.free();
  });

  it("a zero probe draws the vdW envelope, as any unresolvable probe does", async () => {
    const frame = pair();
    const vdw = (await moleculeSurface(frame, (mod) => mod.setAlgorithm("vdw")))
      .mesh!;
    const ses = (
      await moleculeSurface(frame, (mod) => {
        mod.setAlgorithm("ses");
        mod.setSolventParams({ probeRadius: 0 });
      })
    ).mesh;
    expect(ses).toBeDefined();
    expect(ses!.positions.length).toBe(vdw.positions.length);
    frame.free();
  });

  it("an unknown element takes the fallback radius and says so", async () => {
    const frame = pair("Xx");
    const { mesh, report } = await moleculeSurface(frame, (mod) =>
      mod.setAlgorithm("hull"),
    );
    expect(mesh).toBeDefined();
    expect(report?.usedFallbackRadius).toBe(true);
    // The fallback 1.7 Å sphere around x = 1.4.
    expect(reach(mesh!.positions)).toBeCloseTo(1.4 + 1.7, 1);
    frame.free();
  });

  it("alpha shape refuses a flat set and reports its triangles otherwise", async () => {
    const frame = new Frame();
    const atoms = frame.createBlock("atoms");
    // A 3×3×3 lattice at 1.5 Å: a probe of 3 Å keeps the whole cube.
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        for (let k = 0; k < 3; k++) {
          xs.push(1.5 * i);
          ys.push(1.5 * j);
          zs.push(1.5 * k);
        }
    atoms.set("x", new Float64Array(xs));
    atoms.set("y", new Float64Array(ys));
    atoms.set("z", new Float64Array(zs));
    atoms.set(
      "element",
      xs.map(() => "C"),
    );
    const { mesh, report } = await moleculeSurface(frame, (mod) =>
      mod.setAlgorithm("alpha"),
    );
    expect(mesh).toBeDefined();
    expect(report?.triangleCount).toBe(mesh!.indices.length / 3);
    const flat = await moleculeSurface(pair(), (mod) =>
      mod.setAlgorithm("alpha"),
    );
    expect(flat.mesh).toBeUndefined();
    expect(flat.report?.degenerate).toBe(true);
    frame.free();
  });
});
