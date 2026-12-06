import type { Mesh } from "@babylonjs/core";

/** A half-open range of render instances, `[start, end)`. */
export type InstanceRun = readonly [start: number, end: number];

/**
 * Past this many runs one spanning upload beats many small ones: each run is
 * a separate `bufferSubData` call.
 */
export const MAX_UPLOAD_RUNS = 32;

/**
 * The changed instances as sorted contiguous runs, or one run spanning the
 * first to the last when there would be more than `maxRuns`.
 */
export function instanceRuns(
  instances: Iterable<number>,
  maxRuns = MAX_UPLOAD_RUNS,
): InstanceRun[] {
  const sorted = Float64Array.from(instances).sort();
  if (sorted.length === 0) return [];
  const runs: Array<[number, number]> = [];
  let start = sorted[0];
  let end = start + 1;
  for (let i = 1; i < sorted.length; i++) {
    const index = sorted[i];
    if (index < end) continue; // duplicate
    if (index === end) {
      end += 1;
      continue;
    }
    runs.push([start, end]);
    start = index;
    end = index + 1;
  }
  runs.push([start, end]);
  return runs.length > maxRuns ? [[runs[0][0], end]] : runs;
}

interface ThinInstanceStorage {
  _userThinInstanceBuffersStorage?: {
    data?: Record<string, Float32Array>;
    vertexBuffers?: Record<string, unknown>;
  };
}

/**
 * Upload `runs` of the thin-instance buffer `name` (`stride` floats per
 * instance) to the GPU buffer in place. The GPU buffer is persistent: it is
 * created from `data` (whole, so at `data`'s capacity) only when the mesh
 * does not hold `data` itself yet — the first upload, or after the owner
 * replaced the array to grow it.
 */
export function uploadInstanceRuns(
  mesh: Mesh,
  name: string,
  data: Float32Array,
  stride: number,
  runs: readonly InstanceRun[],
): void {
  if (runs.length === 0) return;
  const storage = (mesh as unknown as ThinInstanceStorage)
    ._userThinInstanceBuffersStorage;
  if (storage?.data?.[name] !== data || !storage.vertexBuffers?.[name]) {
    mesh.thinInstanceSetBuffer(name, data, stride, false);
    return;
  }
  for (const [start, end] of runs) {
    mesh.thinInstancePartialBufferUpdate(
      name,
      data.subarray(start * stride, end * stride),
      start * stride,
    );
  }
}
