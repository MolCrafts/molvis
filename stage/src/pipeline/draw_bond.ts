import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolecularObject } from "../scene/molecular_object";
import { BaseModifier, ModifierCapability } from "./modifier";
import type { ModifierSchema, ParamValues } from "./param_schema";
import type { PipelineContext } from "./types";

/**
 * Auto-attaches when the frame carries any bonds.
 *
 * `radius === undefined` means "follow `StyleManager`'s representation
 * default", so global style switches still propagate. Setting a number
 * pins the radius for this layer only — the override stays even when
 * the user toggles representations.
 */
export class DrawBondModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "bonds";
  /** OVITO-style visual-element name (not "Draw …"). */
  static readonly NAME = "Bonds";
  private _radius: number | undefined = undefined;

  constructor(id = "draw-bond") {
    super(id, DrawBondModifier.NAME, new Set([ModifierCapability.Draws]));
  }

  readonly schema: ModifierSchema = {
    params: {
      radius: {
        kind: "number",
        label: "Radius",
        description:
          "Bond radius of this layer; null follows the representation default",
        default: null,
        nullable: true,
        min: 0,
        minExclusive: true,
        unit: "Å",
      },
    },
    io: { reads: ["atoms.*", "bonds.*"], writes: [], produces: ["drawing"] },
  };

  /** `undefined` (follow the representation) is saved as `0`. */
  override params(): ParamValues {
    return { radius: this._radius ?? null };
  }

  protected override assignParams(values: ParamValues): void {
    this.radius = (values.radius as number | null) ?? undefined;
  }

  matches(frame: Frame): boolean {
    const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
    if (!bonds || bonds.nRows === 0) return false;
    // Bond rendering needs the canonical atom-index columns. A bonds
    // block parsed from LAMMPS `dump local` (or any other source that
    // doesn't follow molvis's `atomi`/`atomj` convention) won't render
    // without a column-rename step — auto-attaching here would crash
    // inside `buildBondBuffers`'s `view("atomi")`.
    return bonds.has("atomi") && bonds.has("atomj");
  }

  get radius(): number | undefined {
    return this._radius;
  }
  set radius(value: number | undefined) {
    if (this._radius === value) return;
    this._radius = value;
  }

  async apply(input: Frame, ctx: PipelineContext): Promise<Frame> {
    const artist = ctx.object.artist;
    if (ctx.changeKind === "position") {
      artist.refreshBondPositions(input);
    } else {
      // Awaited for the same reason as DrawAtomModifier — bond shader
      // compile must finish before applySceneIndexToMeshes uploads.
      await artist.drawBonds(
        input,
        this._radius !== undefined ? { radii: this._radius } : undefined,
      );
    }
    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    object.artist.bondMesh.setEnabled(visible);
  }
}
