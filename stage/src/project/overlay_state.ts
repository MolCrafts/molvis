/**
 * The overlays a project saves: those the user added — a registered
 * overlay type (arrows, text labels…) or an atom mark — each rebuilt from
 * the props it was made from, through the command that adds it.
 */

import type { MolvisApp } from "../app";
import { MarkAtomCommand } from "../commands/mark_atom";
import { AddOverlayCommand } from "../commands/overlays";
import { listOverlayTypes } from "../overlays/overlay_types";
import type { MarkAtomProps } from "../overlays/types";
import { logger } from "../utils/logger";
import type { ProjectOverlay } from "./types";

const MARK_ATOM_TYPE = "mark_atom";

function rebuildable(type: string): boolean {
  return (
    type === MARK_ATOM_TYPE || listOverlayTypes().some((t) => t.type === type)
  );
}

/** Every persistent overlay that can be rebuilt; a warning for any other. */
export function captureOverlays(app: MolvisApp): ProjectOverlay[] {
  const saved: ProjectOverlay[] = [];
  for (const overlay of app.overlayManager.persistent()) {
    if (!overlay.props || !rebuildable(overlay.type)) {
      logger.warn(
        `[molvis.project] overlay "${overlay.id}" (${overlay.type}) is not a registered overlay type and is not saved`,
      );
      continue;
    }
    saved.push({
      type: overlay.type,
      props: structuredClone(overlay.props) as Record<string, unknown>,
      visible: overlay.visible,
    });
  }
  return saved;
}

/**
 * Replace the persistent overlays with `saved`, after the scene they anchor
 * to is drawn. A type no longer registered is skipped with a warning.
 */
export function restoreOverlays(
  app: MolvisApp,
  saved: readonly ProjectOverlay[],
): void {
  for (const overlay of app.overlayManager.persistent()) {
    app.overlayManager.remove(overlay.id);
  }
  for (const { type, props, visible } of saved) {
    if (!rebuildable(type)) {
      console.warn(
        `[molvis.project] overlay type "${type}" is not registered — skipping it`,
      );
      continue;
    }
    const overlay =
      type === MARK_ATOM_TYPE
        ? new MarkAtomCommand(app, props as unknown as MarkAtomProps).do()
        : new AddOverlayCommand(app, { type, props }).do();
    if (!visible) app.overlayManager.setVisible(overlay.id, false);
  }
}
