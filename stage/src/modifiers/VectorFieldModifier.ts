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
import { resolveMaxArrows, VectorFieldOverlay } from "../overlays/vector_field";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import { DType } from "../utils/dtype";
import { logger } from "../utils/logger";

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
  colorMode?: "uniform" | "magnitude" | "direction";
  /** Base color for "uniform" mode. Default: "#4488ff". */
  color?: string;
  /** Non-negative integer limit for evenly sampled arrows. Default: 5000. */
  maxArrows?: number;
  /** Shaft radius. Default: 0.03. */
  shaftRadius?: number;
}

export class VectorFieldModifier extends BaseModifier {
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
      maxArrows: resolveMaxArrows(config?.maxArrows),
      shaftRadius: config?.shaftRadius ?? 0.03,
    };
  }

  get config(): Readonly<Required<VectorFieldModifierConfig>> {
    return this._cfg;
  }

  /** Patch config fields (used by left config UI). */
  updateConfig(patch: Partial<VectorFieldModifierConfig>): void {
    const next = { ...this._cfg, ...patch };
    next.maxArrows = resolveMaxArrows(next.maxArrows);
    this._cfg = next;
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

  getCacheKey(): string {
    return `${super.getCacheKey()}:${JSON.stringify(this._cfg)}`;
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

    const app = context.app;
    context.postRenderEffects.push(() => {
      const props = {
        positions,
        vectors,
        scale,
        colorMode,
        color,
        maxArrows,
        shaftRadius,
        name: `VectorField[${vxCol}]`,
      };
      const existing =
        this._overlayId && app.overlayManager.get(this._overlayId);
      let overlay: VectorFieldOverlay;
      if (existing instanceof VectorFieldOverlay) {
        overlay = existing.update(props);
        app.events.emit("overlay-changed", { overlay });
      } else {
        overlay = VectorFieldOverlay.create(app.scene, props);
        this._overlayId = overlay.id;
        app.overlayManager.add(overlay);
        app.events.emit("overlay-added", { overlay });
      }
      if (overlay.drawnCount !== overlay.totalCount) {
        logger.warn(
          `${props.name} drew ${overlay.drawnCount} of ${overlay.totalCount} arrows (maxArrows=${maxArrows}, finite rows only)`,
        );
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
