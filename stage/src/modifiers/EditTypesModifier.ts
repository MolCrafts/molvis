import { AtomSpecies } from "@molcrafts/molvis-core";
import { TYPE, TYPE_ID } from "@molcrafts/molvis-core/keys";
import { type Frame, fillAtomicNumbers } from "@molcrafts/molvis-core/molrs";
import { readAtomTypeKeys } from "../atom_type";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { DType } from "../utils/dtype";

/** Set element and/or type for the current selection. */
export class EditTypesModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "edit-types";
  static readonly NAME = "Edit types";

  private _element: string | null = "C";
  private _typeValue: string | null = null;

  constructor(id = "edit-types-default") {
    super(
      id,
      EditTypesModifier.NAME,
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.TransformsData,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      element: {
        kind: "element",
        label: "Element",
        description: "Element given to the selected atoms; null leaves it",
        default: "C",
        nullable: true,
      },
      typeValue: {
        kind: "string",
        label: "Type",
        description:
          "Type given to the selected atoms (an integer where only type_id is present); null leaves it",
        default: null,
        nullable: true,
      },
    },
    io: {
      reads: ["atoms.element", "atoms.type", "atoms.type_id"],
      writes: [
        "atoms.element",
        "atoms.type",
        "atoms.type_id",
        "atoms.atomic_number",
      ],
      produces: [],
    },
  };

  override params(): ParamValues {
    return { element: this._element, typeValue: this._typeValue };
  }

  protected override assignParams(values: ParamValues): void {
    this.setElement(values.element as string | null);
    this.setTypeValue(values.typeValue as string | null);
  }

  get element(): string | null {
    return this._element;
  }
  get typeValue(): string | null {
    return this._typeValue;
  }

  setElement(v: string | null): void {
    this._element = v?.trim() ? v.trim() : null;
  }

  setTypeValue(v: string | null): void {
    this._typeValue = v?.trim() ? v.trim() : null;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!this._element && !this._typeValue) return input;
    const indices = context.currentSelection.getIndices();
    if (indices.length === 0) return input;

    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const n = atoms.nRows;

    // Match Select Type's precedence: an existing label wins over an ordinal.
    const value = this._typeValue;
    let typeId: bigint | undefined;
    if (value && !atoms.has(TYPE) && atoms.has(TYPE_ID)) {
      if (atoms.dtype(TYPE_ID) !== DType.Uint) {
        throw new Error("Edit types needs a u64 type_id column");
      }
      typeId = /^\+?\d+$/.test(value) ? BigInt(value) : undefined;
      if (typeId === undefined || BigInt.asUintN(64, typeId) !== typeId) {
        throw new Error(
          `Edit types: type_id must be a non-negative 64-bit integer, got "${value}"`,
        );
      }
    }

    const result = frameWithBox(input, input.box);
    try {
      const out = result.get("atoms");
      if (typeId !== undefined) {
        const ids = out.copy(TYPE_ID) as BigUint64Array;
        for (const i of indices) {
          if (i < n) ids[i] = typeId;
        }
        out.set(TYPE_ID, ids);
      } else if (value) {
        const labels = readAtomTypeKeys(out) ?? new Array<string>(n).fill("");
        for (const i of indices) {
          if (i < n) labels[i] = value;
        }
        out.set(TYPE, labels);
      }

      if (this._element) {
        const species = new AtomSpecies(out);
        const symbols = species.has()
          ? species.symbols()
          : new Array<string>(n).fill("*");
        for (const i of indices) {
          if (i < n) symbols[i] = this._element;
        }
        out.set("element", symbols);
        fillAtomicNumbers(result);
      }
      return result;
    } catch (error) {
      result.free();
      throw error;
    }
  }
}
