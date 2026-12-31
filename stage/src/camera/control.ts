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

// Bound the components before normalization. Division also works when
// 1 / scale would overflow.
function scaledDirection(v: Vector3): Vector3 {
  const scale = Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z));
  if (scale === 0) return Vector3.Zero();
  return new Vector3(v.x / scale, v.y / scale, v.z / scale);
}

function setOrbit(
  camera: ArcRotateCamera,
  target: Vector3,
  lookAt?: { position: Vector3; up?: Vector3 },
): void {
  const position = lookAt?.position ?? camera.position.clone();
  const offset = position.subtract(target);
  const distance = Math.hypot(offset.x, offset.y, offset.z);
  if (!Number.isFinite(distance) || (lookAt && distance === 0)) {
    throw new CameraPoseError(
      "position and target must be a finite, nonzero distance apart",
    );
  }

  // Babylon normalizes a supplied up vector in its setter. Match that
  // normalization once, and use an inherited up exactly as stored.
  const direction = scaledDirection(offset).normalize();
  const up = lookAt?.up && scaledDirection(lookAt.up);
  const unitUp = up?.normalizeToNew() ?? camera.upVector;
  const horizontal = Vector3.Cross(direction, unitUp).length();
  const minNormal = Number.MIN_VALUE / Number.EPSILON;
  if (lookAt) {
    if (unitUp.lengthSquared() === 0) {
      throw new CameraPoseError("up must be nonzero");
    }
    // Match Babylon's direct normalization for inherited up when safe.
    // Proportional inputs can round differently in each unit component.
    const squared = offset.lengthSquared();
    const comparison =
      !up && Number.isFinite(squared) && squared >= minNormal
        ? offset.normalizeToNew()
        : direction;
    if (
      horizontal <= Number.EPSILON ||
      comparison.equalsWithEpsilon(unitUp, Number.EPSILON) ||
      comparison.equalsWithEpsilon(unitUp.negate(), Number.EPSILON)
    ) {
      throw new CameraPoseError(
        "up must not be parallel to the view direction",
      );
    }
    if (up) camera.upVector = up;
  }

  // Babylon squares the full offset for radius but only its projection
  // perpendicular to up for alpha. Protect both calculations at any tilt.
  const horizontalSquared = (distance * horizontal) ** 2;
  const rescale =
    distance > 0 &&
    (!Number.isFinite(distance * distance) || horizontalSquared < minNormal);
  camera.setTarget(target, false, false, true);
  if (rescale) {
    const center = camera.target.clone();
    camera.target.setAll(0);
    camera.position.copyFrom(direction);
    camera.rebuildAnglesAndRadius();
    camera.target.copyFrom(center);
    camera.position.copyFrom(position);
    camera.radius = distance;
  } else {
    camera.position.copyFrom(position);
    camera.rebuildAnglesAndRadius();
  }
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
  const { alpha, beta, radius } = params;
  if (radius !== undefined && (!Number.isFinite(radius) || radius <= 0)) {
    throw new CameraPoseError("radius must be finite and positive");
  }

  const hasAlpha = typeof alpha === "number" && Number.isFinite(alpha);
  const hasBeta = typeof beta === "number" && Number.isFinite(beta);
  const hasRadius = radius !== undefined;

  if (params.target !== undefined) {
    const target = poseVector("target", params.target);
    if (hasAlpha && hasBeta && hasRadius) {
      // No part of this orbit depends on the old world position.
      camera.setTarget(target, false, false, true);
    } else {
      setOrbit(camera, target);
    }
  }

  if (hasAlpha) {
    camera.alpha = alpha;
  }
  if (hasBeta) {
    camera.beta = beta;
  }
  if (hasRadius) {
    camera.radius = Math.max(0.01, radius);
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
  if (hasAlpha || hasBeta || hasRadius) {
    camera.getViewMatrix();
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
  setOrbit(camera, poseVector("target", params.target), {
    position: poseVector("position", params.position),
    up: params.up === undefined ? undefined : poseVector("up", params.up),
  });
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
