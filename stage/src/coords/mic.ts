/**
 * Minimum-image displacements between paired x/y/z columns — the one
 * column-wise `Box.delta` call, shared by trajectory unwrapping and the
 * displacement-vector modifier.
 */

import { type Box, NDArray } from "@molcrafts/molvis-core/molrs";

/** Minimum-image `b − a`, optionally pairing each b row with its row in a. */
export function micDisplacements(
  box: Box,
  ax: Float64Array,
  ay: Float64Array,
  az: Float64Array,
  bx: Float64Array,
  by: Float64Array,
  bz: Float64Array,
  n: number,
  aRows: readonly number[] | undefined = undefined,
): { dx: Float64Array; dy: Float64Array; dz: Float64Array } {
  const a = new Float64Array(n * 3);
  const b = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const j = aRows?.[i] ?? i;
    const i3 = i * 3;
    a[i3] = ax[j];
    a[i3 + 1] = ay[j];
    a[i3 + 2] = az[j];
    b[i3] = bx[i];
    b[i3 + 1] = by[i];
    b[i3 + 2] = bz[i];
  }
  const aArr = NDArray.from(a, new Uint32Array([n, 3]));
  const bArr = NDArray.from(b, new Uint32Array([n, 3]));
  try {
    const delta = box.delta(aArr, bArr, true);
    try {
      const d = delta.toCopy();
      const dx = new Float64Array(n);
      const dy = new Float64Array(n);
      const dz = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        dx[i] = d[i3];
        dy[i] = d[i3 + 1];
        dz[i] = d[i3 + 2];
      }
      return { dx, dy, dz };
    } finally {
      delta.free();
    }
  } finally {
    aArr.free();
    bArr.free();
  }
}
