/**
 * mark_atom / unmark_atom — first-class commands for marking atoms.
 *
 * A "mark" is a composite annotation (shape + optional label) that pins to an
 * atom and follows it across trajectory frames. Stored internally in
 * `OverlayManager` alongside arrows and text labels, but exposed as its own
 * domain-level command pair so callers think in terms of "mark this atom",
 * not "add an overlay of type mark_atom".
 *
 * Undo and redo restore the mark ID and appearance at its live anchor.
 */

import type { MolvisApp } from "../app";
import type { MarkAtomContext } from "../overlays/mark_atom";
import { MarkAtomOverlay } from "../overlays/mark_atom";
import type { MarkAtomProps, Overlay } from "../overlays/types";
import { command } from "./base";
import { AddOverlaySnapshotCommand, RemoveOverlayCommand } from "./overlays";

/**
 * Resolve the rendered atom radius and current world position from the
 * scene's meta registry. The registry is kept in sync with the active
 * frame by the artist, and its AtomSource re-fetches block handles
 * lazily, so this call reads a consistent snapshot even after WASM-side
 * handle-version bumps (e.g. from set_frame_labels → with_frame_mut).
 *
 * Throws when the anchor id cannot be resolved — mark_atom is an atom-
 * anchored overlay, so an invalid id is a programming error, not a
 * degradable condition.
 */
function resolveAnchorContext(
  app: MolvisApp,
  anchorAtomId: number,
): MarkAtomContext {
  const meta = app.world.sceneIndex.metaRegistry.atoms.getMeta(anchorAtomId);
  if (!meta) {
    throw new Error(
      `mark_atom: no atom with id ${anchorAtomId} in the current scene`,
    );
  }
  if (!meta.element) {
    throw new Error(
      `mark_atom: atom ${anchorAtomId} has no element; cannot resolve style`,
    );
  }
  return {
    atomRadius: app.styleManager.getAtomStyle(meta.element).radius,
    initialPosition: [meta.position.x, meta.position.y, meta.position.z],
  };
}

// ── mark_atom ────────────────────────────────────────────────────────────────

/**
 * Mark a specific atom with a halo and/or a text label. The halo radius and
 * label font size are auto-sized from the atom's rendered radius by default.
 *
 * Identity is **always** by atom id. World coordinates are not accepted —
 * the mark must follow its atom across frame updates, which is impossible
 * if it were pinned to a coordinate.
 *
 * Usage:
 *   app.execute("mark_atom", { anchorAtomId: 0 })
 *   app.execute("mark_atom", { anchorAtomId: 3, label: { text: "*" } })
 *
 * Returns the created MarkAtomOverlay (use `.id` for later unmark/update).
 */
@command("mark_atom")
export class MarkAtomCommand extends AddOverlaySnapshotCommand<MarkAtomOverlay> {
  constructor(app: MolvisApp, args: MarkAtomProps) {
    super(app, () => {
      const context = resolveAnchorContext(app, args.anchorAtomId);
      return MarkAtomOverlay.create(
        app.scene,
        structuredClone(args),
        app.overlayManager.labelTexture,
        context,
      );
    });
  }
}

/** Remove only a mark. Missing IDs and other overlay kinds are silent no-ops. */
@command("unmark_atom")
export class UnmarkAtomCommand extends RemoveOverlayCommand {
  protected override matches(overlay: Overlay): boolean {
    return overlay instanceof MarkAtomOverlay;
  }
}

export { AddOverlaySnapshotCommand as RemarkAtomCommand };
