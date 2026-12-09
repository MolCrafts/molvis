/**
 * Rebuild a scene from a project document: every object's sources and
 * modifiers, selections and layers, then the view.
 */

import { Vector3 } from "@babylonjs/core";
import type { MolvisApp } from "../app";
import { setCameraPose, setCameraProjection } from "../camera/control";
import { bootstrapEmptyPipeline } from "../pipeline/empty_scene";
import { ModifierRegistry } from "../pipeline/modifier_registry";
import { upgradeProject } from "./migrate";
import { prepareObject } from "./object_state";
import { restoreOverlays } from "./overlay_state";
import { restoreProjectStates } from "./plugin_state";
import { readReferencedSources, type SourceReader } from "./source_reference";

export interface HydrateOptions {
  /**
   * Reads the sources saved by a `path` reference (a URL is fetched);
   * without one, such a project cannot load.
   */
  readSource?: SourceReader;
}

/**
 * Replace the current scene with a project document. The whole document is
 * upgraded, built and checked first; a file that fails leaves the scene as
 * it was.
 */
export async function hydrateProject(
  app: MolvisApp,
  document: unknown,
  options?: HydrateOptions,
): Promise<void> {
  ModifierRegistry.initialize();
  const project = upgradeProject(document);
  const read = await readReferencedSources(
    project.objects.flatMap((object) => object.pipeline),
    options?.readSource,
  );
  const prepared = [];
  for (const object of project.objects) {
    prepared.push(await prepareObject(object, read));
  }
  const { view, settings } = project;

  for (const object of app.objects.objects) {
    if (object !== app.primary) app.objects.remove(object.id);
  }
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
  app.settings.setGrid(settings.grid);
  app.setBackgroundColor(view.background);
  app.world.camera.upVector = new Vector3(...view.camera.up);
  setCameraPose(app.world.camera, view.camera);
  // After the pose: the orthographic box is sized from the restored radius.
  setCameraProjection(app, view.projection ?? "perspective");

  const [primary, ...others] = prepared;
  await primary.restoreInto(app.primary);
  for (const object of others) {
    const created = app.objects.create(object.saved.name);
    await object.restoreInto(created);
    await created.render();
  }
  await app.applyPipeline({ fullRebuild: true });
  // After the draw: marks resolve their atoms against the restored scene.
  restoreOverlays(app, project.overlays);
  const box = app.system.frame.box;
  try {
    app.measurements.restore(project.measurements, box);
  } finally {
    box?.free();
  }
  await restoreProjectStates(project.plugins);

  app.events.emit("representation-change", view.representation);
  app.events.emit("material-change", view.materials);
  app.events.emit("coloring-change", undefined);
  app.world.renderOnce();
}
