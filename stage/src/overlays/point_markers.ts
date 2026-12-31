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
  Vector3,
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

interface MarkerInstance {
  position: Vector3;
  radius: number;
  color: Color3;
  inputIndex: number;
  distanceSquared: number;
}

export class PointMarkersOverlay implements Overlay {
  readonly id: string;
  readonly type = "point_markers" as const;
  private readonly _mesh: Mesh;
  private readonly _material: StandardMaterial;
  private readonly _markers: MarkerInstance[] = [];
  private _sortedFrom: Vector3 | undefined;
  private _matrices = new Float32Array(0);
  private _colors = new Float32Array(0);
  private _visible = true;

  private _props: PointMarkersProps;

  private constructor(scene: Scene, props: PointMarkersProps, id = nextId()) {
    this.id = id;
    this._props = props;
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
    this._mesh.onBeforeRenderObservable.add(() => this._syncInstances(false));
    this.update(props);
  }

  static create(scene: Scene, props: PointMarkersProps): PointMarkersOverlay {
    return new PointMarkersOverlay(scene, props);
  }

  get props(): Readonly<PointMarkersProps> {
    return this._props;
  }

  snapshotForRemoval(): () => PointMarkersOverlay {
    const { id } = this;
    const scene = this._mesh.getScene();
    const props = structuredClone(this._props);
    return () => new PointMarkersOverlay(scene, props, id);
  }

  update(props: PointMarkersProps): void {
    this._props = props;
    const { points } = props;
    const radius = props.radius ?? 0.35;
    const defaultColor = hexToColor3(props.color ?? "#ff6644");
    this._mesh.name = `${this.id}_${props.name ?? "PointMarkers"}`;
    this._material.alpha = props.opacity ?? 0.95;

    this._markers.length = 0;
    for (const point of points) {
      const [x, y, z] = point.position;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        continue;
      }
      this._markers.push({
        position: new Vector3(x, y, z),
        radius: point.radius ?? radius,
        color: point.color == null ? defaultColor : hexToColor3(point.color),
        inputIndex: this._markers.length,
        distanceSquared: 0,
      });
    }
    this._syncInstances(true);
    this._mesh.setEnabled(this._visible && this._markers.length > 0);
  }

  private _syncInstances(pointsChanged: boolean): void {
    const count = this._markers.length;
    const eye =
      count > 1 && this._material.alpha < 1
        ? this._mesh.getScene().activeCamera?.globalPosition
        : undefined;
    if (!pointsChanged && (!eye || this._sortedFrom?.equals(eye))) return;

    // Babylon sorts transparent meshes by camera distance, but a thin-instance
    // batch is one mesh. Keep equal-distance ties in the original point order.
    this._sortedFrom = eye?.clone();
    if (eye) {
      for (const marker of this._markers) {
        marker.distanceSquared = Vector3.DistanceSquared(marker.position, eye);
      }
      this._markers.sort(
        (a, b) =>
          b.distanceSquared - a.distanceSquared || a.inputIndex - b.inputIndex,
      );
    }

    if (this._matrices.length !== count * 16) {
      this._matrices = new Float32Array(count * 16);
      this._colors = new Float32Array(count * 4);
    }
    const matrix = new Matrix();
    for (let i = 0; i < count; i++) {
      const { position, radius, color } = this._markers[i];
      Matrix.ScalingToRef(radius, radius, radius, matrix);
      matrix.setTranslation(position).copyToArray(this._matrices, i * 16);
      color.toArray(this._colors, i * 4);
      this._colors[i * 4 + 3] = 1;
    }

    // Rebinding refreshes both the bounds and Babylon's cached world matrices.
    this._mesh.thinInstanceSetBuffer(
      "matrix",
      count ? this._matrices : null,
      16,
      false,
    );
    this._mesh.thinInstanceSetBuffer(
      "color",
      count ? this._colors : null,
      4,
      false,
    );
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
