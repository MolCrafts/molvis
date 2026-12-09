import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";

/**
 * Modifier that applies a persistent alpha override to selected atoms.
 * Reads selection from context.currentSelection (set by a preceding SelectModifier).
 * Multiple transparent modifiers can stack; later modifiers override earlier ones.
 */
export class TransparentSelectionModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "transparent";
  public opacity = 0.35;
  private _lastCount = 0;

  constructor(id = `transparent-selection-${Date.now()}`) {
    super(
      id,
      "Transparent",
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.TransformsData,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      opacity: {
        kind: "number",
        label: "Opacity",
        description: "Alpha of the selected atoms and their bonds",
        default: 0.35,
        min: 0,
        max: 1,
      },
    },
    io: { reads: [], writes: [], produces: ["drawing"] },
  };

  get selectedCount(): number {
    return this._lastCount;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    const selection = context.currentSelection;
    const indices = new Set(selection.getIndices());
    if (indices.size === 0) return input;

    this._lastCount = indices.size;

    const opacity = this.opacity;
    context.postRenderEffects.push(() => {
      const artist = context.object.artist;
      artist.setAtomOpacity(indices, opacity);
      artist.setBondOpacityForAtoms(indices, opacity);
    });

    return input;
  }
}
