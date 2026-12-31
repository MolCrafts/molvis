import type { Observer, PointerInfo, Scene } from "@babylonjs/core";
import {
  Color3,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  Vector3,
} from "@babylonjs/core";
import { type Box, NDArray } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp as Molvis } from "../app";
import { hasPendingSceneBox } from "../commands/scene_box";
import { TextLabelOverlay } from "../overlays/text_label";
import { DrawBoxModifier } from "../pipeline/draw_box";
import { makeSelectionKey } from "../selection_manager";
import { ContextMenuController } from "../ui/menus/controller";
import { DType } from "../utils/dtype";
import { BaseMode, ModeType } from "./base";
import { CommonMenuItems } from "./menu_items";
import type { MenuItem, SceneHit } from "./types";

interface MeasurementAnchor {
  /** SceneIndex logical ID (frame row or edit ID), independent of render slot. */
  row: number;
  /** File identity, when available. Keep all 64 bits across row permutations. */
  readonly id?: bigint;
}

interface MeasurementData {
  id: string;
  type: "distance" | "angle" | "dihedral";
  atoms: MeasurementAnchor[];
  visual?: {
    line: Mesh;
    dashes: Mesh[];
    start: Vector3;
    overlay: TextLabelOverlay;
    segment: { end: Vector3; radius: number };
  };
  value: number;
}

