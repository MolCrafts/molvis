/**
 * OVITO-style **Generate trajectory lines**: polyline paths of atoms
 * across the loaded trajectory.
 */

import type { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { trajectoryLineFrames } from "../algo/trajectory_lines";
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
  type ProjectParams,
  readBoolean,
  readHexColor,
  readNumber,
} from "../project/params";
import {
  AtomIdAlignment,
  type CompositionSource,
  composeSources,
} from "../system/source_composition";
import type { Trajectory } from "../system/trajectory";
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
  trajectory: Trajectory;
  key: string;
  tracked: PathSelection;
  selectedKeys: AtomKey[];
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

  toProjectParams(): ProjectParams {
    return {
      onlySelection: this.onlySelection,
      maxAtoms: this.maxAtoms,
      frameStride: this.frameStride,
      color: this.color,
      opacity: this.opacity,
    };
  }

  fromProjectParams(params: ProjectParams): void {
    this.setOnlySelection(
      readBoolean(params.onlySelection, this.onlySelection),
    );
    this.setMaxAtoms(readNumber(params.maxAtoms, this.maxAtoms));
    this.setFrameStride(readNumber(params.frameStride, this.frameStride));
    this.setColor(readHexColor(params.color, this.color));
    this.setOpacity(readNumber(params.opacity, this.opacity));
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
    // Only chosen identities must be unique, but check them against all rows.
    // For ID tracking compare the entire selection before applying the cap.
    const index = new PathAtomIndex(block);
    const chosen = index.keys.length
      ? indices.map((row) => index.keys[row])
      : undefined;
    const keys = chosen && index.hasUnique(chosen) ? chosen : undefined;
    const key = `${trajectory.revision}:${length}:${this._frameStride}:${this._maxAtoms}:${topologyKey}`;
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
      cached?.trajectory === trajectory &&
      cached.key === key &&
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
        trajectory,
        key,
        tracked,
        selectedKeys: keys ? selectedKeys : [],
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
    tracked: PathSelection,
    topology: readonly CompositionSource[],
    isCurrent: () => boolean,
  ): Promise<LineSystemProps["lines"]> {
    const lines: LineSystemProps["lines"] = tracked.indices.map(() => []);
    let reference: Frame | undefined;
    let topologyRows: number[] | undefined;
    let inferredRows: number[] | undefined;
    for (const index of trajectoryLineFrames(length, this._frameStride)) {
      try {
        const frame = await trajectory.frame(index);
        if (!isCurrent()) return [];
        if (!frame.has("atoms")) throw new Error("missing atoms block");
        let rows = tracked.indices;
        const hasIds = frame.get("atoms").has("id");
        const needsSource =
          typeof tracked.keys?.[0] === "string" &&
          !frame.get("atoms").has("source_id");
        if (tracked.keys && topology.length && (!hasIds || needsSource)) {
          // Resolve source-qualified keys on the broadcast topology. Only
          // inferred coordinate order is constant; explicit IDs can reorder.
          reference ??= await composeSources(topology, 0);
          if (!isCurrent()) return [];
          if (!reference.has("atoms"))
            throw new Error("missing topology atoms");
          const atoms = reference.get("atoms");
          topologyRows ??= new PathAtomIndex(atoms).resolve(tracked.keys);
          const sample = frame.get("atoms");
          if (sample.nRows !== atoms.nRows)
            throw new Error("atom count differs from topology");
          if (!hasIds && inferredRows) {
            rows = inferredRows;
          } else {
            const alignment = AtomIdAlignment.between(atoms, sample);
            rows = topologyRows.map((row) => alignment.sourceRow(row));
            if (!hasIds) inferredRows = rows;
          }
        } else if (tracked.keys) {
          rows = new PathAtomIndex(frame.get("atoms")).resolve(tracked.keys);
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
