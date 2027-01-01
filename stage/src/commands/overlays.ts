/**
 * Overlay commands — undo/redo-able operations on the OverlayManager.
 *
 * By name they are `overlay.add` / `overlay.update` / `overlay.remove` in the
 * command registry (`./catalog/overlay.ts`), reachable over RPC.
 */

import type { MolvisApp } from "../app";
import { copyLines, LineSystemOverlay } from "../overlays/line_system";
import { MarkAtomOverlay } from "../overlays/mark_atom";
import { getOverlayType, listOverlayTypes } from "../overlays/overlay_types";
import type { Overlay } from "../overlays/types";
import { Command } from "./base";

// `overlay.add` builds the decoration overlays registered in
// overlays/overlay_types.ts. Atom marks have their own first-class commands —
// see commands/mark_atom.ts — and are not a registered type, so a caller who
// wants to mark an atom cannot reach for `overlay.add({ type: "mark_atom" })`:
// there is one door per concept.

/** A registered overlay type and the props its `create` takes. */
export interface OverlaySpec {
  readonly type: string;
  readonly props: object;
}

/**
 * What builds `overlay` again after its removal disposed it: the overlay's
 * own snapshot, which keeps its id, else its registered type's `create` with
 * its props. Null for a kind that offers neither: its removal is final.
 */
function restorerOf(app: MolvisApp, overlay: Overlay): (() => Overlay) | null {
  if (overlay.snapshotForRemoval) return overlay.snapshotForRemoval();
  const type = listOverlayTypes().find((t) => t.type === overlay.type);
  const { props } = overlay;
  return type && props ? () => type.create(app, props) : null;
}

function removeOverlay(app: MolvisApp, id: string): void {
  app.overlayManager.remove(id);
  app.events.emit("overlay-removed", { id });
}

/**
 * Build an overlay and add it to the scene. Undo removes it, redo puts it
 * back as it was. Both a first add and a restoration construct a live
 * overlay: only the factory, visibility and registry position survive
 * removal, never a mesh.
 */
export class AddBuiltOverlayCommand<
  T extends Overlay = Overlay,
> extends Command<T> {
  private id?: string;
  private visible = true;
  private index?: number;

  constructor(
    app: MolvisApp,
    private create: () => Overlay,
  ) {
    super(app);
  }

  /** Remember how to put `overlay` back; false when nothing can rebuild it. */
  capture(overlay: Overlay): boolean {
    const create = restorerOf(this.app, overlay);
    if (!create) return false;
    this.create = create;
    this.id = overlay.id;
    this.visible = overlay.visible;
    this.index = this.app.overlayManager.list().indexOf(overlay);
    return true;
  }

  do(): T {
    if (this.id !== undefined && this.app.overlayManager.get(this.id)) {
      throw new Error(`Overlay ${this.id} is already registered`);
    }
    const overlay = this.create() as T;
    try {
      overlay.visible = this.visible;
      // Snap onto the anchor atom (if any) synchronously — `frame-rendered`
      // may not fire again on a static scene.
      this.app.syncAnchoredOverlay(overlay);
    } catch (error) {
      overlay.dispose();
      throw error;
    }
    this.app.overlayManager.add(overlay, { index: this.index });
    // `overlay.remove` can dispose the instance before the first undo.
    this.capture(overlay);
    this.id = overlay.id;
    this.app.events.emit("overlay-added", { overlay });
    return overlay;
  }

  undo(): void {
    if (this.id === undefined) return;
    const overlay = this.app.overlayManager.get(this.id);
    if (!overlay) return;
    this.capture(overlay);
    removeOverlay(this.app, this.id);
  }
}

/**
 * Add an overlay of a registered type.
 * By name: `overlay.add` with `{ type: "arrow3d", props: { from, to } }`.
 */
export class AddOverlayCommand extends AddBuiltOverlayCommand {
  constructor(app: MolvisApp, spec: OverlaySpec) {
    super(app, () => getOverlayType(spec.type).create(app, spec.props));
  }
}

/**
 * Remove an overlay by id. Undo builds it again as it was before removal
 * disposed it ({@link restorerOf}).
 * By name: `overlay.remove` with `{ id: "arrow3d_1" }`.
 */
export class RemoveOverlayCommand extends Command<void> {
  private id: string;
  /** Null: the first run removed nothing, or nothing can rebuild it. */
  private restore?: AddBuiltOverlayCommand | null;

  constructor(app: MolvisApp, args: { id: string }) {
    super(app);
    this.id = args.id;
  }

  protected matches(_overlay: Overlay): boolean {
    return true;
  }

  do(): void {
    const overlay = this.app.overlayManager.get(this.id);
    if (!overlay || !this.matches(overlay)) {
      // Keep the undo snapshot if a registry removal preceded a redo.
      this.restore ??= null;
      return;
    }
    // A no-op must stay harmless if a later call adds this id.
    if (this.restore === null) return;
    const restore = new AddBuiltOverlayCommand(this.app, () => overlay);
    this.restore = restore.capture(overlay) ? restore : null;
    removeOverlay(this.app, this.id);
  }

  undo(): void {
    if (this.restore) this.id = this.restore.do().id;
  }

  isEmpty(): boolean {
    return !this.restore;
  }
}

type UpdatableOverlay = Overlay & {
  props: object;
  update(patch: object): void;
};

/** A detached copy: overlays may hold on to what `update` was given. */
function copyProps(overlay: Overlay | undefined, props: object): object {
  if (
    overlay instanceof LineSystemOverlay &&
    "lines" in props &&
    Array.isArray(props.lines)
  ) {
    return { ...props, lines: copyLines(props.lines) };
  }
  return structuredClone(props);
}

/**
 * Update props on an existing overlay, in place. Undo restores the previous
 * props, also on an instance restored meanwhile.
 * By name: `overlay.update` with `{ id: "arrow3d_1", patch: { color: "#00ff00" } }`.
 */
export class UpdateOverlayCommand extends Command<void> {
  private readonly id: string;
  private readonly patch: object;
  private previous?: object;

  constructor(app: MolvisApp, args: { id: string; patch: object }) {
    super(app);
    this.id = args.id;
    this.patch = copyProps(app.overlayManager.get(this.id), args.patch);
  }

  do(): void {
    this.previous = this.apply(this.patch);
  }

  undo(): void {
    if (this.previous) this.apply(this.previous);
  }

  /** Apply `patch`; returns the props it had before. */
  private apply(patch: object): object | undefined {
    const overlay = this.app.overlayManager.get(this.id) as
      | UpdatableOverlay
      | undefined;
    if (!overlay) return;
    const previous = copyProps(
      overlay,
      overlay instanceof MarkAtomOverlay ? overlay.historyProps : overlay.props,
    );
    const visible = overlay.visible;
    overlay.update(copyProps(overlay, patch));
    overlay.visible = visible;
    try {
      // If the patch changed an atom anchor, resync immediately so the
      // overlay snaps to the new atom rather than waiting on a render.
      this.app.syncAnchoredOverlay(overlay);
    } catch (error) {
      overlay.update(previous);
      overlay.visible = visible;
      this.app.syncAnchoredOverlay(overlay);
      throw error;
    }
    this.app.overlayManager.emit("overlay-changed", { overlay });
    this.app.events.emit("overlay-changed", { overlay });
    return previous;
  }
}
