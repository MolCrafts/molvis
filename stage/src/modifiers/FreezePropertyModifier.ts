import {
  type Block,
  type ComplexColumn,
  Frame,
  readWireFrame,
  writeWireFrame,
} from "@molcrafts/molvis-core/molrs";
import { AtomColumnCarrier } from "../atom_columns";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import type { ProjectParams, ProjectParamsCarrier } from "../project/params";
import type { Trajectory } from "../system/trajectory";

/** Restore a reference atom column in the current frame's atom order. */
export class FreezePropertyModifier
  extends BaseModifier
  implements ProjectParamsCarrier
{
  static readonly NAME = "Freeze property";

  private _column = "";
  private _referenceFrame = 0;
  private _frozen?: {
    trajectory: Trajectory | undefined;
    snapshot: Promise<FrozenProperty>;
  };

  constructor(id = "freeze-property-default") {
    super(
      id,
      FreezePropertyModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  get column(): string {
    return this._column;
  }

  setColumn(name: string): void {
    const column = name.trim();
    if (column !== this._column) {
      this._column = column;
      this.clearFreeze();
    }
  }

  get referenceFrame(): number {
    return this._referenceFrame;
  }

  setReferenceFrame(index: number): void {
    if (index !== this._referenceFrame) {
      this._referenceFrame = index;
      this.clearFreeze();
    }
  }

  clearFreeze(): void {
    this._frozen = undefined;
  }

  toProjectParams(): ProjectParams {
    const params: ProjectParams = { column: this._column };
    if (this._referenceFrame !== 0)
      params.referenceFrame = this._referenceFrame;
    return params;
  }

  fromProjectParams(params: ProjectParams): void {
    if (typeof params.column === "string") this.setColumn(params.column);
    const index = params.referenceFrame;
    if (
      typeof index === "number" &&
      Number.isSafeInteger(index) &&
      index >= 0
    ) {
      this.setReferenceFrame(index);
    }
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._column}:reference=${this._referenceFrame}:frozen=${!!this._frozen}`;
  }

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    const column = this._column;
    if (!column || !input.has("atoms")) return input;
    const trajectory = context.app?.system?.trajectory;
    const index = this._referenceFrame;
    const length = trajectory?.indexedLength ?? 1;
    if (!Number.isInteger(index) || index < 0 || index >= length) {
      throw new RangeError(
        `Freeze property: reference frame ${index} out of range [0, ${length})`,
      );
    }

    // Share in-flight reads. Without a trajectory, freeze the first supplied
    // frame until clearFreeze(), as for standalone modifier calls.
    if (!this._frozen || this._frozen.trajectory !== trajectory) {
      const reference = context.inputAt
        ? index === context.frameIndex
          ? undefined
          : context.inputAt(index, this)
        : trajectory?.frame(index);
      const snapshot = reference
        ? reference.then((frame) => new FrozenProperty(frame, column, index))
        : Promise.resolve(new FrozenProperty(input, column, index));
      this._frozen = { trajectory, snapshot };
    }
    const { snapshot } = this._frozen;
    let frozen: FrozenProperty;
    try {
      frozen = await snapshot;
    } catch (error) {
      if (this._frozen?.snapshot === snapshot) this.clearFreeze();
      throw error;
    }
    return frozen.restore(input);
  }
}

/** Own just the copied property and its ID index, never a borrowed WASM block. */
class FrozenProperty {
  private readonly count: number;
  private readonly rows?: Map<bigint, number>;
  private readonly property: AtomColumnCarrier | ComplexColumn;
  private readonly validity?: Uint8Array;
  private readonly precision?: number;
  private readonly target?: string;

  constructor(
    frame: Frame,
    private readonly column: string,
    private readonly index: number,
  ) {
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    if (!atoms?.has(column)) {
      throw new Error(
        `Freeze property: column "${column}" missing from reference frame ${index}`,
      );
    }
    this.count = atoms.nRows;
    this.rows = atomRows(atoms, `reference frame ${index}`);
    this.validity = atoms.validity(column);
    this.precision = atoms.precision(column);
    this.target = atoms.target(column);
    const dtype = atoms.dtype(column);
    const shape = atoms.shape(column);
    const data = atoms.copy(column);
    this.property =
      "real" in data
        ? data
        : new AtomColumnCarrier({
            nRows: this.count,
            keys: () => [column],
            dtype: () => dtype,
            shape: () => shape,
            copy: () => data,
          });
  }

  restore(input: Frame): Frame {
    const atoms = input.get("atoms");
    const count = atoms.nRows;
    const current = atomRows(atoms, "current frame");
    let sourceRow = (row: number) => row;
    if (this.rows && current) {
      const order = new Int32Array(count);
      for (const [id, row] of current) {
        const from = this.rows.get(id);
        if (from === undefined) {
          throw new Error(
            `Freeze property: atom id ${id} missing from reference frame ${this.index}`,
          );
        }
        order[row] = from;
      }
      sourceRow = (row) => order[row];
    } else if (count !== this.count) {
      throw new Error(
        `Freeze property: cannot match rows without atom ids, reference frame ${this.index} has ${this.count} atoms and current frame has ${count} atoms`,
      );
    }
    const result = frameWithBox(input, input.box);
    if (this.property instanceof AtomColumnCarrier) {
      this.property.copyInto(result.get("atoms"), count, sourceRow);
      if (
        this.validity === undefined &&
        this.precision === undefined &&
        this.target === undefined
      ) {
        return result;
      }
    }
    this.restoreWireData(result, count, sourceRow);
    return result;
  }

  // Block.set cannot write complex values, validity masks or declarations.
  // Limit the native wire round trip to the atoms block for those columns.
  private restoreWireData(
    result: Frame,
    count: number,
    sourceRow: (row: number) => number,
  ): void {
    const atomsOnly = new Frame();
    try {
      atomsOnly.set("atoms", result.get("atoms"));
      const wire = JSON.parse(
        new TextDecoder().decode(writeWireFrame(atomsOnly, "json")),
      );
      const atoms = wire.blocks.atoms;
      const key = this.column;
      if (!(this.property instanceof AtomColumnCarrier)) {
        atoms.columns[key] = complexColumn(this.property, count, sourceRow);
      }
      const validity = this.validity;
      const declarations = {
        validity:
          validity &&
          Array.from({ length: count }, (_, row) =>
            Boolean(validity[sourceRow(row)]),
          ),
        precision: this.precision,
        targets: this.target,
      };
      for (const [name, value] of Object.entries(declarations)) {
        if (value === undefined) delete atoms[name]?.[key];
        else atoms[name] = { ...atoms[name], [key]: value };
      }
      const restored = readWireFrame(JSON.stringify(wire), "json");
      try {
        result.set("atoms", restored.get("atoms"));
      } finally {
        restored.free();
      }
    } finally {
      atomsOnly.free();
    }
  }
}

function complexColumn(
  source: ComplexColumn,
  count: number,
  sourceRow: (row: number) => number,
) {
  const components = source.shape.slice(1);
  const width = components.reduce((a, b) => a * b, 1);
  const ArrayType = source.dtype === "c64" ? Float32Array : Float64Array;
  const values = new ArrayType(count * width * 2);
  for (let row = 0; row < count; row++) {
    const start = sourceRow(row) * width;
    for (let j = 0; j < width; j++) {
      const offset = 2 * (row * width + j);
      values[offset] = source.real[start + j];
      values[offset + 1] = source.imag[start + j];
    }
  }
  return {
    dtype: source.dtype,
    shape: [count, ...components],
    data: Array.from(new Uint8Array(values.buffer)),
  };
}

function atomRows(
  atoms: Block,
  label: string,
): Map<bigint, number> | undefined {
  if (!atoms.has("id")) return undefined;
  const ids = atoms.copy("id") as BigUint64Array;
  const rows = new Map<bigint, number>();
  for (const [row, id] of ids.entries()) {
    if (rows.has(id)) {
      throw new Error(`Freeze property: duplicate atom id ${id} in ${label}`);
    }
    rows.set(id, row);
  }
  return rows;
}
