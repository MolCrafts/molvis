import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { SelectionMask } from "../pipeline/types";
import { type ColumnDType, DType } from "../utils/dtype";
import { yieldToUi } from "../utils/yield_ui";

/**
 * Which frames of a trajectory an analysis should visit.
 *
 * Both bounds are frame indices and both are inclusive; `stride` of `n` keeps
 * every n-th frame from `start`. Omitted fields mean the whole trajectory,
 * stride 1. Out-of-range bounds are clamped rather than rejected — see
 * {@link expandFrameRange}.
 */
export interface FrameRange {
  start?: number;
  endInclusive?: number;
  stride?: number;
}

export type AnalysisAtomSelection =
  | { kind: "all" }
  | { kind: "indices"; indices: readonly number[] }
  | { kind: "mask"; mask: SelectionMask };

export type AtomTrackingMode = "all" | "id-column" | "row-index";
export type AtomTrackingKey = string | number | bigint;

export interface TrackedAtomSelection {
  mode: AtomTrackingMode;
  referenceFrameIndex: number;
  referenceAtomCount: number;
  indices: number[];
  idColumn?: string;
  idDtype?: ColumnDType;
  keys?: AtomTrackingKey[];
  /** A selected ID repeated in the reference. No frame can resolve this selection. */
  ambiguousKey?: AtomTrackingKey;
  warnings: string[];
}

export interface ResolvedTrackedAtoms {
  ok: boolean;
  atomCount: number;
  indices: number[];
  missing: AtomTrackingKey[];
  /** First selected ID found on more than one row. */
  ambiguousKey?: AtomTrackingKey;
}

export interface AnalysisFrameFailure {
  frameIndex: number;
  error: Error;
}

/** One beat per frame an analysis finished with, successful or failed. */
export interface AnalysisProgress {
  /** Frames attempted so far, counting this one. */
  completed: number;
  /** Frames in the resolved {@link FrameRange}. */
  total: number;
  /**
   * Original source index of the frame just finished, including for worker
   * jobs that hold only a sparse set of snapshots.
   */
  frameIndex: number;
}

/** How to run a multi-frame analysis: which frames, and how to report/stop. */
export interface AnalysisRunOptions {
  /** Frames to visit. Defaults to every frame, stride 1. */
  frameRange?: FrameRange;
  /**
   * Frame whose atoms define the tracked selection. Defaults to the first
   * visited frame. `computeRdfTrajectory` (`./trajectory_analyses`) reads it
   * too, so its second atom group is followed from the same reference frame as
   * the first.
   *
   * It only says where the selection is *resolved*: the frame is read but not
   * itself visited unless the range happens to include it, and it is not any
   * analysis's own origin — a mean-squared-displacement (MSD) run still
   * measures displacements from the first frame it actually feeds.
   */
  referenceFrameIndex?: number;
  /**
   * Cooperative stop. Checked at each frame boundary; once aborted the analysis
   * throws {@link AnalysisAbortError} instead of returning a partial result, so
   * the caller decides what a cancel means.
   */
  abortSignal?: AbortSignal;
  /** Called after each frame, successful or not. */
  onProgress?: (progress: AnalysisProgress) => void;
  /**
   * Called for a frame that failed on its own. Per-frame failures are collected
   * and reported, not thrown: one bad frame does not lose the whole run.
   */
  onFrameError?: (failure: AnalysisFrameFailure) => void;
  /**
   * What to do when a tracked atom is missing or ambiguous — record a
   * failure for that frame and move on (`"skip-frame"`, the default), or end
   * the whole run.
   *
   * `"throw"` really does end it: {@link runTrajectoryFrames} rejects with that
   * frame's error at the first frame it cannot resolve, so later frames are
   * never visited and no partial result comes back — the frames already walked
   * are lost with it. Choose it when a hole in the tracked set makes the answer
   * wrong rather than merely thinner.
   *
   * Judged only for the runner's own
   * {@link TrajectoryFrameRunOptions.selection}. An analysis that tracks a
   * second group itself — `computeRdfTrajectory`'s group B
   * (`./trajectory_analyses`) — raises from inside its per-frame callback,
   * which is that frame's own failure whatever this switch says. The RDF
   * (radial distribution function) and MSD helpers forward whatever the caller
   * passed and pin nothing.
   */
  missingTrackedAtoms?: "skip-frame" | "throw";
}

