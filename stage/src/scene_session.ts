import type { Box, Frame } from "@molcrafts/molvis-core/molrs";
import type { Artist } from "./artist";
import type { CommandManager } from "./commands/manager";
import { SelectModifier } from "./modifiers/SelectModifier";
import type { ModifierPipeline } from "./pipeline";
import { applyAutoAttach, attachSimulationCell } from "./pipeline/auto_attach";
import {
  DataSource,
  type DataSourceOptions,
  FileDataSource,
  MemoryDataSource,
} from "./pipeline/data_source";
import {
  bootstrapEmptyPipeline,
  ensurePrimaryDataSource,
  primaryDataSource,
} from "./pipeline/empty_scene";
import type { PipelineLayout } from "./pipeline/layout";
import { type Modifier, ModifierCapability } from "./pipeline/modifier";
import {
  type PipelineEdit,
  PipelineEditCommand,
} from "./pipeline/pipeline_edit";
import type { FrameChangeKind } from "./pipeline/types";
import type { SceneIndex } from "./scene_index";
import { materializeFrameFromScene } from "./scene_sync";
import type { SelectionManager } from "./selection_manager";
import type { System } from "./system";
import { Trajectory } from "./system/trajectory";

/**
 * Host surface needed by {@link SceneSession} to orchestrate scene loads
 * without owning the full {@link MolvisApp} façade.
 */
export interface SceneSessionHost {
  readonly artist: Artist;
  readonly commandManager: CommandManager;
  readonly pipeline: ModifierPipeline;
  readonly system: System;
  isRunning(): boolean;
  setFrameIndex(index: number): void;
  clearLastRenderedFrame(): void;
  renderActiveTrajectoryFrame(forceFull: boolean): Promise<void>;
  applyPipeline(opts: {
    fullRebuild?: boolean;
    changeKind?: FrameChangeKind;
    preserveLiveSelection?: boolean;
  }): Promise<Frame | null>;
  /** Working tree (edit pool) that {@link SceneSession.commitScene} lands. */
  readonly sceneIndex: SceneIndex;
  readonly selectionManager: SelectionManager;
  /** The scene cell is committed: later discards keep it. */
  commitSceneBox(): void;
  /** The producer behind the canvas selection, if a region is active. */
  activeSelection(): Modifier | undefined;
}

/** `ids` through `rows`, dropping the vanished; `ids` itself if none moved. */
function remapIds(
  ids: readonly number[],
  rows: ReadonlyMap<number, number>,
): readonly number[] {
  return ids.every((id) => rows.get(id) === id)
    ? ids
    : ids.map((id) => rows.get(id)).filter((row) => row !== undefined);
}

/**
 * Scene / data-source orchestration extracted from {@link MolvisApp}.
 * Public app methods remain thin delegates for API stability.
 */
export class SceneSession {
  /** Replacements and resets invalidate continuations of the previous scene. */
  private revision = 0;
  constructor(private readonly host: SceneSessionHost) {}

  /**
   * Boot / hard-reset path: empty pipeline, standalone empty system
   * trajectory. User adds a Source via Open / Stream.
   */
  bootstrapEmptyPrimary(): void {
    ++this.revision;
    bootstrapEmptyPipeline(this.host.system, this.host.pipeline);
    this.host.setFrameIndex(this.host.system.trajectory.currentIndex);
    this.host.clearLastRenderedFrame();
  }