/** World-space dash / gap lengths (Å). Fixed so short bonds stay readable. */
const MEASURE_DASH_LEN = 0.18;
const MEASURE_GAP_LEN = 0.12;
/** Tube radius (Å) for the dashed connector — thick enough to read at typical zoom. */
const MEASURE_LINE_RADIUS = 0.045;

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
        this.mode.distanceUnit,
        (value) => {
          this.mode.distanceUnit = String(value);
          this.mode.updateAllLabels();
        },
      ),
      CommonMenuItems.radioFolder(
        "Angle",
        [
          { text: "°", value: "degrees" },
          { text: "rad", value: "radians" },
        ],
        this.mode.angleUnit,
        (value) => {
          this.mode.angleUnit = String(value);
          this.mode.updateAllLabels();
        },
      ),
      CommonMenuItems.radioFolder(
        "Digits",
        [1, 2, 3, 4, 5, 6].map((n) => ({ text: String(n), value: n })),
        this.mode.precision,
        (value) => {
          this.mode.precision = Number(value);
          this.mode.updateAllLabels();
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

class MeasureMode extends BaseMode {
  private measurements: Map<string, MeasurementData> = new Map();
  // Selection buffer for sequential measurement (max 4 atoms)
  private selectionBuffer: MeasurementAnchor[] = [];
  private readonly positions = new Map<number, Vector3>();
  private nextId = 0;
  private box?: Box;
  private readonly unsubscribe: Array<() => void> = [];

  // Configuration properties
  public distanceUnit = "angstrom";
  public angleUnit = "degrees";
  public precision = 2;
  private projection: Observer<Scene> | null = null;

  get readings() {
    return Array.from(this.measurements.values())
      .filter((item) => !Number.isNaN(item.value))
      .map((item) => ({
        id: item.id,
        type: item.type,
        atoms: item.atoms.map((atom) => atom.row),
        value: this.displayValue(item),
      }))
      .sort((a, b) => a.atoms.length - b.atoms.length);
  }

  private displayValue(item: MeasurementData): string {
    return item.type === "distance"
      ? this.formatDistance(item.value)
      : this.formatAngle(item.value);
  }

  constructor(app: Molvis) {
    super(ModeType.Measure, app);
  }

  protected createContextMenuController(): ContextMenuController {
    return new MeasureModeContextMenu(this.app, this);
  }

  /** A pending source edit changes the measured cell only when the pipeline
   * has no enabled manual lattice overriding that source. */
  private usePendingSceneBox(): boolean {
    if (!hasPendingSceneBox(this.app)) return false;
    return !this.app.modifierPipeline
      .modifiers()
      .some(
        (m) => m instanceof DrawBoxModifier && m.enabled && m.providesFrameBox,
      );
  }

  public override start(): void {
    super.start();
    // An absent box on edited HEAD means removal, even if the registered
    // atom frame still carries the previous cell.
    this.box = this.usePendingSceneBox()
      ? this.app.system.frame.box
      : (this.world.sceneIndex.metaRegistry.atoms.frame?.box ??
        this.app.system.frame.box);
    this.unsubscribe.push(
      // A seek changes HEAD before Draw has updated the impostors. Wait for
      // the completed pass to read coordinates and its (possibly derived) cell.
      this.app.events.on("frame-change", () => {
        if (this.usePendingSceneBox()) this.box = this.app.system.frame.box;
      }),
      this.app.events.on("frame-rendered", ({ frame, box, changeKind }) => {
        this.box = box ?? frame.box;
        this.refreshMeasurements(changeKind !== "position");
      }),
      // Edit-pool writes and their undo can bypass the pipeline entirely.
      this.app.events.on("history-change", () =>
        this.refreshMeasurements(true),
      ),
    );
    this.projection = this.app.scene.onBeforeRenderObservable.add(() => {
      // Optimization writes both frame and edit slots between commands.
      // Camera-only renders need just projection, without another Box.delta.
      const state = this.world.sceneIndex.meshRegistry.getAtomState();
      if (state) {
        for (const [id, position] of this.positions) {
          const data = state.read(id, "instanceData");
          if (!data || !position.equalsToFloats(data[0], data[1], data[2])) {
            this.refreshMeasurements(false);
            break;
          }
        }
      }
      for (const reading of this.measurements.values())
        reading.visual?.overlay.updateScreenPositions(reading.visual.segment);
    });
    this.selectionBuffer = [];
    this.app.world.highlighter.highlightPreview([]);
  }

  public override finish(): void {
    for (const off of this.unsubscribe) off();
    this.unsubscribe.length = 0;
    this.app.scene.onBeforeRenderObservable.remove(this.projection);
    this.projection = null;
    this.box = undefined;
    this.clearAllMeasurements();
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
    if (!this.projection) return;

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

    const row = meta.atomId;
    if (this.selectionBuffer.at(-1)?.row === row) return;
    if (this.selectionBuffer.length >= 4) this.clearAllMeasurements();

    this.selectionBuffer.push({ row, id: this.atomIds()?.[row] });
    this.syncMeasurePreview();
    this.processBuffer();
  }

  private atomIds(): BigUint64Array | undefined {
    const atoms = this.world.sceneIndex.metaRegistry.atoms.frameBlock;
    return atoms?.has("id") && atoms.dtype("id") === DType.Uint
      ? (atoms.view("id") as BigUint64Array)
      : undefined;
  }

  /** The active chain and completed readings share anchors. Resolve each
   * once, even when several angles and distances use the same atom. */
  private remapAnchors(): boolean {
    const anchors = new Set(this.selectionBuffer);
    for (const item of this.measurements.values()) {
      for (const anchor of item.atoms) anchors.add(anchor);
    }
    if (!anchors.size) return false;
    const ids = this.atomIds();
    let changed = false;
    for (const anchor of anchors) {
      if (anchor.id === undefined || ids?.[anchor.row] === anchor.id) continue;
      // A missing ID must fail the subsequent SceneIndex lookup, even when
      // the old row still exists and now holds a different atom.
      anchor.row = ids?.indexOf(anchor.id) ?? -1;
      changed = true;
    }
    return changed;
  }

  /** Render slots can change on rebuild or deletion. Resolve by canvas ID
   * each time, using the same instanceData centers as the atom shader. */
  private resolveAtomPosition(id: number): Vector3 | null {
    const known = this.positions.get(id);
    if (known) return known;
    const state = this.world.sceneIndex.meshRegistry.getAtomState();
    const data = state?.read(id, "instanceData");
    if (!data) return null;
    const position = Vector3.FromArray(data);
    this.positions.set(id, position);
    return position;
  }

  /**
   * Displacement `b - a` honouring the frame's simulation box when present.
   * Uses WASM `Box.delta(..., minimum_image = true)` so triclinic cells and
   * partial-PBC flags match the bond renderer. Without a box (or on failure)
   * falls back to the raw Euclidean vector between the display positions.
   */
  private measureDisplacement(a: Vector3, b: Vector3): Vector3 {
    const box = this.box;
    if (!box) return b.subtract(a);

    const aBuf = new Float64Array([a.x, a.y, a.z]);
    const bBuf = new Float64Array([b.x, b.y, b.z]);
    const shape = new Uint32Array([1, 3]);
    const aArr = NDArray.from(aBuf, shape);
    const bArr = NDArray.from(bBuf, shape);
    try {
      const delta = box.delta(aArr, bArr, true);
      try {
        const d = delta.toTypedArray();
        return new Vector3(d[0], d[1], d[2]);
      } finally {
        delta.free();
      }
    } catch {
      return b.subtract(a);
    } finally {
      aArr.free();
      bArr.free();
    }
  }

  private processBuffer(): void {
    const n = this.selectionBuffer.length;
    if (n < 2) return;
    const types = ["distance", "angle", "dihedral"] as const;
    for (let count = 2; count <= n; count++) {
      const id = `measure_${++this.nextId}`;
      this.measurements.set(id, {
        id,
        type: types[count - 2],
        atoms: this.selectionBuffer.slice(-count),
        value: Number.NaN,
      });
    }
    this.refreshMeasurements(false);
  }

  private syncMeasurePreview(): void {
    const keys = this.selectionBuffer.map(({ row }) =>
      this.world.sceneIndex.getSelectionKeyForAtom(row),
    );
    // Never join two legs across a missing anchor. Only the contiguous tail
    // of the active chain can be extended, and older readings stay independent.
    const first = keys.lastIndexOf(null) + 1;
    this.selectionBuffer.splice(0, first);
    this.app.world.highlighter.highlightPreview(
      keys.slice(first).filter((key) => key !== null),
    );
  }

  private clearSelectionBuffer(): void {
    this.selectionBuffer = [];
    this.app.world.highlighter.highlightPreview([]);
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
        this.app.world.highlighter.highlightPreview([key]);
      } else {
        this.app.world.highlighter.highlightPreview([]);
      }
    }
  }

  private refreshMeasurements(remapPreview: boolean): void {
    let changed = false;
    if (remapPreview) {
      changed = this.remapAnchors() && this.hasMeasurements();
      if (this.selectionBuffer.length) this.syncMeasurePreview();
    }
    this.positions.clear();
    for (const [id, item] of this.measurements) {
      const points = item.atoms.map(({ row }) => this.resolveAtomPosition(row));
      if (!points.every((point) => point !== null)) {
        this.disposeMeasurement(item);
        this.measurements.delete(id);
        changed = true;
        continue;
      }
      const [a, b, c, d] = points;
      const previous = item.value;
      if (item.type === "distance") {
        const delta = this.measureDisplacement(a, b);
        item.value = delta.length();
        if (this.updateDistanceVisual(item, a, a.add(delta))) changed = true;
      } else if (item.type === "angle") {
        item.value = this.angle(a, b, c);
      } else {
        item.value = this.dihedral(a, b, c, d);
      }
      if (!Object.is(previous, item.value)) changed = true;
    }
    if (changed) this.app.events.emit("measurements-change", undefined);
  }

  private angle(a: Vector3, b: Vector3, c: Vector3): number {
    const vBA = this.measureDisplacement(b, a).normalize();
    const vBC = this.measureDisplacement(b, c).normalize();

    const dot = Vector3.Dot(vBA, vBC);
    return Math.acos(Math.max(-1, Math.min(1, dot)));
  }

  private dihedral(a: Vector3, b: Vector3, c: Vector3, d: Vector3): number {
    // Chain of MI displacements so each bond leg is the short image.
    const b1 = this.measureDisplacement(a, b);
    const b2 = this.measureDisplacement(b, c);
    const b3 = this.measureDisplacement(c, d);

    const b2Norm = b2.length();
    if (b2Norm < 1e-6) return Number.NaN;

    const n1 = Vector3.Cross(b1, b2).normalize();
    const n2 = Vector3.Cross(b2, b3).normalize();
    const m1 = Vector3.Cross(n1, b2.scale(1 / b2Norm)).normalize();

    const x = Vector3.Dot(n1, n2);
    const y = Vector3.Dot(m1, n2);

    return Math.atan2(y, x);
  }

  /** Draw to the same periodic image used for the value and label midpoint. */
  private updateDistanceVisual(
    item: MeasurementData,
    start: Vector3,
    end: Vector3,
  ): boolean {
    const visual = item.visual;
    if (visual?.start.equals(start) && visual.segment.end.equals(end))
      return false;

    const center = Vector3.Center(start, end);
    const position: [number, number, number] = [center.x, center.y, center.z];
    const text = this.displayValue(item);
    const scene = this.world.scene;
    if (item.visual) {
      item.visual.start = start;
      item.visual.segment.end = end;
      item.visual.overlay.update({ position, text });
    } else {
      const line = new Mesh("measurement_line", scene);
      line.isPickable = false;
      line.alwaysSelectAsActiveMesh = true;
      line.renderingGroupId = 1;

      const mat = new StandardMaterial("measurement_line_mat", scene);
      mat.emissiveColor = new Color3(1, 1, 0);
      mat.disableLighting = true;
      mat.alpha = 0.95;
      line.material = mat;

      const ink = globalThis.getComputedStyle?.(this.app.canvas);
      const overlay = TextLabelOverlay.create(
        scene,
        {
          position,
          text,
          color: ink?.getPropertyValue("--colorNeutralForeground1"),
          background: ink?.getPropertyValue("--colorNeutralBackground1"),
          fontSize: ink
            ? parseFloat(ink.getPropertyValue("--fontSizeBase200"))
            : undefined,
        },
        this.app.overlayManager.labelTexture,
      );
      item.visual = {
        line,
        dashes: [],
        start,
        overlay,
        segment: { end, radius: MEASURE_LINE_RADIUS },
      };
    }

    this.updateDashes(item.visual);
    return true;
  }

  private updateDashes({
    line,
    dashes,
    start,
    segment,
  }: NonNullable<MeasurementData["visual"]>): void {
    // Each dash always has two points, so Babylon can update its buffers in
    // place. Only a change in dash count needs to add or dispose meshes.
    const segments = buildDashedLineSegments(
      start,
      segment.end,
      MEASURE_DASH_LEN,
      MEASURE_GAP_LEN,
    );
    let count = 0;
    for (const path of segments) {
      if (Vector3.DistanceSquared(path[0], path[1]) < 1e-12) continue;
      const tube = MeshBuilder.CreateTube(
        `measurement_dash_${count}`,
        {
          path,
          radius: MEASURE_LINE_RADIUS,
          tessellation: 6,
          cap: Mesh.CAP_ALL,
          updatable: true,
          instance: dashes[count],
        },
        this.world.scene,
      );
      if (!dashes[count]) {
        tube.material = line.material;
        tube.isPickable = false;
        tube.parent = line;
        tube.renderingGroupId = 1;
        dashes.push(tube);
      }
      count++;
    }
    for (const dash of dashes.splice(count)) dash.dispose();
  }

  private formatDistance(distance: number): string {
    let convertedDistance = distance;
    let unitSymbol = "Å";

    switch (this.distanceUnit) {
      case "nanometer":
        convertedDistance = distance / 10;
        unitSymbol = "nm";
        break;
      case "picometer":
        convertedDistance = distance * 100;
        unitSymbol = "pm";
        break;
      default: // angstrom
        unitSymbol = "Å";
        break;
    }

    return `${convertedDistance.toFixed(this.precision)} ${unitSymbol}`;
  }

  private formatAngle(radians: number): string {
    if (this.angleUnit === "degrees") {
      const deg = radians * (180 / Math.PI);
      return `${deg.toFixed(this.precision)}°`;
    }
    return `${radians.toFixed(this.precision)} rad`;
  }

  public updateAllLabels(): void {
    for (const item of this.measurements.values())
      item.visual?.overlay.update({ text: this.displayValue(item) });
    this.app.events.emit("measurements-change", undefined);
  }

  public hasMeasurements(): boolean {
    return this.measurements.size > 0;
  }

  private disposeMeasurement(item: MeasurementData): void {
    if (!item.visual) return;
    const { overlay, line } = item.visual;
    overlay.dispose();
    line.material?.dispose();
    line.dispose();
  }

  public clearAllMeasurements(): void {
    for (const item of this.measurements.values())
      this.disposeMeasurement(item);
    this.positions.clear();
    this.measurements.clear();
    this.clearSelectionBuffer();
    this.app.events.emit("measurements-change", undefined);
  }

  protected override _on_press_escape(): void {
    if (this.selectionBuffer.length > 0) {
      this.clearSelectionBuffer();
      return;
    }
    if (this.measurements.size > 0) {
      this.clearAllMeasurements();
      return;
    }
    this.app.setMode("select");
    this.app.syncHighlightFromActive();
  }
}