/**
 * The trajectory surface a multi-frame analysis needs: how many frames there
 * are, and the frame at an index.
 *
 * Structural on purpose. The concrete stage `Trajectory` (`../system/trajectory`)
 * satisfies it, and so does a worker-side source rebuilt from plain frame
 * snapshots — an analysis kernel never needs the rest of the stage `System`
 * graph to run. Nothing in this module imports either of them: its only runtime
 * dependencies are `../utils/dtype` and `../utils/yield_ui`.
 */
export interface AnalysisTrajectorySource {
  /**
   * Known final N, or `null` while a file index is still growing.
   * Omit `indexComplete` / `indexedLength` and a numeric `length` is
   * treated as a complete snapshot (fakes, SnapshotTrajectory).
   */
  readonly length: number | null;
  readonly indexedLength?: number;
  readonly indexComplete?: boolean;
  /** Map a local read index to its original frame number for results and callbacks. */
  sourceIndex?(index: number): number;
  /**
   * The frame at `index`. Async because a real trajectory may still have to
   * decode or fetch it.
   *
   * The frame stays owned by the source — read it, never free it. (molrs frames
   * are handles into WebAssembly memory; freeing one the source still holds
   * would corrupt every later read of it.)
   */
  frame(index: number): Promise<Frame>;
}

export interface TrajectoryFrameContext {
  frame: Frame;
  frameIndex: number;
  ordinal: number;
  total: number;
  trackedSelection?: TrackedAtomSelection;
  atomIndices?: number[];
}

/** One walk over a frame range: where the frames come from, and how to walk. */
export interface TrajectoryFrameRunOptions {
  /**
   * Where the frames come from — any {@link AnalysisTrajectorySource}, not the
   * concrete stage `Trajectory`. The live trajectory satisfies that surface
   * structurally, and so does a worker-side source rebuilt from plain frame
   * snapshots (`./job_runner`), which is what lets one runner serve both the
   * main thread and the compute worker.
   */
  trajectory: AnalysisTrajectorySource;
  /** Atoms to follow across the range. Defaults to every atom. */
  selection?: AnalysisAtomSelection;
  /** Range, reference frame, progress, cancellation, failure policy. */
  run?: AnalysisRunOptions;
}

export interface TrajectoryFrameRunResult<T> {
  frameIndices: number[];
  results: Array<{ frameIndex: number; value: T }>;
  failures: AnalysisFrameFailure[];
  trackedSelection?: TrackedAtomSelection;
}

/**
 * Something that consumes frames one at a time and answers once at the end —
 * an MSD accumulator, a molrs binding with a `feed`/`compute` pair.
 *
 * Structural, like {@link AnalysisTrajectorySource}: a type that already has
 * these two methods satisfies it with no adapter (`MsdAnalyzer` in `./msd`
 * does), which is why nothing here imports a concrete sink.
 *
 * The sink is **the caller's**: the caller constructs it and the caller
 * releases it. {@link runTrajectoryAccumulate} only ever calls these two
 * methods, never `dispose` / `free` / `close` / `reset`, because releasing a
 * handle holder it did not build would free molrs (Rust/WebAssembly) memory out
 * from under its owner.
 */
export interface TrajectoryAccumulateSink<T> {
  /** A gap invalidates the series. Report the first failed frame before computing. */
  readonly requiresCompleteSeries?: boolean;
  /**
   * Take one frame.
   *
   * `atomIndices` is absent when the whole frame is selected — the sink then
   * feeds the frame straight through instead of building a sub-frame — and is
   * otherwise the tracked atoms' rows **in this frame**, already resolved.
   */
  feed(frame: Frame, atomIndices?: readonly number[]): void;
  /** What the fed frames add up to. Read once, at the end of a run. */
  result(): T;
}

/**
 * What {@link runTrajectoryAccumulate} answers: the sink's result, plus which
 * frames reached it.
 */
export interface TrajectoryAccumulateRunResult<T> {
  /** Whatever {@link TrajectoryAccumulateSink.result} answered. */
  value: T;
  /**
   * Frames actually fed, in visit order. Whether that is enough to mean
   * anything is the caller's judgment: MSD needs two, another sink may need one.
   */
  fedFrameIndices: number[];
  /** Frames the range planned, fed or failed. */
  frameIndices: number[];
  /** Frames that failed on their own; the walk went on past each of them. */
  failures: AnalysisFrameFailure[];
  /** How the atoms were followed; absent only when the range was empty. */
  trackedSelection?: TrackedAtomSelection;
}