  /**
   * Commit the working tree (SceneIndex edit pool) into molrs HEAD
   * ({@link System.frame} + pipeline primary DataSource). Like `git commit`.
   *
   * Writes the built frame into System HEAD + the pipeline primary DataSource
   * (creates a memory primary when the pipeline is still empty), rebinds meta
   * so hover / pick keep resolving atom info, ends the undo history,
   * auto-attaches Draw modifiers when structure appears for the first time,
   * and rebuilds the GPU scene.
   */
  async commitScene(
    options: { preserveLiveSelection?: boolean } = {},
  ): Promise<void> {
    // HEAD holds the scene's cell (`SetSceneBoxCommand`: draw_box, a placed
    // frame's box); the committed frame inherits it from `sourceFrame`.
    const sourceFrame = this.host.system.frame;
    if (!sourceFrame) return;
    const built = materializeFrameFromScene(this.host.sceneIndex, {
      sourceFrame,
    });
    const saved = built.frame;

    // Remap live canvas selection through dense re-index before dropping
    // the edit pool — sparse edit ids become 0..N-1 rows. The original array
    // comes back when no id moved or vanished.
    const { atomIdToFrameIndex, bondIdToFrameIndex } = built;
    const sm = this.host.selectionManager;
    const prevAtoms = [...sm.getSelectedAtomIds()];
    const prevBonds = [...sm.getSelectedBondIds()];
    const atoms = remapIds(prevAtoms, atomIdToFrameIndex);
    const bonds = remapIds(prevBonds, bondIdToFrameIndex);
    if (atoms !== prevAtoms || bonds !== prevBonds) {
      sm.apply({ type: "replace", atoms, bonds });
    }

    // The live highlight includes implicit bonds and the result of the
    // region's operation: the region's own operands are remapped apart.
    const active = this.host.activeSelection();
    if (
      active instanceof SelectModifier &&
      Array.isArray(active.selectionSource)
    ) {
      const { mode, selectionSource, selectedBondIds } = active;
      const source = remapIds(selectionSource, atomIdToFrameIndex);
      const explicit = remapIds(selectedBondIds, bondIdToFrameIndex);
      if (source !== selectionSource || explicit !== selectedBondIds) {
        active.setManualSelection(source, explicit, mode);
      }
    }

    this.host.system.updateCurrentFrame(saved);
    this.host.commitSceneBox();

    let primary = primaryDataSource(this.host.pipeline);
    // Sketch/edit on an empty pipeline: install a memory primary so commit
    // has a composition head (user-facing name stays "Memory Source").
    if (!primary) {
      const atomCount = saved.has("atoms") ? saved.get("atoms").nRows : 0;
      if (atomCount > 0) {
        const ds = new MemoryDataSource(saved, {
          sourceType: "backend",
          filename: "Scene",
        });
        this.host.pipeline.addSource(ds);
        this.host.system.trajectory = ds.trajectory;
        primary = ds;
      }
    }
    // When System already shares the primary DS trajectory,
    // updateCurrentFrame already mutated that trajectory.
    // Only rewrite a *separate* memory primary (e.g. after load swap).
    if (
      primary &&
      primary.trajectory !== this.host.system.trajectory &&
      primary instanceof MemoryDataSource &&
      primary.frameCount === 1
    ) {
      primary.trajectory.replaceFrame(0, saved);
    }

    // Point meta at the committed frame and drop the edit overlay so
    // hover/pick resolve through the dense HEAD layout (0..N-1). Without
    // this, edit-pool IDs and GPU thin-instance indices can drift after
    // the next pipeline rebuild and atom info goes blank.
    this.host.sceneIndex.metaRegistry.atoms.setFrame(saved);
    this.host.sceneIndex.metaRegistry.atoms.edits.clear();
    this.host.sceneIndex.metaRegistry.bonds.setFrame(saved);
    this.host.sceneIndex.metaRegistry.bonds.edits.clear();
    // Undo history ends at a commit, as at a discard: its edit commands
    // address the sparse edit-pool ids that commit just packed into rows.
    this.host.commandManager.clearHistory();

    const atomCount = saved.has("atoms") ? saved.get("atoms").nRows : 0;
    if (atomCount > 0 && primary) {
      const hadDraw = this.host.pipeline
        .modifiers()
        .some((m) => m.capabilities.has(ModifierCapability.Draws));
      if (!hadDraw) {
        applyAutoAttach(this.host.pipeline, saved, undefined, primary);
      } else {
        // A cell drawn or placed into a scene that had none.
        attachSimulationCell(this.host.pipeline, saved, primary);
      }
      // Rebuild GPU from HEAD so impostor pick IDs + frameOffset match the
      // committed frame.
      await this.host.applyPipeline({ changeKind: "full", ...options });
    }
  }

