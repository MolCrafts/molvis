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
import { type PipelineContext, SelectionMask } from "../pipeline/types";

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
    this._windowHalf = Math.max(0, Math.floor(v) || 0);
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._windowHalf}`;
  }

  apply(input: Frame, context: PipelineContext): Frame | Promise<Frame> {
    if (this._windowHalf === 0) return input;

    const traj = context.app?.system?.trajectory;
    if (!traj) throw new Error("Smooth trajectory: no trajectory available");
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

    const add = (frame: Frame | undefined, index: number) => {
      const label = `Smooth trajectory: frame ${index}`;
      if (!frame) throw new Error(`${label} is unavailable`);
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
    const visit = (start: number): Frame | Promise<Frame> => {
      for (let i = start; i <= last; i++) {
        const label = `Smooth trajectory: frame ${i}`;
        try {
          if (i === center) add(input, i);
          else if (traj.hasCachedFrame(i)) add(traj.get(i), i);
          else {
            return traj
              .frame(i)
              .then((frame) => add(frame, i))
              .catch((error) => {
                throw toIoError(error, label);
              })
              .then(() => visit(i + 1));
          }
        } catch (error) {
          throw toIoError(error, label);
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
    };
    return visit(first);
  }
}