/**
 * Thrown by a multi-frame analysis when {@link AnalysisRunOptions.abortSignal}
 * was aborted — the marker a caller catches to report "cancelled" rather than
 * "failed".
 */
export class AnalysisAbortError extends Error {
  constructor() {
    super("Analysis run was aborted");
    this.name = "AnalysisAbortError";
  }
}

/**
 * Raised when the analysis catalog — the list of analyses molrs (the
 * Rust/WebAssembly molecular core) exposes, wrapped by `./registry` — describes
 * something this build cannot drive: an input shape no dispatcher implements, a
 * requirement no trajectory can satisfy, or a result handle that did not arrive
 * in a shape `./result_marshal` can serialize. Carries the analysis id so the
 * caller can name the entry.
 *
 * Lives here, beside {@link AnalysisAbortError}, rather than with the
 * main-thread dispatcher, so that a module which runs wherever an analysis runs
 * — `./result_marshal` today — can raise it without importing main-thread
 * orchestration. `./dispatch` re-exports it under its original name, so its
 * public import path is unchanged.
 */
export class AnalysisUnsupportedError extends Error {
  constructor(
    readonly analysisId: string,
    reason: string,
  ) {
    super(`${analysisId} cannot run: ${reason}`);
    this.name = "AnalysisUnsupportedError";
  }
}

/**
 * The canonical stable atom identifier, per molrs `store::keys::ID`.
 *
 * Format-native spellings are renamed at the reader boundary, so a frame never
 * carries `atom_id` / `atomid`; probing for them would only mask a real gap.
 */
const STABLE_ATOM_ID_COLUMNS = ["id"];

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/**
 * How many frames a whole-trajectory or ranged walk may visit.
 * Unscoped walks require a complete index; explicit ranges use the
 * playable window (`indexedLength ?? length`).
 */
export function resolveVisitLength(
  source: AnalysisTrajectorySource,
  frameRange?: FrameRange,
): number {
  const complete = source.indexComplete ?? source.length !== null;
  const indexed = source.indexedLength ?? source.length ?? 0;
  const explicit =
    frameRange?.start !== undefined || frameRange?.endInclusive !== undefined;
  if (!explicit) {
    if (!complete || source.length === null) {
      throw new Error(
        "whole-trajectory analysis requires a complete index (or an explicit frame range)",
      );
    }
    return source.length;
  }
  return indexed;
}

export function expandFrameRange(
  trajectoryLength: number,
  range: FrameRange = {},
): number[] {
  if (trajectoryLength <= 0) return [];
  const last = trajectoryLength - 1;
  const start = clampInt(range.start ?? 0, 0, last);
  const end = clampInt(range.endInclusive ?? last, 0, last);
  const stride = Math.max(1, Math.trunc(range.stride ?? 1));
  if (start > end) return [];

  const out: number[] = [];
  for (let i = start; i <= end; i += stride) out.push(i);
  return out;
}

function getAtomCount(frame: Frame): number {
  return frame.has("atoms") ? frame.get("atoms").nRows : 0;
}

function selectionToIndices(
  frame: Frame,
  selection: AnalysisAtomSelection | undefined,
): number[] {
  const atomCount = getAtomCount(frame);
  if (!selection || selection.kind === "all") {
    return Array.from({ length: atomCount }, (_, i) => i);
  }
  if (selection.kind === "mask") return selection.mask.getIndices();
  return Array.from(new Set(selection.indices)).filter(
    (idx) => Number.isInteger(idx) && idx >= 0 && idx < atomCount,
  );
}

function readAtomKeys(
  frame: Frame,
  column: string,
): { dtype: ColumnDType; values: BigUint64Array } | null {
  if (!frame.has("atoms")) return null;
  const atoms = frame.get("atoms");
  if (!atoms.has(column)) return null;
  const dtype = atoms.dtype(column) as ColumnDType;

  // Only ever called with STABLE_ATOM_ID_COLUMNS ("id"), which molrs pins
  // to domain uint / u64 — U64-or-absent is exhaustive.
  if (dtype === DType.Uint) {
    const values = atoms.copy(column) as BigUint64Array;
    return values ? { dtype, values } : null;
  }
  return null;
}

