/**
 * OVITO-style **Generate trajectory lines**: polyline paths of atoms
 * across the loaded trajectory.
 */

import type { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { trajectoryLineFrames } from "../algo/trajectory_lines";
import { viewAtomCoords } from "../io/atom_coords";
import { toIoError } from "../io/load_error";
import {
  LineSystemOverlay,
  type LineSystemProps,
} from "../overlays/line_system";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import type { MolecularObject } from "../scene/molecular_object";
import { DType } from "../utils/dtype";

type AtomKey = bigint | string;

/** Extend assigns a source ordinal to each file, whose atom IDs may overlap. */
class PathAtomIndex {
  readonly keys: AtomKey[] = [];
  private readonly rows = new Map<AtomKey, number | null>();

  constructor(atoms: Block) {
    if (!atoms.has("id") || atoms.dtype("id") !== DType.Uint) return;
    const ids = atoms.view("id") as BigUint64Array;
    const sources = atoms.has("source_id")
      ? (atoms.view("source_id") as Int32Array)
      : undefined;
    for (let row = 0; row < ids.length; row++) {
      const key = sources ? `${sources[row]}:${ids[row]}` : ids[row];
      this.keys.push(key);
      this.rows.set(key, this.rows.has(key) ? null : row);
    }
  }

  hasUnique(keys: AtomKey[]): boolean {
    return keys.every((key) => typeof this.rows.get(key) === "number");
  }

  resolve(keys: AtomKey[]): number[] {
    return keys.map((key) => {
      const row = this.rows.get(key);
      if (row === undefined) throw new Error(`missing atom ID ${key}`);
      if (row === null) throw new Error(`ambiguous atom ID ${key}`);
      return row;
    });
  }
}

interface PathSelection {
  indices: number[];
  keys?: AtomKey[];
}

interface CachedPaths {
  key: string;
  tracked: PathSelection;
  selectedKeys: AtomKey[];
  lines: Promise<LineSystemProps["lines"]>;
  drawnStyle?: string;
}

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
  private _object: MolecularObject | null = null;
  private _paths?: CachedPaths;

  constructor(id = "trajectory-lines-default") {
    super(
      id,
      TrajectoryLinesModifier.NAME,
      new Set([ModifierCapability.Draws, ModifierCapability.ConsumesSelection]),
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
      reads: ["atoms.x", "atoms.y", "atoms.z", "atoms.id"],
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

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (!this.enabled) return input;
    const { object, currentSelection } = context;
    const { length } = object.system.trajectory;
    const block = input.has("atoms") ? input.get("atoms") : undefined;
    if (length === null || length < 2 || !block?.nRows) {
      this.onRemoved();
      return input;
    }

    const count = block.nRows;
    const selected =
      this._onlySelection &&
      (currentSelection.size < count || !currentSelection.isAll())
        ? currentSelection.getIndices().filter((i) => i < count)
        : [];
    const indices = selected.length
      ? selected.slice(0, this._maxAtoms)
      : Array.from({ length: Math.min(count, this._maxAtoms) }, (_, i) => i);
    // Only chosen identities must be unique, but check them against all rows.
    // For ID tracking compare the entire selection before applying the cap.
    const index = new PathAtomIndex(block);
    const chosen = index.keys.length
      ? indices.map((row) => index.keys[row])
      : undefined;
    const keys = chosen && index.hasUnique(chosen) ? chosen : undefined;
    const key = `${object.pipeline.upstreamKey(this, object)}:${length}:${this._frameStride}:${this._maxAtoms}`;
    const cached = this._paths;
    const selectedKeys =
      chosen && (keys || cached?.tracked.keys)
        ? (selected.length
            ? selected.map((row) => index.keys[row])
            : index.keys.slice()
          ).sort()
        : [];
    let paths: CachedPaths;
    if (
      cached?.key === key &&
      (cached.tracked.keys
        ? index.hasUnique(cached.tracked.keys) &&
          cached.selectedKeys.length === selectedKeys.length &&
          selectedKeys.every((id, i) => id === cached.selectedKeys[i])
        : !keys &&
          cached.tracked.indices.length === indices.length &&
          indices.every((row, i) => row === cached.tracked.indices[i]))
    ) {
      paths = cached;
    } else {
      const tracked = { indices, keys };
      paths = {
        key,
        tracked,
        selectedKeys: keys ? selectedKeys : [],
        lines: this.readLines(
          context,
          length,
          tracked,
          () => this._paths === paths,
        ),
      };
      this._paths = paths;
    }

    let lines: LineSystemProps["lines"];
    try {
      lines = await paths.lines;
    } catch (error) {
      if (this._paths !== paths) return input;
      this.onRemoved();
      throw error;
    }
    context.postRenderEffects.push(() => {
      if (this._paths !== paths || !this.enabled) return;
      const { overlayManager, events, world } = object.services;
      const existing =
        this._overlayId &&
        (overlayManager.get(this._overlayId) as LineSystemOverlay | undefined);
      const style = `${this._color}:${this._opacity}`;
      if (existing && paths.drawnStyle === style) return;
      const props = {
        lines,
        color: this._color,
        opacity: this._opacity,
        name: "TrajectoryLines",
      };
      if (existing) {
        existing.update(props);
        events.emit("overlay-changed", { overlay: existing });
      } else {
        const overlay = LineSystemOverlay.create(world.scene, props);
        this._object = object;
        this._overlayId = overlay.id;
        overlayManager.add(overlay, { derived: true });
        events.emit("overlay-added", { overlay });
      }
      paths.drawnStyle = style;
    });
    return input;
  }

  private async readLines(
    context: PipelineContext,
    length: number,
    tracked: PathSelection,
    isCurrent: () => boolean,
  ): Promise<LineSystemProps["lines"]> {
    const lines: LineSystemProps["lines"] = tracked.indices.map(() => []);
    for (const index of trajectoryLineFrames(length, this._frameStride)) {
      try {
        const frame = await context.upstreamAt(index);
        if (!isCurrent()) return [];
        if (!frame.has("atoms")) throw new Error("missing atoms block");
        const rows = tracked.keys
          ? new PathAtomIndex(frame.get("atoms")).resolve(tracked.keys)
          : tracked.indices;
        const coords = viewAtomCoords(frame.get("atoms"));
        if (!coords) throw new Error("missing atom coordinates");
        // Copy only chosen points before the next read can invalidate WASM views.
        for (const [i, row] of rows.entries()) {
          if (row >= coords.x.length)
            throw new Error(`missing atom row ${row}`);
          const x = coords.x[row];
          const y = coords.y[row];
          const z = coords.z[row];
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
            throw new Error(`invalid coordinates for atom row ${row}`);
          lines[i].push({ x, y, z });
        }
      } catch (error) {
        if (context.signal.aborted) throw error;
        throw toIoError(error, `${this.name} frame ${index}`);
      }
    }
    return lines;
  }

  cleanup(object: MolecularObject | null = this._object): void {
    this._paths = undefined;
    if (this._overlayId) {
      object?.services.overlayManager.remove(this._overlayId);
      this._overlayId = null;
    }
    this._object = null;
  }

  onRemoved(): void {
    this.cleanup();
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    if (!this._overlayId) return;
    const o = object.services.overlayManager.get(this._overlayId);
    if (o) o.visible = visible;
  }
}
