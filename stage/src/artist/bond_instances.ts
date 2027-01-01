/**
 * Bond instance geometry from plain arrays: the stick layout, periodic
 * placements and multiple-bond offsets that every bond writer shares, and
 * the full-layer kernel the compute worker runs. No engine, no molrs block:
 * the worker imports this module, so it must stay free of the compute
 * runtime and of the Babylon package root.
 */
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { type AtomCoords, BondPlaneFrame } from "./bond_plane";
import type { BondColorMode, BondOrderMode } from "./representation";

/** Stick count for ORDER_CONFIG keys; input is already 1|2|3 from displayBondOrder. */
export function stickConfigKey(sticks: number): 1 | 2 | 3 {
  return sticks >= 3 ? 3 : sticks >= 2 ? 2 : 1;
}

// Module-level scratch vectors — avoids per-call allocation in hot paths.
export const TMP_P1 = new Vector3();
export const TMP_P2 = new Vector3();
export const TMP_CENTER = new Vector3();
export const TMP_DIR = new Vector3();
export const TMP_PERP1 = new Vector3();
export const TMP_PERP2 = new Vector3();
export const TMP_PLANE = new Vector3();

// Every stroke in a multiple bond carries the same visual weight as a single
// bond. Bond order is expressed only through a compact symmetric offset.
export const ORDER_CONFIG: Record<
  number,
  { radiusScale: number; offsets: number[][] }
> = {
  1: { radiusScale: 1.0, offsets: [[0, 0]] },
  2: {
    radiusScale: 1.0,
    offsets: [
      [1, 0],
      [-1, 0],
    ],
  },
  3: {
    radiusScale: 1.0,
    offsets: [
      [0, 0],
      [2, 0],
      [-2, 0],
    ], // coplanar: center + two sides
  },
};

// Fixed center-line offset in world units. Do not multiply by bond order: that
// makes triple bonds fan outward and read as three unrelated connections.
export const MULTI_BOND_SPACING = 0.09;

/**
 * A minimum-image vector this far (Å) from the raw `j − i` vector is a
 * different cell image. Lattice vectors are many Å; `Box.delta` noise is
 * far below this.
 */
const PERIODIC_IMAGE_EPS = 1e-3;

/** Endpoint pair the placement loop reads. Overwritten per placement. */
export const PLACE_A = new Vector3();
export const PLACE_B = new Vector3();

/**
 * Walk the one or two sticks a bond draws.
 *
 * Without minimum-image data there is one stick, from i to j. With it,
 * the first stick runs from i to the nearest image of j. When
 * `reserveImage` is set, a second slot is always written: the stick from
 * j back to the nearest image of i when that image is not j itself,
 * otherwise a zero-length placeholder at i. The full build sets the flag
 * whenever a cell is present, so a later position update can grow the
 * placeholder without rebuilding the instance layout. A refresh leaves
 * the flag off when the buffer was built with one slot per stick — emitting
 * the second image there would overwrite the next bond.
 */
export function eachBondPlacement(
  a: Vector3,
  b: Vector3,
  mi: Float64Array | undefined,
  bondIndex: number,
  reserveImage: boolean,
  emit: (swapColors: boolean, start: Vector3, end: Vector3) => void,
): void {
  // The frame builder reuses the placement vectors for input. Read both
  // endpoints before emitting either image.
  const { x: xi, y: yi, z: zi } = a;
  const { x: xj, y: yj, z: zj } = b;
  if (!mi) {
    PLACE_A.set(xi, yi, zi);
    PLACE_B.set(xj, yj, zj);
    emit(false, PLACE_A, PLACE_B);
    if (!reserveImage) return;
    // The buffer reserved the other image, but this frame has no cell.
    // Keep the slot and hide it. Skipping the emit would slide the next
    // bond into this one.
    PLACE_B.copyFrom(PLACE_A);
    emit(true, PLACE_A, PLACE_B);
    return;
  }
  const o = 3 * bondIndex;
  const dx = mi[o];
  const dy = mi[o + 1];
  const dz = mi[o + 2];
  PLACE_A.set(xi, yi, zi);
  PLACE_B.set(xi + dx, yi + dy, zi + dz);
  emit(false, PLACE_A, PLACE_B);
  if (!reserveImage) return;
  const crosses =
    Math.abs(xj - xi - dx) > PERIODIC_IMAGE_EPS ||
    Math.abs(yj - yi - dy) > PERIODIC_IMAGE_EPS ||
    Math.abs(zj - zi - dz) > PERIODIC_IMAGE_EPS;
  if (crosses) {
    PLACE_A.set(xj, yj, zj);
    PLACE_B.set(xj - dx, yj - dy, zj - dz);
  } else {
    PLACE_A.set(xi, yi, zi);
    PLACE_B.copyFrom(PLACE_A);
  }
  emit(true, PLACE_A, PLACE_B);
}

