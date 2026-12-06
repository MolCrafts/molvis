/**
 * VectorFieldModifier — pipeline modifier that reads vector columns from the
 * current frame and creates/updates a VectorFieldOverlay as a side-effect.
 *
 * This modifier is pass-through: it returns the frame unchanged and uses
 * context.postRenderEffects to manage the overlay lifecycle.
 *
 * Example usage:
 *   pipeline.addModifier(new VectorFieldModifier("forces", {
 *     vxCol: "fx", vyCol: "fy", vzCol: "fz",
 *     scale: 0.05,
 *     colorMode: "magnitude",
 *   }));
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { VectorFieldOverlay } from "../overlays/vector_field";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { DType } from "../utils/dtype";

const COLOR_MODES = ["uniform", "magnitude", "direction"] as const;

export interface VectorFieldModifierConfig {
  /** Column name for X coordinates (default: "x"). */
  xCol?: string;
  /** Column name for Y coordinates (default: "y"). */
  yCol?: string;
  /** Column name for Z coordinates (default: "z"). */
  zCol?: string;
  /** Column name for vector X component. Required. */
  vxCol: string;
  /** Column name for vector Y component. Required. */
  vyCol: string;
  /** Column name for vector Z component. Required. */
  vzCol: string;
  /** Arrow scale. Default: 1. */
  scale?: number;
  /** Color mode. Default: "magnitude". */
  colorMode?: (typeof COLOR_MODES)[number];
  /** Base color for "uniform" mode. Default: "#4488ff". */
  color?: string;
  /** Max arrows. Default: 5000. */
  maxArrows?: number;
  /** Shaft radius. Default: 0.03. */
  shaftRadius?: number;
}