  /**
   * Replace the whole scene with a single source trajectory.
   *
   * Clears prior sources/modifiers, installs one primary {@link FileDataSource}
   * (`name` "Source") that owns `trajectory`, and binds System to the same
   * trajectory.
   *
   * Auto-attaches default Draw modifiers (Particles / Bonds / Box / …)
   * from frame 0 so file load / set_trajectory actually paint meshes.
   * RPC progressive draws (`scene.draw_atom` / `draw_frame`) go through
   * Edit commands (working tree) and only hit HEAD on `scene.commit`.
   *
   * Emits 'trajectory-change' through System.
   */
  async replaceScene(
    trajectory: Trajectory,
    meta?: DataSourceOptions,
  ): Promise<void> {
    const revision = ++this.revision;

    // Point System at the incoming trajectory *before* disposing pipeline
    // sources. After sketch/edit save, System may share a MemoryDataSource
    // trajectory; clearing first would free system.frame under active UI
    // listeners (null pointer passed to rust).
    await this.host.system.setTrajectory(trajectory);
    if (
      revision !== this.revision ||
      this.host.system.trajectory !== trajectory
    )
      return;
    this.host.artist.clear();
    this.host.commandManager.clearHistory();
    this.host.setFrameIndex(this.host.system.trajectory.currentIndex);
    this.host.clearLastRenderedFrame();

    // Mesh overlays are view geometry, not data: replacing the molecular
    // source must not delete an STL packing container already on the scene.
    // The Session row is the controller connection, not scene content.
    this.host.pipeline.clear({ keepSession: true, keepMeshOverlays: true });
    // File load and memory/RPC replace use FileDataSource as the primary
    // Source when the payload is an owned Trajectory.
    const newDS = new FileDataSource(trajectory, meta);
    this.host.pipeline.addSource(newDS);
    // Safety: primary should exist after we just added it.
    ensurePrimaryDataSource(this.host.system, this.host.pipeline);

    // Warm the DS cache so peekFrame / cachedFrame work for panels and
    // auto-attach without relying solely on System.frame.
    try {
      await newDS.preload(0);
    } catch (error) {
      if (
        revision !== this.revision ||
        !this.host.pipeline.sources().includes(newDS)
      )
        return;
      throw error;
    }
    if (
      revision !== this.revision ||
      !this.host.pipeline.sources().includes(newDS)
    )
      return;

    // Nest Draws under the primary DS (same as addDataSource / file load).
    const frame0 = newDS.cachedFrame ?? this.host.system.frame;
    if (frame0) {
      applyAutoAttach(this.host.pipeline, frame0, undefined, newDS);
    }

    if (this.host.isRunning()) {
      await this.host.renderActiveTrajectoryFrame(true);
    }
  }

  /**
   * Append one frame to the end of the live scene.
   *
   * The streaming counterpart to {@link replaceScene}: the primary source
   * grows by one frame, the pipeline is not rebuilt, and the camera is not
   * moved. Returns the new frame's index and whether the scene had to be
   * installed first — the caller decides what to do about that (typically
   * frame the camera once, on the frame that created the scene).
   *
   * A scene whose primary is not a trajectory-owning {@link FileDataSource}
   * cannot be appended to. That covers boot's empty pipeline, sketch/edit
   * {@link MemoryDataSource} rows (broadcast `getFrame`), and when System
   * points at a different trajectory than the primary owns. The first append
   * then replaces the scene with a length-1 Source; later appends grow it.
   */
  async appendFrame(
    frame: Frame,
    box?: Box,
    meta?: DataSourceOptions,
  ): Promise<{ index: number; installedScene: boolean }> {
    const primary = primaryDataSource(this.host.pipeline);
    const appendable =
      primary instanceof FileDataSource &&
      primary.trajectory === this.host.system.trajectory;

    if (!appendable) {
      await this.replaceScene(new Trajectory([frame], [box]), meta);
      return { index: 0, installedScene: true };
    }

    return {
      index: this.host.system.appendFrame(frame, box),
      installedScene: false,
    };
  }

  /**
   * Append an *additional* {@link DataSource} to the pipeline (vs.
   * replaceScene, which replaces the primary source). The composition head
   * merges every enabled source at compute time.
   *
   * - Frame-count compatibility is NOT hard-checked: the composition head
   *   reconciles per-source counts at compute time (length-1 broadcast /
   *   equal-length zip / unequal>1 error with a concrete message).
   * - Auto-attach runs against this DS's frame 0 so default Draw modifiers
   *   (DrawAtom / DrawBond / DrawBox) get installed for the block kinds the
   *   source contributes.
   * - System follows the longest FileDataSource so a DCD stacked onto a
   *   length-1 structure owns the timeline (HUD, seek). Length-1 sources
   *   broadcast.
   */
  async addDataSource(ds: DataSource): Promise<void> {
    await this.editPipeline(() => this.attachSource(ds));
  }

