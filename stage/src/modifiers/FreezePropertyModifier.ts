/**
 * OVITO-style **Freeze property**: write a column on every frame as the
 * upstream pipeline has it at the first frame (index-aligned) — whichever
 * frame is shown first.
 */

import { type Block, Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { DType } from "../utils/dtype";
import { logger } from "../utils/logger";

type Frozen =
  | { kind: "f64"; data: Float64Array }
  | { kind: "str"; data: string[] }
  | { kind: "i32"; data: Int32Array }
  | { kind: "u64"; data: BigUint64Array };

export class FreezePropertyModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "freeze-property";
  static readonly NAME = "Freeze property";

  private _column = "";

  constructor(id = "freeze-property-default") {
    super(
      id,
      FreezePropertyModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      column: {
        kind: "string",
        label: "Column",
        description:
          "Atom column snapshotted on the first frame and written back on later ones; blank does nothing",
        default: "",
      },
    },
    io: {
      reads: ["atoms.*"],
      writes: ["atoms.*"],
      produces: [],
    },
  };

  protected override assignParams(values: ParamValues): void {
    this.setColumn(values.column as string);
  }

  get column(): string {
    return this._column;
  }

  setColumn(name: string): void {
    this._column = name.trim();
  }

  /** Writes the column as the upstream pipeline has it at the first frame. */
  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (!this._column) return input;
    if (!input.has("atoms")) return input;
    const first =
      context.frameIndex === 0 ? input : await context.upstreamAt(0);
    const atoms = input.get("atoms");
    const n = atoms.nRows;
    if (n === 0) return input;

    const firstAtoms = first.has("atoms") ? first.get("atoms") : undefined;
    const frozen = firstAtoms
      ? snapshotColumn(firstAtoms, this._column, n)
      : null;
    if (!frozen || frozen.data.length !== n) {
      logger.warn(
        `Freeze property: column "${this._column}" missing on the first frame or its atom count differs, skipping`,
      );
      return input;
    }

    const result = new Frame();
    result.set("atoms", atoms);
    if (!result.has("atoms")) return input;
    const outAtoms = result.get("atoms");
    writeFrozen(outAtoms, this._column, frozen);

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
}

function snapshotColumn(
  atoms: Block,
  column: string,
  n: number,
): Frozen | null {
  if (!atoms.has(column)) return null;
  const dtype = atoms.dtype(column);
  if (dtype === DType.Float) {
    const src = atoms.view(column) as Float64Array;
    if (!src || src.length < n) return null;
    return { kind: "f64", data: new Float64Array(src.subarray(0, n)) };
  }
  if (dtype === DType.String) {
    const src = atoms.copy(column) as string[];
    if (!src) return null;
    return { kind: "str", data: [...src] };
  }
  if (dtype === DType.Int) {
    const src = atoms.view(column) as Int32Array;
    if (!src) return null;
    return { kind: "i32", data: new Int32Array(src.subarray(0, n)) };
  }
  if (dtype === DType.Uint) {
    const src = atoms.view(column) as BigUint64Array;
    if (!src) return null;
    return { kind: "u64", data: new BigUint64Array(src.subarray(0, n)) };
  }
  return null;
}

function writeFrozen(atoms: Block, column: string, frozen: Frozen): void {
  if (frozen.kind === "f64") atoms.set(column, frozen.data);
  else if (frozen.kind === "str") atoms.set(column, frozen.data);
  else if (frozen.kind === "i32") atoms.set(column, frozen.data);
  else atoms.set(column, frozen.data);
}
