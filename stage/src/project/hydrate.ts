/**
 * Rebuild a scene from a {@link MolvisProject}: DataSources first, then
 * non-DS modifiers from the registry, then view state.
 */

import { Vector3 } from "@babylonjs/core";
import { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../app";
import { setCameraPose, setCameraProjection } from "../camera/control";
import { ComputeBondsModifier } from "../modifiers/ComputeBondsModifier";
import { CoordinationPolyhedraModifier } from "../modifiers/CoordinationPolyhedraModifier";
import {
  type DataSource,
  FileDataSource,
  MemoryDataSource,
} from "../pipeline/data_source";
import { DrawSurfaceModifier } from "../pipeline/draw_surface";
import { bootstrapEmptyPipeline } from "../pipeline/empty_scene";
import type { Modifier } from "../pipeline/modifier";
import { ModifierRegistry } from "../pipeline/modifier_registry";
import { migrateParams } from "../pipeline/param_schema";
import { Trajectory } from "../system/trajectory";
import { logger } from "../utils/logger";
import { upgradeProject } from "./migrate";
import { portableToFrame } from "./portable_frame";
import { DATA_SOURCE_TYPE, type ProjectPipelineEntry } from "./types";

/**
 * Replace the current scene with a project document.
 *
 * Clears the pipeline, rebuilds every DataSource from embedded frames
 * (MemoryDataSource / FileDataSource trajectory — **sole molecular truth**),
 * re-adds known modifiers by registry name, then restores camera / style.
 */
export async function hydrateProject(
  app: MolvisApp,
  document: unknown,
): Promise<void> {
  ModifierRegistry.initialize();
  const project = upgradeProject(document);
  const view = project.view;
  // Prepare data before replacing the current scene, including invalid frame payloads.
  const preparedSources = project.pipeline
    .filter((entry) => entry.type === DATA_SOURCE_TYPE)
    .map((entry) => ({ entry, ds: materializeDataSource(entry) }));
  // Validated whole before anything is replaced; absent in older projects.
  app.primary.selections.restore(project.selections ?? []);

  bootstrapEmptyPipeline(app.system, app.modifierPipeline);
  app.styleManager.setRepresentation(view.representation);
  app.styleManager.setMaterial("atom", view.materials.atom);
  app.styleManager.setMaterial("bond", view.materials.bond);
  app.styleManager.setCategoricalTheme(view.coloring.categoricalTheme);
  app.styleManager.setBondColorMode(view.coloring.bondColorMode);
  // Projects saved before these were kept get the defaults, not whatever
  // the previous scene left behind.
  app.styleManager.setElementPalette(view.coloring.elementPalette ?? "ovito");
  app.styleManager.setElementColors(view.coloring.elementColors ?? {}, true);
  app.styleManager.setShowBox(view.showBox);
  app.settings.setLighting(view.lighting);
  app.settings.setEffects(view.effects);
  app.setBackgroundColor(view.background);
  app.world.camera.upVector = new Vector3(...view.camera.up);
  setCameraPose(app.world.camera, view.camera);
  // After the pose: the orthographic box is sized from the restored radius.
  setCameraProjection(app, view.projection ?? "perspective");

  const idMap = new Map<string, string>();
  const dsEntries = project.pipeline.filter((e) => e.type === DATA_SOURCE_TYPE);
  const otherEntries = project.pipeline.filter(
    (e) => e.type !== DATA_SOURCE_TYPE,
  );

  if (dsEntries.length === 0) {
    // Empty project → empty pipeline (user opens a Source).
  } else {
    let first = true;
    for (const { entry, ds } of preparedSources) {
      if (first) {
        app.system.trajectory = ds.trajectory;
        app.modifierPipeline.addSource(ds);
        first = false;
      } else {
        await app.addDataSource(ds);
      }
      idMap.set(entry.id, ds.id);
    }
  }

  const loaded: Modifier[] = [];
  for (const entry of otherEntries) {
    const mod = restoreModifier(entry);
    if (!mod) continue;
    if (entry.selection_scope_id) {
      mod.selectionScopeId =
        idMap.get(entry.selection_scope_id) ?? entry.selection_scope_id;
    }
    if (entry.source_owner_id) {
      mod.sourceOwnerId =
        idMap.get(entry.source_owner_id) ?? entry.source_owner_id;
    }
    // The saved pipeline already contains each producer's Draw surface, so
    // pairing here would add a second one on every load.
    if (mod instanceof DrawSurfaceModifier && mod.producerId) {
      mod.producerId = idMap.get(mod.producerId) ?? mod.producerId;
    }
    app.modifierPipeline.addModifier(mod, { attachDraw: false });
    idMap.set(entry.id, mod.id);
    loaded.push(mod);
  }
  warnOrphanPolyhedra(loaded);

  await app.applyPipeline({ fullRebuild: true });

  app.events.emit("representation-change", view.representation);
  app.events.emit("material-change", view.materials);
  app.events.emit("coloring-change", undefined);
  app.world.renderOnce();
}

/**
 * The modifier a row records: built from its type, its parameters upgraded
 * from the version they were saved at and restored leniently. A type no
 * longer registered (a plugin not loaded, a remote step) is skipped with a
 * warning.
 */
function restoreModifier(entry: ProjectPipelineEntry): Modifier | null {
  const label = entry.name ?? entry.type;
  const registered = ModifierRegistry.byType(entry.type);
  if (!registered) {
    console.warn(
      `[molvis.project] no modifier type "${entry.type}" is registered — skipping "${label}"`,
    );
    return null;
  }
  const mod = registered.factory();
  mod.enabled = entry.enabled;
  if (entry.highlightColor !== undefined) {
    mod.highlightColor = entry.highlightColor;
  }
  if (entry.params) {
    const { params, problems } = migrateParams(
      mod.schema,
      entry.params,
      entry.version ?? 1,
    );
    for (const problem of [...problems, ...mod.restoreParams(params)]) {
      console.warn(
        `[molvis.project] ${label}: kept the default for ${problem}`,
      );
    }
  }
  return mod;
}

/**
 * `Coordination polyhedra` paints what its `Create bonds` producer finds.
 * Projects saved before it became that companion hold a standalone entry
 * (its own cutoff, never saved, so there is nothing to migrate from): it
 * loads without a producer and would draw nothing without a word.
 */
function warnOrphanPolyhedra(loaded: readonly Modifier[]): void {
  for (const mod of loaded) {
    if (mod.name !== CoordinationPolyhedraModifier.NAME) continue;
    const owner = loaded.find((m) => m.id === mod.sourceOwnerId);
    if (owner instanceof ComputeBondsModifier) continue;
    logger.warn(
      `[molvis.project] "${CoordinationPolyhedraModifier.NAME}" (${mod.id}) has no "Create bonds" step and draws nothing: it was saved by an older MolVis. Add "Create bonds" with "Element pairs" and tick polyhedra on a pair (A1 = centre, A2 = ligand), then remove this entry.`,
    );
  }
}

function materializeDataSource(entry: ProjectPipelineEntry): DataSource {
  const payload = entry.dataSource;
  if (!payload || payload.frames.length === 0) {
    return new MemoryDataSource(new Frame(), {
      filename: payload?.filename ?? "Empty Scene",
      sourceType: payload?.sourceType ?? "empty",
      contributedBlocks: payload?.contributedBlocks,
    });
  }

  const frames = payload.frames.map((pf, i) =>
    portableToFrame(pf, `project.dataSource[${entry.id}].frames[${i}]`),
  );

  if (payload.typeName === "FileDataSource" || frames.length > 1) {
    const traj = new Trajectory(frames);
    return new FileDataSource(traj, {
      filename: payload.filename || "trajectory",
      sourceType: payload.sourceType === "file" ? "file" : "backend",
      contributedBlocks: payload.contributedBlocks,
    });
  }

  return new MemoryDataSource(frames[0], {
    filename: payload.filename || "Scene",
    sourceType: payload.sourceType === "empty" ? "backend" : payload.sourceType,
    contributedBlocks: payload.contributedBlocks,
  });
}
