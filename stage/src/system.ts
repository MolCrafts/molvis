import { type Box, Frame } from "@molcrafts/molvis-core/molrs";
import type { DatasetExploration } from "./analysis/exploration";
import type { EventEmitter, MolvisEventMap } from "./events";
import { aggregateFrameLabels, extendFrameLabels } from "./system/frame_labels";
import { Trajectory } from "./system/trajectory";
import { logger } from "./utils/logger";

/**
 * System class manages all data and structure-related operations.
 * Parallel to World (which handles rendering), System handles data.
 *
 * A dataset is always a `Trajectory` — a single frame is just a
 * one-element trajectory. There is no separate "set single frame" entry
 * point; callers assign `system.trajectory = new Trajectory([frame], [box])`.
 *
 * Frames in async-backed trajectories (streaming worker) cannot be read
 * synchronously. To keep the read API stable for renderers and modifiers,
 * `System` keeps a `_currentFrame` cache that mirrors the trajectory's
 * current index. Navigation methods (`seekFrame` / `nextFrame` / `prevFrame`)
 * are `async` and resolve once the new frame has been written to the
 * cache; the sync `frame` getter always returns the cache.
 */
export class System {
  private _trajectory: Trajectory;
  /**
   * The one empty scene this System hands out. Boot and every reset point at
   * this handle instead of allocating a fresh molrs `Frame` each time; it is
   * rebuilt only if something grew or overwrote it (`appendFrame`,
   * `updateCurrentFrame`). See `.agents/skills/molvis-data-flow/references/molrs-handles.md`.
   */
  private _emptyTrajectory: Trajectory;
  private _currentFrame: Frame;
  private _frameLabels: Map<string, Float64Array> | null = null;
  private _exploration: DatasetExploration | null = null;
  private events?: EventEmitter<MolvisEventMap>;
  /** Monotonic id of the latest seek or trajectory replacement. Both load
   *  paths discard stale results before changing the active scene. */
  private _loadCounter = 0;
  private _activeLoad: number | null = null;

  constructor(events?: EventEmitter<MolvisEventMap>) {
    this.events = events;
    this._emptyTrajectory = new Trajectory([new Frame()]);
    this._trajectory = this._emptyTrajectory;
    this._currentFrame = this._trajectory.currentFrame;
  }

  /**
   * Point System at its empty scene — a length-1 trajectory holding one empty
   * Frame. Boot and hard reset share this single door (via
   * `bootstrapEmptyPipeline`), and it reuses {@link _emptyTrajectory} unless
   * that handle has since been grown or written over.
   */
  public resetToEmpty(): void {
    if (!this.emptyTrajectoryIsPristine()) {
      this._emptyTrajectory = new Trajectory([new Frame()]);
    }
    this.trajectory = this._emptyTrajectory;
  }

  /**
   * True while {@link _emptyTrajectory} still holds exactly one empty Frame:
   * no atoms and no cell (a box drawn into the empty scene sets one).
   */
  private emptyTrajectoryIsPristine(): boolean {
    const candidate = this._emptyTrajectory;
    if (candidate.indexedLength !== 1 || candidate.isLazy) return false;
    const frame = candidate.currentFrame;
    const box = frame.box;
    if (box) {
      box.free();
      return false;
    }
    return (frame.has("atoms") ? frame.get("atoms").nRows : 0) === 0;
  }

  /**
   * Get the current Trajectory.
   */
  get trajectory(): Trajectory {
    return this._trajectory;
  }

