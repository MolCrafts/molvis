/**
 * OVITO-style **Smooth trajectory**: average atom coordinates over a
 * sliding window of neighboring trajectory frames (center = current).
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { readAtomCoords } from "../coords/frame_coords";
import { resolveAtomCoordColumns } from "../io/atom_coords";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import { logger } from "../utils/logger";

export class SmoothTrajectoryModifier extends BaseModifier {
  static readonly NAME = "Smooth trajectory";

  /** Half-window size: window = 2*windowHalf + 1 frames (default 1 → 3-frame average). */
  private _windowHalf = 1;

  constructor(id = "smooth-trajectory-default") {
    super(
      id,
      SmoothTrajectoryModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  get windowHalf(): number {
    return this._windowHalf;
  }

  setWindowHalf(v: number): void {
    this._windowHalf = Math.max(0, Math.floor(v));
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._windowHalf}`;
  }

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (this._windowHalf === 0) return input;

    const traj = context.app?.system?.trajectory;
    if (!traj || traj.indexedLength < 2) {
      logger.warn("Smooth trajectory: need multi-frame trajectory");
      return input;
    }

    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const columns = resolveAtomCoordColumns(atoms);
    if (!columns) return input;
    const n = atoms.nRows;
    const frameIndex = context.frameIndex ?? 0;
    const len = traj.indexedLength;
    const i0 = Math.max(0, frameIndex - this._windowHalf);
    const i1 = Math.min(len - 1, frameIndex + this._windowHalf);

    const sx = new Float64Array(n);
    const sy = new Float64Array(n);
    const sz = new Float64Array(n);
    let count = 0;

    // Read the whole window even on a cold stream. Consume each frame's
    // borrowed coordinates before the next read can grow WASM memory.
    for (let f = i0; f <= i1; f++) {
      const fr = await traj.frame(f);
      const c = readAtomCoords(fr);
      if (!c || c.n !== n) continue;
      for (let i = 0; i < n; i++) {
        sx[i] += c.x[i];
        sy[i] += c.y[i];
        sz[i] += c.z[i];
      }
      count++;
    }

    if (count === 0) return input;
    const inv = 1 / count;
    for (let i = 0; i < n; i++) {
      sx[i] *= inv;
      sy[i] *= inv;
      sz[i] *= inv;
    }

    const result = frameWithBox(input, input.box);
    const out = result.get("atoms");
    out.set(columns.x, sx);
    out.set(columns.y, sy);
    out.set(columns.z, sz);
    return result;
  }
}
