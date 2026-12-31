/**
 * Programmatic camera pose control for ArcRotateCamera (Z-up).
 *
 * Shared by the JSON-RPC router (CPython ``mv.Stage.camera``) and the
 * in-page Pyodide bridge. Return shapes match Python ``CameraPose.from_rpc``.
 */

import { ArcRotateCamera, Vector3 } from "@babylonjs/core";
import type { MolvisApp } from "../app";
import type { FitView } from "./fit";

export interface CameraPosePayload {
  alpha: number;
  beta: number;
  radius: number;
  target: [number, number, number];
  position: [number, number, number];
  up: [number, number, number];
}

function vec3Tuple(v: Vector3): [number, number, number] {
  return [v.x, v.y, v.z];
}

export class CameraPoseError extends RangeError {}

function poseVector(field: string, values: number[]): Vector3 {
  if (
    !Array.isArray(values) ||
    values.length !== 3 ||
    ![...values].every(Number.isFinite)
  ) {
    throw new CameraPoseError(
      `${field} must contain exactly three finite numbers`,
    );
  }
  return Vector3.FromArray(values);
}

export function readCameraPose(camera: ArcRotateCamera): CameraPosePayload {
  const target = camera.getTarget();
  return {
    alpha: camera.alpha,
    beta: camera.beta,
    radius: camera.radius,
    target: vec3Tuple(target),
    position: vec3Tuple(camera.position),
    up: vec3Tuple(camera.upVector),
  };
}

export function setCameraPose(
  camera: ArcRotateCamera,
  params: {
    alpha?: number;
    beta?: number;
    radius?: number;
    target?: number[];
  },
): CameraPosePayload {
  if (
    params.radius !== undefined &&
    (!Number.isFinite(params.radius) || params.radius <= 0)
  ) {
    throw new CameraPoseError("radius must be finite and positive");
  }

  // Target first so subsequent α/β/r are relative to the new look-at center.
  if (params.target !== undefined) {
    camera.setTarget(poseVector("target", params.target));
  }

  const hasSpherical =
    (typeof params.alpha === "number" && Number.isFinite(params.alpha)) ||
    (typeof params.beta === "number" && Number.isFinite(params.beta)) ||
    params.radius !== undefined;

  if (typeof params.alpha === "number" && Number.isFinite(params.alpha)) {
    camera.alpha = params.alpha;
  }
  if (typeof params.beta === "number" && Number.isFinite(params.beta)) {
    camera.beta = params.beta;
  }
  if (params.radius !== undefined) {
    camera.radius = Math.max(0.01, params.radius);
  }

  // Kill inertial leftover from pointer drag so the next render lands exactly.
  camera.inertialAlphaOffset = 0;
  camera.inertialBetaOffset = 0;
  camera.inertialRadiusOffset = 0;

  // CRITICAL: do NOT call rebuildAnglesAndRadius() after writing α/β/r.
  // That helper recomputes angles FROM the current world position and
  // silently undoes every alpha/beta/radius assignment — which is why
  // `camera.set_pose(alpha=…)` used to "succeed" with no visible motion.
  // ArcRotateCamera derives position from α/β/r inside getViewMatrix.
  if (hasSpherical) {
    camera.getViewMatrix();
  } else if (params.target !== undefined) {
    // Target-only update: keep world position, re-derive spherical coords.
    camera.rebuildAnglesAndRadius();
  }

  return readCameraPose(camera);
}

export function lookAtCamera(
  camera: ArcRotateCamera,
  params: {
    position: number[];
    target: number[];
    up?: number[];
  },
): CameraPosePayload {
  const position = poseVector("position", params.position);
  const target = poseVector("target", params.target);
  const direction = target.subtract(position);
  const distance = direction.length();
  if (distance === 0 || !Number.isFinite(distance)) {
    throw new CameraPoseError(
      "position and target must be a finite, nonzero distance apart",
    );
  }

  // Check the effective up before changing Babylon's up-axis rotation matrices.
  const up =
    params.up === undefined ? camera.upVector : poseVector("up", params.up);
  const scale = Math.max(Math.abs(up.x), Math.abs(up.y), Math.abs(up.z));
  if (scale === 0) {
    throw new CameraPoseError("up must be nonzero");
  }
  // Rescale before normalization so even tiny or huge up vectors retain their direction.
  const unitUp = new Vector3(
    up.x / scale,
    up.y / scale,
    up.z / scale,
  ).normalize();
  const axis = Vector3.Cross(direction.normalizeFromLength(distance), unitUp);
  if (axis.length() <= Number.EPSILON) {
    throw new CameraPoseError("up must not be parallel to the view direction");
  }

  if (params.up !== undefined) camera.upVector = unitUp;
  camera.setTarget(target);
  camera.setPosition(position);
  camera.rebuildAnglesAndRadius();
  return readCameraPose(camera);
}

/**
 * Fit the interactive camera to the current scene, oriented by `view`
 * (see {@link FitView}).
 *
 * Empty canvas falls back to the default home pose (via {@link World.fit}).
 */
export function fitCameraView(
  app: MolvisApp,
  view: FitView = "iso",
): CameraPosePayload {
  app.world.fit({ viewDirection: view });
  return readCameraPose(app.world.camera);
}

/** Park the interactive camera at the empty-scene home pose. */
export function resetCameraView(app: MolvisApp): CameraPosePayload {
  app.world.reset();
  return readCameraPose(app.world.camera);
}

/** How the interactive camera projects the scene. */
export const CAMERA_PROJECTIONS = ["perspective", "orthographic"] as const;
export type CameraProjection = (typeof CAMERA_PROJECTIONS)[number];

export function isCameraProjection(value: unknown): value is CameraProjection {
  return (
    typeof value === "string" &&
    (CAMERA_PROJECTIONS as readonly string[]).includes(value)
  );
}

/** The interactive camera's projection. */
export function getCameraProjection(app: MolvisApp): CameraProjection {
  return app.world.camera.mode === ArcRotateCamera.ORTHOGRAPHIC_CAMERA
    ? "orthographic"
    : "perspective";
}

/**
 * Switch the interactive camera between perspective and orthographic
 * (VESTA's View ⇒ Parallel). The orthographic box frames what perspective
 * shows at the target, so the view keeps its size; later zooms (and
 * {@link fitCameraView}) rescale it with the camera radius.
 */
export function setCameraProjection(
  app: MolvisApp,
  projection: CameraProjection,
): void {
  const camera = app.world.camera;
  app.world.viewportSettings.setPerspective(projection === "perspective");
  if (projection === "perspective") {
    camera.orthoTop = null;
    camera.orthoBottom = null;
    camera.orthoLeft = null;
    camera.orthoRight = null;
  } else {
    const height = 2 * camera.radius * Math.tan(camera.fov / 2);
    const width = height * app.world.scene.getEngine().getAspectRatio(camera);
    camera.orthoTop = height / 2;
    camera.orthoBottom = -height / 2;
    camera.orthoLeft = -width / 2;
    camera.orthoRight = width / 2;
  }
  app.events.emit("projection-change", projection);
  app.world.renderOnce();
}
