import { AtomSpecies } from "@molcrafts/molvis-core";
/**
 * OVITO-style **Compute property**: evaluate a per-atom expression and
 * write a float column.
 */

import { Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import type { ProjectParams, ProjectParamsCarrier } from "../project/params";
import { ExpressionSelector } from "../selection/expression";
import { logger } from "../utils/logger";

type NumEval = (
  atom: { x: number; y: number; z: number; element: string; atomId: number },
  x: number,
  y: number,
  z: number,
  element: string,
  id: number,
  index: number,
) => number;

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

  validate(_input: Frame, _context: PipelineContext): ValidationResult {
    if (this._blockedFormula) {
      return {
        valid: false,
        errors: [
          "Compute property: unsupported project expression. Use arithmetic, atom fields and Math functions.",
        ],
      };
    }
    if (!this._expression?.trim()) return { valid: true };
    try {
      ExpressionSelector.compile(this._expression);
      return { valid: true };
    } catch (e) {
      return {
        valid: false,
        errors: [`Invalid expression: ${(e as Error).message}`],
      };
    }
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    if (this._blockedFormula || !input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const n = atoms.nRows;
    if (n === 0) return input;

    const coords = viewAtomCoords(atoms);
    const xCol = coords?.x;
    const yCol = coords?.y;
    const zCol = coords?.z;
    const elCol = new AtomSpecies(atoms).has()
      ? new AtomSpecies(atoms).symbols()
      : undefined;
    if (!xCol || !yCol || !zCol || !elCol) {
      logger.warn("Compute property: missing coords/element, skipping");
      return input;
    }

    let evalFn: NumEval;
    try {
      evalFn = ExpressionSelector.compile(
        this._expression,
      ) as unknown as NumEval;
    } catch {
      logger.warn("Compute property: compile failed, writing zeros");
      evalFn = () => 0;
    }

    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const x = xCol[i];
      const y = yCol[i];
      const z = zCol[i];
      const element = elCol[i];
      const atom = { x, y, z, element, atomId: i };
      try {
        const v = evalFn(atom, x, y, z, element, i, i);
        out[i] = typeof v === "number" && Number.isFinite(v) ? v : 0;
      } catch {
        out[i] = 0;
      }
    }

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