  /**
   * Set a source's enabled flag. Enabling one disables the others of its
   * {@link DataSource.group}; the timeline then follows the enabled sources.
   * The caller re-runs the pipeline.
   */
  async switchSource(ds: DataSource, enabled: boolean): Promise<void> {
    ds.enabled = enabled;
    if (enabled) this.disableAlternatives(ds);
    await this.followSources(this.host.pipeline.sources());
  }

  private disableAlternatives(ds: DataSource): void {
    if (ds.group === null) return;
    for (const other of this.host.pipeline.sources()) {
      if (other !== ds && other.group === ds.group) other.enabled = false;
    }
  }

  /**
   * Append one frame to the file source `id`, shown or not. Returns the new
   * frame's index and whether that source owns the timeline on screen.
   */
  appendToSource(
    id: string,
    frame: Frame,
    box?: Box,
  ): { index: number; onTimeline: boolean } {
    const ds = this.host.pipeline.sources().find((s) => s.id === id);
    if (!(ds instanceof FileDataSource)) {
      throw new Error(`No trajectory source with id '${id}' in pipeline`);
    }
    if (ds.trajectory === this.host.system.trajectory) {
      return {
        index: this.host.system.appendFrame(frame, box),
        onTimeline: true,
      };
    }
    ds.trajectory.addFrame(frame, box);
    return { index: ds.trajectory.indexedLength - 1, onTimeline: false };
  }

  private async attachSource(ds: DataSource): Promise<void> {
    const revision = this.revision;
    if (ds.enabled) this.disableAlternatives(ds);
    this.host.pipeline.addSource(ds);

    // Promote System when this source grows the timeline (structure + DCD).
    // Length-1 MemoryDataSources stay put and broadcast.
    if (ds instanceof FileDataSource && ds.enabled) {
      const currentLen = this.host.system.trajectory.indexedLength;
      if (ds.group !== null || ds.frameCount > currentLen) {
        await this.host.system.setTrajectory(ds.trajectory);
        if (
          revision !== this.revision ||
          !this.host.pipeline.sources().includes(ds)
        )
          return;
        this.host.setFrameIndex(this.host.system.trajectory.currentIndex);
        this.host.clearLastRenderedFrame();
      }
    }

    // Auto-attach Draw modifiers based on what this DS contributes.
    // Pre-load frame 0 so matches() can introspect the source frame.
    // Pass the DS as source owner so the new Draws nest under it in the UI.
    // tree (purely organizational nesting — no
    // selection semantics).
    try {
      await ds.preload(0);
    } catch (error) {
      if (
        revision !== this.revision ||
        !this.host.pipeline.sources().includes(ds)
      )
        return;
      throw error;
    }
    if (
      revision !== this.revision ||
      !this.host.pipeline.sources().includes(ds)
    )
      return;
    applyAutoAttach(this.host.pipeline, ds.cachedFrame, undefined, ds);

    if (this.host.isRunning()) {
      await this.host.applyPipeline({ fullRebuild: true });
    }
  }

  /**
   * Remove a {@link DataSource} from the pipeline. Cascades through
   * children (Draw modifiers nested under this DS) via the existing
   * {@link ModifierPipeline.removeModifier} semantics. An undo step: the DS
   * is disposed once no step can bring it back (see `pipeline_edit`), except
   * the last source, whose removal resets the scene. Removing a FileDataSource:
   * - If another FileDataSource remains, System adopts its
   *   trajectory; the system's frame count tracks that new primary.
   * - If none remain, System collapses to a single empty frame so
   *   navigation state stays well-defined (the composition head still
   *   produces an empty Frame from the remaining sources).
   *
   * Throws if `id` does not refer to a DataSource in the
   * pipeline. Use {@link ModifierPipeline.removeModifier} directly for
   * non-DS modifiers (Select / Hide / Color / Draws / etc.).
   */
  async removeDataSource(id: string): Promise<void> {
    await this.editPipeline(() => this.detachSource(id));
  }

