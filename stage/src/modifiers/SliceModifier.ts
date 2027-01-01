import { Vector3 } from "@babylonjs/core";
import { Box, Cell, type Frame, NDArray } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { hasPresentBox } from "../io/box_presence";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import { type BoundingBox, calculateBoundingBox } from "../utils/bbox";
import { logger } from "../utils/logger";

type Triple = [number, number, number];

export interface GuideLine {
  points: Triple[];
}

function checkedDirection(v: Triple, label: string): Triple {
  if (
    v.length !== 3 ||
    !Number.isFinite(v[0]) ||
    !Number.isFinite(v[1]) ||
    !Number.isFinite(v[2]) ||
    v.every((x) => x === 0)
  ) {
    throw new RangeError(
      `Slice: ${label} must be three finite numbers, not all zero`,
    );
  }
  return [...v];
}

/** H⁻ᵀ (h,k,l): project the fractional Cartesian basis onto the indices.
 * Transform directions with a zero origin so translation cannot round the
 * unit steps and move atoms across the plane. */
function millerNormal(box: Box, indices: Triple): Vector3 {
  const h = box.h();
  let cell: Cell | undefined;
  let linear: Box | undefined;
  let axes: NDArray | undefined;
  let fractional: NDArray | undefined;
  try {
    cell = Cell.matrix(h.toCopy());
    linear = new Box(cell, new Float64Array(3), box.pbc());
    axes = NDArray.from(
      new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      new Uint32Array([3, 3]),
    );
    fractional = linear.toFrac(axes);
    const basis = fractional.toCopy();
    const hkl = Vector3.FromArray(indices);
    return new Vector3(
      Vector3.Dot(hkl, Vector3.FromArray(basis, 0)),
      Vector3.Dot(hkl, Vector3.FromArray(basis, 3)),
      Vector3.Dot(hkl, Vector3.FromArray(basis, 6)),
    );
  } finally {
    fractional?.free();
    axes?.free();
    linear?.free();
    cell?.free();
    h.free();
  }
}

/**
 * SliceModifier — pure data modifier for slicing molecules.
 *
 * Computes visibility mask and guide line geometry, stored on the instance.
 * The Artist reads these properties to update the GPU state.
 * Does NOT mutate the input Frame or touch the scene directly.
 */
