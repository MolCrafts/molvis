import { Matrix, type PointerInfo, Vector3 } from "@babylonjs/core";
import { isCtrlOrMeta } from "@molcrafts/molvis-core/platform";
import type { MolvisApp as Molvis } from "../app";
import { isModeEnabled } from "../config";
import { type Point2D, simplifyPolyline } from "../selection/fence";
import {
  type FenceWorldPoint,
  fenceAtomWorldPoints,
  fenceBondWorldPoints,
  selectIdsInPolygon,
} from "../selection/fence_query";
import { ContextMenuController } from "../ui/menus/controller";
import { BaseMode, ModeType } from "./base";
import { CommonMenuItems } from "./menu_items";
import type { MenuItem, SceneHit } from "./types";

/**
 * Context menu controller for Select mode.
 */
class SelectModeContextMenu extends ContextMenuController {
  constructor(app: Molvis) {
    super(app, "molvis-select-menu");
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

    if (hit?.type === "atom") {
      const atomId = hit.metadata.atomId;
      items.push(
        CommonMenuItems.button("Select", () => {
          this.app.world.selectionManager.apply({
            type: "replace",
            atoms: [atomId],
          });
          void this.app.writeLiveSelectionToActive();
        }),
        CommonMenuItems.button("Add", () => {
          this.app.world.selectionManager.apply({
            type: "add",
            atoms: [atomId],
          });
          void this.app.writeLiveSelectionToActive();
        }),
      );
    } else if (hit?.type === "bond") {
      const bondId = hit.metadata.bondId;
      items.push(
        CommonMenuItems.button("Select", () => {
          this.app.world.selectionManager.apply({
            type: "replace",
            bonds: [bondId],
          });
          void this.app.writeLiveSelectionToActive();
        }),
        CommonMenuItems.button("Add", () => {
          this.app.world.selectionManager.apply({
            type: "add",
            bonds: [bondId],
          });
          void this.app.writeLiveSelectionToActive();
        }),
      );
    } else if (hit?.type === "ribbon") {
      items.push(
        CommonMenuItems.button("Select residue", () => {
          const atoms = atomIdsForResidue(this.app, hit.chainId, hit.resSeq);
          if (atoms.length === 0) return;
          this.app.world.selectionManager.apply({
            type: "replace",
            atoms,
          });
          void this.app.writeLiveSelectionToActive();
        }),
      );
    }

    if (items.length > 0) items.push(CommonMenuItems.separator());
    items.push(CommonMenuItems.clearSelection(this.app));
    return CommonMenuItems.appendCommonTail(items, this.app);
  }
}

/**
 * Atom ids sharing chain + res_id (ribbon residue pick).
 *
 * Residue columns live on trajectory Frame; identity is still canvas —
 * only ids that exist on SceneIndex are returned (mismatch dropped with
 * no silent frame-only ghosts).
 */
function atomIdsForResidue(
  app: Molvis,
  chainId: string,
  resSeq: number,
): number[] {
  const frame = app.system.frame;
  if (!frame?.has("atoms")) return [];
  const atoms = frame.get("atoms");
  if (!atoms.has("chain") || !atoms.has("res_id")) return [];
  const chains = atoms.copy("chain") as string[];
  const seqs = atoms.copy("res_id") as BigUint64Array;
  const n = atoms.nRows;
  const candidates: number[] = [];
  for (let i = 0; i < n; i++) {
    if ((chains[i] || "").trim() === chainId && Number(seqs[i]) === resSeq) {
      candidates.push(i);
    }
  }
  const sceneAtoms = app.world.sceneIndex.metaRegistry.atoms;
  return candidates.filter((id) => sceneAtoms.getMeta(id) != null);
}

/**
 * SelectMode — multi-region list + one active producer.
 *
 * Click / fence update {@link SelectionManager} immediately for responsive
 * highlight, then write the live set into the **active** manual
 * {@link SelectModifier} (auto-creating / forking when needed) so the
 * pipeline list, highlight, and consumer scope stay one truth.
 */
