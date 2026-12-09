/**
 * The arithmetic of a tiled, supersampled capture — no GPU: which tiles
 * cover the image, how each sample is jittered inside its pixel, the
 * projection that renders one tile of the full view, and how a tile's
 * summed samples land in the image.
 */

/** A rectangle of the image in pixels, top-left origin. */
export interface Tile {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Tiles covering `width × height`, none larger than `maxTile` on a side,
 * row by row from the top left. Each axis is split evenly, so no tile is a
 * sliver.
 */
export function planTiles(
  width: number,
  height: number,
  maxTile: number,
): Tile[] {
  if (![width, height, maxTile].every((n) => Number.isInteger(n) && n > 0)) {
    throw new Error("planTiles needs positive integer sizes");
  }
  const columns = split(width, maxTile);
  const rows = split(height, maxTile);
  return rows.flatMap(([y, h]) =>
    columns.map(([x, w]) => ({ x, y, width: w, height: h })),
  );
}

/** `[start, length]` spans of `length` cut into equal parts of at most `max`. */
function split(length: number, max: number): [number, number][] {
  const parts = Math.ceil(length / max);
  const base = Math.floor(length / parts);
  const extra = length - base * parts;
  const spans: [number, number][] = [];
  let start = 0;
  for (let i = 0; i < parts; i++) {
    const size = base + (i < extra ? 1 : 0);
    spans.push([start, size]);
    start += size;
  }
  return spans;
}

/**
 * Sub-pixel offsets for `samples` renders of one pixel, in pixels within
 * (−½, ½): the centre first, then a Halton (2, 3) sequence, which covers the
 * pixel evenly at any prefix length.
 */
export function jitterOffsets(samples: number): [number, number][] {
  const offsets: [number, number][] = [[0, 0]];
  for (let i = 1; i < samples; i++) {
    offsets.push([halton(i, 2) - 0.5, halton(i, 3) - 0.5]);
  }
  return offsets;
}

function halton(index: number, base: number): number {
  let result = 0;
  let fraction = 1 / base;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    result += fraction * (i % base);
    fraction /= base;
  }
  return result;
}

/**
 * `projection`, made for a `from` aspect (width / height), refitted to
 * `to`: a perspective camera keeps its fixed field of view (`vertical` or
 * `horizontal`) and widens the other; an orthographic one (`null`) keeps its
 * explicit bounds.
 */
export function projectionForAspect(
  projection: ArrayLike<number>,
  from: number,
  to: number,
  fixedFov: "vertical" | "horizontal" | null,
): Float32Array {
  const m = Float32Array.from(projection);
  if (fixedFov === "vertical") m[0] *= from / to;
  if (fixedFov === "horizontal") m[5] *= to / from;
  return m;
}

/**
 * The projection that renders `tile` of the image `full` projects, shifted
 * by `jitter` pixels (x right, y down): `full` followed by an NDC scale and
 * offset. Babylon matrices are row-vector, so clip x is column 0 and clip w
 * column 3 of the 16 values; depth is left alone.
 */
export function tileProjection(
  full: ArrayLike<number>,
  image: ImageSize,
  tile: Tile,
  jitter: readonly [number, number],
): Float32Array {
  const m = Float32Array.from(full);
  const sx = image.width / tile.width;
  const sy = image.height / tile.height;
  // The tile's centre in the full image's NDC (y up).
  const cx = ((tile.x + tile.width / 2) / image.width) * 2 - 1;
  const cy = 1 - ((tile.y + tile.height / 2) / image.height) * 2;
  const jx = (2 * jitter[0]) / tile.width;
  const jy = (-2 * jitter[1]) / tile.height;
  for (let row = 0; row < 4; row++) {
    const w = full[row * 4 + 3];
    m[row * 4] = sx * (full[row * 4] - cx * w) + jx * w;
    m[row * 4 + 1] = sy * (full[row * 4 + 1] - cy * w) + jy * w;
  }
  return m;
}

/**
 * `tile` grown by `margin` pixels on every side — may reach past the image.
 * Screen-space occlusion near a tile's edge needs the occluders just beyond
 * it; rendering the margin too and keeping only the tile hides the seams.
 */
export function guarded(tile: Tile, margin: number): Tile {
  return {
    x: tile.x - margin,
    y: tile.y - margin,
    width: tile.width + 2 * margin,
    height: tile.height + 2 * margin,
  };
}

/**
 * Write `tile` into `image` (RGBA, `imageWidth` wide, top row first) as the
 * mean of `samples` renders of `rendered` (the tile or a guarded copy of
 * it) summed in `sums` — RGBA rows as WebGL reads them, bottom row first.
 */
export function writeTile(
  image: Uint8ClampedArray,
  imageWidth: number,
  tile: Tile,
  rendered: Tile,
  sums: Float32Array,
  samples: number,
): void {
  const left = tile.x - rendered.x;
  const top = tile.y - rendered.y;
  for (let row = 0; row < tile.height; row++) {
    const sourceRow = rendered.height - 1 - (top + row);
    const source = (sourceRow * rendered.width + left) * 4;
    const target = ((tile.y + row) * imageWidth + tile.x) * 4;
    for (let k = 0; k < tile.width * 4; k++) {
      image[target + k] = Math.round(sums[source + k] / samples);
    }
  }
}
