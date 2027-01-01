/**
 * VESTA-style **Boundary**: a crystal cell drawn with its atoms' copies on
 * the cell's faces, edges and corners — the range `0 ≤ x, y, z ≤ 1`.
 *
 * Attaches by default to a crystal cell (a CIF read as its unit cell: the
 * reader expanded its symmetry, so it states P1, and every atom lies inside
 * its periodic cell). The copies are display: the output is a finite cluster on the
 * same cell, so a `Create bonds` after it bonds the copies without wrapping,
 * as VESTA does, and adds the ligands outside the boundary that its pair
 * specs' A1 atoms inside it bond to (VESTA boundary mode 2). Bonds stay
 * opt-in.
 *
 * The copies are atoms alone: molrs cannot carry a `bonds` (or any other)
 * block onto them. The pipeline keeps `Create bonds` below Boundary, so the
 * bonds are perceived over the copies; a frame that still reaches Boundary
 * with another block — a file that ships its own bonds — is passed through
 * as the periodic cell, and {@link BoundaryModifier.skipReason} says why
 * (the panel shows it), instead of failing the whole pipeline pass.
 */

import {
  cellWithBoundary,
  type Frame,
  NDArray,
} from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { hasPresentBox } from "../io/box_presence";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext, ValidationResult } from "../pipeline/types";

/**
 * Default reach (Å): a copy within this of the cell is drawn. Small enough
 * to take only the atoms on the cell's boundary, large enough for the
 * rounding of positions printed to 4–6 decimals.
 */
const BOUNDARY_REACH = 0.01;

/**
 * Frame metadata a Boundary step writes on its cluster: the reach (Å) it
 * drew the cell's boundary with. Its presence says the atoms are the content
 * of a drawing boundary on a known lattice, not a free cluster.
 */
export const BOUNDARY_REACH_META = "boundary_reach";

/** Whether `frame` is a Boundary cluster (see {@link BOUNDARY_REACH_META}). */
export function isBoundaryCluster(frame: Frame): boolean {
  return typeof frame.getMeta(BOUNDARY_REACH_META) === "number";
}

/** Fractional slack for "inside the cell" (positions read from a file). */
const INSIDE_TOL = 1e-6;

export class BoundaryModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "boundary";
  static readonly NAME = "Boundary";

  private _reach = BOUNDARY_REACH;
  private _skipReason: string | null = null;

  constructor(id = "boundary-default") {
    super(
      id,
      BoundaryModifier.NAME,
      new Set([
        ModifierCapability.TransformsData,
        ModifierCapability.EndsPeriodicCell,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      reach: {
        kind: "number",
        label: "Reach",
        description:
          "How far outside the cell a copy may lie and still be drawn",
        default: BOUNDARY_REACH,
        min: 0,
        unit: "Å",
      },
    },
    io: {
      reads: ["atoms.*"],
      writes: ["atoms"],
      produces: [],
    },
  };

  /** How far (Å) outside the cell a copy may lie and still be drawn. */
  get reach(): number {
    return this._reach;
  }
  set reach(value: number) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`Boundary: reach must be ≥ 0 Å, got ${value}`);
    }
    this._reach = value;
  }

  /**
   * Why the last pass drew no boundary — the frame carried blocks the
   * copies cannot — or `null` when it drew one.
   */
  get skipReason(): string | null {
    return this._skipReason;
  }

  /** A crystal cell of atoms alone (see {@link apply}'s blocks rule). */
  matches(frame: Frame): boolean {
    return otherBlocks(frame).length === 0 && isCrystalCell(frame);
  }

  /**
   * Refuses (the pipeline skips this step, the frame passes on as the
   * periodic cell) a frame holding a block besides `atoms`: molrs copies
   * atoms alone, and dropping a file's bonds unasked would lose them.
   */
  validate(input: Frame, context: PipelineContext): ValidationResult {
    const extra = otherBlocks(input);
    const drawn = input.has("atoms") && hasPresentBox(input.box);
    if (extra.length === 0 || !drawn) {
      if (!context.isReference) this._skipReason = null;
      return { valid: true };
    }
    const names = extra.map((name) => `'${name}'`).join(", ");
    const reason =
      `Boundary skipped: the frame already carries ${names} (from the file ` +
      "or a step above), and the boundary copies cannot carry them. " +
      "Perceive bonds after Boundary with Create bonds, or use Replicate.";
    if (!context.isReference) this._skipReason = reason;
    return { valid: false, errors: [reason] };
  }

  /**
   * A frame without atoms or a cell has no boundary and passes through. Any
   * other failure is an error, raised to the pipeline's status — not a
   * frame quietly drawn without its copies.
   */
  apply(input: Frame, _context: PipelineContext): Frame {
    if (!input.has("atoms") || !hasPresentBox(input.box)) return input;
    const shown = cellWithBoundary(input, this._reach);
    // Tells `Create bonds` the cluster is a drawing boundary on its lattice,
    // so it completes the polyhedra cut by it (VESTA boundary mode 2).
    shown.setMeta(BOUNDARY_REACH_META, this._reach);
    return shown;
  }
}

/** Blocks of `frame` other than `atoms` — the ones Boundary cannot copy. */
function otherBlocks(frame: Frame): string[] {
  return frame.keys().filter((name) => name !== "atoms");
}

/**
 * A crystal cell: the frame states P1 — `meta.symops` is the identity
 * alone, as a CIF crystal is once the reader has expanded it to its unit
 * cell (a Cartesian model keeps its own operators: its atoms are not a
 * cell's content) — the box is a periodic cell, and every atom lies
 * inside it.
 *
 * `["x,y,z"]` is molrs's contract (`keys::SYMOPS`, pinned by its
 * `expand_frame` test), not a guess at the reader's output. A deposited
 * model that states only P1 with every atom inside its cell also passes:
 * taking its atoms for the cell's content is then what the file says.
 */
function isCrystalCell(frame: Frame): boolean {
  if (!frame.has("atoms") || !statesP1(frame.getMeta("symops"))) {
    return false;
  }
  const box = frame.box;
  if (!box || !hasPresentBox(box) || !box.pbc().every(Boolean)) return false;
  const coords = viewAtomCoords(frame.get("atoms"));
  if (!coords) return false;
  const n = coords.x.length;
  if (n === 0) return false;
  // Copy out before NDArray allocates: a WASM view detaches on growth.
  const xyz = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    xyz[3 * i] = coords.x[i];
    xyz[3 * i + 1] = coords.y[i];
    xyz[3 * i + 2] = coords.z[i];
  }
  const points = NDArray.from(xyz, new Uint32Array([n, 3]));
  try {
    const frac = box.toFrac(points);
    try {
      return frac
        .toCopy()
        .every((f: number) => f >= -INSIDE_TOL && f <= 1 + INSIDE_TOL);
    } finally {
      frac.free();
    }
  } finally {
    points.free();
  }
}

/** `symops` listing only the identity, however spaced, signed or cased. */
function statesP1(symops: unknown): boolean {
  if (!Array.isArray(symops) || symops.length !== 1) return false;
  const [op] = symops;
  return (
    typeof op === "string" && op.replace(/[\s+]/g, "").toLowerCase() === "x,y,z"
  );
}
