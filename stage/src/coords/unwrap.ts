/**
 * Trajectory unwrap state for {@link UnwrapTrajectoriesModifier}.
 * Unwrapping is an Add-menu modifier — not part of the system wrap gate.
 */

import type { Box } from "@molcrafts/molvis-core/molrs";
import { micDisplacements } from "./mic";

export interface UnwrapState {
  lastFrameIndex: number;
  prevWrappedX: Float64Array;
  prevWrappedY: Float64Array;
  prevWrappedZ: Float64Array;
  unwrappedX: Float64Array;
  unwrappedY: Float64Array;
  unwrappedZ: Float64Array;
}

/**
 * One scrub step: seed on first/backward scrub, else accumulate MIC deltas.
 * Returns new coordinates and updated state.
 */
export function stepUnwrap(
  box: Box,
  wx: Float64Array,
  wy: Float64Array,
  wz: Float64Array,
  n: number,
  frameIndex: number,
  state: UnwrapState | null,
): {
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  state: UnwrapState;
} {
  const needSeed =
    state === null ||
    state.unwrappedX.length !== n ||
    frameIndex <= state.lastFrameIndex;

  let ux: Float64Array;
  let uy: Float64Array;
  let uz: Float64Array;

  if (needSeed) {
    ux = new Float64Array(wx);
    uy = new Float64Array(wy);
    uz = new Float64Array(wz);
  } else {
    const d = micDisplacements(
      box,
      state.prevWrappedX,
      state.prevWrappedY,
      state.prevWrappedZ,
      wx,
      wy,
      wz,
      n,
    );
    ux = new Float64Array(n);
    uy = new Float64Array(n);
    uz = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      ux[i] = state.unwrappedX[i] + d.dx[i];
      uy[i] = state.unwrappedY[i] + d.dy[i];
      uz[i] = state.unwrappedZ[i] + d.dz[i];
    }
  }

  const next: UnwrapState = {
    lastFrameIndex: frameIndex,
    prevWrappedX: new Float64Array(wx),
    prevWrappedY: new Float64Array(wy),
    prevWrappedZ: new Float64Array(wz),
    unwrappedX: ux,
    unwrappedY: uy,
    unwrappedZ: uz,
  };
  return { x: ux, y: uy, z: uz, state: next };
}
