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
import { Trajectory } from "../system/trajectory";
import { logger } from "../utils/logger";
import { carriesProjectParams } from "./params";
import { portableToFrame } from "./portable_frame";
import { isMolvisProject } from "./serialize";
import type { ProjectPipelineEntry } from "./types";
import { ProjectView } from "./view";

function factoryByRegistryName(typeName: string) {
  ModifierRegistry.initialize();
  const entry = ModifierRegistry.getAvailableModifiers().find(
    (e) => e.name === typeName,
  );
  return entry?.factory;
}

/**
 * Replace the current scene with a project document.
 *
 * Clears the pipeline, rebuilds every DataSource from embedded frames
 * (MemoryDataSource / FileDataSource trajectory — **sole molecular truth**),
 * re-adds known modifiers by registry name, then restores camera / style.
 */
export async function hydrateProject(
  app: MolvisApp,
  project: unknown,
): Promise<void> {
  if (!isMolvisProject(project)) {
    throw new Error("hydrateProject: invalid molvis.project document");
  }

  const view = new ProjectView(project.view, project.version === 1);
  // Prepare data before replacing the current scene, including invalid frame payloads.
  const preparedSources = project.pipeline
    .filter((entry) => entry.type === "DataSource")
    .map((entry) => ({ entry, ds: materializeDataSource(entry) }));

  // A running viewer can compose inside addDataSource. Seek the first
  // longest trajectory (SceneSession's timeline) before System adopts it:
  // a structure matching the saved frame may not match frame 0.
  const { frameIndex } = project;
  if (frameIndex !== undefined) {
    let timeline: Trajectory | undefined;
    for (const { ds } of preparedSources) {
      if (!timeline || ds.frameCount > timeline.indexedLength) {
        timeline = ds.trajectory;
      }
    }
    const length = timeline?.indexedLength ?? 1;
    if (
      !Number.isInteger(frameIndex) ||
      frameIndex < 0 ||
      frameIndex >= length
    ) {
      logger.warn(
        "[molvis.project] ignored frameIndex",
        frameIndex,
        `— expected an integer from 0 to ${length - 1}, loading frame 0`,
      );
    } else {
      timeline?.seek(frameIndex);
    }
  }

  bootstrapEmptyPipeline(app.system, app.modifierPipeline);
  const { wrapEnabled = false } = project;
  if (typeof wrapEnabled !== "boolean") {
    logger.warn(
      "[molvis.project] ignored wrapEnabled",
      wrapEnabled,
      "— expected a boolean, leaving Wrap PBC off",
    );
  }
  app.modifierPipeline.setWrapEnabled(wrapEnabled === true);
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
  const dsEntries = project.pipeline.filter((e) => e.type === "DataSource");
  const otherEntries = project.pipeline.filter((e) => e.type !== "DataSource");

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
  const skipped = new Set<string>();
  for (const entry of otherEntries) {
    const factory = factoryByRegistryName(entry.type);
    if (!factory) {
      skipped.add(entry.type);
      continue;
    }
    const mod = factory();
    mod.enabled = entry.enabled;
    if (
      typeof entry.params?.highlightColor === "string" &&
      /^#[0-9a-fA-F]{6}$/.test(entry.params.highlightColor)
    ) {
      mod.highlightColor = entry.params.highlightColor;
    }
    if (carriesProjectParams(mod) && entry.params) {
      mod.fromProjectParams(entry.params);
    }
    mod.selectionScopeId = entry.selection_scope_id ?? null;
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
  // A transform can precede its selection in display order. Wait for all
  // pipeline IDs, and never bind a skipped producer to a reused NATO ID.
  for (const mod of loaded) {
    const scope = mod.selectionScopeId;
    if (scope !== null)
      mod.selectionScopeId = idMap.get(scope) ?? "missing-selection";
  }
  warnOrphanPolyhedra(loaded);

  await app.applyPipeline({ fullRebuild: true });

  app.events.emit("representation-change", view.representation);
  app.events.emit("material-change", view.materials);
  app.events.emit("coloring-change", undefined);
  app.world.renderOnce();
  if (skipped.size > 0) {
    app.events.emit("status-message", {
      type: "warning",
      text: `Project opened without these unavailable steps: ${[...skipped].join(", ")}`,
    });
  }
}

/**
 * `Coordination polyhedra` paints what its `Create bonds` producer finds.
 * Projects saved before it became that companion hold a standalone entry
 * (its own cutoff, never saved, so there is nothing to migrate from): it
 * loads without a producer and would draw nothing without a word.
 */
function warnOrphanPolyhedra(loaded: readonly Modifier[]): void {
  for (const mod of loaded) {
    if (!(mod instanceof CoordinationPolyhedraModifier)) continue;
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
