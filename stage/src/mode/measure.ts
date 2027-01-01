import type { PointerInfo } from "@babylonjs/core";
import type { MolvisApp as Molvis } from "../app";
import type { AtomAnchor, MeasureFormat } from "../measure/measurements";
import { makeSelectionKey } from "../selection_manager";
import { ContextMenuController } from "../ui/menus/controller";
import { BaseMode, ModeType } from "./base";
import { CommonMenuItems } from "./menu_items";
import type { MenuItem, SceneHit } from "./types";

/**
 * Context menu controller for Measure mode.
 */
class MeasureModeContextMenu extends ContextMenuController {
  constructor(
    app: Molvis,
    private mode: MeasureMode,
  ) {
    super(app, "molvis-measure-menu");
  }

  protected shouldShowMenu(
    _hit: SceneHit | null,
    isDragging: boolean,
  ): boolean {
    return !isDragging;
  }

  protected buildMenuItems(_hit: SceneHit | null): MenuItem[] {
    const items: MenuItem[] = [
      CommonMenuItems.radioFolder(
        "Distance",
        [
          { text: "Å", value: "angstrom" },
          { text: "nm", value: "nanometer" },
          { text: "pm", value: "picometer" },
        ],
        this.app.measurements.format.distanceUnit,
        (value) => {
          this.app.measurements.setFormat({
            distanceUnit: value as MeasureFormat["distanceUnit"],
          });
        },
      ),
      CommonMenuItems.radioFolder(
        "Angle",
        [
          { text: "°", value: "degrees" },
          { text: "rad", value: "radians" },
        ],
        this.app.measurements.format.angleUnit,
        (value) => {
          this.app.measurements.setFormat({
            angleUnit: value as MeasureFormat["angleUnit"],
          });
        },
      ),
      CommonMenuItems.radioFolder(
        "Digits",
        [1, 2, 3, 4, 5, 6].map((n) => ({ text: String(n), value: n })),
        this.app.measurements.format.precision,
        (value) => {
          this.app.measurements.setFormat({ precision: Number(value) });
        },
      ),
    ];
    items.push(
      CommonMenuItems.separator(),
      CommonMenuItems.button("Clear", () => {
        this.mode.clearAllMeasurements();
      }),
    );
    return CommonMenuItems.appendCommonTail(items, this.app);
  }
}

/**
 * Measure by clicking atoms: each click after the first measures the
 * distance to the previous atom, and the angle and dihedral of the last
 * three and four. The measurements belong to `app.measurements` and stay on
 * the canvas after the mode ends; an empty click or Escape clears them.
 */
class MeasureMode extends BaseMode {
  // Selection buffer for sequential measurement (max 4 atoms)
  private selectionBuffer: AtomAnchor[] = [];
  private unsubscribe: (() => void) | null = null;

  constructor(app: Molvis) {
    super(ModeType.Measure, app);
  }

  protected createContextMenuController(): ContextMenuController {
    return new MeasureModeContextMenu(this.app, this);
  }

  public override start(): void {
    super.start();
    // A rebuild or an edit gives the picked atoms other render slots.
    const resync = () => {
      if (this.selectionBuffer.length > 0) this.syncMeasurePreview();
    };
    const offs = [
      this.app.events.on("frame-rendered", ({ changeKind }) => {
        if (changeKind !== "position") resync();
      }),
      this.app.events.on("history-change", resync),
    ];
    this.unsubscribe = () => {
      for (const off of offs) off();
    };
    this.selectionBuffer = [];
    this.app.primary.highlighter.highlightPreview([]);
  }

  public override finish(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.clearSelectionBuffer();
    super.finish();
  }

  protected override async _on_left_up(
    pointerInfo: PointerInfo,
  ): Promise<void> {
    if (this._is_dragging) {
      await super._on_left_up(pointerInfo);
      return;
    }

    const hit = await this.pickHit();

    if (hit && hit.type === "atom") {
      this.handleAtomClick(hit);
    } else {
      // Clear All on Empty Click
      this.clearAllMeasurements();
    }

    await super._on_left_up(pointerInfo);
  }

  private handleAtomClick(hit: Extract<SceneHit, { type: "atom" }>): void {
    const thinIndex = hit.thinInstanceIndex;
    const meshId = hit.mesh.uniqueId;

    // Prefer pick metadata (already resolved by the id-pass picker); fall
    // back to a registry lookup only if the hit arrived without it.
    const meta =
      hit.metadata?.type === "atom"
        ? hit.metadata
        : thinIndex >= 0
          ? this.world.sceneIndex.getMeta(meshId, thinIndex)
          : this.world.sceneIndex.getMeta(meshId);

    if (meta?.type !== "atom") {
      return;
    }

    const atomId = meta.atomId;

    // Repetitive click check
    if (this.selectionBuffer.length > 0) {
      const last = this.selectionBuffer[this.selectionBuffer.length - 1];
      if (last.atom === atomId) return;
    }

    // Auto-reset if 4 atoms already selected (start fresh with new atom)
    if (this.selectionBuffer.length >= 4) {
      this.clearAllMeasurements();
    }

    this.selectionBuffer.push(this.app.measurements.anchor(atomId));
    this.syncMeasurePreview();
    this.processBuffer();
  }

  private processBuffer() {
    const atoms = this.selectionBuffer.map((item) => item.atom);
    const n = atoms.length;
    if (n < 2) return;

    const box = this.app.drawnBox;
    const { measurements } = this.app;
    measurements.add("distance", atoms.slice(n - 2), box);
    if (n >= 3) measurements.add("angle", atoms.slice(n - 3), box);
    if (n >= 4) measurements.add("dihedral", atoms.slice(n - 4), box);
  }

  private syncMeasurePreview(): void {
    const { measurements } = this.app;
    const atoms = this.selectionBuffer.map((a) => measurements.resolve(a));
    // Never join two legs across a missing atom: only the contiguous tail of
    // the chain can be extended.
    this.selectionBuffer = atoms
      .slice(atoms.lastIndexOf(null) + 1)
      .filter((atom) => atom !== null)
      .map((atom) => measurements.anchor(atom));
    this.app.primary.highlighter.highlightPreview(
      this.selectionBuffer
        .map(({ atom }) => this.world.sceneIndex.getSelectionKeyForAtom(atom))
        .filter((key) => key !== null),
    );
  }

  private clearSelectionBuffer(): void {
    this.selectionBuffer = [];
    this.app.primary.highlighter.highlightPreview([]);
    this.app.syncHighlightFromActive();
  }

  override async _on_pointer_move(_pointerInfo: PointerInfo): Promise<void> {
    const hit = await this.pickHit();

    if (this.enableHoverHighlight) {
      if (hit && hit.type === "atom" && hit.mesh) {
        const thinIndex = hit.thinInstanceIndex ?? -1;
        const key = makeSelectionKey(
          hit.mesh.uniqueId,
          thinIndex >= 0 ? thinIndex : undefined,
        );
        this.app.primary.highlighter.highlightPreview([key]);
      } else {
        this.app.primary.highlighter.highlightPreview([]);
      }
    }
  }

  public clearAllMeasurements(): void {
    this.app.measurements.clear();
    this.clearSelectionBuffer();
  }

  protected override _on_press_escape(): void {
    if (this.selectionBuffer.length > 0) {
      this.clearSelectionBuffer();
      return;
    }
    if (this.app.measurements.items.length > 0) {
      this.clearAllMeasurements();
      return;
    }
    this.app.setMode("select");
    this.app.syncHighlightFromActive();
  }
}

export { MeasureMode };
