import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { filterAtoms } from "./filter_atoms";

/**
 * Modifier that removes atoms based on the current pipeline selection.
 * Reads selection from context.currentSelection (set by a preceding SelectModifier).
 * Removes selected rows and remaps topology onto the remaining atoms.
 */
export class DeleteSelectedModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "delete-selected";
  constructor(id = "delete-selected-default") {
    super(
      id,
      "Delete Selected",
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

  apply(input: Frame, context: PipelineContext): Frame {
    const selection = context.currentSelection;
    return filterAtoms(
      input,
      (row) => !selection.isSelected(row),
      context.outputs.selections,
    );
  }
}
