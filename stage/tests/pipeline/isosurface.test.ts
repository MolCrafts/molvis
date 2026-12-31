/**
 * IsosurfaceModifier tests.
 *
 * It is a geometry *producer* now: it publishes triangles into
 * `context.surfaces` and never touches the artist. These cover the gating and
 * channel selection; the meshing itself is `algo/marching_cubes`' business.
 */

import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import {
  gridChannels,
  hasMeshableGrid,
} from "../../src/algo/surface/grid_field";
import { DrawSurfaceModifier } from "../../src/pipeline/draw_surface";
import { IsosurfaceModifier } from "../../src/pipeline/isosurface";
import { ModifierCapability } from "../../src/pipeline/modifier";
import { createDefaultContext } from "../../src/pipeline/types";
import { VolumeCloudModifier } from "../../src/pipeline/volume_cloud";

/** Synthetic grid + simbox for match/channel unit tests. */
function syntheticGridFrame(nx: number, ny: number, nz: number): Frame {
  const frame = new Frame();
  const grid = frame.createBlock("grid");
  grid.set("density", new Float64Array(nx * ny * nz));
  grid.setShape([nx, ny, nz]);
  frame.box = new Box(
    Cell.lengths(new Float64Array([10.0, 10.0, 10.0])),
    new Float64Array(3),
    [false, false, false],
  );
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([0]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  atoms.set("element", ["C"]);
  return frame;
}

describe("IsosurfaceModifier", () => {
  it("produces geometry rather than drawing it", () => {
    const mod = new IsosurfaceModifier();
    expect(mod.capabilities.has(ModifierCapability.ProducesGeometry)).toBe(
      true,
    );
    expect(mod.capabilities.has(ModifierCapability.Draws)).toBe(false);
  });

  it("brings a Draw surface bound to itself", () => {
    const mod = new IsosurfaceModifier("iso-1");
    const draw = mod.createDraw();
    expect(draw).toBeInstanceOf(DrawSurfaceModifier);
    expect(draw.producerId).toBe("iso-1");
  });

  it("auto-attaches for a frame with a 3-D grid and a box", () => {
    const frame = syntheticGridFrame(8, 8, 8);
    expect(new IsosurfaceModifier().matches(frame)).toBe(true);
    frame.free();
  });

  it("does not auto-attach for an atoms-only frame", () => {
    const frame = new Frame();
    const atoms = frame.createBlock("atoms");
    atoms.set("x", new Float64Array([0]));
    atoms.set("y", new Float64Array([0]));
    atoms.set("z", new Float64Array([0]));
    expect(new IsosurfaceModifier().matches(frame)).toBe(false);
    frame.free();
  });

  it("does not auto-attach when the grid has no box to sit in", () => {
    // Voxels without a box have no world position; there is nothing to place.
    const frame = new Frame();
    const grid = frame.createBlock("grid");
    grid.set("density", new Float64Array(8));
    grid.setShape([2, 2, 2]);
    expect(new IsosurfaceModifier().matches(frame)).toBe(false);
    frame.free();
  });

  it("rejects a grid too small for a single marching-cubes cell", () => {
    const frame = new Frame();
    const grid = frame.createBlock("grid");
    grid.set("density", new Float64Array(2));
    grid.setShape([1, 1, 2]);
    frame.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array(3),
      [false, false, false],
    );
    expect(hasMeshableGrid(frame)).toBe(false);
    frame.free();
  });

  it("changing channel drops the isovalue with it", () => {
    // A new channel's data range has nothing to do with the old one's, so a
    // carried-over isovalue would usually mesh nothing at all.
    const mod = new IsosurfaceModifier();
    mod.setChannel("total");
    mod.setIsovalue(0.05);
    expect(mod.isovalue).toBe(0.05);
    mod.setChannel("diff");
    expect(mod.isovalue).toBeNull();
  });

  it("re-setting the same channel keeps the isovalue", () => {
    const mod = new IsosurfaceModifier();
    mod.setChannel("total");
    mod.setIsovalue(0.05);
    mod.setChannel("total");
    expect(mod.isovalue).toBe(0.05);
  });

  it("keeps grid defaults automatic after drawing and saving a project", () => {
    const frame = syntheticGridFrame(2, 2, 2);
    const grid = frame.get("grid");
    grid.set("density", new Float64Array([2, 0, 0, 0, 0, 0, 0, 0]));
    grid.set("diff", new Float64Array([-1, 1, 0, 0, 0, 0, 0, 0]));
    const ctx = createDefaultContext(frame, {
      artist: { drawVolumeCloud() {} },
    } as never);
    const cloud = new VolumeCloudModifier();
    cloud.apply(frame, ctx);
    expect(cloud.channel).toBeTruthy();
    expect(cloud.toProjectParams().channel).toBeNull();

    const iso = new IsosurfaceModifier();
    iso.apply(frame, ctx);
    expect(iso.channel).toBe("density");
    expect(iso.isovalue).toBeCloseTo(0.1);
    expect(iso.toProjectParams()).toEqual({
      channel: null,
      isovalue: null,
      showNegative: null,
    });
    iso.setChannel("diff");
    iso.apply(frame, ctx);
    expect(iso.showNegative).toBe(true);
    const restored = new IsosurfaceModifier();
    restored.fromProjectParams(
      JSON.parse(JSON.stringify(iso.toProjectParams())),
    );
    expect(restored.channel).toBe("diff");
    expect(restored.isovalue).toBeNull();
    restored.apply(frame, ctx);
    expect(restored.showNegative).toBe(true);
    expect(restored.isovalue).toBeCloseTo(0.02);
    restored.fromProjectParams({ showNegative: false, isovalue: 0 });
    restored.fromProjectParams({
      showNegative: "true",
      isovalue: Infinity,
      channel: 3,
    });
    restored.apply(frame, ctx);
    expect(restored.showNegative).toBe(false);
    expect(restored.isovalue).toBe(0);
    expect(restored.channel).toBe("diff");
    frame.free();
  });
});

describe("gridChannels", () => {
  it("lists every grid column for the channel selector", () => {
    const frame = new Frame();
    const grid = frame.createBlock("grid");
    grid.set("total", new Float64Array(8));
    grid.set("diff", new Float64Array(8));
    grid.setShape([2, 2, 2]);
    expect(gridChannels(frame).sort()).toEqual(["diff", "total"]);
    frame.free();
  });

  it("is empty when the frame has no grid block", () => {
    const frame = new Frame();
    expect(gridChannels(frame)).toEqual([]);
    frame.free();
  });
});
