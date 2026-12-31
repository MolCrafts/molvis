/**
 * World-space point markers (solid spheres) for cluster COM etc.
 */

import {
  Color3,
  Matrix,
  type Mesh,
  MeshBuilder,
  type Scene,
  StandardMaterial,
} from "@babylonjs/core";
import type { Overlay, Vec3 } from "./types";

let _counter = 0;
function nextId(): string {
  return `points_${++_counter}`;
}

function hexToColor3(hex: string): Color3 {
  const h = hex.replace(/^#/, "");
  return new Color3(
    Number.parseInt(h.substring(0, 2), 16) / 255,
    Number.parseInt(h.substring(2, 4), 16) / 255,
    Number.parseInt(h.substring(4, 6), 16) / 255,
  );
}

export interface PointMarker {
  position: Vec3;
  /** CSS hex. Default inherits from props.color. */
  color?: string;
  radius?: number;
}

export interface PointMarkersProps {
  points: PointMarker[];
  /** Default color when a point omits color. */
  color?: string;
  /** Default sphere radius (Å). Default 0.35. */
  radius?: number;
  opacity?: number;
  name?: string;
}

export class PointMarkersOverlay implements Overlay {
  readonly id: string;
  readonly type = "point_markers" as const;
  private readonly _mesh: Mesh;
  private readonly _material: StandardMaterial;
  private _matrices = new Float32Array(0);
  private _colors = new Float32Array(0);
  private _visible = true;

  private constructor(scene: Scene, props: PointMarkersProps) {
    this.id = nextId();
    this._mesh = MeshBuilder.CreateSphere(
      this.id,
      { diameter: 2, segments: 12 },
      scene,
    );
    this._mesh.isPickable = false;
    this._material = new StandardMaterial(`${this.id}_mat`, scene);
    this._material.disableLighting = true;
    // The standard shader multiplies the emissive term by the instance color.
    this._material.emissiveColor = Color3.White();
    this._mesh.material = this._material;
    this.update(props);
  }

  static create(scene: Scene, props: PointMarkersProps): PointMarkersOverlay {
    return new PointMarkersOverlay(scene, props);
  }

  update(props: PointMarkersProps): void {
    const { points } = props;
    const radius = props.radius ?? 0.35;
    const defaultColor = hexToColor3(props.color ?? "#ff6644");
    this._mesh.name = `${this.id}_${props.name ?? "PointMarkers"}`;
    this._material.alpha = props.opacity ?? 0.95;
    if (this._matrices.length !== points.length * 16) {
      this._matrices = new Float32Array(points.length * 16);
      this._colors = new Float32Array(points.length * 4);
    }

    const matrix = new Matrix();
    let count = 0;
    for (const point of points) {
      const [x, y, z] = point.position;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        continue;
      }
      const r = point.radius ?? radius;
      Matrix.ScalingToRef(r, r, r, matrix);
      matrix
        .setTranslationFromFloats(x, y, z)
        .copyToArray(this._matrices, count * 16);
      const color =
        point.color == null ? defaultColor : hexToColor3(point.color);
      color.toArray(this._colors, count * 4);
      this._colors[count * 4 + 3] = 1;
      count++;
    }

    // Rebind only the populated prefix so bounds and cached matrices stay current.
    this._mesh.thinInstanceSetBuffer(
      "matrix",
      count ? this._matrices.subarray(0, count * 16) : null,
      16,
      false,
    );
    this._mesh.thinInstanceSetBuffer(
      "color",
      count ? this._colors.subarray(0, count * 4) : null,
      4,
      false,
    );
    this._mesh.setEnabled(this._visible && count > 0);
  }

  get visible(): boolean {
    return this._visible;
  }

  set visible(v: boolean) {
    this._visible = v;
    // Babylon draws the base sphere when no thin instances are attached.
    this._mesh.setEnabled(v && this._mesh.thinInstanceCount > 0);
  }

  dispose(): void {
    this._mesh.dispose();
    this._material.dispose();
  }
}
