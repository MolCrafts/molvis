import {
  type AbstractMesh,
  type PointerInfo,
  Quaternion,
  Vector3,
} from "@babylonjs/core";
import type { MolvisApp as Molvis } from "../app";
import { ManipulateCommand } from "../commands/manipulate";
import { EditPoolPositions, ScenePaintTick } from "../edit_pool_positions";
import { TransformGizmo } from "../gizmo/transform_gizmo";
import { ContextMenuController } from "../ui/menus/controller";
import { BaseMode, ModeType } from "./base";
import { CommonMenuItems } from "./menu_items";
import {
  eulerDegreesToQuaternion,
  quaternionToEulerDegrees,
  rotateAroundPivot,
  selectionCentroid,
  translatePoint,
  type Vec3,
} from "./selection_transform";
import type { MenuItem, SceneHit } from "./types";

/** Blender-style tool: G = grab/move, R = rotate. */
export type ManipulateTool = "move" | "rotate";

/** Shared identity for pose resets — never mutated (setPose copies from it). */
const IDENTITY_QUATERNION = Quaternion.Identity();

/** Smallest useful gizmo diameter (Å) — a lone atom still gets a handle. */
const GIZMO_MIN_DIAMETER = 1.5;

/**
 * =============================
 * Manipulate Mode
 * =============================
 */

class ManipulateModeContextMenu extends ContextMenuController {
  constructor(
    app: Molvis,
    private mode: ManipulateMode,
  ) {
    super(app, "molvis-manipulate-menu");
  }

  protected shouldShowMenu(
    _hit: SceneHit | null,
    isDragging: boolean,
  ): boolean {
    return !isDragging;
  }

  protected buildMenuItems(hit: SceneHit | null): MenuItem[] {
    const items: MenuItem[] = [];
    const header = hit ? CommonMenuItems.hitLabel(hit) : null;
    if (header) items.push(header);

    if (this.app.world.sceneIndex.hasUnsavedChanges) {
      if (items.length > 0) items.push(CommonMenuItems.separator());
      items.push(
        CommonMenuItems.button("Save", () => {
          void this.app.commitScene();
        }),
        CommonMenuItems.button("Discard", () => {
          this.app.discardScene();
        }),
      );
    }

    if (items.length > 0) items.push(CommonMenuItems.separator());
    const tool = this.mode.getTool();
    items.push(
      CommonMenuItems.toggle(
        "Move",
        tool === "move",
        () => {
          this.mode.setTool("move");
        },
        { shortcut: "G" },
      ),
      CommonMenuItems.toggle(
        "Rotate",
        tool === "rotate",
        () => {
          this.mode.setTool("rotate");
        },
        { shortcut: "R" },
      ),
    );

    items.push(
      CommonMenuItems.separator(),
      CommonMenuItems.button("Clear", () => {
        this.mode.clearSelection();
      }),
    );
    return CommonMenuItems.appendCommonTail(items, this.app);
  }
}

/**
 * ManipulateMode — transform the live selection (atoms).
 *
 * Selection is **preserved** on enter/leave so Select → Manipulate keeps
 * the highlight. Canvas picks still update selection; only Esc or the
 * context-menu Clear drops it — empty clicks (camera orbit) never do.
 *
 * Transform UX follows Blender's grabber:
 * - **G** / move gizmo — translate selection as a rigid body
 * - **R** / rotation rings — Euler-axis rings around the selection centroid
 * - Panel Euler XYZ (degrees) sets absolute rotation from the last rest pose
 */
class ManipulateMode extends BaseMode {
  private pendingPick: { released: boolean } | null = null;

  /** A null anchor denotes a gizmo drag. Both tools preview from one snapshot. */
  private drag: {
    before: ReadonlyMap<number, Vec3>;
    pivot: Vec3;
    anchor: Vector3 | null;
    previewed: boolean;
  } | null = null;

  private tool: ManipulateTool = "rotate";
  private gizmo: TransformGizmo | null = null;
  private unsubSelection: (() => void) | null = null;

  /** Replaced, never mutated: history can retain the absolute Euler baseline. */
  private restPositions: ReadonlyMap<number, Vec3> = new Map();
  /** Pivot world position at rest (centroid). */
  private restPivot: Vec3 | null = null;
  /** Accumulated orientation applied on top of rest positions. */
  private restQuaternion = Quaternion.Identity();

