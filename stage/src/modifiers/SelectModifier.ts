import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";

const MODES = ["replace", "add", "remove", "toggle"] as const;

export type SelectModifierMode = (typeof MODES)[number];

/**
 * Selection modifier that creates or updates a named selection.
 * Supports atom indices, expressions in the molrs selection language (via
 * {@link SelectionMask.byExpression}; `$name` reads an earlier named
 * selection), and bond IDs.
 */
export class SelectModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "select";
  /** When false, the pipeline selection will not trigger visual highlighting. */
  public highlight = true;

  constructor(
    id: string,
    private _expression: string | number[],
    public mode: SelectModifierMode = "replace",
    private bondIds: number[] = [],
  ) {
    super(
      id,
      `Select (${mode})`,
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.ProducesSelection,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      expression: {
        kind: "expression",
        label: "Expression",
        description:
          "Atoms to select, in the molrs selection language; empty selects the atoms list",
        default: "",
      },
      atoms: {
        kind: "list",
        label: "Atoms",
        description:
          "Atom rows of a manual selection (used when no expression)",
        default: [],
        item: {
          kind: "number",
          label: "Row",
          default: 0,
          min: 0,
          integer: true,
        },
      },
      bonds: {
        kind: "list",
        label: "Bonds",
        description: "Bond ids carried with the selection",
        default: [],
        item: {
          kind: "number",
          label: "Id",
          default: 0,
          min: 0,
          integer: true,
        },
      },
      mode: {
        kind: "enum",
        label: "Mode",
        description: "How the selection combines with the incoming one",
        options: MODES,
        default: "replace",
      },
      highlight: {
        kind: "boolean",
        label: "Highlight",
        description: "Highlight the selection on the canvas",
        default: true,
      },
    },
    io: { reads: ["atoms.*"], writes: [], produces: ["selection"] },
  };

  /**
   * The source splits into `expression` and `atoms`: a manual selection
   * reports `expression: ""`, an expression-backed one `atoms: []`.
   */
  override params(): ParamValues {
    const manual = Array.isArray(this._expression);
    return {
      expression: manual ? "" : this._expression,
      atoms: manual ? [...(this._expression as number[])] : [],
      bonds: [...this.bondIds],
      mode: this.mode,
      highlight: this.highlight,
    };
  }

  protected override checkParams(values: ParamValues): string[] {
    return values.expression !== "" && (values.atoms as number[]).length > 0
      ? ["atoms: a selection takes an expression or atom rows, not both"]
      : [];
  }

  /** A non-empty expression makes the selection expression-backed. */
  protected override assignParams(values: ParamValues): void {
    const expression = values.expression as string;
    this._expression =
      expression !== "" ? expression : [...(values.atoms as number[])];
    this.bondIds = [...(values.bonds as number[])];
    this.mode = values.mode as SelectModifierMode;
    this.highlight = values.highlight as boolean;
  }

  /** The selection source: atom indices array or expression string. */
  get selectionSource(): string | number[] {
    return this._expression;
  }

  /** True when this producer is index-backed (canvas-editable), not expression. */
  get isManual(): boolean {
    return Array.isArray(this._expression);
  }

  /** Bond ids carried by this manual selection (empty for expression-backed). */
  get selectedBondIds(): readonly number[] {
    return this.bondIds;
  }

  /**
   * Set the manual atom/bond sets. Canvas picks replace the selection by
   * default; a scene save passes the current operation as it remaps ids.
   * Converts expression-backed selects
   * into index-backed ones (callers that need to keep the expression should
   * fork a new modifier instead).
   */
  setManualSelection(
    atoms: readonly number[],
    bonds: readonly number[] = [],
    mode: SelectModifierMode = "replace",
  ): void {
    this._expression = [...atoms].sort((a, b) => a - b);
    this.bondIds = [...bonds].sort((a, b) => a - b);
    this.mode = mode;
  }

  /** Human-readable summary for UI display. */
  get selectionSummary(): string {
    if (Array.isArray(this._expression)) {
      const n = this._expression.length;
      const b = this.bondIds.length;
      if (b > 0) return `${n} atoms · ${b} bonds`;
      return n === 0 ? "empty" : `${n} atoms`;
    }
    return this._expression || "empty";
  }

  /** Display name: NATO ID (e.g. "Alpha"). */
  get name(): string {
    return this.id;
  }

  /** Mask `validate` evaluated, consumed by the `apply` on the same frame. */
  private evaluated: { frame: Frame; mask: SelectionMask } | null = null;

  private evaluate(
    input: Frame,
    expression: string,
    context: PipelineContext,
  ): SelectionMask {
    return SelectionMask.byExpression(
      input,
      expression,
      context.object.selections.namesFor(input, context.outputs.selections),
    );
  }

  validate(input: Frame, context: PipelineContext): ValidationResult {
    this.evaluated = null;
    if (Array.isArray(this._expression)) {
      // Validate indices
      const atomsBlock = input.has("atoms") ? input.get("atoms") : undefined;
      const atomCount = atomsBlock?.nRows ?? 0;
      const invalidIndices = this._expression.filter(
        (idx) => idx < 0 || idx >= atomCount,
      );
      if (invalidIndices.length > 0) {
        return {
          valid: false,
          errors: [`Invalid atom indices: ${invalidIndices.join(", ")}`],
        };
      }
      return { valid: true };
    }

    if (!this._expression?.trim()) {
      return { valid: true };
    }
    // Evaluate on the frame apply() will receive: a compiling expression can
    // still fail on this data, which must not become a silent empty selection.
    try {
      this.evaluated = {
        frame: input,
        mask: this.evaluate(input, this._expression, context),
      };
    } catch (e) {
      return { valid: false, errors: [(e as Error).message] };
    }
    return { valid: true };
  }

  apply(input: Frame, context: PipelineContext): Frame {
    // Evaluate selection
    let mask: SelectionMask;
    const atomsBlock = input.has("atoms") ? input.get("atoms") : undefined;
    const atomCount = atomsBlock?.nRows ?? 0;

    if (Array.isArray(this._expression)) {
      // Selection by indices
      mask = SelectionMask.fromIndices(atomCount, this._expression);
    } else if (!this._expression?.trim()) {
      mask = SelectionMask.fromIndices(atomCount, []);
    } else {
      mask =
        this.evaluated?.frame === input
          ? this.evaluated.mask
          : this.evaluate(input, this._expression, context);
    }
    this.evaluated = null;

    let nextMask = mask;
    switch (this.mode) {
      case "add":
        nextMask = context.currentSelection.union(mask);
        break;
      case "remove":
        nextMask = context.currentSelection.intersection(mask.invert());
        break;
      case "toggle": {
        const union = context.currentSelection.union(mask);
        const intersection = context.currentSelection.intersection(mask);
        nextMask = union.intersection(intersection.invert());
        break;
      }
      default:
        nextMask = mask;
        break;
    }

    context.outputs.selections.set(this.id, nextMask);
    context.currentSelection = nextMask;

    // Frame is unchanged (selection is context-only)
    return input;
  }
}

/**
 * OVITO-style **Clear Selection**: write an empty particle selection
 * (`SelectionMask.none`), not "all selected".
 *
 * Distinct from the pipeline default when no selection producer is in
 * scope — `ModifierPipeline` still resets consumers without a
 * `selectionScopeId` to `SelectionMask.all` (consume-all). This
 * modifier only affects steps that read the mask it produces
 * (via `selectionCache` / `selectionScopeId`).
 */
export class ClearSelectionModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "clear-selection";
  static readonly NAME = "Clear Selection";

  constructor(id = "clear-selection-default") {
    super(
      id,
      ClearSelectionModifier.NAME,
      new Set([ModifierCapability.ProducesSelection]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {},
    io: { reads: [], writes: [], produces: ["selection"] },
  };

  apply(input: Frame, context: PipelineContext): Frame {
    const atomsBlock = input.has("atoms") ? input.get("atoms") : undefined;
    const atomCount = atomsBlock?.nRows ?? 0;
    const mask = SelectionMask.none(atomCount);
    context.currentSelection = mask;
    context.outputs.selections.set(this.id, mask);
    return input;
  }
}
