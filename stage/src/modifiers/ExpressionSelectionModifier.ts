import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";

/**
 * Modifier that selects atoms by an expression in the molrs selection
 * language (`res_name LIG`, `within 5 of $Alpha`). `$name` reads a selection
 * an earlier modifier produced.
 */
export class ExpressionSelectionModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "expression-select";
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

  readonly schema: ModifierSchema = {
    params: {
      expression: {
        kind: "expression",
        label: "Expression",
        description:
          "Atoms to select, in the molrs selection language; $name reads an earlier selection",
        default: "",
      },
      selectionName: {
        kind: "string",
        label: "Name",
        description:
          "Name later steps read this selection by ($name); empty uses the step id",
        default: "",
      },
    },
    io: { reads: ["atoms.*"], writes: [], produces: ["selection"] },
  };

  /** An unset {@link selectionName} reads as `""`. */
  override params(): ParamValues {
    return {
      expression: this.expression,
      selectionName: this.selectionName ?? "",
    };
  }

  protected override assignParams(values: ParamValues): void {
    this.expression = values.expression as string;
    this.selectionName = (values.selectionName as string) || undefined;
  }

  /** Display name: user-set selectionName or NATO ID (e.g. "Alpha"). */
  get name(): string {
    return this.selectionName || this.id;
  }

  /** Mask `validate` evaluated, consumed by the `apply` on the same frame. */
  private evaluated: { frame: Frame; mask: SelectionMask } | null = null;

  validate(input: Frame, context: PipelineContext): ValidationResult {
    this.evaluated = null;
    if (!this.expression?.trim()) {
      // Empty expression is valid (selects nothing or acts as pass-through)
      return { valid: true };
    }
    // Evaluate here, on the frame apply() will receive: an expression that
    // parses can still fail on this data (an unknown column), and the
    // pipeline reports a validation failure instead of selecting nothing.
    try {
      this.evaluated = { frame: input, mask: this.evaluate(input, context) };
    } catch (e) {
      return { valid: false, errors: [(e as Error).message] };
    }
    return { valid: true };
  }

  private evaluate(input: Frame, context: PipelineContext): SelectionMask {
    return SelectionMask.byExpression(
      input,
      this.expression,
      context.object.selections.namesFor(input, context.outputs.selections),
    );
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!input.has("atoms")) return input;
    const count = input.get("atoms").nRows;

    let mask: SelectionMask;
    if (this.evaluated?.frame === input) {
      mask = this.evaluated.mask;
    } else if (this.expression?.trim()) {
      mask = this.evaluate(input, context);
    } else {
      mask = SelectionMask.none(count);
    }
    this.evaluated = null;

    // Always store in selectionSet using modifier ID
    context.outputs.selections.set(this.id, mask);
    if (this.selectionName && this.selectionName !== this.id) {
      context.outputs.selections.set(this.selectionName, mask);
    }

    // Update currentSelection
    context.currentSelection = mask;

    return input;
  }
}