class SelectMode extends BaseMode {
  private _fenceActive = false;
  private _fenceDrawing = false;
  private _fencePath: Point2D[] = [];
  private _fenceOverlay: SVGSVGElement | null = null;
  private _fenceOverlayPath: SVGPathElement | null = null;

  constructor(app: Molvis) {
    super(ModeType.Select, app);
  }

  protected createContextMenuController(): ContextMenuController {
    return new SelectModeContextMenu(this.app);
  }

  get isFenceActive(): boolean {
    return this._fenceActive;
  }

  /** Live selection size (API alias — not a separate “pending” set). */
  get pendingAtomCount(): number {
    return this.app.world.selectionManager.getSelectedAtomIds().size;
  }

  get pendingBondCount(): number {
    return this.app.world.selectionManager.getSelectedBondIds().size;
  }

  /**
   * Enter fence select mode. Disables camera and prepares for drawing.
   */
  enterFenceMode(): void {
    this._fenceActive = true;
    this._fenceDrawing = false;
    this._fencePath = [];
    this.ensureFenceOverlay();
    this.updateFenceOverlay();
    this.app.world.camera.detachControl();
    this.app.events.emit("fence-select-change", true);
  }

  /**
   * Exit fence select mode. Re-enables camera.
   */
  exitFenceMode(): void {
    this._fenceActive = false;
    this._fenceDrawing = false;
    this._fencePath = [];
    this.disposeFenceOverlay();
    const canvas = this.app.world.scene.getEngine().getRenderingCanvas();
    if (canvas) {
      this.app.world.camera.attachControl(canvas, true);
    }
    this.app.events.emit("fence-select-change", false);
  }

  override start(): void {
    super.start();
    this.app.world.highlighter.invalidateAndRebuild();
  }

  override finish(): void {
    if (this._fenceActive) {
      this.exitFenceMode();
    }
    // Drop hover preview only — keep the live selection so View / Manipulate
    // inherit the same set (Select → View must not look like a deselect).
    this.app.world.highlighter.highlightPreview([]);
    this.disposeFenceOverlay();
    super.finish();
  }

  override async _on_left_down(pointerInfo: PointerInfo): Promise<void> {
    if (!this._fenceActive) return;

    this._fenceDrawing = true;
    this._fencePath = [
      { x: pointerInfo.event.offsetX, y: pointerInfo.event.offsetY },
    ];
    this.updateFenceOverlay();
  }

  override async _on_left_up(pointerInfo: PointerInfo): Promise<void> {
    if (this._fenceActive && this._fenceDrawing) {
      this.completeFenceSelect(pointerInfo);
      return;
    }

    // Click = active region (replace); Ctrl+click = multi-toggle.
    const isCtrl = isCtrlOrMeta(pointerInfo.event);
    const sm = this.app.world.selectionManager;
    const hit = await this.pickHit();

    if (
      !hit ||
      (hit.type !== "atom" && hit.type !== "bond" && hit.type !== "ribbon")
    ) {
      if (!isCtrl) {
        sm.apply({ type: "clear" });
        this.commitLiveToActive();
      }
      return;
    }

    if (hit.type === "ribbon") {
      const residueAtoms = atomIdsForResidue(this.app, hit.chainId, hit.resSeq);
      if (residueAtoms.length === 0) return;
      if (isCtrl) {
        sm.apply({ type: "toggle", atoms: residueAtoms });
      } else {
        sm.apply({ type: "replace", atoms: residueAtoms });
      }
      this.commitLiveToActive();
      return;
    }

    const meta = hit.metadata;

    if (meta.type === "atom") {
      if (isCtrl) {
        sm.apply({ type: "toggle", atoms: [meta.atomId] });
      } else {
        sm.apply({ type: "replace", atoms: [meta.atomId] });
      }
    } else if (meta.type === "bond") {
      if (isCtrl) {
        sm.apply({ type: "toggle", bonds: [meta.bondId] });
      } else {
        sm.apply({ type: "replace", bonds: [meta.bondId] });
      }
    }
    this.commitLiveToActive();
  }

