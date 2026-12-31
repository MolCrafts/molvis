import { Block, type Box, Frame } from "@molcrafts/molvis-core/molrs";
import { frameToTrajectory, Trajectory } from "../system/trajectory";
import type { PipelineEntry } from "./entry";

/**
 * Category label shared by all {@link DataSource} subclasses. Used as a stable
 * type name in serialized pipeline snapshots. Branch on
 * `instanceof FileDataSource` / `MemoryDataSource` / `StreamDataSource`,
 * never on a string discriminator.
 */
export const DATA_SOURCE_CATEGORY = "Data Source";

/**
 * A source of scene data attached to the pipeline.
 *
 * Each DataSource OWNS its own {@link Trajectory} (never shared with another
 * source, never mutated in place by a common holder) and contributes it to the
 * source-composition step at the head of `ModifierPipeline.compute` (see
 * {@link composeSources}).
 *
 * A source is **not** a {@link Modifier} — it contributes data rather than
 * transforming it, so it has no `apply()`, no capabilities, no selection
 * scope, and no meaningful position in the execution order. It shares only
 * {@link PipelineEntry}: an id, a name, and an enable switch. Disabling one
 * withholds its trajectory from composition.
 *
 * Concrete implementations: {@link FileDataSource} (parsed/streamed
 * trajectory), {@link MemoryDataSource} (a single in-memory frame).
 */
export abstract class DataSource implements PipelineEntry {
  /** Whether this source contributes to composition. */
  public enabled = true;

  /** Provenance: where the data came from. */
  public sourceType: "file" | "empty" | "backend" = "empty";

  /** Display label (file name / "backend session" / etc.). */
  public filename = "";

  /**
   * Optional narrowing filter for the composition step. Empty (the default)
   * means "every block present on the source frame is contributed". Populate
   * to restrict to a subset, e.g. `["bonds"]` for a topology-only file.
   */
  public contributedBlocks: ReadonlyArray<string> = [];

  /**
   * Sources sharing a group are alternatives (several runs of one study):
   * enabling one disables the others. `null` composes with every source.
   */
  public group: string | null = null;

  private _reference: SourceReference | null = null;

  /**
   * Where this source's data can be read again, or null: a project saves a
   * referenced source by its reference. Lapses once the data is edited.
   */
  get reference(): SourceReference | null {
    return this.trajectory.edited ? null : this._reference;
  }

  set reference(reference: SourceReference | null) {
    this._reference = reference;
  }

  protected constructor(
    public readonly id: string,
    protected readonly _name: string,
  ) {}

  /** Human-readable name for UI display. */
  get name(): string {
    return this._name;
  }

  /**
   * The trajectory this source owns — the unified payload the composition step
   * reads. A single-frame source returns a length-1 trajectory.
   */
  abstract get trajectory(): Trajectory;

  /** Number of frames this source provides (= `trajectory.length`). */
  abstract get frameCount(): number;

  /**
   * Resolve the contributing frame for the given timeline index. A length-1
   * (memory) source returns its single frame regardless of `index`
   * (broadcast). May be async for streamed sources — await before reading.
   */
  abstract getFrame(index: number): Promise<Frame> | Frame;

  /** Pre-load the frame at `index` into a synchronous cache. Throws if out of range. */
  abstract preload(index: number): Promise<void>;

  /** Sync access to the most recently preloaded frame. Throws if `preload()` not called. */
  abstract get cachedFrame(): Frame;

  /** Best-effort sync access; returns `undefined` before the first `preload()`. */
  abstract get peekFrame(): Frame | undefined;

  /**
   * Replace the frame at the head of this source's trajectory (index 0) with
   * an edited one, attaching `box` as that slot's cell.
   *
   * The seat for in-place scene edits that produce a new HEAD — structure
   * optimize, sketch commit. Callers must **not** reach into
   * `source.trajectory` and call `replaceFrame` themselves: only the source
   * knows whether its data is editable at all, and only it can keep the frame
   * and the per-frame box slot in step.
   *
   * Implementations that cannot accept an edited HEAD (a file on disk, a live
   * socket) **throw** — a silent no-op would drop the edit on the floor.
   *
   * The source takes ownership of `frame`; the previous HEAD is released to
   * GC, never explicitly freed (other layers may still read it for a tick).
   */
  abstract replaceHeadFrame(frame: Frame, box?: Box): void;

