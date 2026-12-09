/**
 * OVITO-style **Replicate**: the frame repeated `nx × ny × nz` times along
 * its cell vectors. The tiling is molrs's `replicateCell`: every block is
 * copied, and a bond across the cell boundary joins neighbouring copies.
 */

import { type Frame, replicateCell } from "@molcrafts/molvis-core/molrs";
import { hasPresentBox } from "../io/box_presence";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { logger } from "../utils/logger";

export class ReplicateModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "replicate";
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

  readonly schema: ModifierSchema = {
    params: {
      nx: {
        kind: "number",
        label: "X copies",
        description: "Copies along cell vector a",
        default: 1,
        min: 1,
        integer: true,
      },
      ny: {
        kind: "number",
        label: "Y copies",
        description: "Copies along cell vector b",
        default: 1,
        min: 1,
        integer: true,
      },
      nz: {
        kind: "number",
        label: "Z copies",
        description: "Copies along cell vector c",
        default: 1,
        min: 1,
        integer: true,
      },
      adjustBox: {
        kind: "boolean",
        label: "Adjust box",
        description: "Scale the simulation cell by the copy counts",
        default: true,
      },
    },
    io: {
      reads: ["atoms.*", "bonds.*"],
      writes: ["atoms", "bonds"],
      produces: [],
    },
  };

  get nx(): number {
    return this._nx;
  }
  set nx(value: number) {
    this._nx = value;
  }
  get ny(): number {
    return this._ny;
  }
  set ny(value: number) {
    this._ny = value;
  }
  get nz(): number {
    return this._nz;
  }
  set nz(value: number) {
    this._nz = value;
  }
  get adjustBox(): boolean {
    return this._adjustBox;
  }
  set adjustBox(value: boolean) {
    this._adjustBox = value;
  }

  /** Lenient: counts are floored and raised to at least 1. */
  setCounts(nx: number, ny: number, nz: number): void {
    this._nx = Math.max(1, Math.floor(nx));
    this._ny = Math.max(1, Math.floor(ny));
    this._nz = Math.max(1, Math.floor(nz));
  }

  setAdjustBox(v: boolean): void {
    this._adjustBox = v;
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
