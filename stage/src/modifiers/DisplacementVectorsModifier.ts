/**
 * OVITO-style **Displacement vectors**: write per-atom MIC displacement
 * columns relative to a reference trajectory frame.
 *
 * Columns: `Displacement.X`, `Displacement.Y`, `Displacement.Z` (Å).
 * Pair with **Vector field** for drawing.
 */

import { Frame } from "@molcrafts/molvis-core/molrs";
import { micDisplacements } from "../coords/mic";
import { viewAtomCoords } from "../io/atom_coords";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { logger } from "../utils/logger";

export const DISPLACEMENT_X = "Displacement.X";
export const DISPLACEMENT_Y = "Displacement.Y";
export const DISPLACEMENT_Z = "Displacement.Z";

export class DisplacementVectorsModifier extends BaseModifier {
  static readonly NAME = "Displacement vectors";

  private _referenceFrame = 0;

  constructor(id = "displacement-vectors-default") {
    super(
      id,
      DisplacementVectorsModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      referenceFrame: {
        kind: "number",
        label: "Reference frame",
        description: "Trajectory frame the displacements are measured from",
        default: 0,
        min: 0,
        integer: true,
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z"],
      writes: [
        `atoms.${DISPLACEMENT_X}`,
        `atoms.${DISPLACEMENT_Y}`,
        `atoms.${DISPLACEMENT_Z}`,
      ],
      produces: ["atom-property"],
    },
  };

  protected override assignParams(values: ParamValues): void {
    this.setReferenceFrame(values.referenceFrame as number);
  }

  get referenceFrame(): number {
    return this._referenceFrame;
  }

  setReferenceFrame(i: number): void {
    this._referenceFrame = Math.max(0, Math.floor(i));
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const coords = viewAtomCoords(atoms);
    if (!coords?.x || !coords.y || !coords.z) {
      logger.warn("Displacement vectors: missing coordinates");
      return input;
    }
    const n = atoms.nRows;

    const traj = context.object?.system?.trajectory;
    let refFrame: Frame | null = null;
    if (traj && typeof traj.get === "function") {
      try {
        refFrame = traj.get(this._referenceFrame) ?? null;
      } catch {
        refFrame = null;
      }
    }
    if (!refFrame) {
      // Unit tests / no traj: zero displacement
      return writeDisplacement(
        input,
        n,
        new Float64Array(n),
        new Float64Array(n),
        new Float64Array(n),
      );
    }

    const refAtoms = refFrame.has("atoms") ? refFrame.get("atoms") : undefined;
    const refCoords = refAtoms ? viewAtomCoords(refAtoms) : null;
    if (
      !refCoords?.x ||
      !refCoords.y ||
      !refCoords.z ||
      refAtoms?.nRows !== n
    ) {
      logger.warn("Displacement vectors: reference frame mismatch");
      return writeDisplacement(
        input,
        n,
        new Float64Array(n),
        new Float64Array(n),
        new Float64Array(n),
      );
    }

    const box = input.box ?? refFrame.box;
    let dx: Float64Array;
    let dy: Float64Array;
    let dz: Float64Array;
    if (box) {
      const d = micDisplacements(
        box,
        refCoords.x,
        refCoords.y,
        refCoords.z,
        coords.x,
        coords.y,
        coords.z,
        n,
      );
      dx = d.dx;
      dy = d.dy;
      dz = d.dz;
    } else {
      dx = new Float64Array(n);
      dy = new Float64Array(n);
      dz = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        dx[i] = coords.x[i] - refCoords.x[i];
        dy[i] = coords.y[i] - refCoords.y[i];
        dz[i] = coords.z[i] - refCoords.z[i];
      }
    }

    return writeDisplacement(input, n, dx, dy, dz);
  }
}

function writeDisplacement(
  input: Frame,
  n: number,
  dx: Float64Array,
  dy: Float64Array,
  dz: Float64Array,
): Frame {
  if (!input.has("atoms")) return input;
  const atoms = input.get("atoms");
  const result = new Frame();
  result.set("atoms", atoms);
  if (!result.has("atoms")) return input;
  const out = result.get("atoms");
  out.set(DISPLACEMENT_X, dx.length === n ? dx : new Float64Array(n));
  out.set(DISPLACEMENT_Y, dy.length === n ? dy : new Float64Array(n));
  out.set(DISPLACEMENT_Z, dz.length === n ? dz : new Float64Array(n));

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
