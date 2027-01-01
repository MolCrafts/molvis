/**
 * Volume cloud — every voxel of a grid as an additively-blended point sprite.
 *
 * Not a surface: it samples the field everywhere rather than extracting one
 * level set, so it cannot ride the shared `Draw surface` path and is its own
 * draw step. The old isosurface modifier folded this in as a `renderMode`;
 * splitting it means "surface plus cloud" is just both modifiers in the
 * pipeline, and either can be toggled or restyled alone.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  gridChannels,
  hasMeshableGrid,
  readGridField,
} from "../algo/surface/grid_field";
import {
  DEFAULT_VOLUME_CLOUD_STYLE,
  type VolumeCloudStyle,
} from "../artist/surface/volume_cloud_renderer";
import type { MolecularObject } from "../scene/molecular_object";
import { BaseModifier, ModifierCapability } from "./modifier";
import type { ModifierSchema, ParamValues } from "./param_schema";
import type { PipelineContext } from "./types";

export class VolumeCloudModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "volume-cloud";
  static readonly NAME = "Volume cloud";

  private _channel: string | null = null;
  private _autoChannel: string | null = null;
  private _style: VolumeCloudStyle = { ...DEFAULT_VOLUME_CLOUD_STYLE };
  private _object: MolecularObject | null = null;

  constructor(id = "volume-cloud") {
    super(id, VolumeCloudModifier.NAME, new Set([ModifierCapability.Draws]));
  }

  readonly schema: ModifierSchema = {
    params: {
      channel: {
        kind: "string",
        label: "Channel",
        description: "Grid channel to sample; null picks the first",
        default: null,
        nullable: true,
      },
      color: {
        kind: "vector3",
        label: "Color",
        description: "Linear RGB, each channel in [0, 1]",
        default: DEFAULT_VOLUME_CLOUD_STYLE.color,
        min: 0,
        max: 1,
      },
      opacity: {
        kind: "number",
        label: "Opacity",
        default: DEFAULT_VOLUME_CLOUD_STYLE.opacity,
        min: 0,
        max: 1,
      },
      threshold: {
        kind: "number",
        label: "Threshold",
        description: "Hide voxels below this fraction of the largest |value|",
        default: DEFAULT_VOLUME_CLOUD_STYLE.threshold,
        min: 0,
        max: 1,
      },
      stride: {
        kind: "number",
        label: "Stride",
        description: "Sample every Nth voxel",
        default: DEFAULT_VOLUME_CLOUD_STYLE.stride,
        min: 1,
        integer: true,
      },
      showPbcImages: {
        kind: "boolean",
        label: "Periodic images",
        description: "Also draw the neighbouring images of a periodic cell",
        default: DEFAULT_VOLUME_CLOUD_STYLE.showPbcImages,
      },
    },
    io: { reads: ["grid"], writes: [], produces: ["drawing"] },
  };

  override params(): ParamValues {
    return {
      channel: this._channel,
      ...this._style,
      color: [...this._style.color],
    };
  }

  protected override assignParams(values: ParamValues): void {
    const { channel, ...style } = values;
    this._channel = channel as string | null;
    this._style = { ...(style as unknown as VolumeCloudStyle) };
  }

  get channel(): string | null {
    return this._channel ?? this._autoChannel;
  }
  get style(): VolumeCloudStyle {
    return this._style;
  }

  setChannel(channel: string): void {
    this._channel = channel;
  }

  setStyle(patch: Partial<VolumeCloudStyle>): void {
    this._style = { ...this._style, ...patch };
  }

  /** Opt-in: the surface is the default view of a grid, not the cloud. */
  matches(_frame: Frame): boolean {
    return false;
  }

  isApplicable(frame: Frame): boolean {
    return hasMeshableGrid(frame);
  }

  apply(input: Frame, ctx: PipelineContext): Frame {
    this._object = ctx.object;
    const channel = this.channel ?? gridChannels(input)[0];
    if (!channel) return input;
    this._autoChannel = channel;

    const field = readGridField(input, channel);
    if (!field) {
      ctx.object.artist.cloudLayer(this.id).dispose();
      return input;
    }
    ctx.object.artist.drawVolumeCloud(this.id, field, this._style);
    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    object.artist.cloudLayer(this.id).setVisible(visible);
  }

  onRemoved(): void {
    this._object?.artist.releaseCloudLayer(this.id);
    this._object = null;
  }
}
