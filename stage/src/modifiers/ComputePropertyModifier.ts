import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { resolveAtomCoordColumns, viewAtomCoords } from "../io/atom_coords";
import { extractMessage } from "../io/load_error";
import { frameWithBox } from "../pipeline/draw_box";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import type { ProjectParams, ProjectParamsCarrier } from "../project/params";
import { ExpressionSelector } from "../selection/expression";
import { DType } from "../utils/dtype";
import { logger } from "../utils/logger";

// ExpressionSelector compiles JavaScript. Opening a project may run a formula
// immediately, so admit only numeric operators, atom inputs, element literals
// and Math members. Leave syntax checking to the existing compiler.
function isProjectFormula(expression: string): boolean {
  // JavaScript reads these adjacent signs as updates or shift assignments,
  // even though each part separately matches an allowed arithmetic or comparison token.
  if (/\+\+|--|<<=|>>=/.test(expression)) return false;

  // Sticky matching ensures that an unknown token cannot be skipped.
  const token =
    /\s+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|(?:[xyz]|id|index|element|atom\.(?:[xyz]|atomId|element))\b|Math\.(\w+)|"[A-Za-z0-9*]+"|'[A-Za-z0-9*]+'|[!=]==?|[()+*%,?:!-]|\/(?![*/])|[<>]=?|&&|\|\|/y;
  while (token.lastIndex < expression.length) {
    const match = token.exec(expression);
    if (!match || (match[1] && !Object.hasOwn(Math, match[1]))) return false;
  }
  return true;
}

/** Evaluate an expression per atom and write a float column. */
export class ComputePropertyModifier
  extends BaseModifier
  implements ProjectParamsCarrier
{
  static readonly NAME = "Compute property";

  private _expression = "0";
  private _blockedFormula = false;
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
    if (expr === this._expression) return;
    this._expression = expr;
    this._blockedFormula = false;
  }

  setOutputColumn(name: string): void {
    const t = name.trim();
    if (t) this._outputColumn = t;
  }

  toProjectParams(): ProjectParams {
    return { expression: this._expression, outputColumn: this._outputColumn };
  }

  fromProjectParams(params: ProjectParams): void {
    if (typeof params.expression === "string") {
      this._expression = params.expression;
      this._blockedFormula = !isProjectFormula(params.expression);
    }
    if (typeof params.outputColumn === "string")
      this.setOutputColumn(params.outputColumn);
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
    if (this._blockedFormula) {
      return {
        valid: false,
        errors: [
          "Compute property: unsupported project expression. Use arithmetic, atom fields and Math functions.",
        ],
      };
    }
    try {
      this.compile(input);
      return { valid: true };
    } catch (error) {
      return { valid: false, errors: [extractMessage(error)] };
    }
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    if (this._blockedFormula) return input;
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
