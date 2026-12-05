import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";
import { ExpressionSelector } from "../selection/expression";

/**
 * Modifier that selects atoms based on a boolean expression.
 */
export class ExpressionSelectionModifier extends BaseModifier {
  constructor(
    id: string,
    public expression: string,
    public selectionName?: string,
  ) {
    super(
      id,
      `Expression Select: ${expression}`,
      new Set([ModifierCapability.ProducesSelection]),
    );
  }

  /** Display name: user-set selectionName or NATO ID (e.g. "Alpha"). */
  get name(): string {
    return this.selectionName || this.id;
  }

  /** Indices `validate` evaluated, consumed by the `apply` on the same frame. */
  private evaluated: { frame: Frame; indices: number[] } | null = null;

  validate(input: Frame, _context: PipelineContext): ValidationResult {
    this.evaluated = null;
    if (!this.expression?.trim()) {
      // Empty expression is valid (selects nothing or acts as pass-through)
      return { valid: true };
    }
    // Evaluate here, on the frame apply() will receive: an expression that
    // compiles can still fail on this data (an unknown column), and the
    // pipeline reports a validation failure instead of selecting nothing.
    try {
      this.evaluated = {
        frame: input,
        indices: ExpressionSelector.selectFromFrame(input, this.expression),
      };
    } catch (e) {
      return { valid: false, errors: [(e as Error).message] };
    }
    return { valid: true };
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!input.has("atoms")) return input;
    const atomsBlock = input.get("atoms");

    const count = atomsBlock.nRows;

    // Select indices from frame
    let indices: number[] = [];
    if (this.evaluated?.frame === input) {
      indices = this.evaluated.indices;
    } else if (this.expression?.trim()) {
      indices = ExpressionSelector.selectFromFrame(input, this.expression);
    }
    this.evaluated = null;

    const mask = SelectionMask.fromIndices(count, indices);

    // Always store in selectionSet using modifier ID
    context.selectionSet.set(this.id, mask);
    if (this.selectionName && this.selectionName !== this.id) {
      context.selectionSet.set(this.selectionName, mask);
    }

    // Update currentSelection
    context.currentSelection = mask;

    return input;
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this.expression}:${this.selectionName ?? ""}`;
  }
}
