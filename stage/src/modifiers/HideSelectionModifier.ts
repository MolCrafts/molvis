import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { filterAtoms } from "./filter_atoms";

/**
 * Modifier that hides atoms based on the current pipeline selection.
 * Reads selection from context.currentSelection (set by a preceding SelectModifier).
 * This is topology-changing: it removes atoms and remaps topology.
 */
export class HideSelectionModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "hide-selection";
  private _lastCount = 0;

  constructor(id = "hide-selection-default") {
    super(
      id,
      "Hide Selection",
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.TransformsData,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {},
    io: { reads: [], writes: ["atoms", "bonds", "atoms.id"], produces: [] },
  };

  /** Atoms hidden by the last pipeline run (0 before the first run). */
  get hiddenCount(): number {
    return this._lastCount;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    const selection = context.currentSelection;
    this._lastCount = selection.count();
    return filterAtoms(
      input,
      (row) => !selection.isSelected(row),
      context.outputs.selections,
    );
  }

  validate(_input: Frame, _context: PipelineContext) {
    return { valid: true };
  }
}