  /**
   * Position writer and upload tick, bound once on attach (same lesson as the
   * gizmo: never rebuild these per frame). Every drag / Euler / Esc path in
   * this mode goes through them.
   */
  private readonly positions: EditPoolPositions;
  private readonly paintTick: ScenePaintTick;

  constructor(app: Molvis) {
    super(ModeType.Manipulate, app);
    this.positions = new EditPoolPositions(
      app.world.sceneIndex,
      app.styleManager,
    );
    this.paintTick = new ScenePaintTick(
      app.artist,
      app.world.sceneIndex,
      app.world.highlighter,
    );
  }

  public override start(): void {
    super.start();
    // Frame-loaded atoms must be in the edit pool to accept buffer updates.
    this.app.world.sceneIndex.promoteFrameToEditPool();
    // Do NOT clear selection — Select mode hands off the live set.

    this.ensureGizmo();
    this.captureRestFromSelection();

    this.unsubSelection = this.app.world.selectionManager.on(
      "selection-change",
      () => {
        if (!this.drag) this.captureRestFromSelection();
      },
    );
  }

  protected createContextMenuController(): ContextMenuController {
    return new ManipulateModeContextMenu(this.app, this);
  }

  // ── Public API (panel / RPC-friendly) ───────────────────────────

  public getTool(): ManipulateTool {
    return this.tool;
  }

  public setTool(tool: ManipulateTool): void {
    if (this.tool === tool) return;
    this.tool = tool;
    this.gizmo?.setTool(tool);
    this.emitStatus();
  }

  /** Selection centroid in world space, or null when empty. */
  public getCentroid(): Vec3 | null {
    return this.restPivot ? { ...this.restPivot } : null;
  }

  /**
   * Current Euler XYZ degrees of the selection orientation relative to the
   * rest pose captured when the selection last changed.
   */
  public getEulerDegrees(): Vec3 {
    if (this.drag?.anchor === null && this.gizmo) {
      return quaternionToEulerDegrees(this.gizmo.pivotRotation);
    }
    return quaternionToEulerDegrees(this.restQuaternion);
  }

  /**
   * Set absolute Euler XYZ (degrees) for the selection relative to rest.
   * Replaces the gizmo orientation and rewrites atom positions from rest.
   */
  public setEulerDegrees(x: number, y: number, z: number): void {
    if (!this.restPivot || this.restPositions.size === 0) return;
    const before = this.capturePositions(this.restPositions.keys());
    const q = eulerDegreesToQuaternion(x, y, z);
    const pivot = this.restPivot;
    this.previewRotation(this.restPositions, pivot, q);
    this.recordGesture(before, q);
    this.restQuaternion = q;
    this.gizmo?.setPose(pivot, q);
    this.emitStatus();
  }

  public clearSelection(): void {
    void this.app.clearActiveSelectionContent();
    this.app.events.emit("info-text-change", "");
  }

  // ── Selection helpers ───────────────────────────────────────────

  private selectedAtomIds(): number[] {
    const ids = new Set(this.app.world.selectionManager.getSelectedAtomIds());
    // Bonds alone still imply their endpoints (fence/select bond workflow).
    for (const bondId of this.app.world.selectionManager.getSelectedBondIds()) {
      const ends = this.world.sceneIndex.topology.endpoints(bondId);
      if (ends) {
        ids.add(ends[0]);
        ids.add(ends[1]);
      }
    }
    return [...ids];
  }

  private capturePositions(ids: Iterable<number>): ReadonlyMap<number, Vec3> {
    const positions = new Map<number, Vec3>();
    for (const id of ids) {
      const p = this.readAtomPosition(id);
      if (p) positions.set(id, p);
    }
    return positions;
  }

  private captureRestFromSelection(): void {
    this.setRest(this.capturePositions(this.selectedAtomIds()));
  }

  private setRest(
    positions: ReadonlyMap<number, Vec3>,
    rotation = IDENTITY_QUATERNION,
  ): void {
    this.restPositions = positions;
    this.restPivot = selectionCentroid([...positions.values()]);
    this.restQuaternion = rotation;
    if (this.restPivot) {
      this.gizmo?.show(this.restPivot, this.gizmoDiameter());
      this.gizmo?.setPose(this.restPivot, rotation);
    } else {
      this.gizmo?.hide();
    }
    this.emitStatus();
  }

