/**
 * Isosurface — a level set of a volumetric grid, as surface geometry.
 *
 * Consumes the `grid` block that CUBE / CHGCAR / XSF readers put on the
 * frame, meshes it with marching cubes, and publishes the triangles for its
 * paired {@link ./draw_surface Draw surface} step. It computes; it does not
 * paint.
 *
 * Signed channels — molecular orbitals, spin differences — publish both
 * lobes, and the draw step colours the complement against the primary.
 *
 * Auto-attaches when a frame arrives carrying a grid, the same way Particles
 * and Bonds do for atoms: opening a CUBE file should show the density.
 */

import { type Frame, marchingCubes } from "@molcrafts/molvis-core/molrs";
import {
  channelIsSigned,
  defaultIsovalueFor,
  gridChannels,
  hasMeshableGrid,
  readGridField,
} from "../algo/surface/grid_field";
import {
  type SurfaceMesh,
  type SurfacePart,
  surfaceMeshOf,
} from "../algo/surface_mesh";
import { DrawSurfaceModifier } from "./draw_surface";
import {
  BaseModifier,
  type GeometryProducer,
  ModifierCapability,
} from "./modifier";
import type { ModifierSchema, ParamValues } from "./param_schema";
import type { PipelineContext } from "./types";

export class IsosurfaceModifier
  extends BaseModifier
  implements GeometryProducer
{
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "isosurface";
  static readonly NAME = "Isosurface";

  private _channel: string | null = null;
  private _isovalue: number | null = null;
  private _showNegative: boolean | null = null;

  // The first frame supplies defaults for display, never project overrides.
  private _autoChannel: string | null = null;
  private _autoIsovalue: number | null = null;

  constructor(id = "isosurface") {
    super(
      id,
      IsosurfaceModifier.NAME,
      new Set([ModifierCapability.ProducesGeometry]),
    );
  }

  /**
   * `null` stands for "not chosen yet": the next run picks the channel and
   * the isovalue from the frame, as a fresh step does.
   */
  readonly schema: ModifierSchema = {
    params: {
      channel: {
        kind: "string",
        label: "Channel",
        description: "Grid channel to mesh; null picks density or total",
        default: null,
        nullable: true,
      },
      isovalue: {
        kind: "number",
        label: "Isovalue",
        description:
          "Level set to mesh; null picks one from the channel's data",
        default: null,
        nullable: true,
        min: 0,
        minExclusive: true,
      },
      showNegative: {
        kind: "boolean",
        label: "Negative lobe",
        description: "Also mesh the level set at minus the isovalue",
        default: false,
      },
    },
    io: { reads: ["grid"], writes: [], produces: ["surface"] },
  };

  override params(): ParamValues {
    return {
      channel: this._channel,
      isovalue: this._isovalue,
      showNegative: this.showNegative,
    };
  }

  /**
   * Writes only the fields that changed, so a patch that leaves the sign
   * choice alone keeps it automatic, and a new channel without an isovalue
   * of its own gets a fresh one (see {@link setChannel}).
   */
  protected override assignParams(values: ParamValues): void {
    const current = this.params();
    if (values.channel !== current.channel) {
      const channel = values.channel as string | null;
      if (channel === null) {
        this._channel = null;
        this._isovalue = null;
      } else {
        this.setChannel(channel);
      }
    }
    if (values.isovalue !== current.isovalue) {
      this._isovalue = values.isovalue as number | null;
    }
    if (values.showNegative !== current.showNegative) {
      this._showNegative = values.showNegative as boolean;
    }
  }

  createDraw(): DrawSurfaceModifier {
    return new DrawSurfaceModifier("draw-surface", this.id);
  }

  /** `null` until the first run picks one from the frame's channels. */
  get channel(): string | null {
    return this._channel ?? this._autoChannel;
  }
  get isovalue(): number | null {
    return this._isovalue ?? this._autoIsovalue;
  }
  get showNegative(): boolean {
    return this._showNegative ?? channelIsSigned(this._autoChannel ?? "");
  }

  setChannel(channel: string): void {
    const changed = channel !== this.channel;
    this._channel = channel;
    if (!changed) return;
    // A new channel's data range has nothing to do with the old one's, so a
    // carried-over isovalue would usually mesh nothing at all.
    this._isovalue = null;
    this._showNegative = null;
    this._autoIsovalue = null;
    this._autoChannel = null;
  }

  setIsovalue(isovalue: number): void {
    this._isovalue = isovalue;
  }

  setShowNegative(show: boolean): void {
    this._showNegative = show;
  }

  /** A grid on the frame is a default visual layer, like atoms are. */
  matches(frame: Frame): boolean {
    return hasMeshableGrid(frame);
  }

  isApplicable(frame: Frame): boolean {
    return hasMeshableGrid(frame);
  }

  apply(input: Frame, ctx: PipelineContext): Frame {
    const channel = this.channel ?? pickChannel(input);
    if (!channel) return input;
    this._autoChannel = channel;

    const field = readGridField(input, channel);
    if (!field) return input;

    let isovalue = this.isovalue;
    if (isovalue === null) {
      isovalue = defaultIsovalueFor(channel, field.data);
      this._autoIsovalue = isovalue;
    }

    const mesh = (isovalue: number): SurfaceMesh => {
      const raw = marchingCubes(
        field.data,
        Uint32Array.from(field.shape),
        field.cell,
        field.origin,
        isovalue,
        field.gridType === "periodic",
      );
      try {
        return surfaceMeshOf(raw);
      } finally {
        raw.free();
      }
    };
    const parts: SurfacePart[] = [];
    const positive = mesh(isovalue);
    if (positive.indices.length > 0) {
      parts.push({ mesh: positive, role: "primary" });
    }
    if (this.showNegative) {
      const negative = mesh(-isovalue);
      if (negative.indices.length > 0) {
        parts.push({ mesh: negative, role: "complement" });
      }
    }

    ctx.outputs.surfaces.set(this.id, parts);
    return input;
  }
}

/** Prefer the channel a chemist most likely opened the file to look at. */
function pickChannel(frame: Frame): string | null {
  const channels = gridChannels(frame);
  if (channels.length === 0) return null;
  for (const preferred of ["density", "total"]) {
    if (channels.includes(preferred)) return preferred;
  }
  return channels[0];
}
