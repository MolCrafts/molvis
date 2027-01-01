/**
 * OVITO-style **Smooth trajectory**: average atom coordinates over a
 * sliding window of neighboring trajectory frames (center = current).
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  resolveTrackedAtomIndices,
  resolveTrackedAtomSelection,
} from "../analysis/trajectory_runner";
import { resolveAtomCoordColumns, viewAtomCoords } from "../io/atom_coords";
import { toIoError } from "../io/load_error";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import { type PipelineContext, SelectionMask } from "../pipeline/types";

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
    this._windowHalf = Math.max(0, Math.floor(v) || 0);
  }

  /** Averages the upstream output of the window's frames. */
  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (this._windowHalf === 0) return input;

    const traj = context.object.system.trajectory;
    const center = context.frameIndex ?? traj.currentIndex;
    const first = Math.max(0, center - this._windowHalf);
    const last = Math.min(
      (traj.length ?? Infinity) - 1,
      center + this._windowHalf,
    );
    if (!Number.isInteger(center) || center < 0 || center > last) {
      throw new Error(`Smooth trajectory: frame ${center} is out of range`);
    }
    if (last >= traj.indexedLength) {
      throw new Error(
        `Smooth trajectory: frame ${traj.indexedLength} is not indexed yet`,
      );
    }
    if (first === last) return input;

    const current = input.has("atoms") ? input.get("atoms") : undefined;
    const columns = current && resolveAtomCoordColumns(current);
    if (!current || !columns) {
      throw new Error(
        `Smooth trajectory: frame ${center} lacks atom coordinates`,
      );
    }
    const n = current.nRows;
    // An explicit selection enables stable ID tracking even for the whole block.
    const tracked = current.has("id")
      ? resolveTrackedAtomSelection(
          input,
          { kind: "mask", mask: SelectionMask.all(n) },
          center,
        )
      : undefined;
    if (tracked && tracked.mode !== "id-column") {
      throw new Error(
        `Smooth trajectory: frame ${center} has duplicate or invalid atom IDs`,
      );
    }

    const sx = new Float64Array(n);
    const sy = new Float64Array(n);
    const sz = new Float64Array(n);

    const add = (frame: Frame, index: number) => {
      const label = `Smooth trajectory: frame ${index}`;
      if (!frame.has("atoms")) throw new Error(`${label} lacks an atoms block`);
      const atoms = frame.get("atoms");
      if (atoms.nRows !== n) {
        throw new Error(`${label} has ${atoms.nRows} atoms, expected ${n}`);
      }
      if (atoms.has("id") !== !!tracked) {
        throw new Error(
          `${label} must have the same atom ID columns as frame ${center}`,
        );
      }
      if (tracked && (atoms.validity("id") || atoms.view("id").length !== n)) {
        throw new Error(`${label} needs one valid atom ID per row`);
      }
      const rows =
        tracked && index !== center
          ? resolveTrackedAtomIndices(frame, tracked)
          : undefined;
      if (rows && !rows.ok) {
        throw new Error(`${label} is missing atom ID ${rows.missing[0]}`);
      }
      const coords = viewAtomCoords(atoms);
      if (!coords) throw new Error(`${label} lacks atom coordinates`);
      for (const key of Object.values(coords.columns)) {
        if (atoms.validity(key))
          throw new Error(`${label} has missing ${key} coordinates`);
      }
      if (
        coords.x.length !== n ||
        coords.y.length !== n ||
        coords.z.length !== n
      ) {
        throw new Error(`${label} needs one coordinate triplet per atom`);
      }
      for (let i = 0; i < n; i++) {
        const j = rows?.indices[i] ?? i;
        const x = coords.x[j];
        const y = coords.y[j];
        const z = coords.z[j];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new Error(`${label} has invalid coordinates at row ${j}`);
        }
        sx[i] += x;
        sy[i] += y;
        sz[i] += z;
      }
    };

    // Consume each frame before reading the next. A streaming window can
    // exceed the cache and WASM views must not survive a provider read.
    for (let i = first; i <= last; i++) {
      try {
        add(i === center ? input : await context.upstreamAt(i), i);
      } catch (error) {
        if (context.signal.aborted) throw error;
        throw toIoError(error, `Smooth trajectory: frame ${i}`);
      }
    }

    const inv = 1 / (last - first + 1);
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
