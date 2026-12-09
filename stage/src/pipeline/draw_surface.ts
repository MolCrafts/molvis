/**
 * Draw surface — the one step that paints computed surface geometry.
 *
 * Every surface algorithm ends in triangles, so every surface algorithm can
 * share this. A producer publishes {@link SurfacePart}s into
 * `context.outputs.surfaces` under its own id; this reads the ones belonging to its
 * producer and hands them to the surface renderer. Adding a seventh algorithm
 * touches no rendering code at all.
 *
 * The split also makes appearance cheap. Colour and opacity live here, not on
 * the algorithm, so changing them repaints without re-running marching cubes
 * — or, worse, a Delaunay tetrahedralisation.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { SurfacePart } from "../algo/surface_mesh";
import {
  DEFAULT_SURFACE_DRAW_STYLE,
  type SurfaceDrawStyle,
  type SurfaceFinish,
} from "../artist/surface/surface_mesh_renderer";
import type { MolecularObject } from "../scene/molecular_object";
import { BaseModifier, ModifierCapability } from "./modifier";
import type { ModifierSchema, ParamValues } from "./param_schema";
import type { PipelineContext } from "./types";

const SURFACE_FINISHES: readonly SurfaceFinish[] = [
  "solid",
  "mesh",
  "contour",
  "dot",
];

export class DrawSurfaceModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "draw-surface";
  static readonly NAME = "Draw surface";

  /** The `ProducesGeometry` modifier whose parts this paints. */
  producerId: string | null = null;
  private _style: SurfaceDrawStyle = { ...DEFAULT_SURFACE_DRAW_STYLE };
  private _object: MolecularObject | null = null;
  /**
   * The parts array painted onto the GPU, for the identity check in
   * {@link apply}. A producer that recomputes every pass hands back a new
   * array and repaints; one whose geometry is fixed (an imported mesh) hands
   * back the same array and is left alone, instead of re-uploading its
   * vertices on every trajectory step.
   */
  private _paintedParts: readonly SurfacePart[] | null = null;

  constructor(id = "draw-surface", producerId: string | null = null) {
    super(id, DrawSurfaceModifier.NAME, new Set([ModifierCapability.Draws]));
    this.producerId = producerId;
  }

  get style(): SurfaceDrawStyle {
    return this._style;
  }

  setStyle(patch: Partial<SurfaceDrawStyle>): void {
    this._style = { ...this._style, ...patch };
    this._paintedParts = null;
  }

  /**
   * Appearance has to survive a save, and so does the producer link — a draw
   * whose producer id was not remapped on load paints nothing forever.
   */
  readonly schema: ModifierSchema = {
    params: {
      producerId: {
        kind: "string",
        label: "Producer",
        description:
          "Id of the geometry step whose surface this paints; null for none",
        default: null,
        nullable: true,
      },
      color: {
        kind: "vector3",
        label: "Color",
        description: "Surface RGB, each channel in [0, 1]",
        default: DEFAULT_SURFACE_DRAW_STYLE.color,
        min: 0,
        max: 1,
      },
      secondaryColor: {
        kind: "vector3",
        label: "Secondary color",
        description: "RGB of the second vertex class (closed pores)",
        default: DEFAULT_SURFACE_DRAW_STYLE.secondaryColor,
        min: 0,
        max: 1,
      },
      opacity: {
        kind: "number",
        label: "Opacity",
        default: DEFAULT_SURFACE_DRAW_STYLE.opacity,
        min: 0,
        max: 1,
      },
      finish: {
        kind: "enum",
        label: "Finish",
        description: "Shading of the surface",
        options: SURFACE_FINISHES,
        default: DEFAULT_SURFACE_DRAW_STYLE.finish,
      },
      contourSpacing: {
        kind: "number",
        label: "Contour spacing",
        description: "Distance between view-depth contour bands",
        default: DEFAULT_SURFACE_DRAW_STYLE.contourSpacing,
        min: 0,
        minExclusive: true,
        unit: "Å",
      },
    },
    io: { reads: [], writes: [], produces: ["drawing"] },
  };

  override params(): ParamValues {
    const { color, secondaryColor, opacity, finish, contourSpacing } =
      this._style;
    return {
      producerId: this.producerId,
      color: [...color],
      secondaryColor: [...secondaryColor],
      opacity,
      finish,
      contourSpacing,
    };
  }

  protected override assignParams(values: ParamValues): void {
    this.producerId = values.producerId as string | null;
    this.setStyle({
      color: values.color as [number, number, number],
      secondaryColor: values.secondaryColor as [number, number, number],
      opacity: values.opacity as number,
      finish: values.finish as SurfaceFinish,
      contourSpacing: values.contourSpacing as number,
    });
  }

  /** Never a default layer: it arrives with the producer that needs it. */
  matches(_frame: Frame): boolean {
    return false;
  }

  apply(input: Frame, ctx: PipelineContext): Frame {
    this._object = ctx.object;
    const parts = this.producerId
      ? (ctx.outputs.surfaces.get(this.producerId) ?? [])
      : [];
    // A producer that is disabled, refused, or found nothing publishes
    // nothing — clearing here is what makes the surface disappear with it.
    if (parts.length === 0) {
      ctx.object.artist.surfaceLayer(this.id).dispose();
      this._paintedParts = null;
      return input;
    }
    // `hasData` is the second half of the check: the artist drops its meshes
    // on a scene replace without telling this modifier, and a repaint is due
    // whenever the layer came back empty.
    if (
      parts === this._paintedParts &&
      ctx.object.artist.surfaceLayer(this.id).hasData
    ) {
      return input;
    }
    ctx.object.artist.drawSurfaceParts(this.id, parts, this._style);
    this._paintedParts = parts;
    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    object.artist.surfaceLayer(this.id).setVisible(visible);
  }

  onRemoved(): void {
    this._object?.artist.releaseSurfaceLayer(this.id);
    this._object = null;
    this._paintedParts = null;
  }
}