/** Scan every row, but index only selected keys. Map preserves bigint identity. */
function indexTrackedKeys(
  values: BigUint64Array,
  keys: readonly AtomTrackingKey[],
) {
  const rows = new Map<AtomTrackingKey, number | undefined>();
  for (const key of keys) rows.set(key, undefined);
  let ambiguousKey: AtomTrackingKey | undefined;
  for (let row = 0; row < values.length; row++) {
    const key = values[row];
    if (!rows.has(key)) continue;
    if (rows.get(key) !== undefined) ambiguousKey ??= key;
    else rows.set(key, row);
  }
  return { rows, ambiguousKey };
}

function pickStableIdColumn(frame: Frame, indices: readonly number[]) {
  for (const column of STABLE_ATOM_ID_COLUMNS) {
    const data = readAtomKeys(frame, column);
    if (!data) continue;
    const keys = indices.map((idx) => data.values[idx]);
    if (keys.some((key) => key === undefined || key === null)) continue;
    // An ambiguous reference cannot be repaired by switching to row order,
    // even when the requested range excludes the reference itself.
    const { ambiguousKey } = indexTrackedKeys(data.values, keys);
    return { column, dtype: data.dtype, keys, ambiguousKey };
  }
  return null;
}

export function resolveTrackedAtomSelection(
  frame: Frame,
  selection: AnalysisAtomSelection | undefined,
  referenceFrameIndex = 0,
): TrackedAtomSelection {
  const atomCount = getAtomCount(frame);
  const indices = selectionToIndices(frame, selection);
  const warnings: string[] = [];

  if (!selection || selection.kind === "all") {
    return {
      mode: "all",
      referenceFrameIndex,
      referenceAtomCount: atomCount,
      indices,
      warnings,
    };
  }

  const stable = pickStableIdColumn(frame, indices);
  if (stable) {
    if (stable.ambiguousKey !== undefined) {
      warnings.push(
        `Ambiguous atom ID ${stable.ambiguousKey} in reference frame ${referenceFrameIndex}`,
      );
    }
    return {
      mode: "id-column",
      referenceFrameIndex,
      referenceAtomCount: atomCount,
      indices,
      idColumn: stable.column,
      idDtype: stable.dtype,
      keys: stable.keys,
      ambiguousKey: stable.ambiguousKey,
      warnings,
    };
  }

  warnings.push(
    "No stable atom id column found; tracking selected atoms by first-frame row index.",
  );
  return {
    mode: "row-index",
    referenceFrameIndex,
    referenceAtomCount: atomCount,
    indices,
    warnings,
  };
}

export function resolveTrackedAtomIndices(
  frame: Frame,
  tracked: TrackedAtomSelection,
): ResolvedTrackedAtoms {
  const atomCount = getAtomCount(frame);
  if (tracked.mode === "all") {
    return {
      ok: true,
      atomCount,
      indices: Array.from({ length: atomCount }, (_, i) => i),
      missing: [],
    };
  }

  if (tracked.mode === "row-index") {
    const missing = tracked.indices.filter((idx) => idx >= atomCount);
    const countChanged = atomCount !== tracked.referenceAtomCount;
    return {
      ok: missing.length === 0 && !countChanged,
      atomCount,
      indices: countChanged
        ? []
        : tracked.indices.filter((idx) => idx < atomCount),
      missing: countChanged ? tracked.indices : missing,
    };
  }

  if (!tracked.idColumn || !tracked.keys) {
    return {
      ok: false,
      atomCount,
      indices: [],
      missing: tracked.indices,
    };
  }

  if (tracked.ambiguousKey !== undefined) {
    return {
      ok: false,
      atomCount,
      indices: [],
      missing: [],
      ambiguousKey: tracked.ambiguousKey,
    };
  }

  const data = readAtomKeys(frame, tracked.idColumn);
  if (!data) {
    return {
      ok: false,
      atomCount,
      indices: [],
      missing: tracked.keys,
    };
  }

  const { rows, ambiguousKey } = indexTrackedKeys(data.values, tracked.keys);
  const indices: number[] = [];
  const missing: AtomTrackingKey[] = [];
  for (const key of tracked.keys) {
    const row = rows.get(key);
    if (row === undefined) missing.push(key);
    else if (ambiguousKey === undefined) indices.push(row);
  }
  return {
    ok: missing.length === 0 && ambiguousKey === undefined,
    atomCount,
    indices,
    missing,
    ambiguousKey,
  };
}