export class VectorFieldModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "vector-field";
  static readonly NAME = "Vector field";

  private _cfg: Required<VectorFieldModifierConfig>;
  private _overlayId: string | null = null;

  constructor(id?: string, config?: Partial<VectorFieldModifierConfig>) {
    super(
      id ?? "vector-field",
      VectorFieldModifier.NAME,
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.TransformsData,
      ]),
    );
    this._cfg = {
      xCol: config?.xCol ?? "x",
      yCol: config?.yCol ?? "y",
      zCol: config?.zCol ?? "z",
      vxCol: config?.vxCol ?? "fx",
      vyCol: config?.vyCol ?? "fy",
      vzCol: config?.vzCol ?? "fz",
      scale: config?.scale ?? 1,
      colorMode: config?.colorMode ?? "magnitude",
      color: config?.color ?? "#4488ff",
      maxArrows: config?.maxArrows ?? 5000,
      shaftRadius: config?.shaftRadius ?? 0.03,
    };
  }

  readonly schema: ModifierSchema = {
    params: {
      xCol: column("Position X", "x"),
      yCol: column("Position Y", "y"),
      zCol: column("Position Z", "z"),
      vxCol: column("Vector X", "fx"),
      vyCol: column("Vector Y", "fy"),
      vzCol: column("Vector Z", "fz"),
      scale: {
        kind: "number",
        label: "Scale",
        description: "Arrow length per unit of the vector",
        default: 1,
        min: 0,
        minExclusive: true,
      },
      colorMode: {
        kind: "enum",
        label: "Color mode",
        options: COLOR_MODES,
        default: "magnitude",
      },
      color: {
        kind: "color",
        label: "Color",
        description: "Arrow colour of the uniform mode",
        default: "#4488ff",
      },
      maxArrows: {
        kind: "number",
        label: "Max arrows",
        default: 5000,
        min: 1,
        integer: true,
      },
      shaftRadius: {
        kind: "number",
        label: "Shaft radius",
        default: 0.03,
        min: 0,
        minExclusive: true,
        unit: "Å",
      },
    },
    // The columns are parameters, so any atom column may be read.
    io: { reads: ["atoms.*"], writes: [], produces: ["drawing"] },
  };

  override params(): ParamValues {
    return { ...this._cfg };
  }

  protected override assignParams(values: ParamValues): void {
    this._cfg = {
      ...(values as unknown as Required<VectorFieldModifierConfig>),
    };
  }

  get config(): Readonly<Required<VectorFieldModifierConfig>> {
    return this._cfg;
  }

  /** Patch config fields (used by left config UI). */
  updateConfig(patch: Partial<VectorFieldModifierConfig>): void {
    this._cfg = { ...this._cfg, ...patch };
  }

  /**
   * Applicable when the frame has at least one float column that looks like a
   * vector component (fx/fy/fz, vx/vy/vz, force_*, …) so the menu can enable.
   */
  isApplicable(frame: Frame): boolean {
    if (!frame.has("atoms")) return false;
    const atoms = frame.get("atoms");
    const keys = atoms.keys();
    const has = (name: string) =>
      keys.includes(name) &&
      atoms.has(name) &&
      atoms.dtype(name) === DType.Float;
    return (
      (has("fx") && has("fy") && has("fz")) ||
      (has("vx") && has("vy") && has("vz")) ||
      (has(this._cfg.vxCol) && has(this._cfg.vyCol) && has(this._cfg.vzCol))
    );
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!this.enabled) return input;

    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");

    const {
      xCol,
      yCol,
      zCol,
      vxCol,
      vyCol,
      vzCol,
      scale,
      colorMode,
      color,
      maxArrows,
      shaftRadius,
    } = this._cfg;

    const x =
      atoms.has(xCol) && atoms.dtype(xCol) === DType.Float
        ? (atoms.view(xCol) as Float64Array)
        : undefined;
    const y =
      atoms.has(yCol) && atoms.dtype(yCol) === DType.Float
        ? (atoms.view(yCol) as Float64Array)
        : undefined;
    const z =
      atoms.has(zCol) && atoms.dtype(zCol) === DType.Float
        ? (atoms.view(zCol) as Float64Array)
        : undefined;
    const vx =
      atoms.has(vxCol) && atoms.dtype(vxCol) === DType.Float
        ? (atoms.view(vxCol) as Float64Array)
        : undefined;
    const vy =
      atoms.has(vyCol) && atoms.dtype(vyCol) === DType.Float
        ? (atoms.view(vyCol) as Float64Array)
        : undefined;
    const vz =
      atoms.has(vzCol) && atoms.dtype(vzCol) === DType.Float
        ? (atoms.view(vzCol) as Float64Array)
        : undefined;

    if (!x || !y || !z || !vx || !vy || !vz) return input;

    const n = Math.min(x.length, vx.length);
    const positions = new Float32Array(n * 3);
    const vectors = new Float32Array(n * 3);

    for (let i = 0; i < n; i++) {
      positions[i * 3] = x[i];
      positions[i * 3 + 1] = y[i];
      positions[i * 3 + 2] = z[i];
      vectors[i * 3] = vx[i];
      vectors[i * 3 + 1] = vy[i];
      vectors[i * 3 + 2] = vz[i];
    }

    const object = context.object;
    const overlayId = this._overlayId;

    context.postRenderEffects.push(() => {
      if (overlayId && object.services.overlayManager.get(overlayId)) {
        // Update existing overlay in-place
        const existing = object.services.overlayManager.get(
          overlayId,
        ) as VectorFieldOverlay;
        existing.update({
          positions,
          vectors,
          scale,
          colorMode,
          color,
          maxArrows,
          shaftRadius,
        });
        object.services.events.emit("overlay-changed", { overlay: existing });
      } else {
        // Create new overlay
        const overlay = VectorFieldOverlay.create(object.services.world.scene, {
          positions,
          vectors,
          scale,
          colorMode,
          color,
          maxArrows,
          shaftRadius,
          name: `VectorField[${this._cfg.vxCol}]`,
        });
        this._overlayId = overlay.id;
        object.services.overlayManager.add(overlay, { derived: true });
        object.services.events.emit("overlay-added", { overlay });
      }
    });

    return input;
  }

  /**
   * Clean up the overlay when the modifier is removed from the pipeline.
   * Call this before removing the modifier.
   */
  cleanup(app: { overlayManager: { remove(id: string): void } }): void {
    if (this._overlayId) {
      app.overlayManager.remove(this._overlayId);
      this._overlayId = null;
    }
  }
}

/** A float column of the atoms block, named by a parameter. */
function column(label: string, name: string) {
  return {
    kind: "string",
    label,
    description: "Float column of the atoms block",
    default: name,
  } as const;
}
