import {
  type Box,
  type Frame,
  type NDArray,
  Percolation,
  type PercolationResult,
  Unwrap,
} from "@molcrafts/molvis-core/molrs";
import { bondPairs } from "../analysis/panel_inputs";
import { hasPresentBox } from "../io/box_presence";
import { packCoords, unpackCoords } from "../optimize/assess";
import { readAtomCoords } from "./frame_coords";
import { micDisplacements } from "./mic";

/** JS-owned checkpoint in the row order of lastFrameIndex. */
export interface UnwrapState {
  lastFrameIndex: number;
  atomIds?: BigUint64Array;
  sourceIds?: Int32Array;
  prevWrappedX: Float64Array;
  prevWrappedY: Float64Array;
  prevWrappedZ: Float64Array;
  unwrappedX: Float64Array;
  unwrappedY: Float64Array;
  unwrappedZ: Float64Array;
}

/** Only allocate a permutation when a reader actually shuffled the rows. */
function previousRows(
  ids: BigUint64Array | undefined,
  sources: Int32Array | undefined,
  state: UnwrapState | null,
): Uint32Array | undefined {
  // Extend keeps each file's full-width IDs in its own source namespace.
  const key = (id: bigint, source?: number) =>
    source === undefined ? id : `${source}:${id}`;
  if (!state) {
    const keys =
      sources && ids ? Array.from(ids, (id, i) => key(id, sources[i])) : ids;
    if (keys && new Set<bigint | string>(keys).size !== keys.length)
      throw new Error("duplicate atom IDs");
    return;
  }
  const previous = state.atomIds;
  if (!ids && !previous) return;
  if (!ids || !previous || !!sources !== !!state.sourceIds)
    throw new Error("atom ID column changed");
  if (
    ids.every(
      (id, row) =>
        previous[row] === id && sources?.[row] === state.sourceIds?.[row],
    )
  )
    return;
  const byId = new Map<bigint | string, number>();
  for (let i = 0; i < previous.length; i++)
    byId.set(key(previous[i], state.sourceIds?.[i]), i);
  const rows = new Uint32Array(ids.length);
  for (let i = 0; i < ids.length; i++) {
    const id = key(ids[i], sources?.[i]);
    const row = byId.get(id);
    if (row === undefined)
      throw new Error(`unknown or duplicate atom ID ${id}`);
    rows[i] = row;
    byId.delete(id);
  }
  return rows;
}

/** MolRS finds image offsets along bonds and applies the cell translations. */
function joinBondedAtoms(frame: Frame, box: Box, state: UnwrapState): void {
  if (!frame.has("bonds")) return;
  const block = frame.get("bonds");
  if (!block.nRows || !block.has("atomi") || !block.has("atomj")) return;
  const { unwrappedX: x, unwrappedY: y, unwrappedZ: z } = state;
  const positions = packCoords(x, y, z);
  const network = new Percolation();
  const unwrap = new Unwrap();
  let result: PercolationResult | undefined;
  let whole: NDArray | undefined;
  try {
    result = network.compute({
      positions,
      simbox: box,
      bonds: bondPairs(frame),
    });
    const images = new Int32Array(result.toJSON().unwrap_images.data);
    if (!images.some(Boolean)) return;
    whole = unwrap.compute({
      positions: { dim: [1, x.length, 3], data: positions },
      images,
      boxes: [box],
    });
    unpackCoords(whole.toCopy(), x, y, z);
  } finally {
    whole?.free();
    result?.free();
    unwrap.free();
    network.free();
  }
}

/** Seed at zero or advance by exactly one adjacent minimum-image step. */
export function stepUnwrap(
  frame: Frame,
  frameIndex: number,
  state: UnwrapState | null,
  moleculeAware = true,
): UnwrapState {
  if (frameIndex !== (state?.lastFrameIndex ?? -1) + 1) {
    throw new Error("expected consecutive frames starting at frame 0");
  }
  const box = frame.box;
  try {
    if (!box || !hasPresentBox(box))
      throw new Error("missing or unusable periodic cell");
    const coords = readAtomCoords(frame);
    if (!coords) throw new Error("missing atom coordinates");
    const { n } = coords;
    if (state && state.unwrappedX.length !== n) {
      throw new Error(
        `atom count changed from ${state.unwrappedX.length} to ${n}`,
      );
    }
    // WASM allocations (including Box.delta) can detach borrowed column views.
    const wx = new Float64Array(coords.x);
    const wy = new Float64Array(coords.y);
    const wz = new Float64Array(coords.z);
    if (
      ![wx, wy, wz].every((c) => c.length === n && c.every(Number.isFinite))
    ) {
      throw new Error("invalid atom coordinates");
    }
    const atoms = frame.get("atoms");
    const ids = atoms.has("id")
      ? (atoms.copy("id") as BigUint64Array)
      : undefined;
    const sourceIds =
      ids && atoms.has("source_id")
        ? (atoms.copy("source_id") as Int32Array)
        : undefined;
    const rows = previousRows(ids, sourceIds, state);
    // Reuse the displacement buffers for the new checkpoint.
    const d = state
      ? micDisplacements(
          box,
          state.prevWrappedX,
          state.prevWrappedY,
          state.prevWrappedZ,
          wx,
          wy,
          wz,
          n,
          rows,
        )
      : undefined;
    const next: UnwrapState = {
      lastFrameIndex: frameIndex,
      atomIds: ids,
      sourceIds,
      prevWrappedX: wx,
      prevWrappedY: wy,
      prevWrappedZ: wz,
      unwrappedX: d?.dx ?? wx.slice(),
      unwrappedY: d?.dy ?? wy.slice(),
      unwrappedZ: d?.dz ?? wz.slice(),
    };
    if (state) {
      for (let i = 0; i < n; i++) {
        const row = rows?.[i] ?? i;
        next.unwrappedX[i] += state.unwrappedX[row];
        next.unwrappedY[i] += state.unwrappedY[row];
        next.unwrappedZ[i] += state.unwrappedZ[row];
      }
    }
    if (moleculeAware) joinBondedAtoms(frame, box, next);
    return next;
  } finally {
    box?.free();
  }
}