/**
 * Complete the perpendicular frame (perp1, perp2) around a bond direction from
 * the offset axis {@link BondPlaneAxis} resolved. perp1 and perp2 are
 * orthogonal to dir and to each other.
 */
export function completePerpFrame(dir: Vector3, offsetAxis: Vector3): void {
  TMP_PERP1.copyFrom(offsetAxis);
  Vector3.CrossToRef(dir, TMP_PERP1, TMP_PERP2);
  TMP_PERP2.normalize();
}

/**
 * Number of render instances a stick-count expands to (1, 2, or 3).
 * `sticks` is the output of {@link displayBondOrder} / {@link resolveBondOrders}
 * — never a float chemistry value.
 */
export function subBondCount(sticks: number): number {
  return ORDER_CONFIG[stickConfigKey(sticks)].offsets.length;
}

/**
 * Build the per-instance GPU buffers for a single bond with the given stick
 * count (1–3 from {@link displayBondOrder}). Returns a map of
 * stride-sized-by-subCount buffers ready to hand to `ImpostorState.append`,
 * matching the layout emitted by `buildBondBuffers` so edit-mode bonds and
 * frame-mode bonds render identically.
 *
 * Color0/color1 are the endpoint atom colors (length-4 RGBA Float32Array).
 * splitOffset is the same per-instance split value used in single-bond draws.
 *
 * `offsetAxis` is required for multiple bonds and must come from
 * {@link BondPlaneAxis} — `SceneIndex.bondPlaneAxis` resolves it from the live
 * edit graph, so an edit-pool bond lands in the same plane the frame draw would
 * have put it in.
 */
export function buildSubBondInstanceBuffers(
  start: Vector3,
  end: Vector3,
  sticks: number,
  baseRadius: number,
  color0: Float32Array,
  color1: Float32Array,
  splitOffset: number,
  offsetAxis: Vector3,
): { buffers: Map<string, Float32Array>; subCount: number } {
  const configKey = stickConfigKey(sticks);
  const config = ORDER_CONFIG[configKey];
  const subCount = config.offsets.length;

  TMP_P1.copyFrom(start);
  TMP_P2.copyFrom(end);
  TMP_CENTER.copyFrom(TMP_P1).addInPlace(TMP_P2).scaleInPlace(0.5);
  TMP_DIR.copyFrom(TMP_P2).subtractInPlace(TMP_P1);
  const distance = TMP_DIR.length();
  if (distance > 1e-8) TMP_DIR.scaleInPlace(1 / distance);
  else TMP_DIR.set(0, 1, 0);

  if (configKey > 1) completePerpFrame(TMP_DIR, offsetAxis);

  const subRadius = baseRadius * config.radiusScale;
  const offsetDist = MULTI_BOND_SPACING;
  const data0 = new Float32Array(4 * subCount);
  const data1 = new Float32Array(4 * subCount);
  const col0 = new Float32Array(4 * subCount);
  const col1 = new Float32Array(4 * subCount);
  const split = new Float32Array(4 * subCount);

  for (let s = 0; s < subCount; s++) {
    const [ox, oy] = config.offsets[s];
    let cx = TMP_CENTER.x;
    let cy = TMP_CENTER.y;
    let cz = TMP_CENTER.z;
    if (configKey > 1) {
      cx += (TMP_PERP1.x * ox + TMP_PERP2.x * oy) * offsetDist;
      cy += (TMP_PERP1.y * ox + TMP_PERP2.y * oy) * offsetDist;
      cz += (TMP_PERP1.z * ox + TMP_PERP2.z * oy) * offsetDist;
    }
    const idx4 = s * 4;

    data0[idx4 + 0] = cx;
    data0[idx4 + 1] = cy;
    data0[idx4 + 2] = cz;
    data0[idx4 + 3] = subRadius;

    data1[idx4 + 0] = TMP_DIR.x;
    data1[idx4 + 1] = TMP_DIR.y;
    data1[idx4 + 2] = TMP_DIR.z;
    data1[idx4 + 3] = distance;

    col0.set(color0, idx4);
    col1.set(color1, idx4);
    split[idx4] = splitOffset;
  }

  const buffers = new Map<string, Float32Array>();
  buffers.set("instanceData0", data0);
  buffers.set("instanceData1", data1);
  buffers.set("instanceColor0", col0);
  buffers.set("instanceColor1", col1);
  buffers.set("instanceSplit", split);
  return { buffers, subCount };
}

