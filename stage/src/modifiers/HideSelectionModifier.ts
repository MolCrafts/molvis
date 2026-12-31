import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import { filterAtoms } from "./filter_atoms";

/**
 * Modifier that hides atoms based on the current pipeline selection.
 * Reads selection from context.currentSelection (set by a preceding SelectModifier).
 * This is topology-changing: it removes atoms and remaps topology.
 */
export class HideSelectionModifier extends BaseModifier {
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

  /** Atoms hidden by the last pipeline run (0 before the first run). */
  get hiddenCount(): number {
    return this._lastCount;
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}`;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    const selection = context.currentSelection;
    this._lastCount = selection.count();
    return filterAtoms(
      input,
      (row) => !selection.isSelected(row),
      context.selectionCache,
    );
  }

  validate(_input: Frame, _context: PipelineContext) {
    return { valid: true };
  }
}
