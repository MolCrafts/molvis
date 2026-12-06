/**
 * OVITO-style **Compute property**: evaluate a per-atom formula in the molrs
 * selection language (`sqrt(x^2 + y^2)`, `charge * 2`, `element O`) and
 * write a float column.
 */

import { Formula, Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext, ValidationResult } from "../pipeline/types";

export class ComputePropertyModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "compute-property";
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

  readonly schema: ModifierSchema = {
    params: {
      expression: {
        kind: "string",
        label: "Expression",
        description:
          "Per-atom formula in the molrs selection language, e.g. sqrt(x^2 + y^2); blank writes nothing",
        default: "0",
      },
      outputColumn: {
        kind: "string",
        label: "Output column",
        description: "Atom column the values are written to",
        default: "Compute",
      },
    },
    io: {
      reads: ["atoms.*"],
      writes: ["atoms.*"],
      produces: ["atom-property"],
    },
  };

  protected override checkParams(values: ParamValues): string[] {
    const problems: string[] = [];
    const expression = values.expression as string;
    if (expression.trim()) {
      try {
        new Formula(expression).free();
      } catch (error) {
        problems.push(`expression: ${(error as Error).message}`);
      }
    }
    if (!(values.outputColumn as string).trim()) {
      problems.push("outputColumn: must not be blank");
    }
    return problems;
  }

  protected override assignParams(values: ParamValues): void {
    this.setExpression(values.expression as string);
    this.setOutputColumn(values.outputColumn as string);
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

  /** Values `validate` computed, consumed by the `apply` on the same frame. */
  private evaluated: { frame: Frame; values: Float64Array } | null = null;

  validate(input: Frame, _context: PipelineContext): ValidationResult {
    this.evaluated = null;
    if (!this._expression?.trim() || !input.has("atoms")) {
      return { valid: true };
    }
    // Evaluate on the frame apply() will receive: a formula that cannot be
    // computed on this data is reported, never written as zeros.
    try {
      this.evaluated = {
        frame: input,
        values: this.formulaValues(input),
      };
    } catch (e) {
      return { valid: false, errors: [(e as Error).message] };
    }
    return { valid: true };
  }

  /**
   * One value per atom of `input`.
   *
   * @throws molrs' `SelectError` when the formula does not parse or cannot
   * be evaluated on `input`.
   */
  private formulaValues(input: Frame): Float64Array {
    const formula = new Formula(this._expression);
    try {
      return formula.values(input);
    } finally {
      formula.free();
    }
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    if (!input.has("atoms") || !this._expression?.trim()) return input;
    const atoms = input.get("atoms");
    const out =
      this.evaluated?.frame === input
        ? this.evaluated.values
        : this.formulaValues(input);
    this.evaluated = null;

    const result = new Frame();
    result.set("atoms", atoms);
    if (!result.has("atoms")) return input;
    const outAtoms = result.get("atoms");
    outAtoms.set(this._outputColumn, out);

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
