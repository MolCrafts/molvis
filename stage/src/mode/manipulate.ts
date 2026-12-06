import {
  type AbstractMesh,
  type PointerInfo,
  Quaternion,
  Vector3,
} from "@babylonjs/core";
import type { MolvisApp as Molvis } from "../app";
import { MoveAtomsCommand } from "../commands/move_atoms";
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
  // Free drag on screen plane (whole selection when multi-selected)
  private isDragging = false;
  private dragPlaneAnchor: Vector3 | null = null;
  private freeDragAtomIds: number[] = [];
  private freeDragRest = new Map<number, Vec3>();
  /** Selection centroid at free-drag start — the gizmo follows it + delta. */
  private freeDragCentroid: Vec3 | null = null;

  private tool: ManipulateTool = "rotate";
  private gizmo: TransformGizmo | null = null;
  private unsubSelection: (() => void) | null = null;

  /** Snapshot of atom positions at gizmo drag start (or Euler rest). */
  private restPositions = new Map<number, Vec3>();
  /** Pivot world position at rest (centroid). */
  private restPivot: Vec3 | null = null;
  /** Accumulated orientation applied on top of rest positions. */
  private restQuaternion = Quaternion.Identity();
  private applyingGizmo = false;
  private gizmoDragActive = false;
  /** Atom positions when the current drag began (its undo). */
  private dragStart = new Map<number, Vec3>();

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
      app.primary.highlighter,
    );
  }

  public override start(): void {
    super.start();
    // Frame-loaded atoms must be in the edit pool to accept buffer updates.
    this.app.world.sceneIndex.promoteFrameToEditPool();
    // Do NOT clear selection — Select mode hands off the live set.

    this.ensureGizmo();
    this.captureRestFromSelection();
    this.syncGizmoToSelection();

    this.unsubSelection = this.app.primary.selection.on(
      "selection-change",
      () => {
        if (this.gizmoDragActive || this.applyingGizmo) return;
        this.captureRestFromSelection();
        this.syncGizmoToSelection();
        this.emitStatus();
      },
    );
    this.emitStatus();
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
    return quaternionToEulerDegrees(this.restQuaternion);
  }

  /**
   * Set absolute Euler XYZ (degrees) for the selection relative to rest.
   * Replaces the gizmo orientation and rewrites atom positions from rest.
   */
  public setEulerDegrees(x: number, y: number, z: number): void {
    if (!this.restPivot || this.restPositions.size === 0) return;
    const q = eulerDegreesToQuaternion(x, y, z);
    this.restQuaternion = q;
    this.applyRestTransform(q, this.restPivot);
    // applyRestTransform already flushes GPU; mirror the pose on the gizmo.
    this.gizmo?.setPose(this.restPivot, q);
    this.emitStatus();
  }

  public clearSelection(): void {
    void this.app.clearActiveSelectionContent();
    this.app.events.emit("info-text-change", "");
  }

  // ── Selection helpers ───────────────────────────────────────────

  private selectedAtomIds(): number[] {
    const ids = new Set(this.app.primary.selection.getSelectedAtomIds());
    // Bonds alone still imply their endpoints (fence/select bond workflow).
    for (const bondId of this.app.primary.selection.getSelectedBondIds()) {
      const ends = this.world.sceneIndex.topology.endpoints(bondId);
      if (ends) {
        ids.add(ends[0]);
        ids.add(ends[1]);
      }
    }
    return [...ids];
  }

  private captureRestFromSelection(): void {
    this.restPositions.clear();
    this.restQuaternion = Quaternion.Identity();
    const atoms = this.selectedAtomIds();
    const positions: Vec3[] = [];
    for (const atomId of atoms) {
      // Prefer live GPU buffer (canvas WYSIWYG); fall back to meta.
      const p = this.readAtomPosition(atomId);
      if (!p) continue;
      this.restPositions.set(atomId, p);
      positions.push(p);
    }
    this.restPivot = selectionCentroid(positions);
  }

  /**
   * Live atom centre from the impostor instance buffer, else meta.position.
   * Buffer is what is on canvas — avoids gizmo parking at a stale/zero meta.
   */
  private readAtomPosition(atomId: number): Vec3 | null {
    const atomState = this.world.sceneIndex.meshRegistry.getAtomState();
    if (atomState) {
      const indices = atomState.renderIndicesForLogicalId(atomId);
      const idx = indices[0];
      if (idx !== undefined) {
        const buf = atomState.buffers.get("instanceData");
        if (buf) {
          const base = idx * buf.stride;
          const x = buf.data[base];
          const y = buf.data[base + 1];
          const z = buf.data[base + 2];
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            return { x, y, z };
          }
        }
      }
    }
    const meta = this.findAtomMeta(atomId);
    if (!meta) return null;
    return {
      x: meta.position.x,
      y: meta.position.y,
      z: meta.position.z,
    };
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

  private syncGizmoToSelection(): void {
    if (!this.gizmo) return;
    if (!this.restPivot || this.restPositions.size === 0) {
      this.gizmo.hide();
      return;
    }
    // show() parks the pivot at the centroid with identity rotation, so the
    // Euler panel restarts from the rest pose.
    this.restQuaternion = Quaternion.Identity();
    this.gizmo.show(this.restPivot, this.gizmoDiameter());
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

  private onGizmoDragStart(): void {
    this.gizmoDragActive = true;
    // Snapshot atom positions at drag start; zero the pivot orientation so
    // the rotation gizmo reports a pure delta from this gesture.
    this.captureRestFromSelection();
    this.dragStart = new Map(this.restPositions);
    if (this.restPivot) {
      this.gizmo?.setPose(this.restPivot, Quaternion.Identity());
    }
    this.world.camera.detachControl();
  }

  private onGizmoDrag(): void {
    const gizmo = this.gizmo;
    if (!this.gizmoDragActive || !gizmo || !this.restPivot) return;
    if (this.restPositions.size === 0) return;
    this.applyingGizmo = true;

    if (this.tool === "move") {
      const pos = gizmo.pivotPosition;
      const delta = {
        x: pos.x - this.restPivot.x,
        y: pos.y - this.restPivot.y,
        z: pos.z - this.restPivot.z,
      };
      for (const [atomId, rest] of this.restPositions) {
        this.positions.writeAtom(
          atomId,
          rest.x + delta.x,
          rest.y + delta.y,
          rest.z + delta.z,
        );
      }
    } else {
      const q = gizmo.pivotRotation.clone();
      this.restQuaternion = q;
      for (const [atomId, rest] of this.restPositions) {
        const next = rotateAroundPivot(rest, this.restPivot, q);
        this.positions.writeAtom(atomId, next.x, next.y, next.z);
      }
    }

    this.positions.refreshBondsAround(this.restPositions.keys());
    // CPU buffers are dirty — must upload or the canvas never moves.
    this.paintTick.flush();
    this.applyingGizmo = false;
  }

  private onGizmoDragEnd(): void {
    this.gizmoDragActive = false;
    const start = this.dragStart;
    this.dragStart = new Map();
    // Bake current world positions as the new rest so Euler panel restarts at 0.
    this.captureRestFromSelection();
    // The whole drag is one undo step.
    void this.app.commandManager.execute(
      new MoveAtomsCommand(
        this.positions,
        this.paintTick,
        start,
        new Map(this.restPositions),
      ),
    );
    this.restQuaternion = Quaternion.Identity();
    if (this.restPivot) {
      this.gizmo?.setPose(this.restPivot, Quaternion.Identity());
    } else {
      this.gizmo?.hide();
    }
    this.world.camera.attachControl(
      this.world.scene.getEngine().getRenderingCanvas(),
      true,
    );
    this.emitStatus();
  }

  private applyRestTransform(q: Quaternion, pivot: Vec3): void {
    for (const [atomId, rest] of this.restPositions) {
      const next = rotateAroundPivot(rest, pivot, q);
      this.positions.writeAtom(atomId, next.x, next.y, next.z);
    }
    this.positions.refreshBondsAround(this.restPositions.keys());
    this.paintTick.flush();
  }

  private disposeGizmo(): void {
    this.gizmo?.dispose();
    this.gizmo = null;
  }

  // ── Canvas pick → selection ─────────────────────────────────────

  private selectAtom(mesh: AbstractMesh, thinIndex: number): void {
    const meta = this.world.sceneIndex.getMeta(mesh.uniqueId, thinIndex);
    if (meta?.type !== "atom") return;
    this.app.primary.selection.apply({
      type: "replace",
      atoms: [meta.atomId],
    });
  }

  private selectBond(mesh: AbstractMesh, thinIndex: number): void {
    const meta = this.world.sceneIndex.getMeta(mesh.uniqueId, thinIndex);
    if (meta?.type !== "bond") return;
    this.app.primary.selection.apply({
      type: "replace",
      bonds: [meta.bondId],
    });
  }

  private findAtomMeta(atomId: number) {
    return this.world.sceneIndex.metaRegistry.atoms.getMeta(atomId);
  }

  // ── Pointer / keyboard ──────────────────────────────────────────

  override async _on_pointer_down(pointerInfo: PointerInfo): Promise<void> {
    super._on_pointer_down(pointerInfo);

    if (pointerInfo.event.button !== 0) return;

    // Let gizmo utility-layer handles consume their own picks.
    if (this.gizmo?.isPointerActive) {
      return;
    }

    const hit = await this.pickHit();
    if (hit && hit.type === "atom" && hit.mesh) {
      const thinIndex = hit.thinInstanceIndex ?? -1;
      const meta = this.world.sceneIndex.getMeta(hit.mesh.uniqueId, thinIndex);
      if (meta?.type !== "atom") return;

      // Keep multi-selection when clicking an already-selected atom (Blender).
      const alreadySelected = this.app.primary.selection
        .getSelectedAtomIds()
        .has(meta.atomId);
      if (!alreadySelected) {
        this.selectAtom(hit.mesh, thinIndex);
      }

      // Free drag: whole current selection as a rigid body on the screen plane.
      this.freeDragAtomIds = this.selectedAtomIds();
      this.freeDragRest.clear();
      for (const atomId of this.freeDragAtomIds) {
        const p = this.readAtomPosition(atomId);
        if (!p) continue;
        this.freeDragRest.set(atomId, p);
      }
      this.freeDragCentroid = selectionCentroid([
        ...this.freeDragRest.values(),
      ]);
      const anchor = this.readAtomPosition(meta.atomId) ?? {
        x: meta.position.x,
        y: meta.position.y,
        z: meta.position.z,
      };
      this.dragPlaneAnchor = new Vector3(anchor.x, anchor.y, anchor.z);
      this.world.camera.detachControl();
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
    if (this.gizmoDragActive) return;

    if (!this.dragPlaneAnchor || this.freeDragRest.size === 0) {
      await super._on_pointer_move(pointerInfo);
      return;
    }

    this.isDragging = true;

    const pointer = this.projectPointerOnScreenPlane(this.dragPlaneAnchor);
    if (!pointer) return;

    const delta = {
      x: pointer.x - this.dragPlaneAnchor.x,
      y: pointer.y - this.dragPlaneAnchor.y,
      z: pointer.z - this.dragPlaneAnchor.z,
    };

    for (const [atomId, rest] of this.freeDragRest) {
      this.positions.writeAtom(
        atomId,
        rest.x + delta.x,
        rest.y + delta.y,
        rest.z + delta.z,
      );
    }
    this.positions.refreshBondsAround(this.freeDragRest.keys());
    this.paintTick.flush();

    // Keep the gizmo riding on the selection instead of parking at the
    // drag-start centroid and snapping over on release.
    if (this.freeDragCentroid) {
      this.gizmo?.setPose(
        {
          x: this.freeDragCentroid.x + delta.x,
          y: this.freeDragCentroid.y + delta.y,
          z: this.freeDragCentroid.z + delta.z,
        },
        IDENTITY_QUATERNION,
      );
    }

    const n = this.freeDragRest.size;
    this.app.events.emit(
      "info-text-change",
      `Moving ${n} atom${n === 1 ? "" : "s"} · Δ (${delta.x.toFixed(2)}, ${delta.y.toFixed(2)}, ${delta.z.toFixed(2)})`,
    );
  }

  override async _on_pointer_up(pointerInfo: PointerInfo): Promise<void> {
    await super._on_pointer_up(pointerInfo);

    if (pointerInfo.event.button !== 0) return;

    if (this.isDragging && this.freeDragRest.size > 0) {
      // Keep selection after free-drag so the gizmo stays on the group.
      this.captureRestFromSelection();
      this.syncGizmoToSelection();
      this.emitStatus();
    }

    this.world.camera.attachControl(
      this.world.scene.getEngine().getRenderingCanvas(),
      true,
    );
    this.isDragging = false;
    this.dragPlaneAnchor = null;
    this.freeDragAtomIds = [];
    this.freeDragRest.clear();
    this.freeDragCentroid = null;
  }

  public hasUnsavedChanges(): boolean {
    return this.app.world.sceneIndex.hasUnsavedChanges;
  }

  protected override _on_press_escape(): void {
    if (this.isDragging || this.freeDragRest.size > 0) {
      for (const [atomId, rest] of this.freeDragRest) {
        this.positions.writeAtom(atomId, rest.x, rest.y, rest.z);
      }
      if (this.freeDragRest.size > 0) {
        this.positions.refreshBondsAround(this.freeDragRest.keys());
        this.paintTick.flush();
      }
      this.world.camera.attachControl(
        this.world.scene.getEngine().getRenderingCanvas(),
        true,
      );
      this.isDragging = false;
      this.dragPlaneAnchor = null;
      this.freeDragAtomIds = [];
      this.freeDragRest.clear();
      this.freeDragCentroid = null;
      this.syncGizmoToSelection();
      return;
    }
    this.app.setMode("select");
    this.app.syncHighlightFromActive();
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
    this.unsubSelection?.();
    this.unsubSelection = null;
    this.disposeGizmo();
    this.restPositions.clear();
    this.restPivot = null;
    // Preserve live selection across mode switches — do not clear.
    super.finish();
  }
}

export { ManipulateMode };
