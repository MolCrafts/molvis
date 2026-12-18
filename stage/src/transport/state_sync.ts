/**
 * Apply a snapshot received from the Python controller onto the local
 * :class:`MolvisApp`.
 *
 * Called after the user confirms "use backend" in the conflict dialog
 * (or automatically when the local pipeline is empty). Rebuilds the
 * pipeline in the order provided, re-using the registry's default
 * factory for each modifier type — v1 does not sync per-modifier
 * parameters, so Expression-type filters come back with their default
 * expression and similar.
 *
 * Multi-data-source spec phase 4: backend snapshots can carry multiple
 * DataSource entries. The first DS adopts the snapshot's `frames`
 * array as its trajectory data (primary `FileDataSource`).
 * Subsequent DS entries are restored as empty `MemoryDataSource`
 * placeholders — actual file data does not survive the snapshot
 * format, so the user re-attaches files after restore.
 */

import { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../app";
import type {
  BackendStateSync,
  BackendStateSyncPipelineEntry,
} from "../events";
import {
  DATA_SOURCE_CATEGORY,
  MemoryDataSource,
} from "../pipeline/data_source";
import { DrawSurfaceModifier } from "../pipeline/draw_surface";
import type { Modifier } from "../pipeline/modifier";
import { ModifierRegistry } from "../pipeline/modifier_registry";
import { SESSION_CATEGORY } from "../pipeline/session";
import { Trajectory } from "../system/trajectory";

/**
 * Identify a serialized pipeline entry as a DataSource.
 * Prefer `category === DATA_SOURCE_CATEGORY` or a known acquisition `kind`.
 */
function isDataSourceEntry(e: BackendStateSyncPipelineEntry): boolean {
  if (e.category === DATA_SOURCE_CATEGORY) return true;
  if (
    e.kind === "file" ||
    e.kind === "memory" ||
    e.kind === "ssh" ||
    e.kind === "http" ||
    e.kind === "trajectory" ||
    e.kind === "frame"
  ) {
    return true;
  }
  return false;
}

/**
 * Replace the current pipeline with ``state``. Safe to call repeatedly —
 * the existing pipeline is cleared first so there is no merge/append
 * ambiguity. The Session row stays: it is the connection delivering
 * ``state``.
 */
export async function applyBackendState(
  app: MolvisApp,
  state: BackendStateSync,
): Promise<void> {
  const dsEntries = state.pipeline.filter((e) => isDataSourceEntry(e));
  // A session row is the live socket, not something a snapshot can rebuild.
  const nonDsEntries = state.pipeline.filter(
    (e) => !isDataSourceEntry(e) && e.category !== SESSION_CATEGORY,
  );

  // Replay frames into the primary source, described by the FIRST
  // DataSource entry when the snapshot has one. A controller that never read
  // the pipeline back (fire-and-forget set_trajectory) sends frames with no
  // DataSource row; the frames are the scene all the same. Subsequent DS
  // entries are restored as empty MemoryDataSource placeholders so the
  // pipeline order matches the snapshot — the user re-attaches their files
  // after restore (the snapshot format intentionally does not embed N×file
  // payloads).
  const idMap = new Map<string, string>();
  const primary = dsEntries[0];
  if (state.frames.length > 0) {
    // setTrajectory points System at the incoming frames before it frees the
    // old ones (a UI read of system.frame in between must not hit a freed
    // Frame) and keeps the Session row, the socket delivering this state.
    await app.setTrajectory(new Trajectory(state.frames, state.boxes), {
      sourceType: primary?.source_type ?? "backend",
      filename: primary?.filename ?? "backend-sync",
    });

    // setTrajectory auto-attaches default Draws. A snapshot that lists its
    // own modifiers is authoritative (order, enabled flags, ownership): strip
    // the auto-attach residue so the replay does not double-stack
    // Particles/Bonds. One that lists none keeps them, or nothing is drawn.
    if (nonDsEntries.length > 0) {
      for (const m of [...app.modifierPipeline.modifiers()]) {
        app.modifierPipeline.removeEntry(m.id);
      }
    }

    const head = app.modifierPipeline.sources()[0];
    if (head && primary) {
      idMap.set(primary.id, head.id);
      if (primary.contributed_blocks) {
        head.contributedBlocks = [...primary.contributed_blocks];
      }
    }
  } else {
    // Same order, no incoming frames: System lets go first.
    app.system.resetToEmpty();
    app.modifierPipeline.clear({ keepSession: true });
  }

  // Append placeholder MemoryDataSources for the remaining DS entries.
  // They contribute nothing (empty frame) until the user re-loads
  // their corresponding files via the UI's "Add Data Source" button
  // or RPC `scene.add_data_source`.
  for (let i = 1; i < dsEntries.length; i++) {
    const entry = dsEntries[i];
    const placeholder = new MemoryDataSource(new Frame(), {
      sourceType: entry.source_type ?? "empty",
      filename: entry.filename ?? "",
      contributedBlocks: entry.contributed_blocks ?? [],
    });
    await app.addDataSource(placeholder);
    idMap.set(entry.id, placeholder.id);
  }

  // Rebuild non-DataSource modifiers in the order given. Track old-id → new-id
  // so selection scopes and source ownership survive the replay.
  for (const entry of nonDsEntries) {
    const factory = ModifierRegistry.byName(entry.name)?.factory;
    if (!factory) {
      console.warn(
        `[molvis] backend-state-sync: no factory for modifier "${entry.name}" — skipping`,
      );
      continue;
    }
    const modifier: Modifier = factory();
    modifier.enabled = entry.enabled;
    if (entry.selection_scope_id) {
      modifier.selectionScopeId =
        idMap.get(entry.selection_scope_id) ?? entry.selection_scope_id;
    }
    if (entry.source_owner_id) {
      modifier.sourceOwnerId =
        idMap.get(entry.source_owner_id) ?? entry.source_owner_id;
    }
    // Verbatim replay: the backend's list already holds the paired draws.
    if (modifier instanceof DrawSurfaceModifier && modifier.producerId) {
      modifier.producerId =
        idMap.get(modifier.producerId) ?? modifier.producerId;
    }
    app.modifierPipeline.addModifier(modifier, { attachDraw: false });
    idMap.set(entry.id, modifier.id);
  }

  await app.applyPipeline({ fullRebuild: true });
  // Same framing as the toolbar's Reset view. The empty-scene home pose
  // looks at the origin and misses a cell that does not sit there.
  app.world.fit();
}
