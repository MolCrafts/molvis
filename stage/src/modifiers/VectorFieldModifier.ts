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
import type { VectorFieldProps } from "../overlays/types";
import {
  resolveMaxArrows,
  sampleVectorField,
  VectorFieldOverlay,
} from "../overlays/vector_field";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import type { MolecularObject } from "../scene/molecular_object";
import { DType } from "../utils/dtype";
import { logger } from "../utils/logger";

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
  /** Non-negative integer limit for evenly sampled arrows. Default: 5000. */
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
  private _object: MolecularObject | null = null;
  /** What the last run wants drawn, and what the overlay shows. */
  private _props: VectorFieldProps | null = null;
  private _drawn: VectorFieldProps | null = null;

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
        description: "Evenly sampled arrows drawn at most",
        default: 5000,
        min: 0,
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

  apply(input: Frame, context: PipelineContext): Frame {
    const { object, currentSelection } = context;
    // The arrows belong to the displayed frame.
    if (!this.enabled || context.isReference) return input;

    const { xCol, yCol, zCol, vxCol, vyCol, vzCol, ...style } = this._cfg;
    const columns = [xCol, yCol, zCol, vxCol, vyCol, vzCol];
    const atoms = input.has("atoms") ? input.get("atoms") : undefined;
    if (
      !atoms ||
      !columns.every(
        (key) => atoms.has(key) && atoms.dtype(key) === DType.Float,
      )
    ) {
      this.cleanup(object);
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
      this.cleanup(object);
      warnIfReduced();
      return input;
    }

    const props = { ...style, ...sample, name };
    this._object = object;
    this._props = props;
    context.postRenderEffects.push(() => {
      // Removal or a newer frame can supersede this draw before it runs,
      // and a reused run hands over the arrows already drawn.
      if (this._props !== props || !this.enabled) return;
      const { overlayManager, events, world } = object.services;
      const existing = this._overlayId && overlayManager.get(this._overlayId);
      if (existing && this._drawn === props) return;
      this._drawn = props;
      if (existing instanceof VectorFieldOverlay) {
        existing.update(props);
        events.emit("overlay-changed", { overlay: existing });
      } else {
        const overlay = VectorFieldOverlay.create(world.scene, props);
        this._overlayId = overlay.id;
        overlayManager.add(overlay, { derived: true });
        events.emit("overlay-added", { overlay });
      }
      warnIfReduced();
    });

    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    if (!this._overlayId) return;
    const overlay = object.services.overlayManager.get(this._overlayId);
    if (overlay) overlay.visible = visible;
  }

  onRemoved(): void {
    this.cleanup(this._object);
  }

  /** Discard both the current overlay and any queued replacement. */
  cleanup(object: MolecularObject | null): void {
    const id = this._overlayId;
    this._props = null;
    this._drawn = null;
    this._overlayId = null;
    this._object = null;
    if (id && object) {
      object.services.overlayManager.remove(id);
      object.services.events.emit("overlay-removed", { id });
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
