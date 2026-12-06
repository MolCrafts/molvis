/**
 * OVITO-style **Smooth trajectory**: average atom coordinates over a
 * sliding window of neighboring trajectory frames (center = current).
 */

import { Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { logger } from "../utils/logger";

export class SmoothTrajectoryModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "smooth-trajectory";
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

  readonly schema: ModifierSchema = {
    params: {
      windowHalf: {
        kind: "number",
        label: "Half window",
        description:
          "Frames averaged on each side of the current one; 0 turns smoothing off",
        default: 1,
        min: 0,
        integer: true,
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z"],
      writes: ["atoms.x", "atoms.y", "atoms.z"],
      produces: [],
    },
  };

  get windowHalf(): number {
    return this._windowHalf;
  }
  set windowHalf(value: number) {
    this._windowHalf = value;
  }

  /** Lenient: floored and raised to at least 0. */
  setWindowHalf(v: number): void {
    this._windowHalf = Math.max(0, Math.floor(v));
  }

  /** Averages the upstream output of the window's frames. */
  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (this._windowHalf === 0) return input;

    const len = context.object?.system?.trajectory.indexedLength ?? 0;
    if (len < 2) {
      logger.warn("Smooth trajectory: need multi-frame trajectory");
      return input;
    }

    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const coords = viewAtomCoords(atoms);
    if (!coords?.x || !coords.y || !coords.z) return input;
    const n = atoms.nRows;
    const frameIndex = context.frameIndex ?? 0;
    const i0 = Math.max(0, frameIndex - this._windowHalf);
    const i1 = Math.min(len - 1, frameIndex + this._windowHalf);

    const sx = new Float64Array(n);
    const sy = new Float64Array(n);
    const sz = new Float64Array(n);
    let count = 0;

    for (let f = i0; f <= i1; f++) {
      const fr = f === frameIndex ? input : await context.upstreamAt(f);
      const a = fr.has("atoms") ? fr.get("atoms") : undefined;
      const c = a ? viewAtomCoords(a) : null;
      if (!c?.x || !c.y || !c.z || !a || a.nRows !== n) continue;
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

    const result = new Frame();
    result.set("atoms", atoms);
    if (!result.has("atoms")) return input;
    const out = result.get("atoms");
    out.set(coords.columns.x, sx);
    out.set(coords.columns.y, sy);
    out.set(coords.columns.z, sz);

    const bonds = input.has("bonds") ? input.get("bonds") : undefined;
    if (bonds) result.set("bonds", bonds);
    for (const name of input.keys()) {
      if (name === "atoms" || name === "bonds") continue;
      const block = input.has(name) ? input.get(name) : undefined;
      if (block) result.set(name, block);
    }
    if (input.box) result.box = input.box;
    return result;
  }
}
