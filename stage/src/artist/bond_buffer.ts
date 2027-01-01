import {
  type Block,
  type Box,
  bondImageKeys,
  NDArray,
} from "@molcrafts/molvis-core/molrs";
import type { ComputeJob } from "../compute/protocol";
import { getComputeRuntime } from "../compute/runtime";
import { requireAtomCoords } from "../io/atom_coords";
import {
  type BondInstanceInput,
  type BondInstanceOutput,
  completePerpFrame,
  eachBondPlacement,
  fillBondInstances,
  MULTI_BOND_SPACING,
  ORDER_CONFIG,
  PLACE_A,
  PLACE_B,
  stickConfigKey,
  subBondCount,
  TMP_CENTER,
  TMP_DIR,
  TMP_P1,
  TMP_P2,
  TMP_PERP1,
  TMP_PERP2,
  TMP_PLANE,
} from "./bond_instances";
import type { AtomCoords } from "./bond_plane";
import { BondTopology } from "./bond_topology";
import type { BondColorMode, BondOrderMode } from "./representation";

export interface BondBufferOptions {
  radius?: number;
  visible?: (i: number) => boolean;
  visibleBond?: (bondIndex: number, atomI: number, atomJ: number) => boolean;
  orderMode?: BondOrderMode;
  colorMode?: BondColorMode;
  bondColor?: readonly [number, number, number, number];
  /**
   * Precomputed minimum-image displacement vectors `(atom_j - atom_i)`
   * laid out row-major `[dx0, dy0, dz0, dx1, dy1, dz1, …]`, one triple
   * per logical bond. When provided, the renderer derives the far
   * endpoint as `atom_i + displacement[b]` instead of reading atom j's
   * raw position — draw-time MI only (not a full-frame wrap; atom
   * columns stay post-policy). A bond whose raw vector is a different
   * image also gets the matching stick at atom j, so both ends of a
   * bond that crosses the cell are drawn. Callers generate this via
   * `Box.delta(a, b, true)` so per-axis PBC flags and triclinic cells
   * are honored natively by WASM.
   *
   * Every bond then occupies two placement slots. The second is a
   * zero-length placeholder when the bond does not cross, so a later
   * position update can grow it without rebuilding the instance layout.
   */
  miDisplacements?: Float64Array;
}

export interface BondBufferResult {
  buffers: Map<string, Float32Array>;
  /** Total render instances (>= logical bond count when multi-bond orders exist) */
  instanceCount: number;
  /** Maps render instance index → logical bond index for picking */
  instanceMap: Uint32Array;
}

/**
 * Displacements for packed xyz endpoint pairs, either the whole frame or
 * just the incident bonds of a live edit. Explicit lattice images (molrs
 * `bondImageKeys()` columns) take precedence over minimum images: bonds
 * perceived in a cell too thin for the minimum image name the image each
 * reaches, so draw that one, not the nearest.
 */
export function bondDisplacements(
  box: Box,
  bonds: Block,
  a: Float64Array,
  b: Float64Array,
  out: Float64Array,
  bondIds?: readonly number[],
): Float64Array {
  const count = a.length / 3;
  const imageKeys = bondImageKeys();
  if (imageKeys.every((key) => bonds.has(key))) {
    const images = imageKeys.map((key) =>
      Int32Array.from(bonds.copy(key) as ArrayLike<number>),
    );
    // Row-major h with the lattice vectors as columns: image k moves
    // component d by h[3d + k].
    const cell = box.h();
    let h: Float64Array;
    try {
      h = cell.toCopy();
    } finally {
      cell.free();
    }
    for (let row = 0; row < count; row++) {
      const id = bondIds?.[row] ?? row;
      for (let d = 0; d < 3; d++) {
        const o = 3 * row + d;
        out[o] =
          b[o] -
          a[o] +
          images[0][id] * h[3 * d] +
          images[1][id] * h[3 * d + 1] +
          images[2][id] * h[3 * d + 2];
      }
    }
    return out;
  }

  const shape = new Uint32Array([count, 3]);
  const aArr = NDArray.from(a, shape);
  const bArr = NDArray.from(b, shape);
  try {
    const delta = box.delta(aArr, bArr, true);
    try {
      out.set(delta.toTypedArray());
      return out;
    } finally {
      delta.free();
    }
  } finally {
    aArr.free();
    bArr.free();
  }
}
/**
 * 2 when `frameInstances` is the layout `buildBondBuffers` emits for a
 * cell: two placements per stick. 1 otherwise, including a one-slot buffer
 * whose frame later gains a box (a position-only update must not grow the
 * layout) and an empty segment.
 */
