/**
 * Draws {@link Measurements}: a dashed connector and a value label per
 * distance, redrawn whenever the measurements change (an add, a frame, a
 * format). Angles and dihedrals are read from the measure panel.
 */

import type { AbstractMesh, Observer, Scene } from "@babylonjs/core";
import {
  Color3,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  Vector3,
} from "@babylonjs/core";
import type { EventEmitter, MolvisEventMap } from "../events";
import type { OverlayManager } from "../overlays/overlay_manager";
import { TextLabelOverlay } from "../overlays/text_label";
import type { Measurements } from "./measurements";

/** World-space dash / gap lengths (Å). Fixed so short bonds stay readable. */
const MEASURE_DASH_LEN = 0.18;
const MEASURE_GAP_LEN = 0.12;
/** Tube radius (Å) for the dashed connector — thick enough to read at typical zoom. */
const MEASURE_LINE_RADIUS = 0.045;

interface DrawnDistance {
  line: AbstractMesh;
  label: TextLabelOverlay;
  segment: { end: Vector3; radius: number };
}

export class MeasurementView {
  private drawn: DrawnDistance[] = [];
  private readonly projection: Observer<Scene>;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly scene: Scene,
    private readonly canvas: HTMLCanvasElement,
    private readonly overlays: OverlayManager,
    events: EventEmitter<MolvisEventMap>,
    private readonly measurements: Measurements,
  ) {
    this.unsubscribe = events.on("measurements-change", () => this.redraw());
    this.projection = scene.onBeforeRenderObservable.add(() => {
      for (const { label, segment } of this.drawn) {
        label.updateScreenPositions(segment);
      }
    });
  }

  dispose(): void {
    this.unsubscribe();
    this.scene.onBeforeRenderObservable.remove(this.projection);
    this.clearDrawn();
  }

  private redraw(): void {
    this.clearDrawn();
    const ink = getComputedStyle(this.canvas);
    for (const reading of this.measurements.items) {
      if (!reading.segment) continue;
      const { from, to } = reading.segment;
      const center = Vector3.Center(from, to);
      const label = TextLabelOverlay.create(
        this.scene,
        {
          position: [center.x, center.y, center.z],
          text: this.measurements.display(reading),
          color: ink.getPropertyValue("--colorNeutralForeground1"),
          background: ink.getPropertyValue("--colorNeutralBackground1"),
          fontSize: parseFloat(ink.getPropertyValue("--fontSizeBase200")),
        },
        this.overlays.labelTexture,
      );
      this.drawn.push({
        line: this.createLine(from, to),
        label,
        segment: { end: to, radius: MEASURE_LINE_RADIUS },
      });
    }
  }

  private clearDrawn(): void {
    for (const { line, label } of this.drawn) {
      label.dispose();
      line.dispose(false, true);
    }
    this.drawn = [];
  }

  /**
   * A dashed connector whose endpoints land exactly on `start` / `end`.
   *
   * Uses short tubes (not `CreateDashedLines`) so:
   * - endpoints cover the full interval (no residual gap at the far end)
   * - the stroke has real world-space thickness (LinesMesh is 1 px and hard to see)
   */
  private createLine(start: Vector3, end: Vector3): AbstractMesh {
    const segments = buildDashedLineSegments(
      start,
      end,
      MEASURE_DASH_LEN,
      MEASURE_GAP_LEN,
    );
    const root = new Mesh("measurement_line", this.scene);
    root.isPickable = false;
    root.alwaysSelectAsActiveMesh = true;
    root.renderingGroupId = 1;

    const mat = new StandardMaterial("measurement_line_mat", this.scene);
    mat.emissiveColor = new Color3(1, 1, 0);
    mat.disableLighting = true;
    mat.alpha = 0.95;
    // Parent owns the material; disposing root cleans children + mat.
    root.material = mat;

    for (let i = 0; i < segments.length; i++) {
      const [a, b] = segments[i];
      if (Vector3.DistanceSquared(a, b) < 1e-12) continue;
      const tube = MeshBuilder.CreateTube(
        `measurement_dash_${i}`,
        {
          path: [a, b],
          radius: MEASURE_LINE_RADIUS,
          tessellation: 6,
          cap: Mesh.CAP_ALL,
        },
        this.scene,
      );
      tube.material = mat;
      tube.isPickable = false;
      tube.parent = root;
      tube.renderingGroupId = 1;
    }

    return root;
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
