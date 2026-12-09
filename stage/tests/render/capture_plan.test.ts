import { Matrix, Vector3 } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import {
  guarded,
  jitterOffsets,
  planTiles,
  projectionForAspect,
  tileProjection,
  writeTile,
} from "../../src/render/capture_plan";

describe("planTiles", () => {
  it("covers an 8K image with tiles no larger than the limit", () => {
    const tiles = planTiles(7680, 4320, 4096);
    expect(tiles).toEqual([
      { x: 0, y: 0, width: 3840, height: 2160 },
      { x: 3840, y: 0, width: 3840, height: 2160 },
      { x: 0, y: 2160, width: 3840, height: 2160 },
      { x: 3840, y: 2160, width: 3840, height: 2160 },
    ]);
  });

  it("is one tile when the image fits", () => {
    expect(planTiles(800, 600, 4096)).toEqual([
      { x: 0, y: 0, width: 800, height: 600 },
    ]);
  });

  it("spreads a remainder rather than leaving a sliver", () => {
    const tiles = planTiles(1001, 10, 500);
    expect(tiles.map((t) => [t.x, t.width])).toEqual([
      [0, 334],
      [334, 334],
      [668, 333],
    ]);
  });
});

describe("jitterOffsets", () => {
  it("starts at the pixel centre and stays inside the pixel", () => {
    const offsets = jitterOffsets(16);
    expect(offsets[0]).toEqual([0, 0]);
    expect(new Set(offsets.map((o) => o.join())).size).toBe(16);
    for (const [x, y] of offsets) {
      expect(Math.abs(x)).toBeLessThan(0.5);
      expect(Math.abs(y)).toBeLessThan(0.5);
    }
  });
});

describe("tileProjection", () => {
  const full = Matrix.PerspectiveFovLH(0.8, 2, 0.1, 100);
  const point = new Vector3(1.2, -0.7, 5);
  /** Where `point` lands in pixels of an image `width × height`, top-left origin. */
  function pixel(projection: Matrix, width: number, height: number) {
    const ndc = Vector3.TransformCoordinates(point, projection);
    return [((ndc.x + 1) / 2) * width, ((1 - ndc.y) / 2) * height];
  }

  it("shows a tile's part of the image, at the tile's pixels", () => {
    const [fx, fy] = pixel(full, 2000, 1000);
    const tile = { x: 1000, y: 500, width: 1000, height: 500 };
    const projection = Matrix.FromArray(
      tileProjection(full.m, { width: 2000, height: 1000 }, tile, [0, 0]),
    );
    const [tx, ty] = pixel(projection, tile.width, tile.height);
    expect(tx).toBeCloseTo(fx - tile.x, 6);
    expect(ty).toBeCloseTo(fy - tile.y, 6);
    // Depth is untouched.
    expect(projection.m[10]).toBe(full.m[10]);
    expect(projection.m[14]).toBe(full.m[14]);
  });

  it("shifts the image by a sub-pixel jitter", () => {
    const tile = { x: 0, y: 0, width: 2000, height: 1000 };
    const size = { width: 2000, height: 1000 };
    const [x0, y0] = pixel(
      Matrix.FromArray(tileProjection(full.m, size, tile, [0, 0])),
      2000,
      1000,
    );
    const [x1, y1] = pixel(
      Matrix.FromArray(tileProjection(full.m, size, tile, [0.25, -0.5])),
      2000,
      1000,
    );
    expect(x1 - x0).toBeCloseTo(0.25, 6);
    expect(y1 - y0).toBeCloseTo(-0.5, 6);
  });
});

describe("writeTile", () => {
  it("averages a tile's samples into the image, flipping GL rows", () => {
    const image = new Uint8ClampedArray(3 * 2 * 4);
    // A 1×2 tile at column 1: GL rows run bottom-up.
    const sums = Float32Array.of(
      ...[20, 40, 60, 510], // bottom row
      ...[2, 4, 6, 8], // top row
    );
    const tile = { x: 1, y: 0, width: 1, height: 2 };
    writeTile(image, 3, tile, tile, sums, 2);
    expect(Array.from(image.subarray(4, 8))).toEqual([1, 2, 3, 4]);
    expect(Array.from(image.subarray(16, 20))).toEqual([10, 20, 30, 255]);
    expect(Array.from(image.subarray(0, 4))).toEqual([0, 0, 0, 0]);
  });

  it("keeps only the tile from a render with a guard band", () => {
    const image = new Uint8ClampedArray(2 * 2 * 4);
    const tile = { x: 1, y: 1, width: 1, height: 1 };
    const rendered = guarded(tile, 1);
    expect(rendered).toEqual({ x: 0, y: 0, width: 3, height: 3 });
    // 3×3 render, GL rows bottom-up; the centre texel is the tile.
    const sums = new Float32Array(3 * 3 * 4).fill(9);
    sums.set([1, 2, 3, 4], (1 * 3 + 1) * 4);
    writeTile(image, 2, tile, rendered, sums, 1);
    expect(Array.from(image.subarray(12, 16))).toEqual([1, 2, 3, 4]);
    expect(Array.from(image.subarray(0, 12))).toEqual(new Array(12).fill(0));
  });
});

describe("projectionForAspect", () => {
  it("refits a vertical-fov projection to another aspect", () => {
    const canvas = Matrix.PerspectiveFovLH(0.8, 1.5, 0.1, 100);
    const wide = Matrix.PerspectiveFovLH(0.8, 2.5, 0.1, 100);
    const refit = projectionForAspect(canvas.m, 1.5, 2.5, "vertical");
    for (let i = 0; i < 16; i++) expect(refit[i]).toBeCloseTo(wide.m[i], 6);
  });

  it("keeps the horizontal field for a horizontal-fov camera", () => {
    const canvas = Matrix.FromValues(
      2,
      0,
      0,
      0,
      0,
      3,
      0,
      0,
      0,
      0,
      1,
      1,
      0,
      0,
      -1,
      0,
    );
    const refit = projectionForAspect(canvas.m, 1.5, 3, "horizontal");
    expect(refit[0]).toBe(2);
    expect(refit[5]).toBeCloseTo(6, 6);
  });

  it("leaves an orthographic projection alone", () => {
    const ortho = Matrix.OrthoLH(10, 5, 0.1, 100);
    expect(Array.from(projectionForAspect(ortho.m, 2, 1, null))).toEqual(
      Array.from(ortho.m),
    );
  });
});