  /**
   * Free WASM resources.
   *
   * Deliberately **not** wired to {@link PipelineEntry.onRemoved}: removal has
   * to re-point `System` at a surviving trajectory *before* the outgoing one is
   * freed, or live UI listeners read a dangling frame ("null pointer passed to
   * rust"). `SceneSession.removeDataSource` owns that ordering and calls this
   * explicitly once it is safe. See its doc comment.
   */
  abstract dispose(): void;
}

/** Optional fields shared by the concrete data sources. */
/**
 * Where a source's data can be read again: a `url` is fetched; a `path`
 * names a file the host that loaded it can read again (VS Code, a Python
 * controller). A file opened in a browser has neither and is embedded.
 */
export interface SourceReference {
  readonly kind: "url" | "path";
  /** The URL, or the path as the host names it. */
  readonly location: string;
  /** Reader format (`FileFormat`), or `"mrec"` for an mrec store. */
  readonly format: string;
  /** The section of an mrec store this source holds. */
  readonly section?: "frame" | "trajectory";
}

export const SOURCE_REFERENCE_KINDS = ["url", "path"] as const;

export interface DataSourceOptions {
  filename?: string;
  sourceType?: DataSource["sourceType"];
  contributedBlocks?: ReadonlyArray<string>;
  reference?: SourceReference;
  group?: string | null;
  enabled?: boolean;
}

function applyOptions(ds: DataSource, options: DataSourceOptions): void {
  if (options.reference !== undefined) ds.reference = options.reference;
  if (options.filename !== undefined) ds.filename = options.filename;
  if (options.sourceType !== undefined) ds.sourceType = options.sourceType;
  if (options.group !== undefined) ds.group = options.group;
  if (options.enabled !== undefined) ds.enabled = options.enabled;
  if (options.contributedBlocks !== undefined) {
    ds.contributedBlocks = options.contributedBlocks;
  }
}

/**
 * A data source acquired from a parsed file — backed by a multi-frame
 * {@link Trajectory}. `getFrame(i)` returns the i-th frame; both eager and
 * async-streaming trajectories work through `Trajectory.frame(i)`. The
 * trajectory is consulted lazily — constructing the source pulls no frames.
 */
export class FileDataSource extends DataSource {
  private readonly _trajectory: Trajectory;
  private _cached: Frame | null = null;

  constructor(trajectory: Trajectory, options: DataSourceOptions = {}) {
    // Type name for properties / list chrome — provenance is `filename`.
    super("file-data-source", "Source");
    this._trajectory = trajectory;
    applyOptions(this, options);
  }

  get trajectory(): Trajectory {
    return this._trajectory;
  }

  get frameCount(): number {
    return this._trajectory.length ?? this._trajectory.indexedLength;
  }

  get indexComplete(): boolean {
    return this._trajectory.indexComplete;
  }

  async getFrame(index: number): Promise<Frame> {
    return this._trajectory.frame(index);
  }

  async preload(index: number): Promise<void> {
    if (index < 0 || index >= this._trajectory.indexedLength) {
      throw new Error(
        `FileDataSource ${this.id}: frame index ${index} out of range [0, ${this._trajectory.indexedLength})`,
      );
    }
    this._cached = await this._trajectory.frame(index);
  }

  get cachedFrame(): Frame {
    if (this._cached === null) {
      throw new Error(
        `FileDataSource ${this.id}: cachedFrame accessed before preload()`,
      );
    }
    return this._cached;
  }

