import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { resolveAtomCoordColumns, viewAtomCoords } from "../io/atom_coords";
import { extractMessage } from "../io/load_error";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import { ExpressionSelector } from "../selection/expression";
import { DType } from "../utils/dtype";
import { logger } from "../utils/logger";

/** Evaluate an expression per atom and write a float column. */
export class ComputePropertyModifier extends BaseModifier {
  static readonly NAME = "Compute property";

  private _expression = "0";
  private _outputColumn = "Compute";

  constructor(id = "compute-property-default") {
    super(
      id,
      ComputePropertyModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  get expression(): string {
    return this._expression;
  }
  get outputColumn(): string {
    return this._outputColumn;
  }

  setExpression(expr: string): void {
    this._expression = expr;
  }

  setOutputColumn(name: string): void {
    const t = name.trim();
    if (t) this._outputColumn = t;
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._expression}:${this._outputColumn}`;
  }

  private compile(input: Frame) {
    const columns = input.has("atoms")
      ? resolveAtomCoordColumns(input.get("atoms"))
      : undefined;
    if (
      ["x", "y", "z", "id", "element"].includes(this._outputColumn) ||
      (columns && Object.values(columns).includes(this._outputColumn))
    ) {
      throw new Error(
        `Compute property cannot overwrite reserved column "${this._outputColumn}"`,
      );
    }
    return ExpressionSelector.compile(this._expression);
  }

  validate(input: Frame, _context: PipelineContext): ValidationResult {
    try {
      this.compile(input);
      return { valid: true };
    } catch (error) {
      return { valid: false, errors: [extractMessage(error)] };
    }
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    const evaluate = this.compile(input);
    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const n = atoms.nRows;
    if (n === 0) return input;

    const species = new AtomSpecies(atoms);
    const elements = species.has() ? species.symbols() : undefined;
    const coords = viewAtomCoords(atoms);
    if (!coords) {
      logger.warn("Compute property: missing coordinates, skipping");
      return input;
    }

    const out = new Float64Array(n);
    let nonFinite = 0;
    for (let i = 0; i < n; i++) {
      const x = coords.x[i];
      const y = coords.y[i];
      const z = coords.z[i];
      const element = elements?.[i];
      const atom = { x, y, z, element, atomId: i };
      try {
        const value: unknown = evaluate(atom, x, y, z, element, i, i);
        if (typeof value === "boolean") {
          out[i] = Number(value);
        } else if (typeof value !== "number") {
          throw new TypeError(
            `expected a number or boolean, got ${typeof value}`,
          );
        } else if (Number.isFinite(value)) {
          out[i] = value;
        } else {
          out[i] = Number.NaN;
          nonFinite++;
        }
      } catch (cause) {
        const id =
          atoms.has("id") && atoms.dtype("id") === DType.Uint
            ? ` (id ${atoms.view("id")[i]})`
            : "";
        throw new Error(
          `Compute property expression "${this._expression}" failed at atom ${i}${id}: ${extractMessage(cause)}`,
          { cause },
        );
      }
    }

    const result = frameWithBox(input, input.box);
    result.get("atoms").set(this._outputColumn, out);
    if (nonFinite) {
      logger.warn(
        `Compute property "${this._outputColumn}": ${nonFinite} non-finite values written as NaN`,
      );
    }
    return result;
  }
}
