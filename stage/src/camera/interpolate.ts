import { Quaternion, Vector3 } from "@babylonjs/core";
import type { CameraPose, Vec3 } from "./pose";

/**
 * Cubic Catmull–Rom spline through four control points at local
 * parameter `t ∈ [0, 1]` between p1 and p2.
 */
export function catmullRomVec3(
  p0: Vec3,
  p1: Vec3,
  p2: Vec3,
  p3: Vec3,
  t: number,
): Vec3 {
  const t2 = t * t;
  const t3 = t2 * t;
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v0 = p0[i];
    const v1 = p1[i];
    const v2 = p2[i];
    const v3 = p3[i];
    out[i] =
      0.5 *
      (2 * v1 +
        (-v0 + v2) * t +
        (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
        (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
  }
  return out;
}

/** Component-wise linear interpolation. */
export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/** Spherical linear interpolation for unit-ish direction vectors. */
export function slerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return slerpDirection(new Vector3(...a), new Vector3(...b), t).asArray();
}

function slerpDirection(
  start: Vector3,
  end: Vector3,
  t: number,
  halfTurnAxis = new Vector3(0, 0, 1),
): Vector3 {
  const a = start.normalizeToNew();
  const b = end.normalizeToNew();
  if (a.lengthSquared() === 0)
    return b.lengthSquared() === 0 ? new Vector3(0, 0, 1) : b;
  if (b.lengthSquared() === 0) return a;
  if (t === 0) return a;
  if (t === 1) return b;

  // Antipodes have no unique arc. Orbit around the camera's up axis, or
  // roll around the view axis when interpolating opposite up vectors.
  if (a.add(b).lengthSquared() < 1e-24) {
    const tangent = Vector3.Cross(halfTurnAxis, a);
    if (tangent.lengthSquared() < 1e-24) a.getNormalToRef(tangent);
    const angle = Math.PI * t;
    return a
      .scale(Math.cos(angle))
      .addInPlace(tangent.normalize().scaleInPlace(Math.sin(angle)));
  }

  const result = Vector3.Zero();
  Vector3.SlerpToRef(a, b, t, result);
  return result.normalize();
}

function sameVector(a?: Vec3, b?: Vec3): boolean {
  return (
    a === b ||
    (a !== undefined && b !== undefined && a.every((v, i) => v === b[i]))
  );
}

/** Resolve one direction into a bearing and elevation around the other. */
function orbitFrame(offset: Vector3, axis: Vector3) {
  const right = Vector3.Cross(axis, offset);
  const horizontal = right.length();
  if (horizontal === 0) return undefined;
  return {
    bearing: Vector3.Cross(right, axis).normalize(),
    elevation: Math.atan2(Vector3.Dot(offset, axis), horizontal),
    axis,
  };
}

/**
 * Orbit the interpolated target, changing distance linearly. Each segment
 * depends only on its endpoints so neighboring keys cannot pull the camera
 * inside the orbit.
 */
export function interpolatePose(
  a: CameraPose,
  b: CameraPose,
  t: number,
  _neighbors?: { beforeA?: CameraPose; afterB?: CameraPose },
): CameraPose {
  if (t <= 0) return a;
  if (t >= 1) return b;
  if (
    sameVector(a.position, b.position) &&
    sameVector(a.target, b.target) &&
    sameVector(a.up, b.up) &&
    a.fov === b.fov
  ) {
    return a;
  }

  const target = lerpVec3(a.target, b.target, t);
  const start = new Vector3(...a.position).subtractFromFloats(...a.target);
  const end = new Vector3(...b.position).subtractFromFloats(...b.target);
  const r0 = start.length();
  const r1 = end.length();
  let up = a.up ?? b.up;
  const up0 = up ? new Vector3(...up).normalize() : new Vector3(0, 0, 1);
  const up1 = b.up ? new Vector3(...b.up).normalize() : up0;
  const changingUp = !up0.equals(up1);
  // Orbit about a fixed up axis. For a roll, use the view as the axis so
  // turning the camera upside down need not move it around the target.
  const from = changingUp
    ? orbitFrame(up0, start.normalizeToNew())
    : orbitFrame(start, up0);
  const to = changingUp
    ? orbitFrame(up1, end.normalizeToNew())
    : orbitFrame(end, up1);
  let viewAxis: Vector3;
  // A great circle between opposing bearings can cross a pole. Rotate the
  // horizontal frame as a unit instead, keeping the view clear of up. True
  // antipodes already have a stable half-turn plane in slerpDirection.
  if (
    from &&
    to &&
    (changingUp ||
      (Vector3.Dot(from.bearing, to.bearing) < -0.9995 &&
        Math.abs(from.elevation + to.elevation) > 1e-12))
  ) {
    const rotation = Quaternion.Slerp(
      Quaternion.FromLookDirectionRH(from.bearing, from.axis).normalize(),
      Quaternion.FromLookDirectionRH(to.bearing, to.axis).normalize(),
      t,
    ).normalize();
    const elevation = from.elevation + (to.elevation - from.elevation) * t;
    const direction = new Vector3(
      0,
      Math.sin(elevation),
      Math.cos(elevation),
    ).applyRotationQuaternionInPlace(rotation);
    if (changingUp) {
      viewAxis = Vector3.Up().applyRotationQuaternionInPlace(rotation);
      up = direction.asArray();
    } else {
      viewAxis = direction;
    }
  } else {
    viewAxis = slerpDirection(start, end, t, up0);
    if (changingUp) up = slerpDirection(up0, up1, t, viewAxis).asArray();
  }
  let position: Vec3;
  if (r0 === 0 || r1 === 0) {
    // There is no view direction at the target.
    position = lerpVec3(a.position, b.position, t);
  } else {
    const radius = r0 + (r1 - r0) * t;
    position = viewAxis
      .scale(radius)
      .addInPlaceFromFloats(...target)
      .asArray();
  }
  let fov: number | undefined;
  if (a.fov !== undefined && b.fov !== undefined) {
    fov = a.fov + (b.fov - a.fov) * t;
  } else {
    fov = a.fov ?? b.fov;
  }
  return { position, target, up, fov };
}
