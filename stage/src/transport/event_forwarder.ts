/**
 * Bridges canvas events to outbound JSON-RPC notifications on the
 * WebSocket bridge.
 *
 * The controller (Python / other languages) cares about changes that happen
 * inside the canvas: selection, mode, frame, status messages, the pipeline
 * and its data sources, the scene's objects, the undo stack and the camera.
 * Each change is pushed as a JSON-RPC notification (`method: "event.*"`, no
 * `id`) via `WebSocketBridge.sendEvent` — when the session's
 * {@link SessionEventFilter} accepts it. Before a session row exists the
 * default events go out.
 *
 * Lifecycle: `start()` registers listeners and immediately pushes an
 * initial `event.hello_state` snapshot so the controller's cache is seeded
 * before any subsequent event fires. `stop()` unregisters everything.
 * Both calls are idempotent.
 */

import type { MolvisApp } from "../app";
import { readCameraPose } from "../camera/control";
import { serializeEntry } from "../commands/catalog/entries";
import { DataSource } from "../pipeline/data_source";
import type { PipelineEntry } from "../pipeline/entry";
import { PipelineEvents } from "../pipeline/pipeline";
import { SessionEventFilter } from "../pipeline/session_events";
import type { WebSocketBridge } from "./ws_bridge";

/** What a session that has not narrowed its events receives. */
const DEFAULT_FILTER = new SessionEventFilter();

export class EventForwarder {
  private unsubscribers: Array<() => void> = [];
  private started = false;

  constructor(
    private readonly bridge: WebSocketBridge,
    private readonly app: MolvisApp,
  ) {}

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    const { app } = this;

    this.unsubscribers.push(
      app.primary.selection.on("selection-change", () => {
        this.pushSelectionChanged();
      }),
      app.events.on("mode-change", (mode) => {
        this.send("mode_changed", { mode });
      }),
      app.events.on("frame-change", (index) => {
        this.send("frame_changed", {
          index,
          total: app.system.trajectory?.length ?? 0,
        });
      }),
      app.events.on("status-message", ({ text, type }) => {
        this.send("status_message", { text, type });
      }),
      app.events.on("history-change", ({ canUndo, canRedo }) => {
        this.send("history_changed", { can_undo: canUndo, can_redo: canRedo });
      }),
      app.objects.on("object-added", ({ object }) => {
        this.send("object_added", { id: object.id, name: object.name });
      }),
      app.objects.on("object-removed", ({ id }) => {
        this.send("object_removed", { id });
      }),
      ...this.watchPipeline(),
      this.watchCamera(),
    );

    this.pushHelloState();
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];
  }

  /** Push `event.<name>` when the session takes it. */
  private send(name: string, params: Record<string, unknown>): void {
    const filter =
      this.app.modifierPipeline.session()?.events ?? DEFAULT_FILTER;
    if (filter.accepts(name)) this.bridge.sendEvent(`event.${name}`, params);
  }

  /** A data source entering or leaving; any other row is a pipeline change. */
  private sendEntry(
    change: "added" | "removed",
    entry: PipelineEntry,
    index: number,
  ): void {
    const params = { entry: serializeEntry(entry), index };
    if (entry instanceof DataSource) {
      this.send(`data_source_${change}`, params);
    } else {
      this.send("pipeline_changed", { change, ...params });
    }
  }

  private watchPipeline(): Array<() => void> {
    const pipeline = this.app.modifierPipeline;
    const entries = () => pipeline.getEntries().map(serializeEntry);
    return [
      pipeline.on(PipelineEvents.ENTRY_ADDED, ({ entry, index }) =>
        this.sendEntry("added", entry, index),
      ),
      pipeline.on(PipelineEvents.ENTRY_REMOVED, ({ entry, index }) =>
        this.sendEntry("removed", entry, index),
      ),
      pipeline.on(
        PipelineEvents.ENTRY_REORDERED,
        ({ entry, oldIndex, newIndex }) =>
          this.send("pipeline_changed", {
            change: "reordered",
            entry: serializeEntry(entry),
            old_index: oldIndex,
            new_index: newIndex,
          }),
      ),
      pipeline.on(
        PipelineEvents.MODIFIER_SCOPE_CHANGED,
        ({ modifierId, newSelectionScopeId }) =>
          this.send("pipeline_changed", {
            change: "scope",
            id: modifierId,
            selection_scope_id: newSelectionScopeId,
          }),
      ),
      pipeline.on(
        PipelineEvents.MODIFIER_OWNER_CHANGED,
        ({ modifierId, newSourceOwnerId }) =>
          this.send("pipeline_changed", {
            change: "owner",
            id: modifierId,
            source_owner_id: newSourceOwnerId,
          }),
      ),
      pipeline.on(PipelineEvents.PIPELINE_CLEARED, () =>
        this.send("pipeline_changed", { change: "cleared", entries: [] }),
      ),
      pipeline.on(PipelineEvents.LAYOUT_RESTORED, () =>
        this.send("pipeline_changed", {
          change: "restored",
          entries: entries(),
        }),
      ),
    ];
  }

  private watchCamera(): () => void {
    const camera = this.app.world.camera;
    const observer = camera.onViewMatrixChangedObservable.add(() => {
      this.send("camera_changed", { ...readCameraPose(camera) });
    });
    return () => camera.onViewMatrixChangedObservable.remove(observer);
  }

  private pushSelectionChanged(): void {
    try {
      const meta = this.app.primary.selection.getSelectedMeta();
      this.send("selection_changed", {
        atom_ids: meta.atoms.atomId,
        bond_ids: meta.bonds.bondId,
      });
    } catch (err) {
      console.error("EventForwarder: failed to push selection", err);
    }
  }

  private pushHelloState(): void {
    try {
      const meta = this.app.primary.selection.getSelectedMeta();
      this.send("hello_state", {
        selection: {
          atom_ids: meta.atoms.atomId,
          bond_ids: meta.bonds.bondId,
        },
        mode: this.app.mode?.name ?? null,
        frame_index: this.app.currentFrame,
        total_frames: this.app.system.trajectory?.length ?? 0,
      });
    } catch (err) {
      console.error("EventForwarder: failed to push hello_state", err);
    }
  }
}
