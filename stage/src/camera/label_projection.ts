import { type Camera, Matrix, Vector3, type Viewport } from "@babylonjs/core";

/** Project a world-space label anchor using the current camera, even before scene render. */
export function projectLabelAnchor(
  position: Vector3,
  camera: Camera,
  viewport: Viewport,
): Vector3 | null {
  // Clip in view space: points behind the eye can project to finite pixels,
  // and projected depth loses precision near the far plane.
  const point = Vector3.TransformCoordinates(position, camera.getViewMatrix());
  const depth = camera.getScene().useRightHandedSystem ? -point.z : point.z;
  if (
    !Number.isFinite(depth) ||
    depth < camera.minZ ||
    (!camera.ignoreCameraMaxZ && camera.maxZ !== 0 && depth > camera.maxZ)
  ) {
    return null;
  }

  Vector3.ProjectToRef(
    point,
    Matrix.IdentityReadOnly,
    camera.getProjectionMatrix(),
    viewport,
    point,
  );
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
}