export function trackingError(
  tracked: TrackedAtomSelection,
  resolved: ResolvedTrackedAtoms,
  frameIndex: number,
  group?: string,
): Error {
  if (resolved.ambiguousKey !== undefined) {
    const prefix = group ? `${group}: ` : "";
    const reason = `${prefix}Ambiguous atom ID ${resolved.ambiguousKey}`;
    if (tracked.ambiguousKey === undefined) {
      return new Error(`${reason} in frame ${frameIndex}`);
    }
    const reference = `${reason} in reference frame ${tracked.referenceFrameIndex}`;
    return new Error(
      frameIndex === tracked.referenceFrameIndex
        ? reference
        : `${reference} prevents tracking in frame ${frameIndex}`,
    );
  }
  if (group)
    return new Error(
      `${group} tracked atoms are missing in frame ${frameIndex}`,
    );
  return new Error(
    `Tracked atom selection is not valid for frame ${frameIndex}`,
  );
}

function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/** A frame ready to visit, or why it is not. */
type FramePreparation =
  | { kind: "ready"; frame: Frame; atomIndices: number[] }
  | { kind: "unreadable"; error: Error }
  | { kind: "missing-tracked-atoms"; error: Error };

/**
 * Read the frame at `frameIndex` and locate the tracked atoms in it.
 *
 * Reports failure as a value rather than by throwing, so the caller can tell a
 * frame that failed on its own from a tracked selection that invalidates the
 * whole run — the second verdict has to leave the frame loop, and a `catch`
 * around it would demote it to one more per-frame failure.
 */
async function prepareFrame(
  trajectory: AnalysisTrajectorySource,
  frameIndex: number,
  tracked: TrackedAtomSelection,
): Promise<FramePreparation> {
  let frame: Frame;
  try {
    frame = await trajectory.frame(frameIndex);
  } catch (error) {
    return { kind: "unreadable", error: asError(error) };
  }
  const resolved = resolveTrackedAtomIndices(frame, tracked);
  if (!resolved.ok) {
    return {
      kind: "missing-tracked-atoms",
      error: trackingError(
        tracked,
        resolved,
        trajectory.sourceIndex?.(frameIndex) ?? frameIndex,
      ),
    };
  }
  return { kind: "ready", frame, atomIndices: resolved.indices };
}

/**
 * Walk a frame range, calling `visit` once per frame with that frame's tracked
 * atom rows.
 *
 * The one frame loop the analyses share. The selection is resolved once on the
 * reference frame and re-located in every frame, so a reordering dump still
 * visits the same atoms; a frame that fails on its own — unreadable, or missing
 * tracked atoms under the default `"skip-frame"` — becomes an entry in
 * `failures` and the walk goes on. Progress beats once per planned frame,
 * failures included. Snapshot sources supply the original frame numbers.
 *
 * @param options frame source, atom selection, and the run knobs
 * @param visit what to compute for one frame; its return value lands in
 *   `results` alongside the frame index
 * @returns the planned frames, the per-frame values, the failures, and how the
 *   atoms were tracked
 * @throws AnalysisAbortError at the next frame boundary after
 *   {@link AnalysisRunOptions.abortSignal} was aborted
 * @throws Error when a frame cannot locate the tracked atoms and
 *   {@link AnalysisRunOptions.missingTrackedAtoms} is `"throw"` — that verdict
 *   is about the run, so it ends the walk instead of joining `failures`
 */
