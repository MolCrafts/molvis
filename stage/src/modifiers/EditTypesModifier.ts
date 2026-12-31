import { AtomSpecies } from "@molcrafts/molvis-core";
import { TYPE, TYPE_ID } from "@molcrafts/molvis-core/keys";
import { type Frame, fillAtomicNumbers } from "@molcrafts/molvis-core/molrs";
import { readAtomTypeKeys } from "../atom_type";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import type { ProjectParams, ProjectParamsCarrier } from "../project/params";
import { DType } from "../utils/dtype";

/** Set element and/or type for the current selection. */
export class EditTypesModifier
  extends BaseModifier
  implements ProjectParamsCarrier
{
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

  toProjectParams(): ProjectParams {
    return { element: this._element, typeValue: this._typeValue };
  }

  fromProjectParams(params: ProjectParams): void {
    if (params.element === null || typeof params.element === "string") {
      this.setElement(params.element);
    }
    if (params.typeValue === null || typeof params.typeValue === "string") {
      this.setTypeValue(params.typeValue);
    }
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._element ?? ""}:${this._typeValue ?? ""}`;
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
