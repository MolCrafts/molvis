/**
 * OVITO-style **Replicate**: the frame repeated `nx × ny × nz` times along
 * its cell vectors. The tiling is molrs's `replicateCell`: every block is
 * copied, and a bond across the cell boundary joins neighbouring copies.
 */

import { type Frame, replicateCell } from "@molcrafts/molvis-core/molrs";
import { hasPresentBox } from "../io/box_presence";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import { logger } from "../utils/logger";

export class ReplicateModifier extends BaseModifier {
  static readonly NAME = "Replicate";

  private _nx = 1;
  private _ny = 1;
  private _nz = 1;
  /** When true, scale the simulation cell by (nx, ny, nz). */
  private _adjustBox = true;

  constructor(id = "replicate-default") {
    super(
      id,
      ReplicateModifier.NAME,
      new Set([
        ModifierCapability.TransformsData,
        ModifierCapability.NeedsPeriodicCell,
      ]),
    );
  }

  get nx(): number {
    return this._nx;
  }
  get ny(): number {
    return this._ny;
  }
  get nz(): number {
    return this._nz;
  }
  get adjustBox(): boolean {
    return this._adjustBox;
  }

  setCounts(nx: number, ny: number, nz: number): void {
    this._nx = Math.max(1, Math.floor(nx));
    this._ny = Math.max(1, Math.floor(ny));
    this._nz = Math.max(1, Math.floor(nz));
  }

  setAdjustBox(v: boolean): void {
    this._adjustBox = v;
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._nx}:${this._ny}:${this._nz}:${this._adjustBox}`;
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    if (this._nx === 1 && this._ny === 1 && this._nz === 1) {
      return input;
    }
    if (!input.has("atoms") || !hasPresentBox(input.box)) {
      logger.warn("Replicate: the frame has no cell to repeat, skipping");
      return input;
    }
    // A failure is an error, raised to the pipeline's status — not a frame
    // quietly drawn unrepeated.
    return replicateCell(input, this._nx, this._ny, this._nz, this._adjustBox);
  }
}
