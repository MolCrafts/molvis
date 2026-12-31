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
import type { MolvisApp } from "../app";
import type { VectorFieldProps } from "../overlays/types";
import {
  resolveMaxArrows,
  sampleVectorField,
  VectorFieldOverlay,
} from "../overlays/vector_field";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import {
  type ProjectParams,
  readEnum,
  readHexColor,
  readNumber,
  readString,
} from "../project/params";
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
  private _app: MolvisApp | null = null;
  private _pending: VectorFieldProps | null = null;

  constructor(id?: string, config?: Partial<VectorFieldModifierConfig>) {
    super(
      id ?? "vector-field",
      VectorFieldModifier.NAME,
      // Read the finished frame after selection-based edits. Re-enabling
      // must recompute the arrows even if the frame changed while hidden.
      new Set([ModifierCapability.ConsumesSelection]),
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

  toProjectParams(): ProjectParams {
    return { ...this.config };
  }

  fromProjectParams(params: ProjectParams): void {
    const c = this.config;
    const maxArrows = readNumber(params.maxArrows, c.maxArrows);
    this.updateConfig({
      xCol: readString(params.xCol, c.xCol),
      yCol: readString(params.yCol, c.yCol),
      zCol: readString(params.zCol, c.zCol),
      vxCol: readString(params.vxCol, c.vxCol),
      vyCol: readString(params.vyCol, c.vyCol),
      vzCol: readString(params.vzCol, c.vzCol),
      scale: readNumber(params.scale, c.scale),
      colorMode: readEnum(
        params.colorMode,
        ["uniform", "magnitude", "direction"] as const,
        c.colorMode,
      ),
      color: readHexColor(params.color, c.color),
      maxArrows:
        Number.isInteger(maxArrows) && maxArrows >= 0 ? maxArrows : c.maxArrows,
      shaftRadius: readNumber(params.shaftRadius, c.shaftRadius),
    });
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${JSON.stringify([this.selectionScopeId, this._cfg])}`;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    const { app, currentSelection } = context;
    if (!this.enabled) {
      this.applyVisibility(app, false);
      return input;
    }

    const { xCol, yCol, zCol, vxCol, vyCol, vzCol, ...style } = this._cfg;
    const columns = [xCol, yCol, zCol, vxCol, vyCol, vzCol];
    const atoms = input.has("atoms") ? input.get("atoms") : undefined;
    if (
      !atoms ||
      !columns.every(
        (key) => atoms.has(key) && atoms.dtype(key) === DType.Float,
      )
    ) {
      this.cleanup(app);
      return input;
    }

    const [x, y, z, vx, vy, vz] = columns.map(
      (key) => atoms.view(key) as Float64Array,
    );
    const n = atoms.nRows;

    // A transform such as Replicate can grow the frame after the pipeline
    // created its unscoped all-atoms mask.
    const expanded =
      this.selectionScopeId === null &&
      currentSelection.size > 0 &&
      currentSelection.size < n &&
      currentSelection.isAll();
    const capacity = expanded ? n : Math.min(n, currentSelection.count());
    const positions = new Float32Array(capacity * 3);
    const vectors = new Float32Array(capacity * 3);
    let used = 0;
    for (let i = 0; i < n; i++) {
      if (!expanded && !currentSelection.isSelected(i)) continue;
      positions[used] = x[i];
      positions[used + 1] = y[i];
      positions[used + 2] = z[i];
      vectors[used] = vx[i];
      vectors[used + 1] = vy[i];
      vectors[used + 2] = vz[i];
      used += 3;
    }

    const name = `VectorField[${vxCol}]`;
    const sample = sampleVectorField(
      positions.subarray(0, used),
      vectors.subarray(0, used),
      style.maxArrows,
    );
    const drawn = sample.positions.length / 3;
    const total = sample.sourceCount;
    function warnIfReduced() {
      if (drawn !== total) {
        logger.warn(
          `${name} drew ${drawn} of ${total} arrows (maxArrows=${style.maxArrows}, finite rows only)`,
        );
      }
    }
    if (!drawn) {
      this.cleanup(app);
      warnIfReduced();
      return input;
    }

    const props = { ...style, ...sample, name };
    this._app = app;
    this._pending = props;
    context.postRenderEffects.push(() => {
      // Removal or a newer frame can supersede this draw before it runs.
      if (this._pending !== props || !this.enabled) return;
      this._pending = null;
      const existing =
        this._overlayId && app.overlayManager.get(this._overlayId);
      if (existing instanceof VectorFieldOverlay) {
        existing.update(props);
        app.events.emit("overlay-changed", { overlay: existing });
      } else {
        const overlay = VectorFieldOverlay.create(app.scene, props);
        this._overlayId = overlay.id;
        app.overlayManager.add(overlay);
        app.events.emit("overlay-added", { overlay });
      }
      warnIfReduced();
    });

    return input;
  }

  applyVisibility(app: MolvisApp, visible: boolean): void {
    if (!visible) this._pending = null;
    if (!this._overlayId) return;
    const overlay = app.overlayManager.get(this._overlayId);
    if (overlay) overlay.visible = visible;
  }

  onRemoved(): void {
    if (this._app) this.cleanup(this._app);
  }

  /** Discard both the current overlay and any queued replacement. */
  cleanup(app: { overlayManager: { remove(id: string): void } }): void {
    const id = this._overlayId;
    const owner = this._app;
    this._pending = null;
    this._overlayId = null;
    this._app = null;
    if (id) {
      app.overlayManager.remove(id);
      owner?.events.emit("overlay-removed", { id });
    }
  }
}
