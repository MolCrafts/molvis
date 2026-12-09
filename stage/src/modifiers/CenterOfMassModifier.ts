/**
 * Cluster center-of-mass markers — reads a chosen `cluster_{N}` mask column.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  computeClusterMaskProperties,
  readClusterMask,
} from "../analysis/cluster_mask";
import { categoricalColorAt, type LinearRGB } from "../artist/palette";
import {
  type PointMarker,
  PointMarkersOverlay,
} from "../overlays/point_markers";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import type { MolecularObject } from "../scene/molecular_object";

function linearToDisplay(rgb: LinearRGB): [number, number, number] {
  const conv = (c: number) => {
    const x = Math.min(1, Math.max(0, c));
    return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  };
  return [conv(rgb[0]), conv(rgb[1]), conv(rgb[2])];
}

function rgbToHex(r: number, g: number, b: number): string {
  const to = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

export class CenterOfMassModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "center-of-mass";
  static readonly NAME = "Center of mass";

  /** Empty = auto (latest `cluster_N` on the frame). */
  private _maskColumn = "";
  private _useMassColumn = true;
  private _markerRadius = 0.4;
  private _overlayId: string | null = null;
  private _object: MolecularObject | null = null;

  constructor(id = "com-default") {
    super(id, CenterOfMassModifier.NAME, new Set([ModifierCapability.Draws]));
  }

  readonly schema: ModifierSchema = {
    params: {
      maskColumn: {
        kind: "string",
        label: "Mask column",
        description: "cluster_N column to read; blank takes the latest one",
        default: "",
      },
      useMassColumn: {
        kind: "boolean",
        label: "Mass weighted",
        description: "Weight by the atoms' mass column when present",
        default: true,
      },
      markerRadius: {
        kind: "number",
        label: "Marker radius",
        default: 0.4,
        min: 0.05,
        unit: "Å",
      },
    },
    io: {
      reads: ["atoms.*"],
      writes: [],
      produces: ["drawing", "table", "global"],
    },
  };

  protected override assignParams(values: ParamValues): void {
    this.setMaskColumn(values.maskColumn as string);
    this.setUseMassColumn(values.useMassColumn as boolean);
    this.setMarkerRadius(values.markerRadius as number);
  }

  get maskColumn(): string {
    return this._maskColumn;
  }
  get useMassColumn(): boolean {
    return this._useMassColumn;
  }
  get markerRadius(): number {
    return this._markerRadius;
  }

  /** Set mask column (e.g. `cluster_1`). Empty string = auto. */
  setMaskColumn(column: string): void {
    this._maskColumn = column.trim();
  }

  setUseMassColumn(on: boolean): void {
    this._useMassColumn = on;
  }

  setMarkerRadius(r: number): void {
    this._markerRadius = Math.max(0.05, r);
  }

  matches(_frame: Frame): boolean {
    return false;
  }

  isApplicable(frame: Frame): boolean {
    return readClusterMask(frame, this._maskColumn || null) !== null;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!this.enabled) return input;
    this._object = context.object;

    const resolved = readClusterMask(input, this._maskColumn || null);
    if (!resolved) {
      this._clearOverlay(context.object);
      return input;
    }
    const { mask, column } = resolved;

    const props = computeClusterMaskProperties(
      input,
      mask,
      { useMassColumn: this._useMassColumn },
      column,
    );
    if (!props || props.numClusters === 0) {
      this._clearOverlay(context.object);
      return input;
    }

    const n = props.numClusters;
    const axis = (k: number) =>
      Float64Array.from(
        { length: n },
        (_, c) => props.centersOfMass[c * 3 + k],
      );
    context.outputs.tables.set(this.id, {
      title: "Centers of mass",
      columns: [
        { name: "cluster", values: props.clusterIds },
        { name: "x", values: axis(0), unit: "Å" },
        { name: "y", values: axis(1), unit: "Å" },
        { name: "z", values: axis(2), unit: "Å" },
        { name: "mass", values: props.clusterMasses },
      ],
    });
    context.outputs.attributes.set(`${this.id}.clusters`, n);

    const points: PointMarker[] = [];
    for (let c = 0; c < props.numClusters; c++) {
      const [r, g, b] = linearToDisplay(
        categoricalColorAt(props.clusterIds[c]),
      );
      points.push({
        position: [
          props.centersOfMass[c * 3],
          props.centersOfMass[c * 3 + 1],
          props.centersOfMass[c * 3 + 2],
        ],
        color: rgbToHex(r, g, b),
        radius: this._markerRadius,
      });
    }

    const object = context.object;
    const overlayId = this._overlayId;
    const radius = this._markerRadius;

    context.postRenderEffects.push(() => {
      if (overlayId && object.services.overlayManager.get(overlayId)) {
        const existing = object.services.overlayManager.get(
          overlayId,
        ) as PointMarkersOverlay;
        existing.update({
          points,
          radius,
          name: "ClusterCOM",
        });
        object.services.events.emit("overlay-changed", { overlay: existing });
      } else {
        const overlay = PointMarkersOverlay.create(
          object.services.world.scene,
          {
            points,
            radius,
            name: "ClusterCOM",
          },
        );
        this._overlayId = overlay.id;
        object.services.overlayManager.add(overlay, { derived: true });
        object.services.events.emit("overlay-added", { overlay });
      }
    });

    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    if (!this._overlayId) return;
    const o = object.services.overlayManager.get(this._overlayId);
    if (o) o.visible = visible;
  }

  onRemoved(): void {
    if (this._object && this._overlayId) {
      this._object.services.overlayManager.remove(this._overlayId);
      this._overlayId = null;
    }
    this._object = null;
  }

  private _clearOverlay(object: MolecularObject): void {
    if (this._overlayId) {
      object.services.overlayManager.remove(this._overlayId);
      this._overlayId = null;
    }
  }
}
