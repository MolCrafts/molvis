import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";
import type { ProjectParams } from "../project/params";
import { ExpressionSelector } from "../selection/expression";

/**
 * Modifier that selects atoms based on a boolean expression.
 */
export class ExpressionSelectionModifier extends BaseModifier {
  static readonly NAME = "Expression Select";
  readonly projectType = ExpressionSelectionModifier.NAME;

  private readonly selector = new ExpressionSelector();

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

  toProjectParams(): ProjectParams {
    return { expression: this.expression, selectionName: this.selectionName };
  }

  fromProjectParams({ expression, selectionName }: ProjectParams): void {
    if (ExpressionSelector.isPortable(expression)) this.expression = expression;
    if (typeof selectionName === "string") this.selectionName = selectionName;
  }

  validate(input: Frame, context: PipelineContext): ValidationResult {
    return this.selector.validate(input, this.expression, context);
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!input.has("atoms")) return input;
    const count = input.get("atoms").nRows;
    const indices = this.selector.indices(input, this.expression, context);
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
