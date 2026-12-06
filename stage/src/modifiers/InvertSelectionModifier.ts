import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";

/**
 * OVITO-style **Invert Selection**: complement of the current selection mask.
 *
 * Declares {@link ModifierCapability.ConsumesSelection} so the pipeline
 * ParentSelector can bind `selectionScopeId` to an upstream producer
 * (same contract as Hide Selection). Unit tests set
 * `context.currentSelection` directly before `apply`.
 */
export class InvertSelectionModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "invert-selection";
  static readonly NAME = "Invert Selection";

  constructor(id = "invert-selection-default") {
    super(
      id,
      InvertSelectionModifier.NAME,
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.ProducesSelection,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {},
    io: { reads: [], writes: [], produces: ["selection"] },
  };

  apply(input: Frame, context: PipelineContext): Frame {
    const atomsBlock = input.has("atoms") ? input.get("atoms") : undefined;
    const atomCount = atomsBlock?.nRows ?? 0;

    const source =
      context.currentSelection.size === atomCount
        ? context.currentSelection
        : SelectionMask.none(atomCount);

    const mask = source.invert();
    context.currentSelection = mask;
    context.outputs.selections.set(this.id, mask);
    return input;
  }
}
