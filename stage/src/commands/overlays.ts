/**
 * Overlay commands — undo/redo-able operations on the OverlayManager.
 *
 * These commands are registered with the @command decorator so they can be
 * invoked via app.execute("add_overlay", props) from TypeScript and Python.
 */

import type { MolvisApp } from "../app";
import { Arrow2DOverlay } from "../overlays/arrow2d";
import { Arrow3DOverlay } from "../overlays/arrow3d";
import { copyLines, LineSystemOverlay } from "../overlays/line_system";
import { MarkAtomOverlay } from "../overlays/mark_atom";
import { TextLabelOverlay } from "../overlays/text_label";
import type {
  Arrow2DProps,
  Arrow3DProps,
  Overlay,
  TextLabelProps,
  VectorFieldProps,
} from "../overlays/types";
import { VectorFieldOverlay } from "../overlays/vector_field";
import { Command, type CommandExecution, command } from "./base";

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

function removeOverlay(app: MolvisApp, id: string): void {
  app.overlayManager.remove(id);
  app.events.emit("overlay-removed", { id });
}

/**
 * Both a first add and a restoration construct a live overlay. Only the
 * factory, visibility and registry position survive removal, never a mesh.
 */
export class AddOverlaySnapshotCommand<
  T extends Overlay = Overlay,
> extends Command<T> {
  private create: () => Overlay;
  private id?: string;
  private visible = true;
  private index?: number;

  constructor(app: MolvisApp, source: T | (() => T)) {
    super(app);
    this.create = typeof source === "function" ? source : this.capture(source);
  }

  private capture(
    overlay: Overlay,
    index = this.app.overlayManager.list().indexOf(overlay),
  ): () => Overlay {
    const create = overlay.snapshotForRemoval?.();
    if (typeof create !== "function") {
      throw new Error(`Overlay ${overlay.id} has no restoration factory`);
    }
    this.id = overlay.id;
    this.visible = overlay.visible;
    this.index = index;
    return create;
  }

  do(execution: CommandExecution = "history"): T {
    if (this.id !== undefined && this.app.overlayManager.get(this.id)) {
      throw new Error(`Overlay ${this.id} is already registered`);
    }
    const overlay = this.create() as T;
    try {
      if (this.id !== undefined && overlay.id !== this.id) {
        throw new Error(`Expected to restore ${this.id}, got ${overlay.id}`);
      }
      overlay.visible = this.visible;
      this.app.syncAnchoredOverlay(overlay);
      // A registry removal can dispose the instance before the first undo.
      if (execution === "history" && this.id === undefined) {
        this.create = this.capture(overlay, this.app.overlayManager.size);
      }
    } catch (error) {
      overlay.dispose();
      throw error;
    }
    this.id = overlay.id;
    this.app.overlayManager.add(overlay, this.index);
    this.app.events.emit("overlay-added", { overlay });
    return overlay;
  }

  undo(): void {
    if (this.id === undefined) return;
    const overlay = this.app.overlayManager.get(this.id);
    if (!overlay) return;
    this.create = this.capture(overlay);
    removeOverlay(this.app, this.id);
  }
}

/** Add an overlay. Undo removes it, redo rebuilds it with the same ID. */
@command("add_overlay")
export class AddOverlayCommand extends AddOverlaySnapshotCommand {
  constructor(app: MolvisApp, args: OverlaySpec) {
    super(app, () => buildOverlay(app, structuredClone(args)));
  }
}

/** Remove an overlay by ID. Undo restores its state before disposal. */
@command("remove_overlay")
export class RemoveOverlayCommand extends Command<void> {
  private readonly id: string;
  private restore?: AddOverlaySnapshotCommand | null;

  constructor(
    app: MolvisApp,
    args: { id: string; _snapshot?: Overlay | null },
  ) {
    super(app);
    this.id = args.id;
  }

  protected matches(_overlay: Overlay): boolean {
    return true;
  }

  do(execution: CommandExecution = "history"): void {
    // A no-op must stay harmless if a later registry call adds this ID.
    if (this.restore === null) return;
    const overlay = this.app.overlayManager.get(this.id);
    if (!overlay) {
      // Keep the original undo snapshot if a registry removal preceded redo.
      this.restore ??= null;
      return;
    }
    if (!this.matches(overlay)) {
      this.restore = null;
      return;
    }
    if (execution === "history") {
      this.restore = new AddOverlaySnapshotCommand(this.app, overlay);
    }
    removeOverlay(this.app, this.id);
  }

  undo(): void {
    this.restore?.do();
  }
}

type UpdatableOverlay = Overlay & {
  props: object;
  update(patch: object): void;
};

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

/** Update existing props in place, including on a newly restored instance. */
@command("update_overlay")
export class UpdateOverlayCommand extends Command<void> {
  private readonly id: string;
  private readonly patch: object;
  private previous?: object;

  constructor(
    app: MolvisApp,
    args: {
      id: string;
      patch: Record<string, unknown>;
      _prevProps?: Record<string, unknown>;
    },
  ) {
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
    overlay.update(structuredClone(patch));
    overlay.visible = visible;
    try {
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
