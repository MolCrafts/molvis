/**
 * Distance, angle and dihedral geometry between atom positions. Every leg is
 * the minimum-image displacement when a simulation cell is given, so values
 * across a periodic boundary follow the same convention as bond rendering.
 * Measure mode and the `measure.*` commands both compute through here.
 */

import { Vector3 } from "@babylonjs/core";
import type { Box } from "@molcrafts/molvis-core/molrs";
import { micDisplacements } from "./mic";

/**
 * `b − a`, minimum-imaged in `box` (triclinic cells and partial PBC flags
 * included). Without a box, or when the box cannot image the pair, the raw
 * vector between the two positions.
 */
export function measureDisplacement(
  box: Box | undefined,
  a: Vector3,
  b: Vector3,
): Vector3 {
  if (!box) return b.subtract(a);
  try {
    const { dx, dy, dz } = micDisplacements(
      box,
      Float64Array.of(a.x),
      Float64Array.of(a.y),
      Float64Array.of(a.z),
      Float64Array.of(b.x),
      Float64Array.of(b.y),
      Float64Array.of(b.z),
      1,
    );
    return new Vector3(dx[0], dy[0], dz[0]);
  } catch {
    return b.subtract(a);
  }
}

/** Angle a–b–c at vertex `b`, in radians within [0, π]. */
export function measureAngle(
  box: Box | undefined,
  a: Vector3,
  b: Vector3,
  c: Vector3,
): number {
  const vBA = measureDisplacement(box, b, a).normalize();
  const vBC = measureDisplacement(box, b, c).normalize();
  const dot = Vector3.Dot(vBA, vBC);
  return Math.acos(Math.max(-1, Math.min(1, dot)));
}

/**
 * Dihedral a–b–c–d about the b–c axis, in radians within [−π, π], signed
 * as IUPAC does: looking from b to c, d turned clockwise from a reads
 * positive. `null` when b and c coincide, so the axis is undefined.
 */
export function measureDihedral(
  box: Box | undefined,
  a: Vector3,
  b: Vector3,
  c: Vector3,
  d: Vector3,
): number | null {
  const b1 = measureDisplacement(box, a, b);
  const b2 = measureDisplacement(box, b, c);
  const b3 = measureDisplacement(box, c, d);

  const b2Norm = b2.length();
  if (b2Norm < 1e-6) return null;

  const n1 = Vector3.Cross(b1, b2).normalize();
  const n2 = Vector3.Cross(b2, b3).normalize();
  const m1 = Vector3.Cross(n1, b2.scale(1 / b2Norm)).normalize();
  return Math.atan2(-Vector3.Dot(m1, n2), Vector3.Dot(n1, n2));
}