/**
 * Plain columns one bond layer's instances are built from — what both this
 * thread and the compute worker run {@link fillBondInstances} on.
 */
export interface BondInstanceInput {
  readonly atomi: Uint32Array;
  readonly atomj: Uint32Array;
  /** Stick count per bond, or `null` when all are single. */
  readonly orders: Float64Array | null;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Linear RGBA per atom, for split coloring. */
  readonly atomColor: Float32Array;
  readonly radius: number;
  readonly orderMode: BondOrderMode;
  readonly colorMode: BondColorMode;
  readonly bondColor: readonly [number, number, number, number];
  /** Per atom 0/1; a bond touching a 0 atom draws at 0.2 alpha. */
  readonly atomVisible?: Uint8Array;
  /** Per bond 0/1; a 0 bond draws fully transparent. */
  readonly bondVisible?: Uint8Array;
  /** See {@link BondBufferOptions.miDisplacements}. */
  readonly miDisplacements?: Float64Array;
}

export interface BondInstanceOutput {
  readonly instanceData0: Float32Array;
  readonly instanceData1: Float32Array;
  readonly instanceColor0: Float32Array;
  readonly instanceColor1: Float32Array;
  readonly instanceSplit: Float32Array;
  /** Render instance → logical bond. */
  readonly instanceMap: Uint32Array;
}