  override async _on_pointer_move(pointerInfo: PointerInfo): Promise<void> {
    if (this._fenceActive && this._fenceDrawing) {
      this._fencePath.push({
        x: pointerInfo.event.offsetX,
        y: pointerInfo.event.offsetY,
      });
      this.updateFenceOverlay();
      return;
    }
    return super._on_pointer_move(pointerInfo);
  }

  protected override _on_press_escape(): void {
    // Esc ladder: fence → clear active content → pop empty region.
    if (this._fenceActive) {
      this.exitFenceMode();
      return;
    }
    void this.app.escapeActiveSelection();
  }

  protected override async _on_press_delete(): Promise<void> {
    if (!isModeEnabled(this.app.config, ModeType.Edit)) return;
    try {
      await this.app.deleteSelected();
    } catch (error) {
      this.app.events.emit("status-message", {
        type: "error",
        text: "Could not delete the selection.",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  protected override _on_press_ctrl_z(): void {
    void this.app.commandManager.undo();
  }

  protected override _on_press_ctrl_y(): void {
    void this.app.commandManager.redo();
  }

  /** Cmd/Ctrl+A — select every atom currently on canvas into the active region. */
  protected override _on_press_ctrl_a(): void {
    const atomState = this.world.sceneIndex.meshRegistry.getAtomState();
    if (!atomState) return;
    const atoms = [...atomState.allLogicalIds()];
    if (atoms.length === 0) return;
    this.app.world.selectionManager.apply({ type: "replace", atoms });
    void this.app.writeLiveSelectionToActive();
  }

  override _on_pointer_pick(_pointerInfo: PointerInfo): void {}

  /**
   * @deprecated Hosts should call {@link MolvisApp.writeLiveSelectionToActive}.
   */
  async confirmPendingSelection(): Promise<void> {
    await this.app.writeLiveSelectionToActive();
  }

  /** Clear active region content (keep list row). */
  clearPending(): void {
    void this.app.clearActiveSelectionContent();
  }

  /** Persist the current SM set into the active manual producer. */
  private commitLiveToActive(): void {
    void this.app.writeLiveSelectionToActive();
  }

  /**
   * Complete fence selection: project atoms/bonds to screen space,
   * test against polygon, update SelectionManager immediately.
   */
  private completeFenceSelect(pointerInfo: PointerInfo): void {
    this._fencePath.push({
      x: pointerInfo.event.offsetX,
      y: pointerInfo.event.offsetY,
    });
    this.updateFenceOverlay();

    const polygon = simplifyPolyline(this._fencePath, 3);

    if (polygon.length < 3) {
      // Abort this draw — keep fence active for another attempt
      this._fenceDrawing = false;
      this._fencePath = [];
      this.updateFenceOverlay();
      return;
    }

    const selectedAtomIndices = this.projectAndSelect(polygon);
    const selectedBondIds = this.projectAndSelectBondIds(polygon);

    const isShift = pointerInfo.event.shiftKey;
    const isCtrl = isCtrlOrMeta(pointerInfo.event);
    const sm = this.app.world.selectionManager;

    // no-modifier = replace, Shift = extend, Ctrl = remove
    if (isCtrl) {
      sm.apply({
        type: "remove",
        atoms: selectedAtomIndices,
        bonds: selectedBondIds,
      });
    } else if (isShift) {
      sm.apply({
        type: "add",
        atoms: selectedAtomIndices,
        bonds: selectedBondIds,
      });
    } else {
      sm.apply({
        type: "replace",
        atoms: selectedAtomIndices,
        bonds: selectedBondIds,
      });
    }
    this.commitLiveToActive();

    // Reset drawing state — fence stays active for the next region
    this._fenceDrawing = false;
    this._fencePath = [];
    this.updateFenceOverlay();
  }

  /**
   * Project live-scene atom positions (frame + edit) to screen space and
   * return logical atom ids inside the fence polygon.
   *
   * Must use metaRegistry, not `system.frame` alone — edit atoms from sketch /
   * place / draw live only in the scene overlay until commit, while bonds were
   * already sourced from metaRegistry (so fence looked “bond-only”).
   */
  private projectAndSelect(polygon: Point2D[]): number[] {
    return this.projectMetaPoints(
      polygon,
      fenceAtomWorldPoints(this.app.world.sceneIndex.metaRegistry.atoms),
    );
  }

  private projectAndSelectBondIds(polygon: Point2D[]): number[] {
    return this.projectMetaPoints(
      polygon,
      fenceBondWorldPoints(this.app.world.sceneIndex.metaRegistry.bonds),
    );
  }

  /**
   * Project world points with the active camera into CSS pixel space (matches
   * pointer `offsetX`/`offsetY` used for the fence path).
   */
  private projectMetaPoints(
    polygon: Point2D[],
    points: FenceWorldPoint[],
  ): number[] {
    const scene = this.app.world.scene;
    const camera = scene.activeCamera;
    if (!camera) return [];

    const width = this.app.canvas.clientWidth || 1;
    const height = this.app.canvas.clientHeight || 1;
    const viewportMatrix = camera.viewport.toGlobal(width, height);
    const transformMatrix = scene.getTransformMatrix();
    const worldMatrix = Matrix.Identity();
    const tmpVec = new Vector3();

    return selectIdsInPolygon(polygon, points, (x, y, z) => {
      tmpVec.set(x, y, z);
      const projected = Vector3.Project(
        tmpVec,
        worldMatrix,
        transformMatrix,
        viewportMatrix,
      );
      return { x: projected.x, y: projected.y };
    });
  }

  private ensureFenceOverlay(): void {
    if (this._fenceOverlay) {
      this.syncFenceOverlayViewport();
      return;
    }

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("data-role", "molvis-fence-overlay");
    svg.style.position = "absolute";
    svg.style.inset = "0";
    svg.style.width = "100%";
    svg.style.height = "100%";
    svg.style.pointerEvents = "none";
    svg.style.overflow = "visible";
    svg.style.zIndex = "20";

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "#60a5fa");
    path.setAttribute("fill-opacity", "0.10");
    path.setAttribute("stroke", "#60a5fa");
    path.setAttribute("stroke-width", "2");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("vector-effect", "non-scaling-stroke");

    svg.appendChild(path);
    this.app.uiContainer.appendChild(svg);

    this._fenceOverlay = svg;
    this._fenceOverlayPath = path;
    this.syncFenceOverlayViewport();
  }

  private syncFenceOverlayViewport(): void {
    if (!this._fenceOverlay) return;

    const width =
      this.app.canvas.clientWidth || this.app.displaySize.width || 1;
    const height =
      this.app.canvas.clientHeight || this.app.displaySize.height || 1;
    this._fenceOverlay.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this._fenceOverlay.setAttribute("preserveAspectRatio", "none");
  }

  private updateFenceOverlay(): void {
    if (!this._fenceOverlayPath) return;

    this.syncFenceOverlayViewport();

    if (this._fencePath.length < 2) {
      this._fenceOverlayPath.setAttribute("d", "");
      return;
    }

    const d = this._fencePath
      .map(
        (point, index) =>
          `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`,
      )
      .join(" ");
    const first = this._fencePath[0];
    const closedPath = `${d} L ${first.x.toFixed(2)} ${first.y.toFixed(2)} Z`;
    this._fenceOverlayPath.setAttribute("d", closedPath);
  }

  private disposeFenceOverlay(): void {
    this._fenceOverlayPath = null;
    if (this._fenceOverlay) {
      this._fenceOverlay.remove();
      this._fenceOverlay = null;
    }
  }
}

export { SelectMode };
