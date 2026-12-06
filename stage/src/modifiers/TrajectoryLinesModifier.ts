/**
 * OVITO-style **Generate trajectory lines**: polyline paths of atoms
 * across the loaded trajectory.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { buildTrajectoryLines } from "../algo/trajectory_lines";
import { viewAtomCoords } from "../io/atom_coords";
import { LineSystemOverlay } from "../overlays/line_system";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import type { MolecularObject } from "../scene/molecular_object";
import { logger } from "../utils/logger";

export class TrajectoryLinesModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "trajectory-lines";
  static readonly NAME = "Generate trajectory lines";

  private _onlySelection = true;
  private _maxAtoms = 200;
  private _frameStride = 1;
  private _color = "#ffaa44";
  private _opacity = 0.9;
  private _overlayId: string | null = null;

  constructor(id = "trajectory-lines-default") {
    super(
      id,
      TrajectoryLinesModifier.NAME,
      new Set([ModifierCapability.Draws]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      onlySelection: {
        kind: "boolean",
        label: "Only selection",
        description:
          "Trace the selected atoms (the first ones when nothing is selected)",
        default: true,
      },
      maxAtoms: {
        kind: "number",
        label: "Max atoms",
        description: "Most atoms traced",
        default: 200,
        min: 1,
        integer: true,
      },
      frameStride: {
        kind: "number",
        label: "Frame stride",
        description: "Take every Nth trajectory frame",
        default: 1,
        min: 1,
        integer: true,
      },
      color: { kind: "color", label: "Color", default: "#ffaa44" },
      opacity: {
        kind: "number",
        label: "Opacity",
        default: 0.9,
        min: 0,
        max: 1,
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z"],
      writes: [],
      produces: ["drawing"],
    },
  };

  protected override assignParams(values: ParamValues): void {
    this.setOnlySelection(values.onlySelection as boolean);
    this.setMaxAtoms(values.maxAtoms as number);
    this.setFrameStride(values.frameStride as number);
    this.setColor(values.color as string);
    this.setOpacity(values.opacity as number);
  }

  get onlySelection(): boolean {
    return this._onlySelection;
  }
  get maxAtoms(): number {
    return this._maxAtoms;
  }
  get frameStride(): number {
    return this._frameStride;
  }
  get color(): string {
    return this._color;
  }
  get opacity(): number {
    return this._opacity;
  }

  setOnlySelection(v: boolean): void {
    this._onlySelection = v;
  }
  setMaxAtoms(v: number): void {
    this._maxAtoms = Math.max(1, Math.floor(v));
  }
  setFrameStride(v: number): void {
    this._frameStride = Math.max(1, Math.floor(v));
  }
  setColor(v: string): void {
    this._color = v;
  }
  setOpacity(v: number): void {
    this._opacity = Math.max(0, Math.min(1, v));
  }

  /** Traces the upstream output of every `frameStride`-th frame. */
  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (!this.enabled) return input;

    const len = context.object?.system?.trajectory.indexedLength ?? 0;
    if (len < 2) {
      logger.warn("Generate trajectory lines: need trajectory with ≥2 frames");
      return input;
    }

    if (!input.has("atoms")) return input;
    const n = input.get("atoms").nRows;

    let atomIndices: number[];
    if (this._onlySelection) {
      atomIndices = context.currentSelection.getIndices().filter((i) => i < n);
      if (atomIndices.length === 0) {
        // Fall back to first maxAtoms atoms if nothing selected
        atomIndices = Array.from(
          { length: Math.min(n, this._maxAtoms) },
          (_, i) => i,
        );
      }
    } else {
      atomIndices = Array.from({ length: n }, (_, i) => i);
    }
    if (atomIndices.length > this._maxAtoms) {
      atomIndices = atomIndices.slice(0, this._maxAtoms);
    }

    // Copied out of each frame: the next evaluation may grow WASM memory and
    // detach a view.
    const frames: Array<{ x: Float64Array; y: Float64Array; z: Float64Array }> =
      [];
    for (let f = 0; f < len; f += this._frameStride) {
      const fr = await context.upstreamAt(f);
      if (!fr.has("atoms")) continue;
      const coords = viewAtomCoords(fr.get("atoms"));
      if (!coords?.x || !coords.y || !coords.z) continue;
      frames.push({
        x: Float64Array.from(coords.x),
        y: Float64Array.from(coords.y),
        z: Float64Array.from(coords.z),
      });
    }

    const trajLines = buildTrajectoryLines(frames, atomIndices, 1);
    const lines = trajLines.map((tl) => {
      const poly: Array<{ x: number; y: number; z: number }> = [];
      for (let i = 0; i < tl.path.length; i += 3) {
        poly.push({ x: tl.path[i], y: tl.path[i + 1], z: tl.path[i + 2] });
      }
      return poly;
    });

    const object = context.object;
    const overlayId = this._overlayId;
    const color = this._color;
    const opacity = this._opacity;

    context.postRenderEffects.push(() => {
      if (overlayId && object.services.overlayManager.get(overlayId)) {
        const existing = object.services.overlayManager.get(
          overlayId,
        ) as LineSystemOverlay;
        existing.update({ lines, color, opacity, name: "TrajectoryLines" });
        object.services.events.emit("overlay-changed", { overlay: existing });
      } else {
        const overlay = LineSystemOverlay.create(object.services.world.scene, {
          lines,
          color,
          opacity,
          name: "TrajectoryLines",
        });
        this._overlayId = overlay.id;
        object.services.overlayManager.add(overlay, { derived: true });
        object.services.events.emit("overlay-added", { overlay });
      }
    });

    return input;
  }

  cleanup(app: { overlayManager: { remove(id: string): void } }): void {
    if (this._overlayId) {
      app.overlayManager.remove(this._overlayId);
      this._overlayId = null;
    }
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    if (!this._overlayId) return;
    const o = object.services.overlayManager.get(this._overlayId);
    if (o) o.visible = visible;
  }
}
