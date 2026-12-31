/**
 * OVITO-style **Generate trajectory lines**: polyline paths of atoms
 * across the loaded trajectory.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { trajectoryLineFrames } from "../algo/trajectory_lines";
import {
  resolveTrackedAtomIndices,
  resolveTrackedAtomSelection,
  type TrackedAtomSelection,
} from "../analysis/trajectory_runner";
import type { MolvisApp } from "../app";
import { viewAtomCoords } from "../io/atom_coords";
import { toIoError } from "../io/load_error";
import {
  LineSystemOverlay,
  type LineSystemProps,
} from "../overlays/line_system";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import {
  AtomIdAlignment,
  type CompositionSource,
  composeSources,
} from "../system/source_composition";
import type { Trajectory } from "../system/trajectory";
import { DType } from "../utils/dtype";

interface CachedPaths {
  trajectory: Trajectory;
  key: string;
  atoms: BigUint64Array | number[];
  lines: Promise<LineSystemProps["lines"]>;
  drawnStyle?: string;
}

export class TrajectoryLinesModifier extends BaseModifier {
  static readonly NAME = "Generate trajectory lines";

  private _onlySelection = true;
  private _maxAtoms = 200;
  private _frameStride = 1;
  private _color = "#ffaa44";
  private _opacity = 0.9;
  private _overlayId: string | null = null;
  private _app: MolvisApp | null = null;
  private _paths?: CachedPaths;

  constructor(id = "trajectory-lines-default") {
    super(
      id,
      TrajectoryLinesModifier.NAME,
      new Set([ModifierCapability.Draws, ModifierCapability.ConsumesSelection]),
    );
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

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._onlySelection}:${this._maxAtoms}:${this._frameStride}:${this._color}:${this._opacity}`;
  }

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    if (!this.enabled) return input;
    const { app, currentSelection } = context;
    const trajectory = app?.system?.trajectory;
    const length = trajectory?.length;
    const block = input.has("atoms") ? input.get("atoms") : undefined;
    if (
      !trajectory ||
      typeof length !== "number" ||
      length < 2 ||
      !block?.nRows
    ) {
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
    const topology =
      app.modifierPipeline
        ?.sources()
        .filter(
          (s) =>
            s.enabled &&
            s.frameCount === 1 &&
            (!s.contributedBlocks.length ||
              s.contributedBlocks.includes("atoms")),
        ) ?? [];
    const topologyKey = topology
      .map((s) => `${s.id}:${s.trajectory.revision}`)
      .join(",");
    // Compare all selected IDs independent of row order, including repeats.
    // Only the capped rows need unique IDs for tracking.
    const ids =
      block.has("id") && block.dtype("id") === DType.Uint
        ? (block.view("id") as BigUint64Array)
        : undefined;
    const atoms = ids
      ? (selected.length
          ? BigUint64Array.from(selected, (row) => ids[row])
          : ids.slice()
        ).sort()
      : indices;
    const key = `${trajectory.revision}:${length}:${this._frameStride}:${this._maxAtoms}:${topologyKey}`;
    const cached = this._paths;
    let paths: CachedPaths;
    if (
      cached?.trajectory === trajectory &&
      cached.key === key &&
      cached.atoms.length === atoms.length &&
      atoms.every((atom, i) => atom === cached.atoms[i])
    ) {
      paths = cached;
    } else {
      const tracked = resolveTrackedAtomSelection(
        input,
        { kind: "indices", indices },
        context.frameIndex,
      );
      paths = {
        trajectory,
        key,
        atoms,
        lines: this.readLines(
          trajectory,
          length,
          tracked,
          topology,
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
      const existing =
        this._overlayId &&
        (app.overlayManager.get(this._overlayId) as
          | LineSystemOverlay
          | undefined);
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
        app.events.emit("overlay-changed", { overlay: existing });
      } else {
        const overlay = LineSystemOverlay.create(app.scene, props);
        this._app = app;
        this._overlayId = overlay.id;
        app.overlayManager.add(overlay);
        app.events.emit("overlay-added", { overlay });
      }
      paths.drawnStyle = style;
    });
    return input;
  }

  private async readLines(
    trajectory: Trajectory,
    length: number,
    tracked: TrackedAtomSelection,
    topology: readonly CompositionSource[],
    isCurrent: () => boolean,
  ): Promise<LineSystemProps["lines"]> {
    const lines: LineSystemProps["lines"] = tracked.indices.map(() => []);
    let aligned: { count: number; rows: number[] } | undefined;
    for (const index of trajectoryLineFrames(length, this._frameStride)) {
      try {
        const frame = await trajectory.frame(index);
        if (!isCurrent()) return [];
        if (!frame.has("atoms")) throw new Error("missing atoms block");
        let rows = tracked.indices;
        if (
          tracked.idColumn &&
          !frame.get("atoms").has(tracked.idColumn) &&
          topology.length
        ) {
          // A broadcast topology supplies the IDs for coordinate-only files.
          // Its mapping is constant, so resolve just the chosen rows once.
          if (!aligned) {
            const reference = await composeSources(topology, 0);
            if (!isCurrent()) return [];
            const resolved = resolveTrackedAtomIndices(reference, tracked);
            if (!resolved.ok)
              throw new Error(`missing atom ID ${resolved.missing[0]}`);
            const alignment = AtomIdAlignment.between(
              reference.get("atoms"),
              frame.get("atoms"),
            );
            aligned = {
              count: resolved.atomCount,
              rows: resolved.indices.map((row) => alignment.sourceRow(row)),
            };
          }
          if (frame.get("atoms").nRows !== aligned.count)
            throw new Error("atom count differs from topology");
          rows = aligned.rows;
        } else if (tracked.mode === "id-column") {
          const resolved = resolveTrackedAtomIndices(frame, tracked);
          if (!resolved.ok)
            throw new Error(`missing atom ID ${resolved.missing[0]}`);
          rows = resolved.indices;
        }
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
        throw toIoError(error, `${this.name} frame ${index}`);
      }
    }
    return lines;
  }

  cleanup(
    app: { overlayManager: { remove(id: string): void } } | null = this._app,
  ): void {
    this._paths = undefined;
    if (this._overlayId) {
      app?.overlayManager.remove(this._overlayId);
      this._overlayId = null;
    }
    this._app = null;
  }

  onRemoved(): void {
    this.cleanup();
  }

  applyVisibility(app: MolvisApp, visible: boolean): void {
    if (!this._overlayId) return;
    const o = app.overlayManager.get(this._overlayId);
    if (o) o.visible = visible;
  }
}
