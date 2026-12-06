/**
 * Snapshot a live app into a {@link MolvisProject} document.
 *
 * Molecular data is taken **only** from DataSource modifiers (each source's
 * trajectory). Edit working tree that is not yet committed is not included —
 * call {@link MolvisApp.commitScene} first if that content must be saved.
 */

import type { MolvisApp } from "../app";
import { getCameraProjection, readCameraPose } from "../camera/control";
import { DataSource } from "../pipeline/data_source";
import type { Modifier } from "../pipeline/modifier";
import { schemaVersion } from "../pipeline/param_schema";
import { Session } from "../pipeline/session";
import { frameToPortable } from "./portable_frame";
import {
  DATA_SOURCE_TYPE,
  MOLVIS_PROJECT_FORMAT,
  type MolvisProject,
  type ProjectDataSourcePayload,
  type ProjectPipelineEntry,
} from "./types";

async function captureDataSource(
  ds: DataSource,
): Promise<ProjectDataSourcePayload> {
  const n = ds.frameCount;
  const frames = [];
  for (let i = 0; i < n; i++) {
    await ds.preload(i);
    const frame = ds.cachedFrame;
    frames.push(frameToPortable(frame));
  }
  return {
    typeName: ds.constructor.name,
    filename: ds.filename,
    sourceType: ds.sourceType,
    contributedBlocks: [...ds.contributedBlocks],
    frames,
  };
}

/**
 * Build a project snapshot from the current committed pipeline + view.
 */
export async function serializeProject(
  app: MolvisApp,
  options?: { title?: string },
): Promise<MolvisProject> {
  const entries = app.modifierPipeline.getEntries();
  const pipeline: ProjectPipelineEntry[] = [];

  for (const entry of entries) {
    if (entry instanceof Session) {
      continue;
    }

    if (entry instanceof DataSource) {
      const dataSource = await captureDataSource(entry);
      pipeline.push({
        id: entry.id,
        type: DATA_SOURCE_TYPE,
        enabled: entry.enabled,
        // A source consumes no selection and is owned by nothing; the keys
        // stay in the format so every row has the same shape on the wire.
        selection_scope_id: null,
        source_owner_id: null,
        dataSource,
      });
      continue;
    }

    const mod = entry as Modifier;
    const params = mod.params();
    pipeline.push({
      id: mod.id,
      type: mod.typeId,
      version: schemaVersion(mod.schema),
      name: mod.name,
      enabled: mod.enabled,
      selection_scope_id: mod.selectionScopeId,
      source_owner_id: mod.sourceOwnerId,
      ...(mod.highlightColor === null
        ? {}
        : { highlightColor: mod.highlightColor }),
      ...(Object.keys(params).length > 0 ? { params } : {}),
    });
  }

  const hasDs = pipeline.some((e) => e.type === DATA_SOURCE_TYPE);
  if (!hasDs) {
    throw new Error(
      "serializeProject: pipeline has no DataSource — single-path invariant broken",
    );
  }

  const camera = readCameraPose(app.world.camera);
  const representation = app.styleManager.getRepresentation();
  const showBox = app.styleManager.getShowBox();

  return {
    format: MOLVIS_PROJECT_FORMAT,
    version: 3,
    createdAt: new Date().toISOString(),
    title: options?.title,
    view: {
      camera,
      projection: getCameraProjection(app),
      representation,
      showBox,
      coloring: {
        categoricalTheme: app.styleManager.getCategoricalTheme(),
        bondColorMode: app.styleManager.getBondColorMode(),
        elementPalette: app.styleManager.getElementPalette(),
        elementColors: app.styleManager.getElementColors(),
      },
      materials: {
        atom: app.styleManager.getMaterial("atom"),
        bond: app.styleManager.getMaterial("bond"),
      },
      lighting: app.settings.getLighting(),
      effects: app.settings.getEffects(),
      background: app.getBackgroundColor(),
    },
    pipeline,
    selections: app.primary.selections.toSaved(),
  };
}

/** JSON string for download / IDB (pretty-printed). */
export async function serializeProjectJson(
  app: MolvisApp,
  options?: { title?: string },
): Promise<string> {
  const project = await serializeProject(app, options);
  return `${JSON.stringify(project, null, 2)}\n`;
}