  /** Keep the current selection, even when history addresses a different group. */
  private restorePose(
    rest: ReadonlyMap<number, Vec3>,
    rotation: Quaternion,
  ): void {
    const ids = this.selectedAtomIds();
    if (ids.length === rest.size && ids.every((id) => rest.has(id))) {
      this.setRest(rest, rotation);
    } else {
      this.setRest(this.capturePositions(ids));
    }
  }

  private recordGesture(
    before: ReadonlyMap<number, Vec3>,
    euler?: Quaternion,
  ): ReadonlyMap<number, Vec3> | null {
    const after = this.capturePositions(before.keys());
    let changed = false;
    for (const [id, p] of after) {
      const prev = before.get(id);
      if (prev && (p.x !== prev.x || p.y !== prev.y || p.z !== prev.z)) {
        changed = true;
        break;
      }
    }
    // A lone atom or atoms on the rotation axis can stay fixed while the
    // panel's absolute orientation changes. Undo must still restore that pose.
    if (!changed && (!euler || euler.equals(this.restQuaternion))) return null;

    // Euler edits share their absolute baseline. A finished drag bakes a new one.
    const { app, restPositions, restQuaternion } = this;
    app.commandManager.execute(
      new ManipulateCommand(
        app,
        before,
        after,
        (undo) => {
          const mode = app.mode;
          if (!(mode instanceof ManipulateMode)) return;
          if (undo) mode.restorePose(restPositions, restQuaternion);
          else if (euler) mode.restorePose(restPositions, euler);
          else mode.restorePose(after, IDENTITY_QUATERNION);
        },
        () => {
          // Revert any live preview before history writes its own atoms, even
          // if the two selections only partly overlap.
          const mode = app.mode;
          if (mode instanceof ManipulateMode) mode.endDrag(true);
        },
      ),
    );
    return after;
  }