export class SliceModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "slice";
  // Missing dimensions are fitted independently to the first frame with atoms.
  private _offset?: number;
  private _normal: Triple = [1, 0, 0];
  private _useMiller = false;
  /** The last Miller indices, kept while the normal is Cartesian. */
  private _lastMiller: Triple = [1, 0, 0];
  private _invert = false;
  private _isSlab = false;
  private _slabThickness?: number;

  // Public state for UI
  public bounds: BoundingBox | null = null;
  public offsetRange: [number, number] | null = null;
  public skipReason: string | null = null;

  constructor(id = "slice-default") {
    super(id, "Slice", new Set([ModifierCapability.TransformsData]));
  }

  readonly schema: ModifierSchema = {
    params: {
      offset: {
        kind: "number",
        label: "Offset",
        description:
          "Distance of the slicing plane from the origin along its normal",
        default: 0,
        unit: "Å",
      },
      normal: {
        kind: "vector3",
        label: "Normal",
        description: "Normal of the slicing plane",
        default: [1, 0, 0],
      },
      useMiller: {
        kind: "boolean",
        label: "Miller indices",
        description:
          "Take the normal from the Miller indices and the frame's cell",
        default: false,
      },
      millerIndices: {
        kind: "vector3",
        label: "(h k l)",
        description: "Miller indices of the slicing plane",
        default: [1, 0, 0],
      },
      invert: {
        kind: "boolean",
        label: "Invert",
        description: "Keep the other side of the plane",
        default: false,
      },
      isSlab: {
        kind: "boolean",
        label: "Slab",
        description: "Keep a slab around the plane instead of a half-space",
        default: false,
      },
      slabThickness: {
        kind: "number",
        label: "Slab width",
        default: 5,
        min: 0,
        unit: "Å",
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z"],
      writes: [],
      produces: ["drawing"],
    },
  };

  override params(): ParamValues {
    return {
      offset: this.offset,
      normal: this.normal,
      useMiller: this._useMiller,
      millerIndices: [...this._lastMiller],
      invert: this._invert,
      isSlab: this._isSlab,
      slabThickness: this.slabThickness,
    };
  }

  protected override checkParams(values: ParamValues): string[] {
    return ["normal", "millerIndices"]
      .filter((key) => (values[key] as Triple).every((v) => v === 0))
      .map((key) => `${key}: must not be all zero`);
  }

  /** Saved or patched values are the plane: no auto-placement after. */
  protected override assignParams(values: ParamValues): void {
    this.offset = values.offset as number;
    this.normal = values.normal as Triple;
    this.millerIndices = values.millerIndices as Triple;
    this._useMiller = values.useMiller as boolean;
    this.invert = values.invert as boolean;
    this.isSlab = values.isSlab as boolean;
    this.slabThickness = values.slabThickness as number;
  }

  /**
   * Setters for UI binding
   */
  set offset(v: number) {
    if (!Number.isFinite(v))
      throw new RangeError("Slice: offset must be finite");
    this._offset = v;
  }
  get offset() {
    return this._offset ?? 0;
  }

  /** Cartesian direction used when millerIndices is null. */
  set normal(v: Triple) {
    this._normal = checkedDirection(v, "normal");
  }
  get normal(): Triple {
    return [...this._normal];
  }

  /** Set (h,k,l) to follow the frame's reciprocal cell, or null for Cartesian. */
  set millerIndices(v: Triple | null) {
    if (v) this._lastMiller = checkedDirection(v, "Miller indices");
    this._useMiller = v !== null;
  }
  get millerIndices(): Triple | null {
    return this._useMiller ? [...this._lastMiller] : null;
  }

  set invert(v: boolean) {
    this._invert = v;
  }
  get invert() {
    return this._invert;
  }

  set isSlab(v: boolean) {
    this._isSlab = v;
  }
  get isSlab() {
    return this._isSlab;
  }

  set slabThickness(v: number) {
    if (!Number.isFinite(v) || v < 0) {
      throw new RangeError(
        "Slice: slab thickness must be finite and non-negative",
      );
    }
    this._slabThickness = v;
  }
  get slabThickness() {
    return this._slabThickness ?? 5;
  }

  private clearSlice() {
    this.visibilityMask = null;
    this.guideLines = [];
    this.bounds = null;
    this.offsetRange = null;
  }

  private sliceCell(input: Frame): Box | undefined {
    this.skipReason = null;
    if (!this._useMiller) return undefined;
    const box = input.box;
    if (hasPresentBox(box)) return box;
    box?.free();
    // The pipeline skips apply on failure. Discard the previous frame's mask.
    this.clearSlice();
    this.skipReason =
      "Slice by Miller indices requires a simulation cell on this frame.";
    return undefined;
  }

  validate(input: Frame, context: PipelineContext): ValidationResult {
    if (context.isReference) return { valid: true };
    this.sliceCell(input)?.free();
    return this.skipReason
      ? { valid: false, errors: [this.skipReason] }
      : { valid: true };
  }

  apply(input: Frame, context: PipelineContext): Frame {
    // The mask, bounds and guides belong only to the displayed frame.
    if (context.isReference) return input;
    this.clearSlice();
    const box = this.sliceCell(input);
    let n: Vector3;
    try {
      if (this.skipReason) throw new Error(this.skipReason);
      n =
        box && this._useMiller
          ? millerNormal(box, this._lastMiller)
          : Vector3.FromArray(this._normal);
    } finally {
      box?.free();
    }
    // Preserve Cartesian rounding at strict half-space and inclusive slab
    // boundaries. A reciprocal vector can be arbitrarily short in a large cell.
    let length = this._useMiller ? Math.hypot(n.x, n.y, n.z) : n.length();
    if (!this._useMiller && length < 1e-6) length = 1;
    n.set(n.x / length, n.y / length, n.z / length);

    if (!input.has("atoms")) {
      logger.warn("SliceModifier: No atoms block found");
      return input;
    }
    const rawBox = calculateBoundingBox(input);
    if (!rawBox) {
      logger.warn("SliceModifier: No atom coordinates to slice");
      return input;
    }
    // Read borrowed columns after cell and bounds queries, which may grow WASM memory.
    const coords = viewAtomCoords(input.get("atoms"));
    if (!coords) return input;
    this.bounds = rawBox;

    // Apply 110% Scale (from center) for Visualization
    const { min, max } = rawBox;
    const cx = (min[0] + max[0]) / 2;
    const cy = (min[1] + max[1]) / 2;
    const cz = (min[2] + max[2]) / 2;

    const w = max[0] - min[0];
    const h = max[1] - min[1];
    const d = max[2] - min[2];

    const center = cx * n.x + cy * n.y + cz * n.z;
    const diagonal = Math.sqrt(w * w + h * h + d * d);
    this._offset ??= center;
    this._slabThickness ??= Math.ceil(diagonal * 0.1);
    this.offsetRange = [center - diagonal * 0.6, center + diagonal * 0.6];

    // 1.1x Scaling
    const scaledBox: BoundingBox = {
      min: [cx - w * 0.55, cy - h * 0.55, cz - d * 0.55],
      max: [cx + w * 0.55, cy + h * 0.55, cz + d * 0.55],
    };

    // 3. Compute Visibility (stored on this.visibilityMask)
    this.updateVisibility(coords.x, coords.y, coords.z, n);

    // 4. Compute visual guide lines (stored on this.guideLines)
    this.computeGuideLines(scaledBox, n);

    return input;
  }

  public visibilityMask: boolean[] | null = null;
  public guideLines: GuideLine[] = [];

  /**
   * Compute visibility logic.
   */
  private updateVisibility(
    x: Float64Array,
    y: Float64Array,
    z: Float64Array,
    n: Vector3,
  ) {
    const count = x.length;
    this.visibilityMask = new Array(count);

    const { x: nx, y: ny, z: nz } = n;
    const offset = this.offset;
    const halfThickness = this.slabThickness / 2;

    for (let i = 0; i < count; i++) {
      const dist = x[i] * nx + y[i] * ny + z[i] * nz - offset;
      let visible = true;
      if (this._isSlab) {
        visible = Math.abs(dist) <= halfThickness;
      } else {
        visible = dist > 0;
      }
      if (this._invert) visible = !visible;
      this.visibilityMask[i] = visible;
    }
  }

  /**
   * Compute visual guide wireframe lines and store on this.guideLines.
   * The Artist reads guideLines from the modifier instance.
   */
  private computeGuideLines(box: BoundingBox, n: Vector3) {
    const { min, max } = box;

    const MIN_DIM = 2.0;
    const centerBox = [
      (min[0] + max[0]) / 2,
      (min[1] + max[1]) / 2,
      (min[2] + max[2]) / 2,
    ];
    const halfSize = [
      Math.max((max[0] - min[0]) / 2, MIN_DIM / 2),
      Math.max((max[1] - min[1]) / 2, MIN_DIM / 2),
      Math.max((max[2] - min[2]) / 2, MIN_DIM / 2),
    ];

    const corners = [
      new Vector3(
        centerBox[0] - halfSize[0],
        centerBox[1] - halfSize[1],
        centerBox[2] - halfSize[2],
      ),
      new Vector3(
        centerBox[0] + halfSize[0],
        centerBox[1] - halfSize[1],
        centerBox[2] - halfSize[2],
      ),
      new Vector3(
        centerBox[0] - halfSize[0],
        centerBox[1] + halfSize[1],
        centerBox[2] - halfSize[2],
      ),
      new Vector3(
        centerBox[0] + halfSize[0],
        centerBox[1] + halfSize[1],
        centerBox[2] - halfSize[2],
      ),
      new Vector3(
        centerBox[0] - halfSize[0],
        centerBox[1] - halfSize[1],
        centerBox[2] + halfSize[2],
      ),
      new Vector3(
        centerBox[0] + halfSize[0],
        centerBox[1] - halfSize[1],
        centerBox[2] + halfSize[2],
      ),
      new Vector3(
        centerBox[0] - halfSize[0],
        centerBox[1] + halfSize[1],
        centerBox[2] + halfSize[2],
      ),
      new Vector3(
        centerBox[0] + halfSize[0],
        centerBox[1] + halfSize[1],
        centerBox[2] + halfSize[2],
      ),
    ];

    let up = new Vector3(0, 1, 0);
    if (Math.abs(n.y) > 0.9) {
      up = new Vector3(0, 0, 1);
    }

    const u = Vector3.Cross(up, n).normalize();
    const v = Vector3.Cross(n, u).normalize();

    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;

    for (const p of corners) {
      const dotU = Vector3.Dot(p, u);
      const dotV = Vector3.Dot(p, v);
      if (dotU < minU) minU = dotU;
      if (dotU > maxU) maxU = dotU;
      if (dotV < minV) minV = dotV;
      if (dotV > maxV) maxV = dotV;
    }

    const lines: GuideLine[] = [];

    const addRect = (planeD: number) => {
      const center = n.scale(planeD);
      const p0 = center.add(u.scale(minU)).add(v.scale(minV));
      const p1 = center.add(u.scale(maxU)).add(v.scale(minV));
      const p2 = center.add(u.scale(maxU)).add(v.scale(maxV));
      const p3 = center.add(u.scale(minU)).add(v.scale(maxV));

      for (const [a, b] of [
        [p0, p1],
        [p1, p2],
        [p2, p3],
        [p3, p0],
      ]) {
        lines.push({
          points: [
            [a.x, a.y, a.z],
            [b.x, b.y, b.z],
          ],
        });
      }
    };

    if (this._isSlab) {
      addRect(this.offset - this.slabThickness / 2);
      addRect(this.offset + this.slabThickness / 2);
    } else {
      addRect(this.offset);
    }

    this.guideLines = lines;
  }
}