  get peekFrame(): Frame | undefined {
    if (this._cached) return this._cached;
    // Eager / already-materialized trajectories expose frame 0 without
    // preload — UI stats and auto-attach must not depend on a side-effect
    // cache that replaceScene historically forgot to warm.
    try {
      return this._trajectory.get(0) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Always throws. A file source mirrors bytes that were parsed from disk;
   * this method would rewrite frame 0 regardless of which frame is viewed.
   * The sanctioned writeback for file-loaded structures is the shared
   * trajectory: when `ds.trajectory === system.trajectory` (true after every
   * file load), callers replace the *current* slot via
   * `System.updateCurrentFrame` — the same door `commitScene` and the
   * optimize writeback use. Reaching this throw means the source's
   * trajectory is detached from System's, which no edit path produces for
   * file sources.
   */
  replaceHeadFrame(_frame: Frame, _box?: Box): never {
    throw new Error(
      `FileDataSource ${this.id}: optimize writeback requires an editable ` +
        `source; '${this.filename || "file"}' is read-only.`,
    );
  }

  dispose(): void {
    this._trajectory.dispose();
    this._cached = null;
  }
}

/**
 * A data source carrying a single in-memory {@link Frame}, wrapped as a
 * length-1 {@link Trajectory} via {@link frameToTrajectory}. `getFrame(_)`
 * returns the same frame regardless of index — composition broadcasts
 * it across the timeline when combined with longer sources.
 */
export class MemoryDataSource extends DataSource {
  private readonly _frame: Frame;
  private readonly _trajectory: Trajectory;
  /** Set by {@link dispose}; accessors must not touch freed WASM. */
  private _disposed = false;

  constructor(frame: Frame, options: DataSourceOptions = {}) {
    super("memory-data-source", "Source");
    this._frame = frame;
    this._trajectory = frameToTrajectory(frame);
    applyOptions(this, options);
  }

  /**
   * The wrapped single frame. Prefer the trajectory slot so callers that
   * share this trajectory with {@link System} (e.g. sketch save) stay
   * coherent after `updateCurrentFrame` replaces index 0.
   *
   * Throws after {@link dispose} — UI panels should use {@link peekFrame},
   * which returns `undefined` instead of a freed WASM pointer.
   */
  get frame(): Frame {
    if (this._disposed) {
      throw new Error("MemoryDataSource: frame accessed after dispose()");
    }
    return this._trajectory.get(0) ?? this._frame;
  }

  get trajectory(): Trajectory {
    return this._trajectory;
  }

  get frameCount(): number {
    return 1;
  }

  getFrame(_index: number): Frame {
    // Index ignored: a memory source broadcasts its single frame.
    return this.frame;
  }

  async preload(_index: number): Promise<void> {
    // No-op — the frame is already in memory.
  }

  get cachedFrame(): Frame {
    return this.frame;
  }

  /**
   * Best-effort sync access. Returns `undefined` after {@link dispose} so
   * React panels that still hold the source (until pipeline-cleared
   * re-renders) do not call into a freed Frame and throw
   * "null pointer passed to rust".
   */
  get peekFrame(): Frame | undefined {
    if (this._disposed) return undefined;
    return this.frame;
  }

  /**
   * Swap the single in-memory frame (and its cell) for an edited one. The
   * trajectory slot is the source of truth — {@link frame} reads it — so
   * `_frame` stays only as the pre-edit fallback.
   */
  replaceHeadFrame(frame: Frame, box?: Box): void {
    if (this._disposed) {
      throw new Error("MemoryDataSource: replaceHeadFrame after dispose()");
    }
    this._trajectory.replaceFrame(0, frame, box);
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    // Frees the frame in the trajectory (same object as `_frame`).
    // Callers that shared this trajectory with System must reassign
    // system.trajectory *before* dispose (see MolvisApp.reset).
    this._trajectory.dispose();
  }
}

/** One source's share of a composition: its trajectory and block filter. */
export interface CompositionSource {
  id: string;
  /** Filename / display title used in compose errors. Falls back to `id`. */
  label?: string;
  trajectory: Trajectory;
  contributedBlocks?: ReadonlyArray<string>;
}

/**
 * Length-1 sources broadcast; a multi-frame source may stack onto them.
 * Two multi-frame sources must share a length. Used by compose and by
 * file-augment (LAMMPS data + DCD in either order).
 */
export function compatibleAugmentLengths(
  existingCount: number | undefined,
  incomingCount: number,
): boolean {
  if (incomingCount <= 1) return true;
  if (existingCount === undefined || existingCount <= 1) return true;
  return existingCount === incomingCount;
}

const EXTEND_HINT = "To concatenate two structures, use Extend trajectory…";

/**
 * The system the enabled sources make together at `frameIndex`
 * (**timeline-aligned**: length-1 sources broadcast, every multi-frame source
 * must span the whole timeline).
 *
 * Same-name blocks overlay column by column, later sources winning (molrs
 * `Block.overlay`). An atoms block from a length-1 structure meeting one from
 * a trajectory is joined by atom id instead (molrs `Block.withTrajectory`):
 * coordinates, velocities, forces and image flags from the trajectory, every
 * other column from the structure. The box and metadata of a time-varying
 * source win over a broadcast one's.
 *
 * @throws Error naming the source when lengths, atom counts or row counts do
 * not line up, or when molrs refuses the id alignment.
 */
export async function composeSources(
  sources: readonly CompositionSource[],
  frameIndex: number,
): Promise<Frame> {
  return composeFrames(sources, await sourceFramesAt(sources, frameIndex));
}

/** {@link composeSources} over frames already read, one per source. */
export function composeFrames(
  sources: readonly CompositionSource[],
  frames: readonly Frame[],
): Frame {
  if (sources.length === 0) return new Frame();
  if (sources.length === 1) return projectSource(sources[0], frames[0]);

  const blocks = new Map<string, { block: Block; broadcast: boolean }>();
  for (let i = 0; i < sources.length; i++) {
    const broadcast = isBroadcastSource(sources[i]);
    for (const name of contributedNames(sources[i], frames[i])) {
      const block = frames[i].get(name);
      if (block.nRows === 0) continue;
      const below = blocks.get(name);
      if (!below) {
        blocks.set(name, { block, broadcast });
        continue;
      }
      checkRows(sources[i], name, block, below.block);
      blocks.set(name, {
        block: overlay(name, below, { block, broadcast }),
        broadcast: below.broadcast && broadcast,
      });
    }
  }

  const result = new Frame();
  for (const [name, { block }] of blocks) result.set(name, block);
  const broadcastFrames = frames.filter((_, i) =>
    isBroadcastSource(sources[i]),
  );
  const varyingFrames = frames.filter((_, i) => !isBroadcastSource(sources[i]));
  // The box: the first time-varying source's, else the first broadcast one's.
  for (const frame of [...varyingFrames, ...broadcastFrames]) {
    const box = frame.box;
    if (box === undefined) continue;
    result.box = box;
    break;
  }
  // Metadata: time-varying over broadcast; the later source within a group.
  for (const frame of [...broadcastFrames, ...varyingFrames]) {
    copyMetadata(result, frame);
  }
  return result;
}

/**
 * The structures of `frames` side by side as one frame (molrs
 * `Frame.concat`: every block joined, bond endpoints rebased, a column only
 * some parts have filled and marked null elsewhere), with a `source_id` atom
 * column naming the part each atom came from. Box from the first part;
 * metadata from the first part that has the key.
 *
 * @throws Error when a part has no atoms or no coordinates, or when molrs
 * refuses to join a column (a dtype or per-row shape clash).
 */
export function extendFrames(frames: readonly Frame[]): Frame {
  const counts = frames.map((frame, index) => {
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    const missing = ["x", "y", "z"].find((key) => !atoms?.has(key));
    if (missing !== undefined) {
      throw new Error(
        `Loader extend: source ${index} has no atom column '${missing}' and cannot be concatenated`,
      );
    }
    return atoms?.nRows ?? 0;
  });
  const result = Frame.concat([...frames]);
  const sourceIds = Int32Array.from(
    counts.flatMap((count, index) => Array<number>(count).fill(index)),
  );
  if (frames.length > 0) result.get("atoms").set(SOURCE_ID, sourceIds);
  for (const frame of [...frames].reverse()) copyMetadata(result, frame);
  return result;
}

/** {@link extendFrames} at every index of the sources' common timeline. */
export async function extendSourcesToTrajectory(
  sources: readonly CompositionSource[],
): Promise<Trajectory> {
  if (sources.length === 0) return new Trajectory([new Frame()]);
  const frames: Frame[] = [];
  for (let index = 0; index < timelineLength(sources); index++) {
    frames.push(extendFrames(await sourceFramesAt(sources, index)));
  }
  return new Trajectory(frames);
}

const SOURCE_ID = "source_id";

function overlay(
  name: string,
  below: { block: Block; broadcast: boolean },
  top: { block: Block; broadcast: boolean },
): Block {
  if (name === "atoms" && below.broadcast !== top.broadcast) {
    // LAMMPS `write_data` keeps file order while DCD/XTC/TRR write in id
    // order: joining by row would put bonds on the wrong atoms.
    return below.broadcast
      ? Block.withTrajectory(below.block, top.block)
      : Block.withTrajectory(top.block, below.block);
  }
  return below.block.overlay(top.block);
}

function checkRows(
  source: CompositionSource,
  name: string,
  block: Block,
  below: Block,
): void {
  if (block.nRows === below.nRows) return;
  const what =
    name === "atoms"
      ? `contributes ${block.nRows} atoms but the composed system has ${below.nRows}; augment sources must share atom count`
      : `block '${name}' has ${block.nRows} rows but the composed block has ${below.nRows}; same-name augment blocks must align row-for-row`;
  throw new Error(
    `Source composition: source '${sourceLabel(source)}' ${what}. ${EXTEND_HINT}`,
  );
}

function sourcePlayableLength(source: CompositionSource): number {
  const known = source.trajectory.length;
  return typeof known === "number" ? known : source.trajectory.indexedLength;
}

function isBroadcastSource(source: CompositionSource): boolean {
  return sourcePlayableLength(source) <= 1;
}

function sourceLabel(source: CompositionSource): string {
  const label = source.label?.trim();
  return label && label.length > 0 ? label : source.id;
}

function timelineLength(sources: readonly CompositionSource[]): number {
  return sources.reduce(
    (max, source) => Math.max(max, source.trajectory.indexedLength),
    0,
  );
}

/** Each source's frame at `frameIndex`; unequal multi-frame lengths throw. */
export async function sourceFramesAt(
  sources: readonly CompositionSource[],
  frameIndex: number,
): Promise<Frame[]> {
  const maxLength = timelineLength(sources);
  return Promise.all(
    sources.map((source) => {
      const length = sourcePlayableLength(source);
      if (length <= 1) return source.trajectory.frame(0);
      if (length === maxLength) return source.trajectory.frame(frameIndex);
      throw new Error(
        `Source composition: source '${sourceLabel(source)}' has ${length} frames but the timeline has ${maxLength}; only length-1 broadcast sources or length-${maxLength} sources can be combined`,
      );
    }),
  );
}

function contributedNames(source: CompositionSource, frame: Frame): string[] {
  const declared = source.contributedBlocks;
  if (declared === undefined || declared.length === 0) return frame.keys();
  return declared.filter((name) => frame.has(name));
}

/**
 * A single source *is* the composed system. Without a contributed-block
 * filter the provider's own handle is returned — no per-frame clone of every
 * block, column and box. Downstream modifiers are copy-on-write (they
 * `set` into a fresh Frame before writing), so the cached provider
 * frame is never mutated; see `.agents/skills/molvis-data-flow/references/molrs-handles.md`.
 */
function projectSource(source: CompositionSource, frame: Frame): Frame {
  if (!source.contributedBlocks?.length) return frame;
  const result = new Frame();
  for (const name of contributedNames(source, frame)) {
    const block = frame.get(name);
    if (block.nRows > 0) result.set(name, block);
  }
  const box = frame.box;
  if (box !== undefined) result.box = box;
  copyMetadata(result, frame);
  return result;
}

function copyMetadata(target: Frame, source: Frame): void {
  for (const key of source.metaKeys()) {
    const value = source.getMeta(key);
    if (value !== undefined) target.setMeta(key, value);
  }
}