export function reservedPlacementCount(
  frameInstances: number,
  stickInstances: number,
): 1 | 2 {
  return stickInstances > 0 && frameInstances === stickInstances * 2 ? 2 : 1;
}

/**
 * Count total render instances needed for all bonds.
 */
export function countBondInstances(
  bondsBlock: Block,
  orderMode: BondOrderMode = "multiple",
): number {
  if (orderMode === "single") return bondsBlock.nRows;
  const orderCol = BondTopology.of(bondsBlock)?.orders;
  if (!orderCol) return bondsBlock.nRows;
  let total = 0;
  for (let b = 0; b < bondsBlock.nRows; b++) {
    total += subBondCount(orderCol[b]);
  }
  return total;
}

/**
 * Bond sets at least this large fill their instance buffers on the compute
 * worker; smaller ones are cheaper to fill than to post.
 */
export const BOND_WORKER_THRESHOLD = 100_000;

/**
 * Build GPU buffers for all bonds in a frame block, in this thread.
 * Emits multiple equal-weight instances per bond when order > 1.
 */
export function buildBondBuffers(
  bondsBlock: Block,
  atomsBlock: Block,
  atomColor: Float32Array,
  options?: BondBufferOptions,
): BondBufferResult | undefined {
  const input = bondInstanceInput(bondsBlock, atomsBlock, atomColor, options);
  return input ? toBondResult(fillBondInstances(input)) : undefined;
}

/**
 * {@link buildBondBuffers}, with `threshold` bonds or more filled on the
 * compute worker. The coordinates and colors are copied out for the post;
 * the worker hands the buffers back by transfer.
 */
export async function buildBondInstances(
  bondsBlock: Block,
  atomsBlock: Block,
  atomColor: Float32Array,
  options?: BondBufferOptions,
  threshold = BOND_WORKER_THRESHOLD,
): Promise<BondBufferResult | undefined> {
  const input = bondInstanceInput(bondsBlock, atomsBlock, atomColor, options);
  if (!input) return undefined;
  if (input.atomi.length < threshold) {
    return toBondResult(fillBondInstances(input));
  }
  // Coordinates view WASM memory and the topology is cached per block:
  // post copies, never the originals.
  const payload: BondInstanceInput = {
    ...input,
    atomi: input.atomi.slice(),
    atomj: input.atomj.slice(),
    orders: input.orders?.slice() ?? null,
    x: input.x.slice(),
    y: input.y.slice(),
    z: input.z.slice(),
  };
  const ticket = getComputeRuntime().submit(
    { kind: "bond-instances", payload } satisfies ComputeJob,
    {
      cancelMode: "reject",
      transfer: [payload.x.buffer, payload.y.buffer, payload.z.buffer],
    },
  );
  const reply = await ticket.result;
  if (reply.kind !== "bond-instances") {
    throw new Error(`Unexpected compute result kind: ${reply.kind}`);
  }
  return toBondResult(reply.result);
}

function toBondResult(out: BondInstanceOutput): BondBufferResult {
  return {
    buffers: new Map([
      ["instanceData0", out.instanceData0],
      ["instanceData1", out.instanceData1],
      ["instanceColor0", out.instanceColor0],
      ["instanceColor1", out.instanceColor1],
      ["instanceSplit", out.instanceSplit],
    ]),
    instanceCount: out.instanceMap.length,
    instanceMap: out.instanceMap,
  };
}

function bondInstanceInput(
  bondsBlock: Block,
  atomsBlock: Block,
  atomColor: Float32Array,
  options?: BondBufferOptions,
): BondInstanceInput | undefined {
  if (!bondsBlock || bondsBlock.nRows === 0) return undefined;
  const topology = BondTopology.of(bondsBlock);
  if (!topology) return undefined;
  const { x, y, z } = requireAtomCoords(atomsBlock);

  const { atomi, atomj } = topology;
  const visible = options?.visible;
  const visibleBond = options?.visibleBond;
  return {
    atomi,
    atomj,
    orders: topology.orders,
    x,
    y,
    z,
    atomColor,
    radius: options?.radius ?? 0.1,
    orderMode: options?.orderMode ?? "multiple",
    colorMode: options?.colorMode ?? "split",
    bondColor: options?.bondColor ?? [0.7, 0.7, 0.7, 1],
    atomVisible: visible
      ? Uint8Array.from({ length: x.length }, (_, i) => (visible(i) ? 1 : 0))
      : undefined,
    bondVisible: visibleBond
      ? Uint8Array.from({ length: atomi.length }, (_, b) =>
          visibleBond(b, atomi[b], atomj[b]) ? 1 : 0,
        )
      : undefined,
    miDisplacements: options?.miDisplacements,
  };
}