/** Fill the five bond instance buffers (4 floats each) and the slot map. */
export function fillBondInstances(
  input: BondInstanceInput,
): BondInstanceOutput {
  const {
    atomi: iAtoms,
    atomj: jAtoms,
    x: xCoords,
    y: yCoords,
    z: zCoords,
  } = input;
  const { atomColor, orderMode, colorMode, bondColor, atomVisible } = input;
  const logicalCount = iAtoms.length;
  const orderCol = orderMode === "multiple" ? input.orders : null;

  // Size buffers exactly: one pass sums the per-bond stick counts.
  let stickInstances = logicalCount;
  if (orderCol) {
    stickInstances = 0;
    for (let b = 0; b < logicalCount; b++) {
      stickInstances += subBondCount(orderCol[b]);
    }
  }
  // A box reserves a second placement per bond (the other periodic image,
  // or a zero-length placeholder). See {@link eachBondPlacement}.
  const miDisp = input.miDisplacements;
  const placements = miDisp ? 2 : 1;
  const maxInstances = stickInstances * placements;

  // Only multiple bonds need a plane to be offset in.
  const coords: AtomCoords = { x: xCoords, y: yCoords, z: zCoords };
  const planeFrame =
    orderCol?.some((sticks) => sticks > 1) === true
      ? BondPlaneFrame.build(iAtoms, jAtoms, xCoords.length)
      : undefined;
  const bondData0 = new Float32Array(maxInstances * 4);
  const bondData1 = new Float32Array(maxInstances * 4);
  const bondCol0 = new Float32Array(maxInstances * 4);
  const bondCol1 = new Float32Array(maxInstances * 4);
  const bondSplit = new Float32Array(maxInstances * 4);
  const instanceMap = new Uint32Array(maxInstances);

  let renderIdx = 0;

  for (let b = 0; b < logicalCount; b++) {
    const i = iAtoms[b];
    const j = jAtoms[b];
    const atomsVisible =
      !atomVisible || (atomVisible[i] === 1 && atomVisible[j] === 1);
    const bondVisible = !input.bondVisible || input.bondVisible[b] === 1;
    const sticks = orderCol ? stickConfigKey(orderCol[b]) : 1;
    const config = ORDER_CONFIG[sticks];
    const subRadius = input.radius * config.radiusScale;
    const alpha = bondVisible ? (atomsVisible ? 1.0 : 0.2) : 0.0;
    const iOff = i * 4;
    const jOff = j * 4;

    eachBondPlacement(
      PLACE_A.set(xCoords[i], yCoords[i], zCoords[i]),
      PLACE_B.set(xCoords[j], yCoords[j], zCoords[j]),
      miDisp,
      b,
      placements === 2,
      (swap) => {
        TMP_P1.copyFrom(PLACE_A);
        TMP_P2.copyFrom(PLACE_B);
        TMP_CENTER.copyFrom(TMP_P1).addInPlace(TMP_P2).scaleInPlace(0.5);
        TMP_DIR.copyFrom(TMP_P2).subtractInPlace(TMP_P1);
        const dist = TMP_DIR.length();
        if (dist > 1e-8) TMP_DIR.scaleInPlace(1 / dist);
        else TMP_DIR.set(0, 1, 0);

        if (sticks > 1 && planeFrame) {
          planeFrame.perpendicular(i, j, TMP_DIR, coords, TMP_PLANE);
          completePerpFrame(TMP_DIR, TMP_PLANE);
        }

        const color0Off = swap ? jOff : iOff;
        const color1Off = swap ? iOff : jOff;

        for (const [ox, oy] of config.offsets) {
          let cx = TMP_CENTER.x;
          let cy = TMP_CENTER.y;
          let cz = TMP_CENTER.z;

          if (sticks > 1) {
            const offsetDist = MULTI_BOND_SPACING;
            cx += (TMP_PERP1.x * ox + TMP_PERP2.x * oy) * offsetDist;
            cy += (TMP_PERP1.y * ox + TMP_PERP2.y * oy) * offsetDist;
            cz += (TMP_PERP1.z * ox + TMP_PERP2.z * oy) * offsetDist;
          }
          const idx4 = renderIdx * 4;

          bondData0[idx4 + 0] = cx;
          bondData0[idx4 + 1] = cy;
          bondData0[idx4 + 2] = cz;
          bondData0[idx4 + 3] = subRadius;

          bondData1[idx4 + 0] = TMP_DIR.x;
          bondData1[idx4 + 1] = TMP_DIR.y;
          bondData1[idx4 + 2] = TMP_DIR.z;
          bondData1[idx4 + 3] = dist;

          bondSplit[idx4 + 0] = 0;

          if (colorMode === "theme") {
            bondCol0[idx4 + 0] = bondColor[0];
            bondCol0[idx4 + 1] = bondColor[1];
            bondCol0[idx4 + 2] = bondColor[2];
            bondCol0[idx4 + 3] = bondColor[3] * alpha;
            bondCol1.set(bondCol0.subarray(idx4, idx4 + 4), idx4);
          } else {
            bondCol0[idx4 + 0] = atomColor[color0Off + 0];
            bondCol0[idx4 + 1] = atomColor[color0Off + 1];
            bondCol0[idx4 + 2] = atomColor[color0Off + 2];
            bondCol0[idx4 + 3] = atomColor[color0Off + 3] * alpha;

            bondCol1[idx4 + 0] = atomColor[color1Off + 0];
            bondCol1[idx4 + 1] = atomColor[color1Off + 1];
            bondCol1[idx4 + 2] = atomColor[color1Off + 2];
            bondCol1[idx4 + 3] = atomColor[color1Off + 3] * alpha;
          }

          instanceMap[renderIdx] = b;
          renderIdx++;
        }
      },
    );
  }

  // Every placement emits, so the buffers are exactly full.
  return {
    instanceData0: bondData0,
    instanceData1: bondData1,
    instanceColor0: bondCol0,
    instanceColor1: bondCol1,
    instanceSplit: bondSplit,
    instanceMap,
  };
}

/** The buffers a worker hands back without copying. */
export function bondInstanceTransfer(out: BondInstanceOutput): ArrayBuffer[] {
  return [
    out.instanceData0,
    out.instanceData1,
    out.instanceColor0,
    out.instanceColor1,
    out.instanceSplit,
    out.instanceMap,
  ].map((array) => array.buffer as ArrayBuffer);
}