/**
 * Split `[start, end]` into solid dash segments of fixed world length.
 * The final dash always reaches `end` so the visual anchors land exactly
 * on the measured points (unlike Babylon's count-based CreateDashedLines).
 */
function buildDashedLineSegments(
  start: Vector3,
  end: Vector3,
  dashLen: number,
  gapLen: number,
): Vector3[][] {
  const dir = end.subtract(start);
  const total = dir.length();
  if (total < 1e-8) return [[start.clone(), end.clone()]];

  const unit = dir.scale(1 / total);
  const segments: Vector3[][] = [];
  let cursor = 0;
  while (cursor < total - 1e-8) {
    const dashEnd = Math.min(cursor + dashLen, total);
    segments.push([
      start.add(unit.scale(cursor)),
      start.add(unit.scale(dashEnd)),
    ]);
    if (dashEnd >= total - 1e-8) break;
    cursor = dashEnd + gapLen;
  }
  // Guarantee the far endpoint is present even if a gap would have eaten it.
  if (segments.length === 0) {
    segments.push([start.clone(), end.clone()]);
  } else {
    const last = segments[segments.length - 1][1];
    if (Vector3.DistanceSquared(last, end) > 1e-10) {
      segments.push([last.clone(), end.clone()]);
    }
  }
  return segments;
}

export { MeasureMode };