  /**
   * Live atom centre from the impostor instance buffer, else meta.position.
   * Buffer is what is on canvas — avoids gizmo parking at a stale/zero meta.
   */
  private readAtomPosition(atomId: number): Vec3 | null {
    const { metaRegistry, meshRegistry } = this.world.sceneIndex;
    const meta = metaRegistry.atoms.getMeta(atomId)?.position;
    const data = meshRegistry.getAtomState()?.read(atomId, "instanceData");
    if (data) {
      const [x, y, z] = data;
      // Preserve full precision for undo when the canvas agrees with meta.
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(z) &&
        (!meta ||
          Math.fround(meta.x) !== x ||
          Math.fround(meta.y) !== y ||
          Math.fround(meta.z) !== z)
      ) {
        return { x, y, z };
      }
    }
    return meta ? { x: meta.x, y: meta.y, z: meta.z } : null;
  }

  private emitStatus(): void {
    const n = this.restPositions.size;
    if (n === 0) {
      this.app.events.emit(
        "info-text-change",
        "Manipulate: select atoms (Select mode or click), G move · R rotate",
      );
      return;
    }
    const e = this.getEulerDegrees();
    this.app.events.emit(
      "info-text-change",
      `${n} atom${n === 1 ? "" : "s"} · ${this.tool === "move" ? "Move (G)" : "Rotate (R)"} · Euler ${e.x.toFixed(1)}° ${e.y.toFixed(1)}° ${e.z.toFixed(1)}°`,
    );
  }

  // ── Gizmo lifecycle ─────────────────────────────────────────────

  private ensureGizmo(): void {
    if (this.gizmo) return;
    // World-axis-locked move/rotate pair; binding, pivot and utility layer
    // all live in TransformGizmo — this mode only feeds it selection state.
    this.gizmo = new TransformGizmo(this.scene, {
      onDragStart: () => this.onGizmoDragStart(),
      onDrag: () => this.onGizmoDrag(),
      onDragEnd: () => this.onGizmoDragEnd(),
    });
    this.gizmo.setTool(this.tool);
  }

  /**
   * World-space gizmo diameter: about half the selection span (never
   * wrapping it), floored so a single atom still gets a graspable handle.
   * World-anchored so zooming the camera scales the gizmo with the
   * molecule.
   */
  private gizmoDiameter(): number {
    const pivot = this.restPivot;
    if (!pivot) return GIZMO_MIN_DIAMETER;
    let maxR = 0;
    for (const p of this.restPositions.values()) {
      maxR = Math.max(
        maxR,
        Math.hypot(p.x - pivot.x, p.y - pivot.y, p.z - pivot.z),
      );
    }
    return Math.max(maxR, GIZMO_MIN_DIAMETER);
  }

  private beginDrag(anchor: Vector3 | null): void {
    const before = this.capturePositions(this.selectedAtomIds());
    const pivot = selectionCentroid([...before.values()]);
    if (!pivot) return;
    this.drag = { before, pivot, anchor, previewed: false };
    this.world.camera.detachControl();
  }

  private onGizmoDragStart(): void {
    this.pendingPick = null;
    this.beginDrag(null);
    if (this.drag) this.gizmo?.setPose(this.drag.pivot, IDENTITY_QUATERNION);
  }

  private onGizmoDrag(): void {
    const { gizmo, drag } = this;
    if (!drag || drag.anchor || !gizmo) return;
    const { before, pivot } = drag;
    if (this.tool === "move") {
      const pos = gizmo.pivotPosition;
      const delta = {
        x: pos.x - pivot.x,
        y: pos.y - pivot.y,
        z: pos.z - pivot.z,
      };
      this.preview(before, (p) => translatePoint(p, delta));
    } else {
      this.previewRotation(before, pivot, gizmo.pivotRotation);
    }
    drag.previewed = true;
  }

  private onGizmoDragEnd(): void {
    if (this.drag?.anchor === null) this.endDrag(false);
  }

  private previewRotation(
    rest: ReadonlyMap<number, Vec3>,
    pivot: Vec3,
    rotation: Quaternion,
  ): void {
    // A drag event can carry zero rotation. Subtracting and re-adding the
    // pivot would introduce rounding changes and create a spurious undo.
    const identity = rotation.equals(IDENTITY_QUATERNION);
    this.preview(rest, (p) =>
      identity ? p : rotateAroundPivot(p, pivot, rotation),
    );
  }

  private preview(
    rest: ReadonlyMap<number, Vec3>,
    transform: (p: Vec3) => Vec3,
  ): void {
    for (const [atomId, p] of rest) {
      const next = transform(p);
      this.positions.writeAtom(atomId, next.x, next.y, next.z);
    }
    this.positions.refreshBondsAround(rest.keys());
    this.paintTick.flush();
  }

  private endDrag(cancel: boolean): void {
    const drag = this.drag;
    if (!drag) return;
    // Babylon can dispatch drag-end synchronously from releaseDrag().
    this.drag = null;
    if (cancel && !drag.anchor) {
      this.gizmo?.positionGizmo.releaseDrag();
      this.gizmo?.rotationGizmo.releaseDrag();
    }
    this.world.camera.attachControl(
      this.world.scene.getEngine().getRenderingCanvas(),
      true,
    );
    if (drag.previewed && cancel) this.preview(drag.before, (p) => p);
    const after =
      drag.previewed && !cancel ? this.recordGesture(drag.before) : null;
    if (after) this.restorePose(after, IDENTITY_QUATERNION);
    else this.restorePose(this.restPositions, this.restQuaternion);
  }

  private disposeGizmo(): void {
    this.gizmo?.dispose();
    this.gizmo = null;
  }

  // ── Canvas pick → selection ─────────────────────────────────────

  private selectAtom(mesh: AbstractMesh, thinIndex: number): void {
    const meta = this.world.sceneIndex.getMeta(mesh.uniqueId, thinIndex);
    if (meta?.type !== "atom") return;
    this.app.world.selectionManager.apply({
      type: "replace",
      atoms: [meta.atomId],
    });
  }

  private selectBond(mesh: AbstractMesh, thinIndex: number): void {
    const meta = this.world.sceneIndex.getMeta(mesh.uniqueId, thinIndex);
    if (meta?.type !== "bond") return;
    this.app.world.selectionManager.apply({
      type: "replace",
      bonds: [meta.bondId],
    });
  }

  // ── Pointer / keyboard ──────────────────────────────────────────

  override async _on_pointer_down(pointerInfo: PointerInfo): Promise<void> {
    super._on_pointer_down(pointerInfo);

    if (pointerInfo.event.button !== 0) return;

    // Let gizmo utility-layer handles consume their own picks.
    if (this.gizmo?.isPointerActive) {
      return;
    }

    const pick = { released: false };
    this.pendingPick = pick;
    const hit = await this.pickHit();
    if (this.pendingPick !== pick) return;
    this.pendingPick = null;
    if (hit && hit.type === "atom" && hit.mesh) {
      const thinIndex = hit.thinInstanceIndex ?? -1;
      const meta = this.world.sceneIndex.getMeta(hit.mesh.uniqueId, thinIndex);
      if (meta?.type !== "atom") return;

      // Keep multi-selection when clicking an already-selected atom (Blender).
      const alreadySelected = this.app.world.selectionManager
        .getSelectedAtomIds()
        .has(meta.atomId);
      if (!alreadySelected) {
        this.selectAtom(hit.mesh, thinIndex);
      }

      // A late pick can still select the atom, but cannot start a drag.
      if (pick.released) return;

      // Free drag: whole current selection as a rigid body on the screen plane.
      const anchor = this.readAtomPosition(meta.atomId) ?? meta.position;
      this.beginDrag(new Vector3(anchor.x, anchor.y, anchor.z));
      return;
    }

    if (hit && hit.type === "bond" && hit.mesh) {
      this.selectBond(hit.mesh, hit.thinInstanceIndex ?? -1);
      return;
    }

    // Empty click keeps the selection: it was handed off from Select mode
    // and clicking through to orbit the camera must not drop it. Esc (or
    // the context-menu Clear) is the explicit clear gesture here.
  }

  override async _on_pointer_move(pointerInfo: PointerInfo): Promise<void> {
    const drag = this.drag;
    if (!drag) {
      await super._on_pointer_move(pointerInfo);
      return;
    }
    if (!drag.anchor) return;

    const pointer = this.projectPointerOnScreenPlane(drag.anchor);
    if (!pointer) return;
    const delta = pointer.subtract(drag.anchor);
    this.preview(drag.before, (p) => translatePoint(p, delta));
    drag.previewed = true;

    // Keep the gizmo riding on the selection during a free drag.
    this.gizmo?.setPose(translatePoint(drag.pivot, delta), IDENTITY_QUATERNION);

    const n = drag.before.size;
    this.app.events.emit(
      "info-text-change",
      `Moving ${n} atom${n === 1 ? "" : "s"} · Δ (${delta.x.toFixed(2)}, ${delta.y.toFixed(2)}, ${delta.z.toFixed(2)})`,
    );
  }

  override async _on_pointer_up(pointerInfo: PointerInfo): Promise<void> {
    if (pointerInfo.event.button === 0 && this.pendingPick) {
      this.pendingPick.released = true;
    }
    await super._on_pointer_up(pointerInfo);

    if (pointerInfo.event.button === 0 && this.drag?.anchor)
      this.endDrag(false);
  }

  public hasUnsavedChanges(): boolean {
    return this.app.world.sceneIndex.hasUnsavedChanges;
  }

  protected override _on_press_escape(): void {
    if (this.pendingPick || this.drag) {
      this.pendingPick = null;
      this.endDrag(true);
      return;
    }
    this.app.setMode("select");
    this.app.syncHighlightFromActive();
  }

  protected override _on_press_ctrl_z(): void {
    void this.app.commandManager.undo();
  }

  protected override _on_press_ctrl_y(): void {
    void this.app.commandManager.redo();
  }

  /** Blender grab — enable translate gizmo. */
  protected override _on_press_g(): void {
    this.setTool("move");
  }

  /** Blender rotate — enable rotation rings. */
  protected override _on_press_r(): void {
    this.setTool("rotate");
  }

  public override finish(): void {
    this.pendingPick = null;
    this.unsubSelection?.();
    this.unsubSelection = null;
    this.endDrag(true);
    this.disposeGizmo();
    this.restPositions = new Map();
    this.restPivot = null;
    // Preserve live selection across mode switches — do not clear.
    super.finish();
  }
}

export { ManipulateMode };