export async function runTrajectoryFrames<T>(
  options: TrajectoryFrameRunOptions,
  visit: (context: TrajectoryFrameContext) => T | Promise<T>,
): Promise<TrajectoryFrameRunResult<T>> {
  const { trajectory } = options;
  const localIndices = expandFrameRange(
    resolveVisitLength(trajectory, options.run?.frameRange),
    options.run?.frameRange,
  );
  const frameIndices = trajectory.sourceIndex
    ? localIndices.map(trajectory.sourceIndex, trajectory)
    : localIndices;
  const results: Array<{ frameIndex: number; value: T }> = [];
  const failures: AnalysisFrameFailure[] = [];
  if (frameIndices.length === 0) {
    return { frameIndices, results, failures };
  }

  const referenceFrameIndex =
    options.run?.referenceFrameIndex ?? localIndices[0];
  const referenceFrame = await trajectory.frame(referenceFrameIndex);
  const trackedSelection = resolveTrackedAtomSelection(
    referenceFrame,
    options.selection,
    trajectory.sourceIndex?.(referenceFrameIndex) ?? referenceFrameIndex,
  );

  const fail = (frameIndex: number, error: Error) => {
    const failure = { frameIndex, error };
    failures.push(failure);
    options.run?.onFrameError?.(failure);
  };

  for (let ordinal = 0; ordinal < frameIndices.length; ordinal++) {
    if (options.run?.abortSignal?.aborted) throw new AnalysisAbortError();
    const frameIndex = frameIndices[ordinal];
    const prepared = await prepareFrame(
      trajectory,
      localIndices[ordinal],
      trackedSelection,
    );
    // Decided *before* the try below, on purpose: "throw" is a verdict on the
    // whole run, and inside the try the catch would record it as this frame's
    // own failure — which is how the switch came to mean nothing at all.
    if (
      prepared.kind === "missing-tracked-atoms" &&
      options.run?.missingTrackedAtoms === "throw"
    ) {
      throw prepared.error;
    }
    try {
      if (prepared.kind === "ready") {
        // Yield before heavy per-frame work so the compute UI stays responsive.
        await yieldToUi();
        const value = await visit({
          frame: prepared.frame,
          frameIndex,
          ordinal,
          total: frameIndices.length,
          trackedSelection,
          atomIndices: prepared.atomIndices,
        });
        results.push({ frameIndex, value });
      } else {
        fail(frameIndex, prepared.error);
      }
    } catch (error) {
      fail(frameIndex, asError(error));
    } finally {
      options.run?.onProgress?.({
        completed: ordinal + 1,
        total: frameIndices.length,
        frameIndex,
      });
    }
  }

  return { frameIndices, results, failures, trackedSelection };
}

/**
 * Feed a frame range into `sink` and read its result once, at the end.
 *
 * The frame walking — range, atom tracking, per-frame failures, progress beats,
 * cancellation — is {@link runTrajectoryFrames}'s, so an accumulating analysis
 * and a per-frame one visit frames the same way and there is no second loop to
 * keep in sync. What this adds is the feed rule: a whole-frame selection feeds
 * the raw frame with no atom indices, and a subset feeds the rows the tracked
 * atoms occupy *in that frame*, so a sink that builds a sub-frame builds the
 * right one after a reordering dump.
 *
 * The sink is the caller's to construct and to release: nothing here disposes
 * it, not even when the run is cancelled. A frame the sink rejects is recorded
 * as that frame's failure and the run goes on, so `fedFrameIndices` can be
 * shorter than `frameIndices`.
 *
 * @param options frame source, atom selection, and the run knobs
 * @param sink what the frames are fed to
 * @returns the sink's result plus which frames reached it
 * @throws Error for the first failed frame if the sink requires a complete
 *   series. The walk finishes but the sink never computes a partial series.
 * @throws AnalysisAbortError when the run was cancelled — `sink.result()` is
 *   then never read, and the sink keeps whatever it had accumulated
 * @throws Error when a frame cannot locate the tracked atoms and
 *   {@link AnalysisRunOptions.missingTrackedAtoms} is `"throw"`; same exit as a
 *   cancel — the walk stops there, `sink.result()` is never read, and the
 *   already-fed frames are lost with the rejected promise
 * @example
 * ```ts
 * const analyzer = new MsdAnalyzer();
 * try {
 *   const run = await runTrajectoryAccumulate({ trajectory }, analyzer);
 *   return run.fedFrameIndices.length < 2 ? null : run.value;
 * } finally {
 *   analyzer.dispose();
 * }
 * ```
 */
export async function runTrajectoryAccumulate<T>(
  options: TrajectoryFrameRunOptions,
  sink: TrajectoryAccumulateSink<T>,
): Promise<TrajectoryAccumulateRunResult<T>> {
  const run = await runTrajectoryFrames<void>(
    options,
    ({ frame, trackedSelection, atomIndices }) => {
      sink.feed(
        frame,
        trackedSelection?.mode === "all" ? undefined : atomIndices,
      );
    },
  );
  if (sink.requiresCompleteSeries && run.failures.length > 0) {
    throw run.failures[0].error;
  }
  return {
    value: sink.result(),
    // A visit that returned is a frame the sink took; the failures are the rest.
    fedFrameIndices: run.results.map((item) => item.frameIndex),
    frameIndices: run.frameIndices,
    failures: run.failures,
    trackedSelection: run.trackedSelection,
  };
}
