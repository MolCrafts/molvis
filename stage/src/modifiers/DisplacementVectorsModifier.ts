/**
 * OVITO-style **Displacement vectors**: write per-atom MIC displacement
 * columns relative to a reference trajectory frame.
 *
 * Columns: `Displacement.X`, `Displacement.Y`, `Displacement.Z` (Å).
 * Pair with **Vector field** for drawing.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  resolveTrackedAtomIndices,
  resolveTrackedAtomSelection,
} from "../analysis/trajectory_runner";
import { micDisplacements } from "../coords/mic";
import { viewAtomCoords } from "../io/atom_coords";
import { toIoError } from "../io/load_error";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import { type PipelineContext, SelectionMask } from "../pipeline/types";

export const DISPLACEMENT_X = "Displacement.X";
export const DISPLACEMENT_Y = "Displacement.Y";
export const DISPLACEMENT_Z = "Displacement.Z";

export class DisplacementVectorsModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "displacement-vectors";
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

  /** Measures from the upstream output at the reference frame. */
  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (!input.has("atoms")) return input;
    const index = this._referenceFrame;
    try {
      // Composition broadcasts single-frame sources at any index. Require
      // the requested frame to exist on the enabled timeline first.
      const sources = context.object.pipeline.sources();
      if (
        sources.length > 0 &&
        !sources.some((s) => s.enabled && index < s.frameCount)
      ) {
        throw new Error("index out of range for the enabled sources");
      }
      // Read the reference before any coordinate view: evaluating it may
      // grow WASM memory, which detaches views taken before.
      const reference =
        index === context.frameIndex ? input : await context.upstreamAt(index);
      if (!reference.has("atoms")) throw new Error("missing atoms");
      return displacementFrame(input, reference);
    } catch (cause) {
      if (context.signal.aborted) throw cause;
      throw toIoError(cause, `${this.name} — reference frame ${index}`);
    }
  }
}

/** Reference rows in current order, or direct row pairing for two ID-less frames. */
function referenceRows(input: Frame, reference: Frame): number[] | undefined {
  const atoms = input.get("atoms");
  const refAtoms = reference.get("atoms");
  const n = atoms.nRows;
  if (refAtoms.nRows !== n) {
    throw new Error(`${refAtoms.nRows} atoms, expected ${n}`);
  }

  const hasIds = atoms.has("id");
  const refHasIds = refAtoms.has("id");
  if (!hasIds && !refHasIds) return undefined;
  if (
    !hasIds ||
    !refHasIds ||
    atoms.validity("id") ||
    refAtoms.validity("id")
  ) {
    throw new Error("both frames must have complete atom IDs");
  }

  // Track every current row explicitly: the runner's "all" mode follows
  // row order. With equal counts, matching every unique ID is a bijection.
  const tracked = resolveTrackedAtomSelection(input, {
    kind: "mask",
    mask: SelectionMask.all(n),
  });
  if (tracked.mode !== "id-column") {
    throw new Error("current atom IDs must be unique");
  }
  const match = resolveTrackedAtomIndices(reference, tracked);
  if (!match.ok) throw new Error(`missing atom ID ${match.missing[0]}`);
  return match.indices;
}

function displacementFrame(input: Frame, reference: Frame): Frame {
  const rows = referenceRows(input, reference);
  const atoms = input.get("atoms");
  const refAtoms = reference.get("atoms");
  const n = atoms.nRows;
  const inputBox = input.box;
  const box = inputBox ?? reference.box;
  const coords = viewAtomCoords(atoms);
  const refCoords = viewAtomCoords(refAtoms);
  if (!coords || !refCoords) throw new Error("missing atom coordinates");
  for (const axis of ["x", "y", "z"] as const) {
    if (
      atoms.validity(coords.columns[axis]) ||
      refAtoms.validity(refCoords.columns[axis]) ||
      coords[axis].length !== n ||
      refCoords[axis].length !== n ||
      !coords[axis].every(Number.isFinite) ||
      !refCoords[axis].every(Number.isFinite)
    ) {
      throw new Error(`invalid ${axis} coordinates`);
    }
  }

  let dx: Float64Array;
  let dy: Float64Array;
  let dz: Float64Array;
  if (box) {
    try {
      ({ dx, dy, dz } = micDisplacements(
        box,
        refCoords.x,
        refCoords.y,
        refCoords.z,
        coords.x,
        coords.y,
        coords.z,
        n,
        rows,
      ));
    } finally {
      if (!inputBox) box.free();
    }
  } else {
    dx = new Float64Array(n);
    dy = new Float64Array(n);
    dz = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const j = rows?.[i] ?? i;
      dx[i] = coords.x[i] - refCoords.x[j];
      dy[i] = coords.y[i] - refCoords.y[j];
      dz[i] = coords.z[i] - refCoords.z[j];
    }
  }

  const result = frameWithBox(input, inputBox);
  const out = result.get("atoms");
  out.set(DISPLACEMENT_X, dx);
  out.set(DISPLACEMENT_Y, dy);
  out.set(DISPLACEMENT_Z, dz);
  return result;
}
