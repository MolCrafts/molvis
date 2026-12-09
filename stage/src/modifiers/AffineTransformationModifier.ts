/**
 * OVITO-style Affine transformation: apply a linear map + translation
 * to atom coordinates (and optionally to the simulation cell).
 *
 * x' = M · x + t  (Å). Matrix is row-major 3×3; translation is (tx, ty, tz).
 */

import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { logger } from "../utils/logger";

export type AffineMatrix3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const IDENTITY: AffineMatrix3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export class AffineTransformationModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "affine-transformation";
  static readonly NAME = "Affine transformation";

  private _matrix: AffineMatrix3 = [...IDENTITY];
  private _translation: [number, number, number] = [0, 0, 0];
  /** When true, also transform the simulation cell vectors (if present). */
  private _transformCell = true;

  constructor(id = "affine-transformation-default") {
    super(
      id,
      AffineTransformationModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      matrix: {
        kind: "list",
        label: "Matrix",
        description: "Linear map M of x' = M·x + t, row-major 3×3",
        default: IDENTITY,
        item: { kind: "number", label: "Element", default: 0 },
      },
      translation: {
        kind: "vector3",
        label: "Translation",
        description: "Translation t of x' = M·x + t",
        default: [0, 0, 0],
      },
      transformCell: {
        kind: "boolean",
        label: "Transform cell",
        description: "Also map the simulation cell vectors and origin",
        default: true,
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z"],
      writes: ["atoms.x", "atoms.y", "atoms.z"],
      produces: [],
    },
  };

  protected override checkParams(values: ParamValues): string[] {
    const { length } = values.matrix as number[];
    return length === 9
      ? []
      : [`matrix: must hold 9 numbers (row-major 3×3), got ${length}`];
  }

  get matrix(): Readonly<AffineMatrix3> {
    return this._matrix;
  }
  set matrix(m: Readonly<AffineMatrix3>) {
    this._matrix = [...m];
  }

  get translation(): readonly [number, number, number] {
    return this._translation;
  }
  set translation(t: readonly [number, number, number]) {
    this._translation = [t[0], t[1], t[2]];
  }

  get transformCell(): boolean {
    return this._transformCell;
  }
  set transformCell(v: boolean) {
    this._transformCell = v;
  }

  /** Lenient: a list that is not 9 long is ignored. */
  setMatrix(m: ReadonlyArray<number>): void {
    if (m.length !== 9) return;
    this._matrix = [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]];
  }

  setTranslation(t: readonly [number, number, number]): void {
    this._translation = [t[0], t[1], t[2]];
  }

  setTransformCell(v: boolean): void {
    this._transformCell = v;
  }

  /** Uniform scale about the origin (replaces matrix). */
  setUniformScale(s: number): void {
    const f = Number.isFinite(s) && s !== 0 ? s : 1;
    this._matrix = [f, 0, 0, 0, f, 0, 0, 0, f];
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const coords = viewAtomCoords(atoms);
    if (!coords?.x || !coords.y || !coords.z) {
      logger.warn("Affine transformation: missing coordinates, skipping");
      return input;
    }

    const n = atoms.nRows;
    const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = this._matrix;
    const [tx, ty, tz] = this._translation;
    const ox = new Float64Array(n);
    const oy = new Float64Array(n);
    const oz = new Float64Array(n);
    const ix = coords.x;
    const iy = coords.y;
    const iz = coords.z;
    for (let i = 0; i < n; i++) {
      const x = ix[i];
      const y = iy[i];
      const z = iz[i];
      ox[i] = m00 * x + m01 * y + m02 * z + tx;
      oy[i] = m10 * x + m11 * y + m12 * z + ty;
      oz[i] = m20 * x + m21 * y + m22 * z + tz;
    }

    const result = new Frame();
    result.set("atoms", atoms);
    if (!result.has("atoms")) return input;
    const outAtoms = result.get("atoms");
    outAtoms.set(coords.columns.x, ox);
    outAtoms.set(coords.columns.y, oy);
    outAtoms.set(coords.columns.z, oz);

    const bonds = input.has("bonds") ? input.get("bonds") : undefined;
    if (bonds) result.set("bonds", bonds);
    for (const name of input.keys()) {
      if (name === "atoms" || name === "bonds") continue;
      const block = input.has(name) ? input.get(name) : undefined;
      if (block) result.set(name, block);
    }

    if (input.box) {
      if (this._transformCell) {
        try {
          result.box = transformBox(input.box, this._matrix, this._translation);
        } catch (err) {
          logger.warn(
            "Affine transformation: failed to transform cell, keeping original",
            err as Error,
          );
          result.box = input.box;
        }
      } else {
        result.box = input.box;
      }
    }
    return result;
  }
}

/**
 * Apply M to lattice vectors (columns of hMatrix) and origin: o' = M·o + t.
 * Box constructor expects row-major H.
 */
function transformBox(
  box: Box,
  m: AffineMatrix3,
  t: readonly [number, number, number],
): Box {
  // Box.h() is row-major with lattice vectors as columns.
  const h = box.h().toCopy() as Float64Array;
  const origin = box.origin().toCopy() as Float64Array;
  const pbc = box.pbc();
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = m;

  const mulCol = (c: number): [number, number, number] => {
    const x = h[c];
    const y = h[c + 3];
    const z = h[c + 6];
    return [
      m00 * x + m01 * y + m02 * z,
      m10 * x + m11 * y + m12 * z,
      m20 * x + m21 * y + m22 * z,
    ];
  };
  const a = mulCol(0);
  const b = mulCol(1);
  const c = mulCol(2);
  const hRow = new Float64Array([
    a[0],
    b[0],
    c[0],
    a[1],
    b[1],
    c[1],
    a[2],
    b[2],
    c[2],
  ]);
  const oNew = new Float64Array([
    m00 * origin[0] + m01 * origin[1] + m02 * origin[2] + t[0],
    m10 * origin[0] + m11 * origin[1] + m12 * origin[2] + t[1],
    m20 * origin[0] + m21 * origin[1] + m22 * origin[2] + t[2],
  ]);
  return new Box(Cell.matrix(hRow), oNew, pbc);
}