  /**
   * Sync setter — only valid for trajectories whose frames can be
   * accessed synchronously (eager arrays, sync providers). Throws via
   * `Trajectory.currentFrame` if used with an async-only trajectory;
   * use `await system.setTrajectory(...)` instead.
   *
   * Rebuilds the per-frame label cache and invalidates any stale exploration
   * **before** `trajectory-change` fires, so listeners observe consistent
   * state. Lazy (provider-backed) trajectories skip aggregation to preserve
   * on-demand frame loading — their `frameLabels` stay null.
   */
  set trajectory(value: Trajectory) {
    const frame = value.indexedLength > 0 ? value.currentFrame : new Frame();
    const labels = value.isLazy ? null : aggregateFrameLabels(value);
    ++this._loadCounter;
    this._activeLoad = null;
    this._trajectory = value;
    this._currentFrame = frame;
    logger.debug(`[System] trajectory set: ${value.indexedLength} frame(s)`);
    this.setFrameLabels(labels);
    this.setExploration(null);
    this.events?.emit("trajectory-change", value);
    this.events?.emit("frame-change", this._trajectory.currentIndex);
  }

  /**
   * Async setter — used by the streaming worker runtime. Awaits the
   * resolution of frame 0 (or the trajectory's current index) and
   * commits trajectory and frame together before emitting events. While a
   * replacement loads, the previous complete scene stays readable. A newer
   * seek, replacement, or reset supersedes its result.
   *
   * Mirrors the sync setter's label/exploration bookkeeping: rebuilds the
   * per-frame label cache (skipped for lazy/provider-backed trajectories)
   * and invalidates any stale exploration before `trajectory-change` fires.
   */
  async setTrajectory(value: Trajectory): Promise<void> {
    const loadId = ++this._loadCounter;
    this._activeLoad = null;
    let frame: Frame;
    try {
      frame =
        value.indexedLength > 0
          ? await value.frame(value.currentIndex)
          : new Frame();
    } catch (error) {
      if (this._loadCounter !== loadId) return;
      throw error;
    }
    if (this._loadCounter !== loadId) return;
    const labels = value.isLazy ? null : aggregateFrameLabels(value);
    this._trajectory = value;
    this._currentFrame = frame;
    logger.debug(
      `[System] trajectory set: ${value.indexedLength} frame(s) (async)`,
    );
    this.setFrameLabels(labels);
    this.setExploration(null);
    this.events?.emit("trajectory-change", value);
    this.events?.emit("frame-change", this._trajectory.currentIndex);
  }

  /**
   * Per-frame numeric descriptors aggregated from `frame.meta` at load time,
   * or null for lazy trajectories / datasets without labels.
   */
  get frameLabels(): Map<string, Float64Array> | null {
    return this._frameLabels;
  }

  /**
   * The most recent dataset exploration (PCA + optional clustering), or null
   * when none has been computed for the current trajectory.
   */
  get exploration(): DatasetExploration | null {
    return this._exploration;
  }

  /** Replace the frame-label cache. Identity-guarded; emits on change. */
  public setFrameLabels(next: Map<string, Float64Array> | null): void {
    if (this._frameLabels === next) return;
    this._frameLabels = next;
    this.events?.emit("frame-labels-change", next);
  }

  /** Replace the current exploration. Identity-guarded; emits on change. */
  public setExploration(next: DatasetExploration | null): void {
    if (this._exploration === next) return;
    this._exploration = next;
    this.events?.emit("exploration-change", next);
  }

  /**
   * Get the current Frame. Reads from the cache populated by the
   * trajectory setter / seek methods — sync for all consumers.
   */
  get frame(): Frame {
    return this._currentFrame;
  }

  /**
   * Get the current Box (from the active trajectory).
   */
  get box(): Box | undefined {
    return this._trajectory.currentBox;
  }

  /**
   * Update the currently active frame content in-place without
   * reconstructing the trajectory. Used by pipeline-driven visual updates
   * (modifiers) where topology stays fixed. Falls back to replacing the
   * trajectory when the index is out of range (empty trajectory).
   */
  public updateCurrentFrame(frame: Frame, box?: Box): void {
    const currentIndex = this._trajectory.currentIndex;
    if (this._trajectory.replaceFrame(currentIndex, frame, box)) {
      this._currentFrame = frame;
      this.events?.emit("frame-change", currentIndex);
    } else {
      this.trajectory = new Trajectory([frame], [box]);
    }
  }

