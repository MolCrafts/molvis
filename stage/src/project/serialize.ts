/**
 * Snapshot a live app into a {@link MolvisProject} document.
 *
 * Molecular data is taken **only** from data sources (each source's
 * trajectory). An edit working tree that is not yet committed is not
 * included — call {@link MolvisApp.commitScene} first if that content must
 * be saved.
 */

import type { MolvisApp } from "../app";
import { getCameraProjection, readCameraPose } from "../camera/control";
import { captureObject } from "./object_state";
import { captureOverlays } from "./overlay_state";
import { captureProjectStates } from "./plugin_state";
import {
  DATA_SOURCE_TYPE,
  MOLVIS_PROJECT_FORMAT,
  type MolvisProject,
} from "./types";

export interface SerializeOptions {
  title?: string;
  /**
   * Also save the frames of sources that can be read again (a URL, a host
   * path): the project then opens on its own. Default: such sources are
   * saved by reference only.
   */
  embed?: boolean;
}

/** Build a project snapshot from every object's committed pipeline + view. */
export async function serializeProject(
  app: MolvisApp,
  options?: SerializeOptions,
): Promise<MolvisProject> {
  const objects = [];
  for (const object of app.objects.objects) {
    objects.push(await captureObject(object, options?.embed ?? false));
  }
  const primary = objects.find((object) => object.id === app.primary.id);
  if (!primary?.pipeline.some((e) => e.type === DATA_SOURCE_TYPE)) {
    throw new Error(
      "serializeProject: the primary pipeline has no data source — single-path invariant broken",
    );
  }
  // The primary first: it is the object a project's first entry rebuilds.
  const ordered = [primary, ...objects.filter((o) => o !== primary)];

  return {
    format: MOLVIS_PROJECT_FORMAT,
    version: 3,
    createdAt: new Date().toISOString(),
    title: options?.title,
    view: {
      camera: readCameraPose(app.world.camera),
      projection: getCameraProjection(app),
      representation: app.styleManager.getRepresentation(),
      showBox: app.styleManager.getShowBox(),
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
    settings: { grid: { ...app.settings.getGrid() } },
    objects: ordered,
    overlays: captureOverlays(app),
    measurements: app.measurements.toSaved(),
    plugins: captureProjectStates(),
  };
}

/** JSON string for download / IDB (pretty-printed). */
export async function serializeProjectJson(
  app: MolvisApp,
  options?: SerializeOptions,
): Promise<string> {
  const project = await serializeProject(app, options);
  return `${JSON.stringify(project, null, 2)}\n`;
}
