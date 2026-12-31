/**
 * Pure helpers for generating trajectory line polylines.
 */

import { expandFrameRange } from "../analysis/trajectory_runner";

/** Include the endpoint even when the final interval is shorter than the stride. */
export function trajectoryLineFrames(length: number, stride: number): number[] {
  const sampled = expandFrameRange(length, { stride });
  if (length > 0 && sampled.at(-1) !== length - 1) sampled.push(length - 1);
  return sampled;
}

export interface TrajectoryLine {
  /** Interleaved xyz path for one atom (length 3 * nFrames). */
  path: Float64Array;
  atomIndex: number;
}

/**
 * Sample atom positions across frames into polylines.
 *
 * @param frames - list of frames as { x,y,z Float64Array per atom } (same nAtoms)
 * @param atomIndices - which atoms to trace
 * @param frameStride - sample every k-th frame (default 1)
 */
export function buildTrajectoryLines(
  frames: ReadonlyArray<{
    x: ArrayLike<number>;
    y: ArrayLike<number>;
    z: ArrayLike<number>;
  }>,
  atomIndices: readonly number[],
  frameStride = 1,
): TrajectoryLine[] {
  if (frames.length === 0 || atomIndices.length === 0) return [];
  const sampled = trajectoryLineFrames(frames.length, frameStride);
  const nF = sampled.length;
  const lines: TrajectoryLine[] = [];
  for (const ai of atomIndices) {
    const path = new Float64Array(nF * 3);
    let ok = true;
    for (let s = 0; s < nF; s++) {
      const fr = frames[sampled[s]];
      if (ai >= fr.x.length) {
        ok = false;
        break;
      }
      path[s * 3] = fr.x[ai];
      path[s * 3 + 1] = fr.y[ai];
      path[s * 3 + 2] = fr.z[ai];
    }
    if (ok) lines.push({ path, atomIndex: ai });
  }
  return lines;
}