  /**
   * Append one frame to the end of the live trajectory and return its index.
   *
   * The streaming ingress. Deliberately *not* the `trajectory` setter:
   *
   * - it does not rebuild the label cache from scratch (an O(N) walk per frame
   *   would make a live run O(N²)) — labels grow by one slot instead, see
   *   {@link extendFrameLabels};
   * - it does not touch `currentIndex`, so a user parked on frame 40 stays
   *   there while frames keep arriving. Following the tail is the caller's
   *   choice, expressed as a `seekFrame`;
   * - it does not reset `_currentFrame`, so the rendered frame is unchanged
   *   until someone navigates.
   *
   * Any exploration (PCA over the dataset) is dropped: it no longer covers
   * every frame. The set is identity-guarded, so after the first append this
   * costs nothing.
   *
   * The trajectory object is shared with the primary `DataSource`, so
   * this grows the pipeline's source too — appending to a trajectory the
   * pipeline does not own would leave the two out of sync, which is why the
   * RPC layer installs a `FileDataSource` first.
   */
  public appendFrame(frame: Frame, box?: Box): number {
    this._trajectory.addFrame(frame, box);
    this.setFrameLabels(extendFrameLabels(this._frameLabels, frame));
    this.setExploration(null);
    this.events?.emit("trajectory-change", this._trajectory);
    return this._trajectory.indexedLength - 1;
  }

  // -------------------------------------------------------------------------
  //  Navigation — all async to support streaming trajectories. Sync trajectories
  //  resolve immediately so cost is essentially zero.
  // -------------------------------------------------------------------------

  public async nextFrame(): Promise<boolean> {
    return this._navigateTo(this._trajectory.currentIndex + 1);
  }

  public async prevFrame(): Promise<boolean> {
    return this._navigateTo(this._trajectory.currentIndex - 1);
  }

  public async seekFrame(index: number): Promise<boolean> {
    return this._navigateTo(index);
  }

  private async _navigateTo(rawIndex: number): Promise<boolean> {
    const length = this._trajectory.indexedLength;
    if (length === 0) return false;
    const index = Math.max(0, Math.min(rawIndex, length - 1));
    if (index === this._trajectory.currentIndex && this._activeLoad === null) {
      return false;
    }

    const loadId = ++this._loadCounter;
    this._activeLoad = loadId;
    this.events?.emit("frame-load-start", {
      frameId: index,
      requestId: loadId,
    });

    let frame: Frame;
    try {
      frame = await this._trajectory.frame(index);
    } catch (err) {
      this.events?.emit("frame-load-end", {
        frameId: index,
        requestId: loadId,
        success: false,
      });
      // A newer seek superseded this load: the streaming provider cancels the
      // in-flight worker request (latest-wins), so the await rejects. That is
      // expected — swallow it and let the newer seek own the outcome. Only a
      // failure of the *current* active load is a real error worth surfacing.
      if (this._activeLoad !== loadId) {
        return false;
      }
      this._activeLoad = null;
      throw err;
    }

    if (this._activeLoad !== loadId) {
      // Superseded by a newer seek — the trajectory's LRU still owns
      // this Frame; we just ignore it.
      this.events?.emit("frame-load-end", {
        frameId: index,
        requestId: loadId,
        success: false,
      });
      return false;
    }

    this._trajectory.seek(index);
    this._currentFrame = frame;
    this._activeLoad = null;
    this.events?.emit("frame-change", index);
    this.events?.emit("frame-load-end", {
      frameId: index,
      requestId: loadId,
      success: true,
    });

    // Warm playhead neighbors so continuous play hits the LRU. Forward
    // neighbor first (playback direction), then reverse for scrub.
    this._trajectory.prefetch([index + 1, index - 1]);

    return true;
  }
}