  /** Remove source `id`; `false` when that reset the scene (no undo). */
  private async detachSource(id: string): Promise<boolean> {
    const revision = this.revision;
    const target = this.host.pipeline
      .sources()
      .find((m): m is DataSource => m.id === id && m instanceof DataSource);
    if (!target) {
      throw new Error(`No DataSource with id '${id}' in pipeline`);
    }

    // Re-derive system trajectory *before* dispose when System currently
    // shares this DS's trajectory (sketch/edit Empty Scene MemoryDataSource,
    // or the primary FileDataSource). Disposing first frees system.frame and
    // UI listeners that re-read it throw "null pointer passed to rust".
    const remainingSources = this.host.pipeline
      .sources()
      .filter((m): m is DataSource => m instanceof DataSource && m.id !== id);
    const systemSharedTrajectory =
      this.host.system.trajectory === target.trajectory;
    const needsSystemReassign =
      systemSharedTrajectory || target instanceof FileDataSource;

    if (remainingSources.length === 0) {
      // Empty pipeline is allowed: clear list + standalone empty trajectory.
      this.host.artist.clear();
      this.host.commandManager.clearHistory();
      this.bootstrapEmptyPrimary();
      if (this.host.isRunning()) {
        await this.host.applyPipeline({ fullRebuild: true });
      }
      return false;
    }

    if (needsSystemReassign) {
      const remainingFile = remainingSources.find(
        (m): m is FileDataSource => m instanceof FileDataSource,
      );
      const next = remainingFile ?? remainingSources[0];
      await this.host.system.setTrajectory(next.trajectory);
      if (
        revision !== this.revision ||
        !this.host.pipeline.sources().includes(target)
      )
        return true;
      this.host.setFrameIndex(this.host.system.trajectory.currentIndex);
      this.host.clearLastRenderedFrame();
    }

    this.host.pipeline.removeEntry(id);

    // Wipe GPU state before re-running so buffers from the removed source
    // cannot survive when composition no longer contributes those atoms.
    this.host.artist.clear();

    if (this.host.isRunning()) {
      await this.host.applyPipeline({ fullRebuild: true });
    }
    return true;
  }

  /**
   * Run `edit` as one undo step on the history (see {@link PipelineEditCommand}).
   * `edit` changes the list and re-runs the pipeline itself.
   */
  editPipeline(edit: PipelineEdit): Promise<void> {
    const step = new PipelineEditCommand(this, async (pipeline) => {
      const revision = this.revision;
      const result = await edit(pipeline);
      // A scene replaced or reset meanwhile ended the history: no undo.
      return revision === this.revision ? result : false;
    });
    return Promise.resolve(this.host.commandManager.execute(step));
  }

  get pipeline(): ModifierPipeline {
    return this.host.pipeline;
  }

  /**
   * Put back a recorded pipeline list (undo / redo of a pipeline edit). When
   * the sources changed, System follows them as a load would: it keeps a
   * trajectory a source still owns, else takes the first file source (or
   * the first source), and the longest file source owns the timeline.
   */
  async restoreLayout(layout: PipelineLayout): Promise<void> {
    const pipeline = this.host.pipeline;
    const sourcesBefore = pipeline.sources();
    const enabledBefore = sourcesBefore.map((s) => s.enabled);
    pipeline.restoreLayout(layout);
    const sources = pipeline.sources();
    const changed =
      sources.length !== sourcesBefore.length ||
      sources.some(
        (s, i) => s !== sourcesBefore[i] || s.enabled !== enabledBefore[i],
      );
    if (changed) {
      await this.followSources(sources);
      this.host.artist.clear();
    }
    if (this.host.isRunning()) {
      await this.host.applyPipeline({ fullRebuild: true });
    }
  }

  /** Point System at the enabled sources (at all of them when none is). */
  private async followSources(all: readonly DataSource[]): Promise<void> {
    const system = this.host.system;
    const enabled = all.filter((s) => s.enabled);
    const sources = enabled.length > 0 ? enabled : all;
    const files = sources.filter(
      (s): s is FileDataSource => s instanceof FileDataSource,
    );
    const owned = sources.some((s) => s.trajectory === system.trajectory);
    let next: DataSource | undefined = owned
      ? undefined
      : (files[0] ?? sources[0]);
    const length = (next?.trajectory ?? system.trajectory).indexedLength;
    const longest = files.reduce<FileDataSource | undefined>(
      (best, s) => (s.frameCount > (best?.frameCount ?? length) ? s : best),
      undefined,
    );
    next = longest ?? next;
    if (!next || next.trajectory === system.trajectory) return;
    await system.setTrajectory(next.trajectory);
    this.host.setFrameIndex(system.trajectory.currentIndex);
    this.host.clearLastRenderedFrame();
  }
}