/**
 * In-place refresh of bond positions from updated atom coordinates.
 * Handles multi-instance bonds via order column.
 *
 * Only `instanceData0` / `instanceData1` are rewritten and uploaded: the bond
 * impostor shader derives centre, axis and length from those alone.
 *
 * `topology` is the {@link BondTopology} the full build derived for this
 * bonds block; passing it skips the per-frame endpoint / order / plane work.
 */
export function refreshBondPositions(
  bondsBlock: Block,
  x: Float64Array,
  y: Float64Array,
  z: Float64Array,
  bondState: {
    /** Edit-pool instance count (excludes frame segment). */
    count: number;
    /** Frame-segment instance count. Total = frameOffset + count. */
    frameOffset: number;
    uploadBuffer(name: string): void;
    buffers: Map<string, { data: Float32Array }>;
  },
  miDisplacements?: Float64Array,
  orderMode: BondOrderMode = "multiple",
  topology: BondTopology | undefined = BondTopology.of(bondsBlock),
): void {
  if (!topology) return;
  const { atomi: iAtoms, atomj: jAtoms, orders: orderCol } = topology;

  const logicalCount = bondsBlock.nRows;
  const d0B = bondState.buffers.get("instanceData0");
  const d1B = bondState.buffers.get("instanceData1");

  if (!d0B || !d1B) return;

  // Frame bonds live in [0..frameOffset); edit bonds after that. Using only
  // `count` (edit pool) skips every trajectory / committed-frame bond — that
  // was why position-only pipeline updates left sticks frozen while atoms moved.
  const totalInstances = bondState.frameOffset + bondState.count;
  if (totalInstances <= 0) return;

  const stickInstances = orderCol
    ? countBondInstances(bondsBlock, orderMode)
    : logicalCount;
  // Match the frame segment, not the edit-inclusive total. Edit bonds sit
  // after frameOffset and are not part of this walk.
  const reserveImage =
    reservedPlacementCount(bondState.frameOffset, stickInstances) === 2;

  // Same molecular plane the initial draw used. Deriving it from geometry on
  // both paths is what keeps a double bond still while a trajectory plays —
  // a camera-derived or axis-derived frame differs between the two and the
  // strokes visibly swing around the bond axis on every frame advance.
  const coords: AtomCoords = { x, y, z };
  const planeFrame =
    orderMode === "multiple" && topology.hasMultipleSticks
      ? topology.plane(x.length)
      : undefined;

  let renderIdx = 0;

  for (let b = 0; b < logicalCount; b++) {
    if (renderIdx >= totalInstances) break;

    const i = iAtoms[b];
    const j = jAtoms[b];
    const sticks =
      orderMode === "multiple" && orderCol ? stickConfigKey(orderCol[b]) : 1;
    const config = ORDER_CONFIG[sticks];

    PLACE_A.set(x[i], y[i], z[i]);
    PLACE_B.set(x[j], y[j], z[j]);
    eachBondPlacement(
      PLACE_A,
      PLACE_B,
      miDisplacements,
      b,
      reserveImage,
      () => {
        if (renderIdx >= totalInstances) return;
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

        for (const [ox, oy] of config.offsets) {
          if (renderIdx >= totalInstances) break;

          let cx = TMP_CENTER.x;
          let cy = TMP_CENTER.y;
          let cz = TMP_CENTER.z;

          if (sticks > 1) {
            const offsetDist = MULTI_BOND_SPACING;
            cx += (TMP_PERP1.x * ox + TMP_PERP2.x * oy) * offsetDist;
            cy += (TMP_PERP1.y * ox + TMP_PERP2.y * oy) * offsetDist;
            cz += (TMP_PERP1.z * ox + TMP_PERP2.z * oy) * offsetDist;
          }

          d0B.data[renderIdx * 4 + 0] = cx;
          d0B.data[renderIdx * 4 + 1] = cy;
          d0B.data[renderIdx * 4 + 2] = cz;

          d1B.data[renderIdx * 4 + 0] = TMP_DIR.x;
          d1B.data[renderIdx * 4 + 1] = TMP_DIR.y;
          d1B.data[renderIdx * 4 + 2] = TMP_DIR.z;
          d1B.data[renderIdx * 4 + 3] = dist;

          renderIdx++;
        }
      },
    );
  }

  bondState.uploadBuffer("instanceData0");
  bondState.uploadBuffer("instanceData1");
}
