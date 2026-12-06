/**
 * Overlay commands — undo/redo-able operations on the OverlayManager.
 *
 * By name they are `overlay.add` / `overlay.update` / `overlay.remove` in the
 * command registry (`./catalog/overlay.ts`), reachable over RPC.
 */

import type { MolvisApp } from "../app";
import { Arrow2DOverlay } from "../overlays/arrow2d";
import { Arrow3DOverlay } from "../overlays/arrow3d";
import { TextLabelOverlay } from "../overlays/text_label";
import type {
  Arrow2DProps,
  Arrow3DProps,
  Overlay,
  TextLabelProps,
  VectorFieldProps,
} from "../overlays/types";
import { VectorFieldOverlay } from "../overlays/vector_field";
import { Command } from "./base";

// ── Factory helper ────────────────────────────────────────────────────────────
//
// `add_overlay` handles the generic decoration overlays. Atom marks have their
// own first-class commands — see commands/mark_atom.ts. Keeping those out of
// this union means a caller who wants to mark an atom cannot accidentally
// reach for `add_overlay({ type: "mark_atom" })`: there is one door per concept.

type OverlaySpec =
  | ({ type: "arrow3d" } & Arrow3DProps)
  | ({ type: "arrow2d" } & Arrow2DProps)
  | ({ type: "text_label" } & TextLabelProps)
  | ({ type: "vector_field" } & VectorFieldProps);

function buildOverlay(app: MolvisApp, spec: OverlaySpec): Overlay {
  const scene = app.scene;
  switch (spec.type) {
    case "arrow3d":
      return Arrow3DOverlay.create(scene, spec);
    case "arrow2d":
      return Arrow2DOverlay.create(scene, spec);
    case "text_label":
      return TextLabelOverlay.create(
        scene,
        spec,
        app.overlayManager.labelTexture,
      );
    case "vector_field":
      return VectorFieldOverlay.create(scene, spec);
  }
}

/** The spec that rebuilds `overlay`, or `null` for a kind add cannot build. */
function specOf(overlay: Overlay): OverlaySpec | null {
  const kinds = ["arrow3d", "arrow2d", "text_label", "vector_field"];
  const props = (overlay as unknown as { props?: object }).props;
  return kinds.includes(overlay.type) && props
    ? ({ type: overlay.type, ...props } as OverlaySpec)
    : null;
}

/** Build `spec`, add it to the scene and announce it. */
function addBuilt(app: MolvisApp, spec: OverlaySpec): Overlay {
  const overlay = buildOverlay(app, spec);
  app.overlayManager.add(overlay);
  // Snap onto the anchor atom (if any) synchronously — see MarkAtomCommand.
  app.syncAnchoredOverlay(overlay);
  app.events.emit("overlay-added", { overlay });
  return overlay;
}

function removeOverlay(app: MolvisApp, id: string): void {
  app.overlayManager.remove(id);
  app.events.emit("overlay-removed", { id });
}

// ── AddOverlayCommand ─────────────────────────────────────────────────────────

/**
 * Add an overlay. Undo removes it; redo builds it again from the spec.
 * By name: `overlay.add` with `{ type: "arrow3d", from: [...], to: [...] }`.
 */
export class AddOverlayCommand extends Command<Overlay> {
  private _added: Overlay | null = null;

  constructor(
    app: MolvisApp,
    private readonly _spec: OverlaySpec,
  ) {
    super(app);
  }

  do(): Overlay {
    this._added = addBuilt(this.app, this._spec);
    return this._added;
  }

  undo(): void {
    if (this._added) removeOverlay(this.app, this._added.id);
  }
}

// ── RemoveOverlayCommand ──────────────────────────────────────────────────────

/**
 * Remove an overlay by id. Removal disposes it, so undo builds it again from
 * its type and props (an overlay kind add cannot build stays removed).
 * By name: `overlay.remove` with `{ id: "arrow3d_1" }`.
 */
export class RemoveOverlayCommand extends Command<void> {
  private _id: string;
  private _spec: OverlaySpec | null = null;

  constructor(app: MolvisApp, args: { id: string }) {
    super(app);
    this._id = args.id;
  }

  do(): void {
    const overlay = this.app.overlayManager.get(this._id);
    if (overlay) this._spec = specOf(overlay);
    removeOverlay(this.app, this._id);
  }

  undo(): void {
    if (this._spec) this._id = addBuilt(this.app, this._spec).id;
  }
}

// ── UpdateOverlayCommand ──────────────────────────────────────────────────────

/**
 * Update props on an existing overlay. Undo restores the previous props.
 * By name: `overlay.update` with `{ id: "arrow3d_1", patch: { color: "#00ff00" } }`.
 */
export class UpdateOverlayCommand extends Command<void> {
  private _prevProps: Record<string, unknown> | null = null;

  constructor(
    app: MolvisApp,
    private readonly _args: { id: string; patch: Record<string, unknown> },
  ) {
    super(app);
  }

  do(): void {
    const props = this.patch(this._args.patch);
    this._prevProps ??= props;
  }

  undo(): void {
    if (this._prevProps) this.patch(this._prevProps);
  }

  /** Apply `patch`; returns the props it had before (if it exposes them). */
  private patch(
    patch: Record<string, unknown>,
  ): Record<string, unknown> | null {
    const overlay = this.app.overlayManager.get(this._args.id);
    if (!overlay) return null;
    const typed = overlay as unknown as {
      props?: Record<string, unknown>;
      update(patch: Record<string, unknown>): void;
    };
    const before = typed.props ? { ...typed.props } : null;
    typed.update(patch);
    // If the patch changed an atom anchor, resync immediately so the
    // overlay snaps to the new atom rather than waiting on a render.
    this.app.syncAnchoredOverlay(overlay);
    this.app.events.emit("overlay-changed", { overlay });
    return before;
  }
}
