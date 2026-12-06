import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolecularObject } from "../scene/molecular_object";
import { BaseModifier, ModifierCapability } from "./modifier";
import type { ModifierSchema } from "./param_schema";
import type { PipelineContext } from "./types";

/**
 * Auto-attaches when the frame carries any atoms.
 *
 * `radiusScale` multiplies the per-element style radius — useful for
 * highlighting a layer (>1) or showing a denser bond skeleton (<1)
 * without changing the global representation.
 */
export class DrawAtomModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "particles";
  /** OVITO-style visual-element name (Particles); auto-attach only. */
  static readonly NAME = "Particles";
  private _radiusScale = 1.0;

  constructor(id = "draw-atom") {
    super(id, DrawAtomModifier.NAME, new Set([ModifierCapability.Draws]));
  }

  readonly schema: ModifierSchema = {
    params: {
      radiusScale: {
        kind: "number",
        label: "Radius scale",
        description: "Multiplier on the per-element style radius",
        default: 1,
        min: 0,
        minExclusive: true,
        unit: "×",
      },
    },
    io: { reads: ["atoms.*"], writes: [], produces: ["drawing"] },
  };

  matches(frame: Frame): boolean {
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    return atoms !== undefined && atoms.nRows > 0;
  }

  get radiusScale(): number {
    return this._radiusScale;
  }
  set radiusScale(value: number) {
    if (this._radiusScale === value) return;
    this._radiusScale = value;
  }

  async apply(input: Frame, ctx: PipelineContext): Promise<Frame> {
    const artist = ctx.object.artist;
    if (ctx.changeKind === "position") {
      artist.refreshAtomPositions(input);
    } else {
      // Awaited — drawAtoms internally awaits shader compile before
      // registering atom buffers. Without the await here the
      // pipeline's downstream `applySceneIndexToMeshes()` would see a
      // null atom state and disable the mesh.
      await artist.drawAtoms(input, { radiusScale: this._radiusScale });
    }
    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    object.artist.atomMesh.setEnabled(visible);
  }
}
