import { AtomSpecies } from "@molcrafts/molvis-core";
import { fillAtomicNumbers } from "@molcrafts/molvis-core/molrs";
/**
 * OVITO-style **Edit types**: set element and/or type for the current
 * selection.
 */

import { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { DType } from "../utils/dtype";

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
          "Type given to the selected atoms (an integer for an integer type column); null leaves it",
        default: null,
        nullable: true,
      },
    },
    io: {
      reads: ["atoms.element", "atoms.type"],
      writes: ["atoms.element", "atoms.type", "atoms.atomic_number"],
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

    const result = new Frame();
    result.set("atoms", atoms);
    const out = result.get("atoms");

    if (this._element) {
      const els = new AtomSpecies(out).has()
        ? [...new AtomSpecies(out).symbols()]
        : Array.from({ length: n }, () => "*");
      for (const i of indices) {
        if (i >= 0 && i < n) els[i] = this._element;
      }
      out.set("element", els);
    }

    if (this._typeValue) {
      const dtype = out.has("type") ? out.dtype("type") : undefined;
      if (dtype === DType.Int || (!dtype && /^-?\d+$/.test(this._typeValue))) {
        const src =
          dtype === DType.Int
            ? (out.view("type") as Int32Array)
            : new Int32Array(n);
        const arr = src ? new Int32Array(src) : new Int32Array(n);
        const tv = Number.parseInt(this._typeValue, 10);
        for (const i of indices) {
          if (i >= 0 && i < n) arr[i] = tv;
        }
        out.set("type", arr);
      } else {
        const src = out.has("type")
          ? [...(out.copy("type") as string[])]
          : Array.from({ length: n }, () => "");
        for (const i of indices) {
          if (i >= 0 && i < n) src[i] = this._typeValue;
        }
        out.set("type", src);
      }
    }

    const bonds = input.has("bonds") ? input.get("bonds") : undefined;
    if (bonds) result.set("bonds", bonds);
    for (const name of input.keys()) {
      if (name === "atoms" || name === "bonds") continue;
      const block = input.has(name) ? input.get(name) : undefined;
      if (block) result.set(name, block);
    }
    if (input.box) result.box = input.box;
    if (this._element) fillAtomicNumbers(result);
    return result;
  }
}
